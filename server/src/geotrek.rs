//! The French parks' own hikes, from their Geotrek catalogues (`https://<host>/api/v2/trek/`, no key).
//! An open API is not an open licence: a route is kept only when its publisher's Licence Ouverte file, the one
//! data.gouv.fr lists, holds it. That file is read first, at every sync. The Écrins' server holds 727 routes and
//! the park's open file 205; the Alpes-de-Haute-Provence's holds 682 and the department's open file 88.
//! The line and the figures are kept. The texts and the photos are not: the parks' sites reserve their rights,
//! so the route page links to the park's.
use crate::geo::{self, Point};
use crate::opendata;
use crate::store::{self, Doc, Kind};
use anyhow::{Context, Result, bail};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgPool;
use std::collections::{HashMap, HashSet};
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
    /// Its Licence Ouverte file, a GeoJSON whose features carry the route's id on the host.
    open: &'static str,
    base: i64,
    /// The host's structures that file holds routes of: what is asked of the host.
    structures: &'static [i64],
    /// The park a card names. None: the park each structure is named after ("PNR Queyras").
    area: Option<&'static str>,
}

/// The Vercors park is not here: its open file is the network of signed paths, not its routes.
const PUBLISHERS: [Publisher; 4] = [
    Publisher {
        slug: "ecrins",
        name: "Parc national des Écrins",
        host: "geotrek-admin.ecrins-parcnational.fr",
        site: "https://rando.ecrins-parcnational.fr",
        open: "https://data.ecrins-parcnational.fr/files/randos_pne_schema.geojson",
        base: SPAN,
        structures: &[1],
        area: Some("Écrins"),
    },
    Publisher {
        slug: "alpes-haute-provence",
        name: "Département des Alpes-de-Haute-Provence",
        host: "admin.rando-alpes-haute-provence.fr",
        site: "https://www.rando-alpes-haute-provence.fr",
        open: "https://www.datasud.fr/geoserver/conseil-departemental-des-alpes-de-haute-provence/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=conseil-departemental-des-alpes-de-haute-provence:cd04_selection-parcours_pdipr__2018.zip&outputFormat=application/json",
        base: 3 * SPAN,
        structures: &[1],
        area: Some("Alpes-de-Haute-Provence"),
    },
    Publisher {
        slug: "chemins-des-parcs",
        name: "Parcs naturels régionaux de Provence-Alpes-Côte d’Azur",
        host: "admin.cheminsdesparcs.fr",
        site: "https://www.cheminsdesparcs.fr",
        open: "https://www.datasud.fr/fr/dataset/datasets/2214/resource/6181/download/",
        base: 4 * SPAN,
        structures: &[2, 3, 4, 5, 6, 7, 8, 9, 10],
        area: None,
    },
    Publisher {
        slug: "cevennes",
        name: "Parc national des Cévennes",
        host: "geotrek-admin.cevennes-parcnational.net",
        site: "https://destination.cevennes-parcnational.fr",
        // data.gouv.fr's lasting address of the file, whatever the day it was last sent.
        open: "https://www.data.gouv.fr/api/1/datasets/r/4eee2f30-32de-4900-9591-be5ee3003e4d",
        base: 5 * SPAN,
        structures: &[1, 3, 10, 12],
        area: Some("Cévennes"),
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

#[derive(Deserialize)]
struct OpenFile {
    features: Vec<OpenRoute>,
}

#[derive(Deserialize)]
struct OpenRoute {
    properties: OpenIds,
}

/// A route's id on the host: `id_local` in the national schema for hiking routes, `id` in DataSud's files.
#[derive(Deserialize)]
struct OpenIds {
    id_local: Option<Value>,
    id: Option<Value>,
}

/// The ids of the routes an open file holds.
fn open_ids(file: &[u8]) -> Result<HashSet<i64>> {
    let file: OpenFile = serde_json::from_slice(file)?;
    let id = |v: Value| v.as_i64().or_else(|| v.as_str()?.trim().parse().ok());
    Ok(file
        .features
        .into_iter()
        .filter_map(|f| f.properties.id_local.or(f.properties.id).and_then(id))
        .collect())
}

/// What a host's ids stand for, and the routes its publisher's open file holds.
struct Lists {
    practices: HashMap<i64, String>,
    difficulties: HashMap<i64, String>,
    structures: HashMap<i64, String>,
    open: HashSet<i64>,
}

/// The activity a publisher's practice is here, by its French name ("À pied", "Randonnée pédestre", "Sentiers
/// de découverte", "VTT", "VTTAE", "Raquettes"...). None for those with no match: road bike, gravel, horse,
/// trail running, alpinism.
fn activity(practice: &str) -> Option<&'static str> {
    let p = practice.to_lowercase();
    if ["pied", "pédestre", "pedestre", "découverte"].iter().any(|w| p.contains(w)) {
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
fn doc(p: &Publisher, t: Trek, l: &Lists) -> Option<Doc> {
    let structure = t.structure?;
    if !l.open.contains(&t.id) || !p.structures.contains(&structure) || !(1..SPAN).contains(&t.id) {
        return None;
    }
    let activity = activity(l.practices.get(&t.practice?)?)?;
    let title = t.name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty())?;
    let parts = parts(&t.geometry);
    let start = t.departure_geom.map(|[lon, lat]| (lon, lat)).or_else(|| parts.first()?.first().copied())?;
    let mut d = opendata::route("geotrek", p.base + t.id, title, start, &parts, geo::DETAIL_M)?;
    let park = || Some(l.structures.get(&structure)?.trim_start_matches("PNR ").to_string());
    d.activities = vec![activity.into()];
    d.areas = p.area.map(str::to_string).or_else(park).into_iter().collect();
    d.elevation_max = t.max_elevation;
    d.height_diff_up = t.ascent;
    d.ratings = json!({
        "difficulty": t.difficulty.and_then(|id| l.difficulties.get(&id)),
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

/// One of a host's lists (practices, difficulties, structures): what each id is called.
async fn names(http: &reqwest::Client, host: &str, list: &str, key: &str) -> Result<HashMap<i64, String>> {
    let url = format!("https://{host}/api/v2/{list}/?format=json&language=fr&page_size=1000");
    let page: Page<Value> = get(http, &url).await?;
    Ok(page.results.iter().filter_map(|v| Some((v["id"].as_i64()?, v[key].as_str()?.to_string()))).collect())
}

/// One publisher's routes: its open file, then the host a page at a time. Returns how many are kept.
async fn sync_publisher(pool: &PgPool, http: &reqwest::Client, p: &Publisher) -> Result<usize> {
    let file = http.get(p.open).send().await?.error_for_status()?.bytes().await?;
    let open = open_ids(&file).with_context(|| format!("reading the open file {}", p.open))?;
    if open.is_empty() {
        bail!("the open file {} holds no route", p.open);
    }
    let lists = Lists {
        practices: names(http, p.host, "trek_practice", "name").await?,
        difficulties: names(http, p.host, "trek_difficulty", "label").await?,
        structures: names(http, p.host, "structure", "name").await?,
        open,
    };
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
        for d in page.results.into_iter().filter_map(|t| doc(p, t, &lists)) {
            store::upsert(pool, &d).await?;
            listed.push(d.id);
        }
        next = page.next;
    }
    if listed.is_empty() {
        bail!("{} lists no route of its open file", p.host);
    }
    let ids = p.base..p.base + SPAN;
    let gone =
        store::drop_unlisted_in(&mut *pool.acquire().await?, "geotrek", Kind::Route, ids, &listed).await?;
    info!(publisher = p.name, open = lists.open.len(), kept = listed.len(), gone, "Geotrek routes");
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

    fn lists(open: &[i64]) -> Lists {
        Lists {
            practices: names(&[(4, "A pied"), (2, "VTT"), (14, "Cyclo")]),
            difficulties: names(&[(3, "Moyen"), (4, "Difficile")]),
            structures: names(&[(1, "PNE"), (4, "PNR Queyras")]),
            open: open.iter().copied().collect(),
        }
    }

    const BOTH: [i64; 2] = [995_442, 980_024];

    fn read(p: &Publisher, open: &[i64]) -> Vec<Doc> {
        treks().into_iter().filter_map(|t| doc(p, t, &lists(open))).collect()
    }

    #[test]
    fn a_park_route_keeps_its_line_its_figures_and_the_way_back_to_its_page() {
        let docs = read(&PUBLISHERS[0], &BOTH);
        let d = &docs[0];
        assert_eq!((d.source, d.id, d.title.as_str()), ("geotrek", 100_995_442, "Au-dessus des Drac"));
        assert_eq!(
            (d.activities.as_slice(), d.areas.as_slice()),
            (["hiking".to_string()].as_slice(), ["Écrins".to_string()].as_slice())
        );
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
        let d = &read(&PUBLISHERS[0], &BOTH)[0];
        assert_eq!((d.grade.as_deref(), d.summary.as_deref(), d.photo.as_deref()), (None, None, None));
    }

    #[test]
    fn a_route_the_open_file_does_not_hold_is_left_out() {
        let docs = read(&PUBLISHERS[0], &[980_024]);
        assert_eq!(docs.iter().map(|d| d.id).collect::<Vec<_>>(), [100_980_024]);
        assert!(read(&PUBLISHERS[0], &[]).is_empty());
    }

    #[test]
    fn a_route_of_a_structure_that_is_not_asked_for_is_left_out() {
        // Both routes of the fixture are the park's own (structure 1); the Briançonnais' are structure 8.
        let p = Publisher { structures: &[8], ..PUBLISHERS[0] };
        assert!(read(&p, &BOTH).is_empty());
    }

    #[test]
    fn a_route_of_the_regional_parks_is_in_the_park_its_structure_names() {
        let p = Publisher { structures: &[4], area: None, ..PUBLISHERS[0] };
        let mut t = treks().remove(0);
        t.structure = Some(4);
        assert_eq!(doc(&p, t, &lists(&BOTH)).unwrap().areas, ["Queyras"]);
    }

    #[test]
    fn a_route_whose_practice_has_no_activity_here_is_left_out() {
        let l = Lists { practices: names(&[(4, "Cyclo")]), ..lists(&BOTH) };
        assert!(doc(&PUBLISHERS[0], treks().remove(0), &l).is_none());
    }

    #[rstest]
    #[case::the_national_schema(
        r#"{"features":[{"properties":{"id_local":"903280","nom_itineraire":"Le circuit des lacs"}}]}"#,
        903_280
    )]
    #[case::a_datasud_file(r#"{"features":[{"properties":{"id":"3546","name":"PNR Camargue"}}]}"#, 3546)]
    #[case::a_number(r#"{"features":[{"properties":{"id":3546}}]}"#, 3546)]
    fn an_open_file_lists_its_routes_by_their_id_on_the_host(#[case] file: &str, #[case] id: i64) {
        assert_eq!(open_ids(file.as_bytes()).unwrap(), HashSet::from([id]));
    }

    #[rstest]
    #[case::on_foot("À pied", Some("hiking"))]
    #[case::a_walk("Randonnée pédestre", Some("hiking"))]
    #[case::days_on_foot("Itinérance pédestre", Some("hiking"))]
    #[case::a_discovery_trail("Sentiers de découverte", Some("hiking"))]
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
