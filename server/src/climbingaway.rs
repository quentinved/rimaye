//! ClimbingAway (climbingaway.fr): a directory of some 7,500 crags around the world. Its map page holds every
//! crag in one list (`window.CA_SITES`: name, place, page); grades are on each crag's own page.
//! Terms: none published (no licence or legal notice, only "© ClimbingAway"); robots.txt allows everything.
//! A crag Camptocamp lacks joins the map; one it has is kept as its twin, off the map, filling the count and
//! grades Camptocamp's page leaves out, and lending it the parking, the path and the topo books ClimbingAway knows.
//! Every page that shows them credits ClimbingAway and links back. Its photos stay there: each is its
//! photographer's, who allowed ClimbingAway to publish it; the place page links to them.
use crate::geo::{self, Point};
use crate::skitour::unescape;
use crate::store::{self, Crag, Facts, Place, Topo};
use anyhow::{Context, Result, bail};
use reqwest::StatusCode;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgPool;
use std::time::Duration;
use tokio::time::{Instant, sleep, sleep_until};
use tracing::{info, warn};

pub const SOURCE: &str = "climbingaway";
const SITE: &str = "https://climbingaway.fr";
/// The sync state that dates the last list read and says what it held (`/api/review`).
pub const INDEX: &str = "climbingaway.index";
/// A small site: one page a second.
const INTERVAL: Duration = Duration::from_secs(1);

struct Client {
    http: reqwest::Client,
    next: Instant,
}

impl Client {
    fn new() -> Result<Self> {
        let http = reqwest::Client::builder()
            .user_agent(concat!(
                "versant-sync/",
                env!("CARGO_PKG_VERSION"),
                " (+https://versant.quentinvedrenne.com)"
            ))
            .timeout(Duration::from_mins(1))
            .build()?;
        Ok(Self { http, next: Instant::now() })
    }

    /// A page's HTML, or None when it is gone, retried while the site fails: it drops a connection now and then.
    /// Err: the site could not be reached.
    async fn page(&mut self, url: &str) -> Result<Option<String>> {
        let mut wait = Duration::from_secs(2);
        for attempt in 1..=6 {
            if attempt > 1 {
                sleep(wait).await;
                wait *= 2;
            }
            sleep_until(self.next).await;
            self.next = Instant::now() + INTERVAL;
            match self.http.get(url).send().await {
                Ok(r) if r.status().is_success() => match r.text().await {
                    Ok(html) => return Ok(Some(html)),
                    Err(e) => warn!(%url, error = %e, attempt, "retrying"),
                },
                // Not 403 or 429: a site refusing us is not a crag gone, and would store every page empty.
                Ok(r) if matches!(r.status(), StatusCode::NOT_FOUND | StatusCode::GONE) => return Ok(None),
                Ok(r) => warn!(%url, status = %r.status(), attempt, "retrying"),
                Err(e) => warn!(%url, error = %e, attempt, "retrying"),
            }
        }
        bail!("{url}: gave up after retries")
    }
}

/// The map page's list: the crags kept as places of the index, and each entry left out with why.
pub struct Index {
    pub places: Vec<Place>,
    pub left_out: Vec<Value>,
}

/// Every crag of the map page's list, as a place of the index. An entry without a name, a place or a page is
/// left out, and so is one within 20 m of an earlier one: the list holds a few crags twice.
pub fn parse_index(html: &str) -> Result<Index> {
    const LIST: &str = "window.CA_SITES=";
    let at = html.find(LIST).context("no crag list on ClimbingAway's map page")? + LIST.len();
    let sites = Vec::<Value>::deserialize(&mut serde_json::Deserializer::from_str(&html[at..]))?;
    let mut index = Index { places: vec![], left_out: vec![] };
    for v in &sites {
        let why = match parse_site(v) {
            Err(why) => why.to_string(),
            Ok(p) => {
                if let Some(kept) = index.places.iter().find(|k| metres(k, &p) < 20.0) {
                    format!("same spot as {}", kept.name)
                } else {
                    index.places.push(p);
                    continue;
                }
            }
        };
        index.left_out.push(json!({ "id": v.get("id"), "name": v.get("name"), "why": why }));
    }
    Ok(index)
}

/// Metres between two places a few kilometres apart at most.
fn metres(a: &Place, b: &Place) -> f64 {
    111_195.0 * ((a.lon - b.lon) * a.lat.to_radians().cos()).hypot(a.lat - b.lat)
}

fn parse_site(v: &Value) -> Result<Place, &'static str> {
    let num = |k: &str| match v.get(k)? {
        Value::String(s) => s.trim().parse::<f64>().ok(),
        n => n.as_f64(),
    };
    let (Some(lon), Some(lat)) = (num("longitude"), num("latitude")) else { return Err("no place") };
    if !(-180.0..=180.0).contains(&lon) || !(-90.0..=90.0).contains(&lat) || (lon == 0.0 && lat == 0.0) {
        return Err("no place");
    }
    // The slug becomes a page the sync asks for: nothing but a path segment.
    let slug = v.get("seo_slug").and_then(Value::as_str).unwrap_or_default();
    if slug.is_empty() || !slug.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Err("no page");
    }
    let name = v.get("name").and_then(Value::as_str).unwrap_or_default().trim().to_string();
    if name.is_empty() {
        return Err("no name");
    }
    Ok(Place {
        source: SOURCE,
        id: v.get("id").and_then(Value::as_i64).ok_or("no id")?,
        kind: "climbing_outdoor".into(),
        names: vec![name.clone()],
        name,
        elevation: None,
        lon,
        lat,
        areas: v.get("country_name").and_then(Value::as_str).map(str::to_string).into_iter().collect(),
        rank: 0,
        url: format!("{SITE}/site/{slug}"),
        warden: None,
        stay: None,
    })
}

/// A fact of a crag's page, as its chips write it: `<small>Cotations</small><strong>4a#7b</strong>`.
fn fact<'a>(html: &'a str, label: &str) -> Option<&'a str> {
    after(html, &format!("<small>{label}</small><strong>"))
}

/// The text that follows `tag`, up to the next tag.
fn after<'a>(html: &'a str, tag: &str) -> Option<&'a str> {
    let from = html.find(tag)? + tag.len();
    let value = html[from..].split('<').next()?.trim();
    (!value.is_empty()).then_some(value)
}

fn between<'a>(s: &'a str, open: &str, close: &str) -> Option<&'a str> {
    let from = s.find(open)? + open.len();
    Some(&s[from..from + s[from..].find(close)?])
}

/// A section of the page, by its id.
fn section<'a>(html: &'a str, id: &str) -> Option<&'a str> {
    between(html, &format!("id=\"{id}\""), "</section>")
}

/// ClimbingAway's words for rocks and styles of climbing, and Camptocamp's.
const ROCKS: [(&str, &str); 15] = [
    ("calcaire", "calcaire"),
    ("granite", "granit"),
    ("granit", "granit"),
    ("grès", "gres"),
    ("gneiss", "gneiss"),
    ("schiste", "schiste"),
    ("basalte", "basalte"),
    ("conglomérat", "conglomerat"),
    ("poudingue", "pouding"),
    ("quartzite", "quartzite"),
    ("rhyolite", "rhyolite"),
    ("craie", "craie"),
    ("molasse", "mollasse_calcaire"),
    ("trachyte", "trachyte"),
    ("migmatite", "migmatite"),
];
const STYLES: [(&str, &str); 4] =
    [("couenne", "single"), ("grande voie", "multi"), ("bloc", "bloc"), ("psychobloc", "psicobloc")];
const FACES: [&str; 8] = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

/// A chip's list ("Couenne-Grande voie-"), in Camptocamp's words where it has them, else as written. A word's
/// detail in brackets goes: "Calcaire (dolomie)" is limestone, as a filter asks for it.
fn words(value: Option<&str>, known: &[(&str, &str)]) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for w in value.unwrap_or_default().split('-').map(str::trim).filter(|w| !w.is_empty()) {
        let w = w.split(" (").next().unwrap_or(w).to_lowercase();
        let w = known.iter().find(|(theirs, _)| *theirs == w).map_or(w, |(_, ours)| (*ours).to_string());
        if !out.contains(&w) {
            out.push(w);
        }
    }
    out
}

/// "S-E-N-", "SO-", "Toutes-".
fn faces(value: Option<&str>) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for w in value.unwrap_or_default().split('-').map(str::trim) {
        if w.eq_ignore_ascii_case("toutes") {
            return FACES.map(str::to_string).to_vec();
        }
        let w = w.to_uppercase().replace('O', "W");
        if FACES.contains(&w.as_str()) && !out.contains(&w) {
            out.push(w);
        }
    }
    out
}

/// The walk in minutes: "entre 10 et 30", "5".
fn approach(value: Option<&str>) -> Option<[i32; 2]> {
    let n: Vec<i32> = value?.split(|c: char| !c.is_ascii_digit()).filter_map(|d| d.parse().ok()).collect();
    Some([*n.first()?, *n.last()?])
}

fn on_earth(lon: f64, lat: f64) -> bool {
    (-180.0..=180.0).contains(&lon) && (-90.0..=90.0).contains(&lat) && (lon != 0.0 || lat != 0.0)
}

/// "Parking : 45.0968, 5.6454" (latitude first).
fn parking(html: &str) -> Option<[f64; 2]> {
    let (lat, lon) = after(html, "<p class=\"site-coords\">Parking : ")?.split_once(',')?;
    let (lat, lon): (f64, f64) = (lat.trim().parse().ok()?, lon.trim().parse().ok()?);
    on_earth(lon, lat).then_some([lon, lat])
}

/// The path from the car the page's map draws: `const approach=[[lat,lon],…]`.
fn path(html: &str) -> Option<Value> {
    const LIST: &str = "const approach=";
    let at = html.find(LIST)? + LIST.len();
    let points = Vec::<[f64; 2]>::deserialize(&mut serde_json::Deserializer::from_str(&html[at..])).ok()?;
    let line: Vec<Point> =
        points.iter().map(|&[lat, lon]| (lon, lat)).filter(|&(lon, lat)| on_earth(lon, lat)).collect();
    if line.len() < 2 {
        return None;
    }
    geo::lonlat_line_to_geojson(&[line], geo::DETAIL_M).map(|(g, _)| g)
}

/// The topo books the page names, each linked to its page on ClimbingAway, or to the website it is.
fn topos(html: &str) -> Vec<Topo> {
    let Some(list) = section(html, "topos") else { return vec![] };
    list.split("<a href=\"/?p=topo&amp;id=")
        .skip(1)
        .filter_map(|a| {
            let id: u32 = a.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok()?;
            let title = unescape(between(a, "<strong>", "</strong>")?.trim());
            let by = between(a, "<small>", "</small>").map(|b| unescape(b.trim())).filter(|b| !b.is_empty());
            let url = website(&title).unwrap_or_else(|| format!("{SITE}/?p=topo&id={id}"));
            (!title.is_empty()).then_some(Topo { title, by, url })
        })
        .collect()
}

/// The address a "topo book" is, when it is a website ("www.cubaclimbing.com").
fn website(title: &str) -> Option<String> {
    let web = title.starts_with("http://") || title.starts_with("https://");
    let ok = (web || title.starts_with("www."))
        && title.contains('.')
        && title.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._~/%?=&#:+".contains(&b));
    ok.then(|| if web { title.to_string() } else { format!("https://{title}") })
}

/// A fact as the page says it; "NC" (not known) says nothing.
fn said(value: Option<&str>) -> Option<String> {
    value.filter(|v| *v != "NC").map(unescape)
}

fn photos(html: &str) -> Option<i32> {
    between(section(html, "photos")?, "<span class=\"count\">", "</span>")?.parse().ok().filter(|&n| n > 0)
}

/// What a crag's page says of it: the count and grades of its routes (grades off Camptocamp's scale are left
/// out), its altitude, faces, rock and style, the walk from the car, the topo books it names and how many photos
/// it shows. Its description and climbers' reports are their authors' own words, and stay there.
pub fn parse_page(html: &str) -> Crag {
    let grades = fact(html, "Cotations").and_then(|g| g.split_once('#'));
    let rock = |g: &str| store::ROCK.contains(&g).then(|| g.to_string());
    Crag {
        routes: fact(html, "Voies").and_then(|n| n.parse().ok()).filter(|&n| n > 0),
        grade_min: grades.and_then(|(lo, _)| rock(lo)),
        grade_max: grades.and_then(|(_, hi)| rock(hi)),
        grade_median: None,
        elevation: fact(html, "Altitude").and_then(|a| a.parse().ok()).filter(|&a| a > 0),
        facts: Facts {
            faces: faces(fact(html, "Orientation")),
            rock: words(fact(html, "Rocher"), &ROCKS),
            styles: words(fact(html, "Escalade"), &STYLES),
            approach: approach(fact(html, "Approche")),
            walk: said(after(html, "<span>Profil de marche</span><strong>")),
            base: said(after(html, "<span>Pied des voies</span><strong>")),
            parking: parking(html),
            path: path(html),
            topos: topos(html),
            photos: photos(html),
            ..Facts::default()
        },
    }
}

/// The crag list once a week, each paired with the Camptocamp crag it is, if any; then, for `budget`, the pages
/// of crags never read or read over a month ago.
pub async fn sync(pool: &PgPool, budget: Duration) -> Result<usize> {
    let started = Instant::now();
    let mut c = Client::new()?;
    if !store::ran_within(pool, INDEX, 7).await? {
        let html =
            c.page(&format!("{SITE}/?p=map&lang=fr")).await?.context("ClimbingAway's map page is gone")?;
        let Index { places, left_out } = parse_index(&html)?;
        if places.is_empty() {
            bail!("ClimbingAway's map page lists no crag");
        }
        for p in &places {
            store::upsert_place(pool, p).await?;
        }
        let ids: Vec<i64> = places.iter().map(|p| p.id).collect();
        let gone = store::drop_places_but(pool, SOURCE, &ids).await?;
        store::match_crags(pool, SOURCE).await?;
        info!(kept = places.len(), left_out = left_out.len(), gone, "climbingaway crags");
        let index = json!({ "listed": places.len() + left_out.len(), "left_out": left_out });
        store::set_state(pool, INDEX, &index.to_string()).await?;
    }
    let mut read = 0;
    while started.elapsed() < budget {
        let batch = store::crags_to_read(pool, SOURCE).await?;
        if batch.is_empty() {
            break;
        }
        for (id, url) in batch {
            if started.elapsed() >= budget {
                break;
            }
            // A page gone is stored empty: it is asked again in a month. The site down stops the run.
            let crag = c.page(&url).await?.map(|html| parse_page(&html)).unwrap_or_default();
            store::set_crag(pool, SOURCE, id, &crag).await?;
            read += 1;
        }
    }
    Ok(read)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAP: &str = r#"<script>window.CA_SITES=[{"id":1,"name":"Viñales","latitude":"22.6260395","longitude":"-83.7166142","seo_slug":"vinales","country_name":"Cuba","climbing_type":"Grande voie-Couenne-","route_count":200,"photo_url":"/photosite/22/optimized/0022k.jpg"},{"id":2,"name":"Nowhere","latitude":"0","longitude":"0","seo_slug":"nowhere","country_name":"France","climbing_type":"","route_count":0,"photo_url":""},{"id":3,"name":"Bad","latitude":"45.1","longitude":"5.6","seo_slug":"../admin","country_name":"France","climbing_type":"","route_count":0,"photo_url":""},{"id":4,"name":"Viñales bis","latitude":"22.6261","longitude":"-83.7166","seo_slug":"vinales-bis","country_name":"Cuba","climbing_type":"","route_count":0,"photo_url":""},{"id":5,"name":"","latitude":"45","longitude":"4","seo_slug":"site-5","country_name":"","climbing_type":"","route_count":0,"photo_url":""}];
const groups=[];</script>"#;

    #[test]
    fn the_map_page_lists_each_crag_with_its_page() {
        let places = parse_index(MAP).unwrap().places;
        assert_eq!(places.len(), 1);
        let p = &places[0];
        assert_eq!(
            (p.source, p.id, p.kind.as_str(), p.name.as_str()),
            (SOURCE, 1, "climbing_outdoor", "Viñales")
        );
        assert_eq!((p.lon, p.lat), (-83.716_614_2, 22.626_039_5));
        assert_eq!(p.areas, ["Cuba"]);
        assert_eq!(p.url, "https://climbingaway.fr/site/vinales");
    }

    #[test]
    fn entries_without_a_place_page_or_name_and_second_ones_on_the_same_spot_are_left_out_with_why() {
        let whys: Vec<(i64, String)> = parse_index(MAP)
            .unwrap()
            .left_out
            .iter()
            .map(|v| (v["id"].as_i64().unwrap(), v["why"].as_str().unwrap().to_string()))
            .collect();
        let whys: Vec<(i64, &str)> = whys.iter().map(|(id, why)| (*id, why.as_str())).collect();
        assert_eq!(whys, [(2, "no place"), (3, "no page"), (4, "same spot as Viñales"), (5, "no name")]);
    }

    #[test]
    fn a_map_page_without_its_list_is_an_error() {
        assert!(parse_index("<html></html>").is_err());
    }

    #[test]
    fn a_crag_page_gives_its_route_count_and_grade_span() {
        let html = r#"<div class="ca-fact-chip"><span><small>Voies</small><strong>200</strong></span></div><div class="ca-fact-chip"><span><small>Cotations</small><strong>5a#8a</strong></span></div>"#;
        let crag = parse_page(html);
        assert_eq!(
            crag,
            Crag {
                routes: Some(200),
                grade_min: Some("5a".into()),
                grade_max: Some("8a".into()),
                ..Crag::default()
            }
        );
    }

    #[test]
    fn a_page_without_a_count_or_with_grades_off_the_scale_keeps_only_what_it_can() {
        let html = "<small>Cotations</small><strong>3c#V5</strong>";
        assert_eq!(parse_page(html), Crag { grade_min: Some("3c".into()), ..Crag::default() });
    }

    // The parts of a crag's page the sync reads, as ClimbingAway writes them.
    const PAGE: &str = r#"<small>Escalade</small><strong>Grande voie-Couenne-Bloc-</strong></span></div>
<small>Rocher</small><strong>Calcaire (dolomie)-Grès-Ophiolite-</strong></span></div>
<small>Orientation</small><strong>SO-S-E-</strong></span></div>
<small>Approche</small><strong>entre 10 et 30</strong></span></div>
<small>Altitude</small><strong>150</strong></span></div>
<section class="white-panel" id="photos"><h2>Photos du site <span class="count">12</span></h2><a href="/photosite/22/big/0022k.jpg"></a></section>
<p class="site-coords">Site : 22.6260395, -83.7166142</p>
<p class="site-coords">Parking : 22.616347034208, -83.714675009251</p>
<div><span>Profil de marche</span><strong>sur du plat</strong></div><div><span>Pied des voies</span><strong>accidenté</strong></div>
<section class="white-panel" id="topos"><h2>Topoguides associés <span class="count">2</span></h2>
<a href="/?p=topo&amp;id=412&amp;lang=fr"><span><strong>Cuba Climbing</strong><small>A.Fernandez, A.Menocaled</small></span></a><a href="/?p=topo&amp;id=660&amp;lang=fr"><span><strong>www.cubaclimbing.com</strong><small></small></span></a></section>
<script>const approach=[[22.6163,-83.7146],[22.6194,-83.7166],[22.6260,-83.7163]];const trail=L.polyline(approach)</script>"#;

    #[test]
    fn a_crag_page_says_its_style_rock_faces_walk_and_altitude_in_camptocamps_words() {
        let c = parse_page(PAGE);
        assert_eq!(c.elevation, Some(150));
        let f = c.facts;
        assert_eq!(f.styles, ["multi", "single", "bloc"]);
        assert_eq!(f.rock, ["calcaire", "gres", "ophiolite"]);
        assert_eq!(f.faces, ["SW", "S", "E"]);
        assert_eq!(f.approach, Some([10, 30]));
        assert_eq!((f.walk.as_deref(), f.base.as_deref()), (Some("sur du plat"), Some("accidenté")));
        assert_eq!(faces(Some("Toutes-")).len(), 8);
        assert_eq!(approach(Some("5")), Some([5, 5]));
    }

    #[test]
    fn a_crag_page_gives_its_parking_the_path_from_it_its_topo_books_and_photo_count() {
        let f = parse_page(PAGE).facts;
        assert_eq!(f.parking, Some([-83.714_675_009_251, 22.616_347_034_208]));
        let path = f.path.unwrap();
        assert_eq!(path["type"], "LineString");
        assert_eq!(path["coordinates"][0], serde_json::json!([-83.7146, 22.6163]));
        assert_eq!(
            f.topos,
            [
                Topo {
                    title: "Cuba Climbing".into(),
                    by: Some("A.Fernandez, A.Menocaled".into()),
                    url: "https://climbingaway.fr/?p=topo&id=412".into()
                },
                Topo {
                    title: "www.cubaclimbing.com".into(),
                    by: None,
                    url: "https://www.cubaclimbing.com".into()
                },
            ]
        );
        assert_eq!(f.photos, Some(12));
    }

    #[test]
    fn a_page_with_none_of_it_says_nothing() {
        assert_eq!(parse_page("<html></html>").facts, Facts::default());
        assert_eq!(parse_page("<div><span>Pied des voies</span><strong>NC</strong></div>").facts.base, None);
        assert_eq!(website("Escalade en Maurienne"), None);
    }
}
