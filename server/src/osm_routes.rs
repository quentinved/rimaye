//! Signed routes drawn in OpenStreetMap: via ferrata, long and regional walks, mountain-bike routes, marked ski
//! tours and snowshoe trails, asked of an Overpass server one tile of a degree at a time (no key). `osm.rs`
//! reads its webcams.
//! © OpenStreetMap contributors, ODbL 1.0. The credit links to openstreetmap.org/copyright and each route to
//! its relation or way. They stay a source of their own, never joined to another source's line, so share-alike
//! stops at them; how they are made from OpenStreetMap is this file.
//! Which server: overpass-api.de is kept for the OSM community and discourages apps, so it is not asked.
//! dresel.systems (it asks for a User-Agent that says who calls, and four requests at once at most), VK Maps
//! and Private.coffee offer theirs to any project. They are shared and often busy: one request at a time, a
//! pause between two, a few minutes an hour, each tile once a week. Servers that do not answer are left alone
//! until the next hour.
use crate::geo::{self, Point};
use crate::opendata;
use crate::store::{self, Doc};
use anyhow::{Context, Result, bail};
use serde::Deserialize;
use serde_json::json;
use sqlx::PgPool;
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};
use tracing::{info, warn};

/// When a run last found every tile read within the week.
pub const DONE: &str = "osm.done";
/// A route made of ways that share a name is numbered after its first way, this far above the relations.
const WAYS: i64 = 100_000_000_000;
const SERVERS: [&str; 3] = [
    "https://ovp.dresel.systems/api/interpreter",
    "https://maps.vk.com/osm/tools/overpass/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
];
/// [south, west, north, east] in whole degrees: the Alps to Vienna with the Jura and the Vosges, the Pyrenees,
/// Corsica, the Massif central.
const AREAS: [[i32; 4]; 4] = [[43, 5, 49, 17], [42, -2, 44, 4], [41, 8, 43, 10], [44, 2, 47, 5]];
/// A member a relation signs as a way in, a way out or a variant is not the route.
const ASIDE: [&str; 8] =
    ["alternative", "alternate", "excursion", "approach", "connection", "detour", "variant", "link"];
/// Ways of the same name further apart than this are two routes.
const APART_KM: f64 = 3.0;

struct Family {
    /// Its name in `versant sync osm --only` and in its tiles' state.
    slug: &'static str,
    /// The Overpass statements whose result is the family, inside the tile.
    select: &'static str,
    activity: &'static str,
    /// The lengths kept, in kilometres: under, a fragment or a bike-park run; over, a trek of weeks.
    km: (f64, f64),
}

/// The quick ones first: a first run fills the map with via ferrata before the walks.
const FAMILIES: [Family; 6] = [
    Family {
        slug: "via-ferrata",
        select: "relation[type=route][route=via_ferrata]",
        activity: "via_ferrata",
        km: (0.05, 20.0),
    },
    // Most via ferrata are drawn as ways alone: those no relation holds, by name.
    Family {
        slug: "via-ferrata-ways",
        select: "relation[type=route][route=via_ferrata]->.r;way(r.r)->.m;(way[highway=via_ferrata][name]; - .m;)",
        activity: "via_ferrata",
        km: (0.05, 20.0),
    },
    Family {
        slug: "ski",
        select: r#"relation[type=route]["piste:type"=skitour]"#,
        activity: "skitouring",
        km: (0.5, 80.0),
    },
    // Marked for the winter on foot: snowshoe trails, and the paths groomed for walkers.
    Family {
        slug: "snowshoe",
        select: r#"relation[type=route]["piste:type"~"^(hike|snowshoe)$"]"#,
        activity: "snowshoeing",
        km: (1.0, 40.0),
    },
    Family {
        slug: "mtb",
        select: "relation[type=route][route=mtb](if:length()<150000)",
        activity: "mountain_biking",
        km: (5.0, 150.0),
    },
    Family {
        slug: "hike",
        select: r#"relation[type=route][route~"^(hiking|foot)$"][network~"^(iwn|nwn|rwn)$"](if:length()<150000)"#,
        activity: "hiking",
        km: (3.0, 150.0),
    },
];

#[derive(Deserialize)]
struct Answer {
    #[serde(default)]
    elements: Vec<Element>,
    /// Set when the server gave up part-way: what it sent is cut short.
    remark: Option<String>,
}

#[derive(Deserialize)]
struct Element {
    #[serde(rename = "type")]
    kind: String,
    id: i64,
    #[serde(default)]
    tags: HashMap<String, String>,
    #[serde(default)]
    members: Vec<Member>,
    #[serde(default)]
    geometry: Vec<Option<At>>,
}

#[derive(Deserialize)]
struct Member {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    role: String,
    #[serde(default)]
    geometry: Vec<Option<At>>,
}

#[derive(Deserialize, Clone, Copy)]
struct At {
    lat: f64,
    lon: f64,
}

fn line(geometry: &[Option<At>]) -> Vec<Point> {
    geometry.iter().flatten().map(|p| (p.lon, p.lat)).collect()
}

/// Ways joined end to end where they touch, a way turned round when it runs the other way. Mappers list a
/// route's ways in order most of the time; parts left apart are joined when their ends meet, whichever end.
fn chain(ways: Vec<Vec<Point>>) -> Vec<Vec<Point>> {
    let mut parts: Vec<Vec<Point>> = Vec::new();
    for mut way in ways.into_iter().filter(|w| w.len() > 1) {
        let (start, end) = (way[0], way[way.len() - 1]);
        let Some(last) = parts.last_mut() else {
            parts.push(way);
            continue;
        };
        // The part so far may itself run backwards: its first way gave no clue.
        if last[last.len() - 1] != start
            && last[last.len() - 1] != end
            && (last[0] == start || last[0] == end)
        {
            last.reverse();
        }
        let tail = last[last.len() - 1];
        if tail == end {
            way.reverse();
        }
        if tail == start || tail == end {
            last.extend(way.drain(1..));
        } else {
            parts.push(way);
        }
    }
    let mut i = 0;
    while i < parts.len() {
        let (head, tail) = (parts[i][0], parts[i][parts[i].len() - 1]);
        let touches = |end: Point| {
            (i + 1..parts.len()).find(|&j| parts[j][0] == end || parts[j][parts[j].len() - 1] == end)
        };
        if let Some(j) = touches(tail) {
            let mut part = parts.remove(j);
            if part[0] != tail {
                part.reverse();
            }
            parts[i].extend(part.drain(1..));
        } else if let Some(j) = touches(head) {
            // It comes before: the part goes on after it.
            let mut part = parts.remove(j);
            if part[part.len() - 1] != head {
                part.reverse();
            }
            part.extend(parts[i].drain(1..));
            parts[i] = part;
        } else {
            i += 1;
        }
    }
    parts
}

fn km_between(a: Point, b: Point) -> f64 {
    ((b.0 - a.0) * 111.32 * a.1.to_radians().cos()).hypot((b.1 - a.1) * 110.574)
}

fn km(parts: &[Vec<Point>]) -> f64 {
    parts.iter().flat_map(|p| p.windows(2)).map(|w| km_between(w[0], w[1])).sum()
}

fn named(tags: &HashMap<String, String>) -> Option<&str> {
    let name = tags.get("name:fr").or_else(|| tags.get("name"))?.trim();
    (!name.is_empty()).then_some(name)
}

/// A name without the kind of route mappers put before it ("skitour: La Fava", "Snowshoes: Le Molard").
fn bare(name: &str) -> &str {
    const KINDS: [&str; 5] = ["skitour", "randonnée à ski", "snowshoes", "snowshoe", "raquettes"];
    match name.split_once(':') {
        Some((kind, rest)) if KINDS.contains(&kind.trim().to_lowercase().as_str()) => rest.trim(),
        _ => name,
    }
}

/// A route's title: its name, and where it runs from and to when the name says neither, as a trek's stages
/// all carry the trek's name ("SICAI Ciclo : Bardineto – Colle di Melogno"). For a stage nobody named, its
/// ends after the trek's sign ("TMB : Les Contamines – Col du Bonhomme"). None for a name that is only a
/// number or a code ("1", "F30").
fn title(tags: &HashMap<String, String>) -> Option<String> {
    let end = |key: &str| tags.get(key).map(|v| v.trim()).filter(|v| !v.is_empty());
    let ends = end("from").zip(end("to")).filter(|(from, to)| from != to);
    if let Some(name) = named(tags).map(bare) {
        if name.chars().filter(|c| c.is_alphabetic()).count() < 3 {
            return None;
        }
        let low = name.to_lowercase();
        return Some(match ends {
            Some((from, to)) if !low.contains(&from.to_lowercase()) && !low.contains(&to.to_lowercase()) => {
                format!("{name} : {from} – {to}")
            }
            _ => name.to_string(),
        });
    }
    let (from, to) = ends?;
    // `osmc:symbol` is "way colour:background:foreground:text:text colour". A `ref` is free text: only a
    // short code is a sign.
    let sign =
        [tags.get("ref").map(String::as_str), tags.get("osmc:symbol").and_then(|s| s.split(':').nth(3))]
            .into_iter()
            .flatten()
            .map(str::trim)
            .find(|r| {
                (1..=12).contains(&r.len()) && r.chars().all(|c| c.is_alphanumeric() || c == ' ' || c == '-')
            });
    Some(sign.map_or_else(|| format!("{from} – {to}"), |s| format!("{s} : {from} – {to}")))
}

/// The climb a route's `ascent` tag gives, in metres ("850", "850 m").
fn ascent(tags: &HashMap<String, String>) -> Option<i32> {
    let m: f64 = tags.get("ascent")?.trim().trim_end_matches('m').trim().parse().ok()?;
    #[expect(clippy::cast_possible_truncation, reason = "a climb in metres, checked just before")]
    (1.0..20_000.0).contains(&m).then(|| m.round() as i32)
}

/// `via_ferrata_scale` 1 to 6 is Hüsler's K1 to K6, with a + or a - that is dropped; 0 is under the scale.
fn ferrata_level(tags: &HashMap<String, String>) -> Option<u32> {
    tags.get("via_ferrata_scale")?.chars().next()?.to_digit(10).filter(|n| (1..=6).contains(n))
}

/// The grade a route's own tags give, under the name Camptocamp's ratings have: `sac_scale` spells T1 to T6.
fn grade(activity: &str, tags: &HashMap<String, String>) -> Option<(&'static str, String)> {
    match activity {
        "via_ferrata" => Some(("via_ferrata_rating", format!("K{}", ferrata_level(tags)?))),
        "hiking" => {
            let t = match tags.get("sac_scale")?.as_str() {
                "hiking" => 1,
                "mountain_hiking" => 2,
                "demanding_mountain_hiking" => 3,
                "alpine_hiking" => 4,
                "demanding_alpine_hiking" => 5,
                "difficult_alpine_hiking" => 6,
                _ => return None,
            };
            Some(("hiking_rating", format!("T{t}")))
        }
        _ => None,
    }
}

/// A route of a family at its start: its title, its line, its length, the grade and the climb its tags give.
/// None for a route with no title, one only proposed, or one outside the lengths the family keeps.
fn doc(
    f: &Family,
    id: i64,
    page: String,
    tags: &HashMap<String, String>,
    ways: Vec<Vec<Point>>,
) -> Option<Doc> {
    if tags.get("state").is_some_and(|s| s == "proposed") {
        return None;
    }
    let title = title(tags)?;
    let parts = chain(ways);
    let length = km(&parts);
    if length < f.km.0 || length >= f.km.1 {
        return None;
    }
    let start = *parts.first()?.first()?;
    let mut d = opendata::route("osm", id, title, start, &parts, geo::DETAIL_M)?;
    let grade = grade(f.activity, tags);
    let mut ratings = json!({ "route_length": (length * 1000.0).round() });
    if let Some((scale, g)) = &grade {
        ratings[*scale] = json!(g);
    }
    d.lang = None;
    d.activities = vec![f.activity.into()];
    // A mapper's own words about the route; one that holds an address is left out.
    d.summary = tags
        .get("description:fr")
        .or_else(|| tags.get("description"))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && !s.contains('@'));
    d.height_diff_up = ascent(tags);
    d.ratings = ratings;
    d.grade = grade.map(|(_, g)| g);
    // Under the routes people wrote up: a line and a name, no account of the day.
    d.quality = Some("medium".into());
    d.license = "ODbL-1.0".into();
    d.url = page;
    Some(d)
}

/// The routes of an answer. A relation is its ways in order. Ways outside any relation make one route for each
/// name, graded as its hardest stretch, when they lie near each other. A trek's stage is often drawn twice:
/// the same title from the same place is one route, the older drawing.
fn docs(f: &Family, answer: Answer) -> Vec<Doc> {
    let mut out = Vec::new();
    let mut loose: Vec<Element> = Vec::new();
    for e in answer.elements {
        match e.kind.as_str() {
            "relation" => {
                let ways = e
                    .members
                    .iter()
                    .filter(|m| m.kind == "way" && !ASIDE.contains(&m.role.as_str()))
                    .map(|m| line(&m.geometry))
                    .collect();
                let page = format!("https://www.openstreetmap.org/relation/{}", e.id);
                out.extend(doc(f, e.id, page, &e.tags, ways));
            }
            "way" => loose.push(e),
            _ => {}
        }
    }
    // By id, so a route keeps the number of its first way from one read to the next.
    loose.sort_by_key(|e| e.id);
    let mut routes: Vec<(Element, Point, Vec<Vec<Point>>)> = Vec::new();
    for e in loose {
        let way = line(&e.geometry);
        let (Some(&at), Some(name)) = (way.first(), named(&e.tags)) else { continue };
        let same = routes.iter_mut().find(|(first, start, _)| {
            named(&first.tags).is_some_and(|n| n.eq_ignore_ascii_case(name))
                && km_between(*start, at) < APART_KM
        });
        match same {
            Some((first, _, ways)) => {
                if ferrata_level(&e.tags) > ferrata_level(&first.tags)
                    && let Some(scale) = e.tags.get("via_ferrata_scale")
                {
                    first.tags.insert("via_ferrata_scale".into(), scale.clone());
                }
                ways.push(way);
            }
            None => routes.push((e, at, vec![way])),
        }
    }
    for (first, _, ways) in routes {
        let page = format!("https://www.openstreetmap.org/way/{}", first.id);
        out.extend(doc(f, WAYS + first.id, page, &first.tags, ways));
    }
    out.sort_by_key(|d| d.id);
    let mut seen = HashSet::new();
    out.retain(|d| seen.insert((d.title.clone(), d.lon.to_bits(), d.lat.to_bits())));
    out
}

/// The south-west corners of the tiles, each a degree wide.
fn tiles() -> Vec<[i32; 2]> {
    AREAS
        .iter()
        .flat_map(|&[s, w, n, e]| (s..n).flat_map(move |lat| (w..e).map(move |lon| [lat, lon])))
        .collect()
}

fn query(f: &Family, [lat, lon]: [i32; 2]) -> String {
    format!("[out:json][timeout:170][bbox:{lat},{lon},{},{}];{};out geom;", lat + 1, lon + 1, f.select)
}

fn read(body: &[u8]) -> Result<Answer> {
    let answer: Answer = serde_json::from_slice(body).context("not an Overpass answer")?;
    if let Some(remark) = &answer.remark {
        bail!("the answer is cut short: {remark}");
    }
    Ok(answer)
}

/// The first server's answer that is whole. A query gives up after 170 seconds: a server silent for longer
/// is not waited for.
async fn ask(http: &reqwest::Client, query: &str) -> Result<Answer> {
    let mut failed = None;
    for server in SERVERS {
        let sent = http.post(server).body(query.to_string()).timeout(Duration::from_secs(200)).send().await;
        let answer = match sent.and_then(reqwest::Response::error_for_status) {
            Ok(r) => r.bytes().await.map_err(anyhow::Error::from).and_then(|b| read(&b)),
            Err(e) => Err(e.into()),
        };
        match answer {
            Ok(a) => return Ok(a),
            Err(e) => failed = Some(e.context(format!("asking {server}"))),
        }
    }
    Err(failed.unwrap_or_else(|| anyhow::anyhow!("no Overpass server to ask")))
}

/// OpenStreetMap's signed routes: the tiles not read in the last 7 days (`always`: every tile), of one family
/// with `only`, for `minutes` at most. Three tiles in a row without an answer end the run: the servers are
/// busy or down, and the next hour goes on from there. Once a run finds every tile read, the routes no read
/// has confirmed for 30 days are taken off. Returns how many routes were read, None when no tile was due.
pub async fn sync(
    pool: &PgPool,
    always: bool,
    only: Option<&str>,
    minutes: Option<u64>,
) -> Result<Option<usize>> {
    if let Some(slug) = only
        && !FAMILIES.iter().any(|f| f.slug == slug)
    {
        bail!("no family is named {slug}: {}", FAMILIES.map(|f| f.slug).join(", "));
    }
    let http = opendata::client()?;
    let started = Instant::now();
    let (mut kept, mut unread, mut silent) = (None, 0, 0);
    'run: for f in FAMILIES.iter().filter(|f| only.is_none_or(|slug| slug == f.slug)) {
        for tile in tiles() {
            let key = format!("osm.{}.{}.{}", f.slug, tile[0], tile[1]);
            if !always && store::ran_within(pool, &key, 7).await? {
                continue;
            }
            if silent == 3 || minutes.is_some_and(|m| started.elapsed() > Duration::from_secs(m * 60)) {
                unread += 1;
                break 'run;
            }
            match ask(&http, &query(f, tile)).await {
                Ok(answer) => {
                    let docs = docs(f, answer);
                    for d in &docs {
                        store::upsert(pool, d).await?;
                    }
                    store::set_state(pool, &key, &chrono::Utc::now().to_rfc3339()).await?;
                    kept = Some(kept.unwrap_or(0) + docs.len());
                    silent = 0;
                }
                Err(e) => {
                    warn!(tile = key, error = format!("{e:#}"), "OpenStreetMap routes not read");
                    unread += 1;
                    silent += 1;
                }
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    }
    if unread == 0 && only.is_none() {
        let gone = store::drop_stale(pool, "osm", 30).await?;
        store::set_state(pool, DONE, &chrono::Utc::now().to_rfc3339()).await?;
        info!(gone, "OpenStreetMap routes: every tile read within the week");
    }
    info!(read = kept, unread, "OpenStreetMap routes");
    Ok(kept)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Line;
    use rstest::rstest;
    use serde_json::Value;

    const VIA_FERRATA: &Family = &FAMILIES[0];
    const LOOSE: &Family = &FAMILIES[1];
    const SKI: &Family = &FAMILIES[2];
    const MTB: &Family = &FAMILIES[4];
    const HIKE: &Family = &FAMILIES[5];

    /// Real answers, read 2026-12-18: two via ferrata near Chamonix and Saint-Gervais, a stage of the Tour du
    /// Mont Blanc, a ski tour to the Diablerets, a bike loop in the Tarentaise, three via ferrata drawn as ways.
    fn answer() -> Answer {
        read(include_bytes!("../fixtures/osm/routes.json")).unwrap()
    }

    fn only(f: &Family, id: i64) -> Doc {
        docs(f, answer()).into_iter().find(|d| d.id == id).unwrap()
    }

    fn geometry(way: &[Point]) -> Vec<Value> {
        way.iter().map(|&(lon, lat)| json!({ "lat": lat, "lon": lon })).collect()
    }

    fn way(id: i64, tags: &Value, points: &[Point]) -> Value {
        json!({ "type": "way", "id": id, "tags": tags, "geometry": geometry(points) })
    }

    fn relation(id: i64, tags: &Value, members: &[(&str, Vec<Point>)]) -> Value {
        let members: Vec<Value> = members
            .iter()
            .map(|(role, points)| json!({ "type": "way", "ref": 1, "role": role, "geometry": geometry(points) }))
            .collect();
        json!({ "type": "relation", "id": id, "tags": tags, "members": members })
    }

    fn read_all(f: &Family, elements: &[Value]) -> Vec<Doc> {
        docs(f, serde_json::from_value(json!({ "elements": elements })).unwrap())
    }

    /// A way going north, 1.1 km a step.
    fn north(from: i32, to: i32) -> Vec<Point> {
        (from..=to).map(|i| (6.5, 45.0 + f64::from(i) * 0.01)).collect()
    }

    fn back(mut way: Vec<Point>) -> Vec<Point> {
        way.reverse();
        way
    }

    fn metres(d: &Doc) -> f64 {
        d.ratings["route_length"].as_f64().unwrap()
    }

    fn shape(d: &Doc) -> &str {
        let Line::Fetched(Some(line)) = &d.line else { panic!("no line") };
        line["type"].as_str().unwrap()
    }

    #[test]
    fn a_via_ferrata_is_one_line_with_its_grade_and_the_way_back_to_openstreetmap() {
        let d = only(VIA_FERRATA, 9_979_547);
        assert_eq!((d.source, d.title.as_str()), ("osm", "Via Ferrata des Evettes"));
        assert_eq!(d.activities, ["via_ferrata"]);
        assert_eq!((d.lon, d.lat), (6.877_817, 45.959_954_5));
        assert_eq!(d.grade.as_deref(), Some("K3"));
        assert_eq!(d.ratings, json!({ "route_length": 297.0, "via_ferrata_rating": "K3" }));
        assert_eq!(shape(&d), "LineString", "its three ways are joined");
        assert_eq!((d.license.as_str(), d.quality.as_deref()), ("ODbL-1.0", Some("medium")));
        assert_eq!(d.url, "https://www.openstreetmap.org/relation/9979547");
    }

    #[test]
    fn a_via_ferrata_in_several_stretches_keeps_them_apart() {
        let d = only(VIA_FERRATA, 9_982_397);
        assert_eq!((d.title.as_str(), d.grade.as_deref()), ("Via Ferrata du Parc Thermal", Some("K5")));
        assert_eq!(shape(&d), "MultiLineString");
    }

    #[test]
    fn a_stage_nobody_named_is_titled_by_its_sign_and_where_it_runs() {
        let d = only(HIKE, 6_433_445);
        assert_eq!(d.title, "TMB : Rifugio Bertone – Col Sapin");
        assert_eq!((d.activities.as_slice(), d.grade.as_deref()), (["hiking".to_string()].as_slice(), None));
        // Its first way is drawn towards the refuge: the line still starts there.
        assert_eq!((d.lon, d.lat, shape(&d)), (6.979_674_7, 45.810_454_5, "LineString"));
        assert_eq!(metres(&d), 4441.0);
        assert!(d.summary.as_deref().unwrap().starts_with("Randonnée de longue distance"));
    }

    #[test]
    fn a_ski_tour_loses_the_word_mappers_put_before_its_name() {
        assert_eq!(only(SKI, 1_357_271).title, "Sommet des Diablerets");
    }

    #[test]
    fn a_bike_route_keeps_the_climb_its_tags_give() {
        let d = only(MTB, 19_141_771);
        assert_eq!((d.title.as_str(), d.height_diff_up, metres(&d)), ("Plan Lombardie", Some(446), 5746.0));
        assert_eq!(d.activities, ["mountain_biking"]);
    }

    #[test]
    fn a_way_no_relation_holds_is_a_route_numbered_after_the_way() {
        let found: Vec<Doc> = docs(LOOSE, answer()).into_iter().filter(|d| d.id > WAYS).collect();
        let read: Vec<_> =
            found.iter().map(|d| (d.id - WAYS, d.title.as_str(), d.grade.as_deref())).collect();
        assert_eq!(
            read,
            [
                (190_133_429, "Via Ferrata de Curalla", Some("K3")),
                (606_782_517, "Via Ferrata Rouas", None),
                (823_245_615, "Via Ferrata Les Mines du Grand Clôt", Some("K4")),
            ]
        );
        assert_eq!(found[0].url, "https://www.openstreetmap.org/way/190133429");
    }

    #[test]
    fn ways_of_one_name_close_by_are_one_route_graded_as_its_hardest_stretch() {
        let ways = [
            way(20, &json!({ "name": "Via ferrata du Roc", "via_ferrata_scale": "2" }), &north(0, 1)),
            way(10, &json!({ "name": "Via Ferrata du Roc", "via_ferrata_scale": "4" }), &north(1, 2)),
            // The same name 10 km further is another via ferrata.
            way(30, &json!({ "name": "Via ferrata du Roc" }), &north(10, 11)),
            way(40, &json!({ "via_ferrata_scale": "3" }), &north(0, 1)),
        ];
        let found = read_all(LOOSE, &ways);
        let read: Vec<_> = found.iter().map(|d| (d.id - WAYS, d.grade.as_deref(), metres(d))).collect();
        assert_eq!(read, [(10, Some("K4"), 2211.0), (30, None, 1106.0)]);
        assert_eq!(shape(&found[0]), "LineString");
    }

    #[test]
    fn a_way_in_and_a_variant_are_not_part_of_the_line() {
        let members = [
            ("", north(0, 3)),
            ("alternative", north(3, 9)),
            ("approach", north(20, 25)),
            ("forward", north(3, 5)),
        ];
        let d = &read_all(HIKE, &[relation(7, &json!({ "name": "Tour du Roc" }), &members)])[0];
        assert_eq!((metres(d), shape(d)), (5529.0, "LineString"));
    }

    #[rstest]
    #[case::a_fragment(2, false)]
    #[case::three_kilometres(3, true)]
    #[case::a_week_of_walking(135, true)]
    #[case::a_trek_of_weeks(136, false)]
    fn a_walk_is_kept_between_three_and_a_hundred_and_fifty_kilometres(
        #[case] steps: i32,
        #[case] kept: bool,
    ) {
        let walk = relation(7, &json!({ "name": "Tour du Roc" }), &[("", north(0, steps))]);
        assert_eq!(read_all(HIKE, &[walk]).len(), usize::from(kept));
    }

    #[rstest]
    #[case::only_proposed(json!({ "name": "Tour du Roc", "state": "proposed" }))]
    #[case::no_name_and_no_ends(json!({ "ref": "GR 5" }))]
    #[case::one_end_only(json!({ "from": "Le Tour" }))]
    #[case::a_name_that_is_only_the_word(json!({ "name": "skitour:" }))]
    #[case::a_name_that_is_a_number(json!({ "name": "1" }))]
    #[case::a_name_that_is_a_code(json!({ "name": "F30" }))]
    #[case::a_loop_nobody_named(json!({ "from": "Le Tour", "to": "Le Tour" }))]
    fn a_route_only_proposed_or_with_no_title_is_left_out(#[case] tags: Value) {
        assert!(read_all(HIKE, &[relation(7, &tags, &[("", north(0, 4))])]).is_empty());
    }

    #[rstest]
    #[case::its_name(json!({ "name": " Tour du Roc " }), "Tour du Roc")]
    #[case::its_french_name(json!({ "name": "Giro del Roc", "name:fr": "Tour du Roc" }), "Tour du Roc")]
    #[case::a_ski_tour_in_french(json!({ "name:fr": "Randonnée à ski: La Fava" }), "La Fava")]
    #[case::a_snowshoe_trail(json!({ "name": "Snowshoes: Le Molard" }), "Le Molard")]
    #[case::a_colon_of_its_own(json!({ "name": "Sentier : Le Molard" }), "Sentier : Le Molard")]
    #[case::a_short_name(json!({ "name": "Daù" }), "Daù")]
    #[case::a_trek_s_stage(
        json!({ "name": "SICAI Ciclo", "from": "Bardineto", "to": "Colle di Melogno" }),
        "SICAI Ciclo : Bardineto – Colle di Melogno"
    )]
    #[case::a_name_that_says_where(
        json!({ "name": "Finkenberg - Penkenjoch", "from": "Finkenberg", "to": "Penkenjoch" }),
        "Finkenberg - Penkenjoch"
    )]
    #[case::a_loop(json!({ "name": "Le Beuletin", "from": "Parking", "to": "Parking" }), "Le Beuletin")]
    #[case::its_ends(json!({ "from": "Le Tour", "to": "Trient" }), "Le Tour – Trient")]
    #[case::its_number(json!({ "ref": "GR 5", "from": "Le Tour", "to": "Trient" }), "GR 5 : Le Tour – Trient")]
    #[case::its_sign(json!({ "osmc:symbol": "red:white:red_bar:E5:black", "from": "A", "to": "B" }), "E5 : A – B")]
    #[case::a_ref_that_is_no_sign(json!({ "ref": "someone@example.org", "from": "A", "to": "B" }), "A – B")]
    #[case::the_sign_when_the_ref_is_none(
        json!({ "ref": "someone@example.org", "osmc:symbol": "red:white:red_bar:E5:black", "from": "A", "to": "B" }),
        "E5 : A – B"
    )]
    fn a_route_is_titled_by_its_name_or_by_where_it_runs(#[case] tags: Value, #[case] expected: &str) {
        assert_eq!(read_all(HIKE, &[relation(7, &tags, &[("", north(0, 4))])])[0].title, expected);
    }

    #[test]
    fn a_stage_drawn_twice_is_kept_once_as_the_older_drawing() {
        let tags = json!({ "from": "Le Tour", "to": "Trient" });
        let twins = [relation(9, &tags, &[("", north(0, 4))]), relation(8, &tags, &[("", north(0, 4))])];
        assert_eq!(read_all(HIKE, &twins).iter().map(|d| d.id).collect::<Vec<_>>(), [8]);
    }

    #[test]
    fn a_description_with_an_address_in_it_is_not_shown() {
        let tags = |text: &str| json!({ "name": "Tour du Roc", "description": text });
        let read =
            |text: &str| read_all(HIKE, &[relation(7, &tags(text), &[("", north(0, 4))])]).remove(0).summary;
        assert_eq!(read("Balisage jaune").as_deref(), Some("Balisage jaune"));
        assert_eq!(read("Contact : someone@example.org"), None);
    }

    #[rstest]
    #[case::in_order(vec![north(0, 1), north(1, 2)], 2)]
    #[case::the_second_backwards(vec![north(0, 1), back(north(1, 2))], 2)]
    #[case::the_first_backwards(vec![back(north(0, 1)), north(1, 2)], 2)]
    #[case::out_of_order(vec![north(0, 1), north(2, 3), north(1, 2)], 3)]
    #[case::the_start_listed_last(vec![north(1, 2), north(3, 4), north(0, 1), north(2, 3)], 4)]
    #[case::a_node_alone_among_them(vec![north(0, 1), north(1, 1), north(1, 2)], 2)]
    fn ways_that_touch_are_one_line(#[case] ways: Vec<Vec<Point>>, #[case] to: i32) {
        assert_eq!(chain(ways), [north(0, to)]);
    }

    #[test]
    fn ways_that_do_not_touch_stay_apart() {
        assert_eq!(chain(vec![north(0, 1), north(5, 6)]), [north(0, 1), north(5, 6)]);
    }

    #[rstest]
    #[case("via_ferrata", "via_ferrata_scale", "3", Some("K3"))]
    #[case("via_ferrata", "via_ferrata_scale", "5+", Some("K5"))]
    #[case("via_ferrata", "via_ferrata_scale", "0", None)]
    #[case("via_ferrata", "via_ferrata_scale", "7", None)]
    #[case("via_ferrata", "via_ferrata_scale", "hard", None)]
    #[case("hiking", "sac_scale", "hiking", Some("T1"))]
    #[case("hiking", "sac_scale", "mountain_hiking", Some("T2"))]
    #[case("hiking", "sac_scale", "difficult_alpine_hiking", Some("T6"))]
    #[case("hiking", "sac_scale", "strolling", None)]
    #[case("mountain_biking", "mtb:scale", "2", None)]
    fn a_grade_is_read_off_the_tags(
        #[case] activity: &str,
        #[case] key: &str,
        #[case] value: &str,
        #[case] expected: Option<&str>,
    ) {
        let tags = HashMap::from([(key.to_string(), value.to_string())]);
        assert_eq!(grade(activity, &tags).map(|(_, g)| g).as_deref(), expected);
    }

    #[rstest]
    #[case("850", Some(850))]
    #[case("850 m", Some(850))]
    #[case("0", None)]
    #[case("a lot", None)]
    fn a_climb_is_read_off_the_ascent_tag(#[case] value: &str, #[case] expected: Option<i32>) {
        assert_eq!(ascent(&HashMap::from([("ascent".to_string(), value.to_string())])), expected);
    }

    #[rstest]
    #[case::the_server_gave_up(
        r#"{"elements": [], "remark": "runtime error: Query timed out in \"query\""}"#
    )]
    #[case::an_error_page("<html><body>Error: runtime error: open64: 0 Success</body></html>")]
    fn an_answer_cut_short_or_that_is_no_answer_is_refused(#[case] body: &str) {
        assert!(read(body.as_bytes()).is_err());
    }

    #[test]
    fn every_tile_is_asked_once() {
        let tiles = tiles();
        let apart: HashSet<_> = tiles.iter().collect();
        assert_eq!((tiles.len(), apart.len()), (97, 97));
        assert!([[45, 6], [48, 16], [42, -2], [42, 9], [46, 2]].iter().all(|t| tiles.contains(t)));
    }

    #[test]
    fn a_tile_is_asked_for_a_degree_each_way() {
        assert_eq!(
            query(VIA_FERRATA, [45, 6]),
            "[out:json][timeout:170][bbox:45,6,46,7];relation[type=route][route=via_ferrata];out geom;"
        );
    }

    #[test]
    fn every_family_has_its_own_name() {
        let names: HashSet<_> = FAMILIES.iter().map(|f| f.slug).collect();
        assert_eq!(names.len(), FAMILIES.len());
    }
}
