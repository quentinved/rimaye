//! The French parks' own hikes, from their Geotrek catalogues (`https://<host>/api/v2/trek/`, no key).
//! An open API is not an open licence: only the publishers whose routes are on data.gouv.fr under Licence
//! Ouverte are read, and of each host only the structures that file covers. The Écrins' server also holds its
//! neighbours' routes (727 in all); the park's open file holds the 205 of its own structure.
//! The line and the figures are kept. The texts and the photos are not: the parks' sites reserve their rights,
//! so the route page links to the park's.
use crate::geo::{self, Point};
use crate::opendata;
use crate::store::{self, Doc, Kind};
use anyhow::{Context, Result, bail};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgPool;
use std::collections::HashMap;
use tracing::info;

/// When a run last read every publisher that was due.
pub const DONE: &str = "geotrek.done";
/// Each publisher counts its routes from 1: in `docs` they are `base` + theirs, the bases this far apart.
const SPAN: i64 = 100_000_000;
const FIELDS: &str = "id,name,practice,difficulty,duration,ascent,descent,length_2d,max_elevation,\
                      departure_geom,update_datetime,structure,geometry";

struct Publisher {
    /// Its name in `versant sync geotrek --only` and in its `geotrek.<slug>.done` state.
    slug: &'static str,
    /// The licensor, named as Licence Ouverte asks.
    name: &'static str,
    host: &'static str,
    /// A route's public page is `<site>/trek/<id>`.
    site: &'static str,
    base: i64,
    /// The host's structures whose routes the licence covers.
    structures: &'static [i64],
}

const PUBLISHERS: [Publisher; 5] = [
    Publisher {
        slug: "ecrins",
        name: "Parc national des Écrins",
        host: "geotrek-admin.ecrins-parcnational.fr",
        site: "https://rando.ecrins-parcnational.fr",
        base: SPAN,
        structures: &[1],
    },
    Publisher {
        slug: "vercors",
        name: "Parc naturel régional du Vercors",
        host: "geo.pnr-vercors.fr",
        site: "https://rando.parc-du-vercors.fr",
        base: 2 * SPAN,
        structures: &[1],
    },
    Publisher {
        slug: "alpes-haute-provence",
        name: "Département des Alpes-de-Haute-Provence",
        host: "admin.rando-alpes-haute-provence.fr",
        site: "https://www.rando-alpes-haute-provence.fr",
        base: 3 * SPAN,
        structures: &[1],
    },
    Publisher {
        slug: "chemins-des-parcs",
        name: "Parcs naturels régionaux de Provence-Alpes-Côte d’Azur",
        host: "admin.cheminsdesparcs.fr",
        site: "https://www.cheminsdesparcs.fr",
        base: 4 * SPAN,
        structures: &[1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    },
    Publisher {
        slug: "cevennes",
        name: "Parc national des Cévennes",
        host: "geotrek-admin.cevennes-parcnational.net",
        site: "https://destination.cevennes-parcnational.fr",
        base: 5 * SPAN,
        structures: &[1],
    },
];

#[derive(Deserialize)]
struct Page<T> {
    next: Option<String>,
    results: Vec<T>,
}

#[derive(Deserialize)]
struct Trek {
    id: i64,
    name: Option<String>,
    practice: Option<i64>,
    difficulty: Option<i64>,
    /// Hours.
    duration: Option<f64>,
    ascent: Option<i32>,
    /// Metres, below zero.
    descent: Option<i32>,
    length_2d: Option<f64>,
    max_elevation: Option<i32>,
    departure_geom: Option<[f64; 2]>,
    update_datetime: Option<String>,
    structure: Option<i64>,
    geometry: Value,
}

/// The activity a publisher's practice is here, by its French name ("À pied", "Randonnée pédestre", "VTT",
/// "VTTAE", "Raquettes"...). None for those with no match: road bike, gravel, horse, trail running, alpinism.
fn activity(practice: &str) -> Option<&'static str> {
    let p = practice.to_lowercase();
    if p.contains("pied") || p.contains("pédestre") || p.contains("pedestre") {
        Some("hiking")
    } else if p.contains("vtt") {
        Some("mountain_biking")
    } else if p.contains("raquette") {
        Some("snowshoeing")
    } else {
        None
    }
}

fn parts(geometry: &Value) -> Vec<Vec<Point>> {
    let line = |l: &Value| -> Vec<Point> {
        l.as_array().into_iter().flatten().filter_map(|p| Some((p[0].as_f64()?, p[1].as_f64()?))).collect()
    };
    match geometry["type"].as_str() {
        Some("LineString") => vec![line(&geometry["coordinates"])],
        Some("MultiLineString") => {
            geometry["coordinates"].as_array().into_iter().flatten().map(line).collect()
        }
        _ => vec![],
    }
}

/// A park's route at its start, with its figures. No grade: the parks' "Facile" to "Très difficile" is each
/// publisher's own wording, not the T1 to T6 scale, so the label is kept as they give it.
fn doc(
    p: &Publisher,
    t: Trek,
    practices: &HashMap<i64, String>,
    difficulties: &HashMap<i64, String>,
) -> Option<Doc> {
    if !p.structures.contains(&t.structure?) || !(1..SPAN).contains(&t.id) {
        return None;
    }
    let activity = activity(practices.get(&t.practice?)?)?;
    let title = t.name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty())?;
    let parts = parts(&t.geometry);
    let start = t.departure_geom.map(|[lon, lat]| (lon, lat)).or_else(|| parts.first()?.first().copied())?;
    let mut d = opendata::route("geotrek", p.base + t.id, title, start, &parts, geo::DETAIL_M)?;
    d.activities = vec![activity.into()];
    d.elevation_max = t.max_elevation;
    d.height_diff_up = t.ascent;
    d.ratings = json!({
        "difficulty": t.difficulty.and_then(|id| difficulties.get(&id)),
        "duration": t.duration,
        "route_length": t.length_2d.map(f64::round),
        "height_diff_down": t.descent.map(i32::abs),
        "updated": t.update_datetime.as_deref().and_then(|at| at.get(..10)),
    });
    d.author = Some(p.name.into());
    d.license = "Licence-Ouverte-2.0".into();
    d.url = format!("{}/trek/{}", p.site, t.id);
    Some(d)
}

async fn get<T: serde::de::DeserializeOwned>(http: &reqwest::Client, url: &str) -> Result<Page<T>> {
    Ok(http.get(url).send().await?.error_for_status()?.json().await?)
}

/// A host's list of practices or difficulties: what each id is called.
async fn names(http: &reqwest::Client, host: &str, list: &str, key: &str) -> Result<HashMap<i64, String>> {
    let url = format!("https://{host}/api/v2/{list}/?format=json&language=fr&page_size=1000");
    let page: Page<Value> = get(http, &url).await?;
    Ok(page.results.iter().filter_map(|v| Some((v["id"].as_i64()?, v[key].as_str()?.to_string()))).collect())
}

/// One publisher's routes, a page at a time. Returns how many are kept.
async fn sync_publisher(pool: &PgPool, http: &reqwest::Client, p: &Publisher) -> Result<usize> {
    let practices = names(http, p.host, "trek_practice", "name").await?;
    let difficulties = names(http, p.host, "trek_difficulty", "label").await?;
    let host = format!("https://{}/", p.host);
    let structures = p.structures.iter().map(ToString::to_string).collect::<Vec<_>>().join(",");
    let mut next = Some(format!(
        "{host}api/v2/trek/?format=json&language=fr&page_size=100&structures={structures}&fields={FIELDS}"
    ));
    let mut listed = Vec::new();
    while let Some(url) = next {
        if !url.starts_with(&host) {
            bail!("{} sends the next page to {url}", p.host);
        }
        let page: Page<Trek> = get(http, &url).await?;
        for d in page.results.into_iter().filter_map(|t| doc(p, t, &practices, &difficulties)) {
            store::upsert(pool, &d).await?;
            listed.push(d.id);
        }
        next = page.next;
    }
    if listed.is_empty() {
        bail!("{} lists no route", p.host);
    }
    let ids = p.base..p.base + SPAN;
    let gone =
        store::drop_unlisted_in(&mut *pool.acquire().await?, "geotrek", Kind::Route, ids, &listed).await?;
    info!(publisher = p.name, kept = listed.len(), gone, "Geotrek routes");
    Ok(listed.len())
}

/// The parks' routes: each publisher's unless read in the last 7 days (`always` reads them anyway), or those of
/// `only`, a publisher's slug. A publisher that fails does not hold back the others. Returns how many are kept,
/// None when no publisher was due.
pub async fn sync(pool: &PgPool, always: bool, only: Option<&str>) -> Result<Option<usize>> {
    if let Some(slug) = only
        && !PUBLISHERS.iter().any(|p| p.slug == slug)
    {
        let slugs = PUBLISHERS.map(|p| p.slug).join(", ");
        bail!("no publisher is named {slug}: {slugs}");
    }
    let http = opendata::client()?;
    let (mut kept, mut failed) = (None, None);
    for p in PUBLISHERS.iter().filter(|p| only.is_none_or(|slug| slug == p.slug)) {
        let key = format!("geotrek.{}.done", p.slug);
        if !always && store::ran_within(pool, &key, 7).await? {
            continue;
        }
        match sync_publisher(pool, &http, p).await.with_context(|| format!("reading {}", p.host)) {
            Ok(n) => {
                store::set_state(pool, &key, &chrono::Utc::now().to_rfc3339()).await?;
                kept = Some(kept.unwrap_or(0) + n);
            }
            Err(e) => failed = failed.or(Some(e)),
        }
    }
    if let Some(e) = failed {
        return Err(e);
    }
    if kept.is_some() {
        store::set_state(pool, DONE, &chrono::Utc::now().to_rfc3339()).await?;
    }
    Ok(kept)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Line;
    use rstest::rstest;

    fn treks() -> Vec<Trek> {
        let page: Page<Trek> = serde_json::from_str(include_str!("../fixtures/geotrek/treks.json")).unwrap();
        page.results
    }

    fn names(list: &[(i64, &str)]) -> HashMap<i64, String> {
        list.iter().map(|&(id, name)| (id, name.to_string())).collect()
    }

    fn read(structures: &'static [i64]) -> Vec<Doc> {
        let p = Publisher { structures, ..PUBLISHERS[0] };
        let practices = names(&[(4, "A pied"), (2, "VTT"), (14, "Cyclo")]);
        let difficulties = names(&[(3, "Moyen"), (4, "Difficile")]);
        treks().into_iter().filter_map(|t| doc(&p, t, &practices, &difficulties)).collect()
    }

    #[test]
    fn a_park_route_keeps_its_line_its_figures_and_the_way_back_to_its_page() {
        let docs = read(&[1]);
        let d = &docs[0];
        assert_eq!((d.source, d.id, d.title.as_str()), ("geotrek", 100_995_442, "Au-dessus des Drac"));
        assert_eq!(d.activities, ["hiking"]);
        assert_eq!((d.lon, d.lat), (6.262_044_634_345_989_5, 44.705_355_585_022_6));
        assert_eq!((d.elevation_max, d.height_diff_up), (Some(1852), Some(701)));
        assert_eq!(
            d.ratings,
            json!({ "difficulty": "Difficile", "duration": 5.0, "route_length": 11752.0,
                    "height_diff_down": 707, "updated": "2022-10-05" })
        );
        let Line::Fetched(Some(line)) = &d.line else { panic!("no line") };
        assert_eq!(line["coordinates"].as_array().unwrap().len(), 6);
        assert_eq!(d.author.as_deref(), Some("Parc national des Écrins"));
        assert_eq!(d.license, "Licence-Ouverte-2.0");
        assert_eq!(d.url, "https://rando.ecrins-parcnational.fr/trek/995442");
    }

    #[test]
    fn a_park_route_has_no_grade_and_none_of_the_park_s_text() {
        let d = &read(&[1])[0];
        assert_eq!((d.grade.as_deref(), d.summary.as_deref(), d.photo.as_deref()), (None, None, None));
    }

    #[test]
    fn a_route_of_a_structure_the_licence_does_not_cover_is_left_out() {
        // Both routes of the fixture are the park's own (structure 1); the Briançonnais' are structure 8.
        assert_eq!(read(&[1]).len(), 2);
        assert_eq!(read(&[8]).len(), 0);
    }

    #[test]
    fn a_route_whose_practice_has_no_activity_here_is_left_out() {
        let p = &PUBLISHERS[0];
        let t = treks().remove(0);
        assert!(doc(p, t, &names(&[(4, "Cyclo")]), &HashMap::new()).is_none());
    }

    #[rstest]
    #[case::on_foot("À pied", Some("hiking"))]
    #[case::a_walk("Randonnée pédestre", Some("hiking"))]
    #[case::days_on_foot("Itinérance pédestre", Some("hiking"))]
    #[case::mountain_bike("À VTT", Some("mountain_biking"))]
    #[case::electric_mountain_bike("VTTAE", Some("mountain_biking"))]
    #[case::snowshoes("Randonnée raquettes", Some("snowshoeing"))]
    #[case::trail_running("Trail", None)]
    #[case::road_bike("Cyclo", None)]
    #[case::horse("Cheval", None)]
    #[case::alpinism("Alpinisme", None)]
    fn a_practice_is_the_activity_it_names(#[case] practice: &str, #[case] expected: Option<&str>) {
        assert_eq!(activity(practice), expected);
    }

    #[test]
    fn every_publisher_has_its_own_span_of_ids() {
        let mut bases: Vec<i64> = PUBLISHERS.iter().map(|p| p.base).collect();
        bases.dedup();
        assert_eq!(bases.len(), PUBLISHERS.len());
        assert!(bases.iter().all(|b| b % SPAN == 0 && *b > 0));
    }
}
