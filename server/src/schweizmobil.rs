//! SwitzerlandMobility's signed routes (SchweizMobil, SuisseMobile): hiking, mountain biking and snowshoe trails,
//! which the Federal Roads Office (FEDRO, ASTRA) publishes on data.geo.admin.ch as LV95 GeoPackages
//! (`ch.astra.wanderland`, `ch.astra.mountainbikeland`, `ch.astra.schneeschuhwanderwege`).
//! Each collection links its terms, https://opendata.swiss/en/terms-of-use/#terms_by (read 2026-12-18):
//! "Open use. Must provide the source. You may use this dataset for non-commercial purposes. You may use this
//! dataset for commercial purposes. You must provide the source (author, title and link to the dataset)."
//! So the route page names the Federal Roads Office, the cantons and SuisseMobile, and the dataset by its title,
//! linked. The snowshoe collection adds that no liability is accepted for the data and that "the signage and the
//! weather and trail or route conditions on site are decisive".
//! The lines, the names and the figures are kept. A route cut into stages comes as its stages, a day out each.
//! Left out: the way back where it differs from the way out, the mountain bike single trails that belong to no
//! route (no name, no page), and the cantons' snowshoe trails that are not SwitzerlandMobility's (no number, no
//! page).
use crate::geo::{self, Point};
use crate::opendata;
use crate::store::{self, Doc, Kind};
use anyhow::{Result, bail};
use serde_json::json;
use sqlx::{PgPool, SqliteConnection};
use tracing::info;

const FILES: &str = "https://data.geo.admin.ch";
/// When the three files were last read: they change a few times a year.
pub const DONE: &str = "schweizmobil.done";

/// A stage with the name of its route. A route of one day has one stage, numbered 0. Where the way back differs
/// from the way out, the route and the stage come twice: "Hinweg" is kept, "Rückweg" is not.
const STAGES: &str = "SELECT CAST(e.NrR AS INTEGER) AS route, e.NrEtappe AS stage, r.NameR AS name,
        e.NameS AS start, e.NameZ AS finish, e.DistanzE * 1.0 AS km, e.HoeheAufE AS up, e.HoeheAbE AS down,
        nullif(CAST(e.ZeitStZiE AS REAL), 0) AS hours, e.TechnikE AS technique, e.KonditionE AS fitness,
        NULL AS url, e.geom
    FROM Etappe e JOIN Route r ON r.NrR = e.NrR AND r.Abwicklung <> 'Rückweg'
    WHERE e.Abwicklung <> 'Rückweg'";
/// A snowshoe trail of SwitzerlandMobility's own (`IsCHM`), among the cantons' other trails.
const TRAILS: &str = "SELECT CAST(NrR AS INTEGER) AS route, 0 AS stage, NameR AS name, NULL AS start,
        NULL AS finish, LaengeR AS km, HoeheAufR AS up, HoeheAbR AS down, ZeitStZiR / 60.0 AS hours,
        TechnikR AS technique, KonditionR AS fitness, ChmURL_fr AS url, geom
    FROM Schneeschuhwanderwege WHERE IsCHM = 1";

/// One of SwitzerlandMobility's "lands": a file, an activity and its pages on schweizmobil.ch.
struct Land {
    /// The file is `ch.astra.<layer>/<layer>/<layer>_2056.gpkg`.
    layer: &'static str,
    activity: &'static str,
    /// A route's page is `https://schweizmobil.ch/fr/<pages>/itineraire-<number>`, a stage's is under it.
    pages: &'static str,
    /// Each land counts its routes from 1: in `docs` they are `base` + 100 × the route's number + the stage's.
    base: i64,
    rows: &'static str,
}

const LANDS: [Land; 3] = [
    Land { layer: "wanderland", activity: "hiking", pages: "suisse-a-pied", base: 100_000_000, rows: STAGES },
    Land {
        layer: "mountainbikeland",
        activity: "mountain_biking",
        pages: "suisse-a-vtt",
        base: 200_000_000,
        rows: STAGES,
    },
    Land {
        layer: "schneeschuhwanderwege",
        activity: "snowshoeing",
        pages: "randonnees-en-raquettes",
        base: 300_000_000,
        rows: TRAILS,
    },
];

#[derive(sqlx::FromRow)]
struct Row {
    route: Option<i64>,
    stage: i64,
    name: Option<String>,
    start: Option<String>,
    finish: Option<String>,
    km: Option<f64>,
    up: Option<i64>,
    down: Option<i64>,
    hours: Option<f64>,
    technique: Option<String>,
    fitness: Option<String>,
    url: Option<String>,
    geom: Option<Vec<u8>>,
}

/// SwitzerlandMobility grades technique and fitness apart, in three words each (German in the snowshoe file):
/// here as its French pages write them.
fn level(word: Option<&str>) -> Option<&'static str> {
    match word? {
        "easy" | "leicht" => Some("facile"),
        "medium" | "mittel" => Some("moyen"),
        "difficult" | "schwer" => Some("difficile"),
        _ => None,
    }
}

/// A stage is drawn path by path, often hundreds of them: those that follow on become one line.
fn joined(paths: Vec<Vec<[f64; 3]>>) -> Vec<Vec<[f64; 3]>> {
    let mut lines: Vec<Vec<[f64; 3]>> = Vec::new();
    for path in paths {
        match (lines.last_mut(), path.first()) {
            (Some(line), Some(p)) if line.last().is_some_and(|q| (q[0] - p[0]).hypot(q[1] - p[1]) < 2.0) => {
                line.extend_from_slice(&path[1..]);
            }
            _ => lines.push(path),
        }
    }
    lines
}

/// A stage, or a route of one day, at its start: the technique as its grade, both grades and the official
/// figures kept beside it.
fn doc(land: &Land, r: Row) -> Option<Doc> {
    let route = r.route.filter(|n| (1..1_000_000).contains(n))?;
    let name = r.name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty())?;
    if !(0..100).contains(&r.stage) {
        return None;
    }
    let lines = joined(geo::wkb_lines(geo::gpkg_wkb(&r.geom?)?)?);
    let start = lines.first()?.first()?;
    let top = lines.iter().flatten().map(|p| p[2]).fold(0.0, f64::max);
    let parts: Vec<Vec<Point>> =
        lines.iter().map(|l| l.iter().map(|p| geo::lv95_to_lonlat(p[0], p[1])).collect()).collect();
    let page = format!("https://schweizmobil.ch/fr/{}/itineraire-{route}", land.pages);
    let (title, page) = if r.stage == 0 {
        (name, page)
    } else {
        let ends = match (r.start, r.finish) {
            (Some(a), Some(b)) if a != b => format!(" : {a} – {b}"),
            (a, b) => a.or(b).map(|a| format!(" : {a}")).unwrap_or_default(),
        };
        (format!("{name}, étape {}{ends}", r.stage), format!("{page}/etape-{}", r.stage))
    };
    let id = land.base + route * 100 + r.stage;
    let start = geo::lv95_to_lonlat(start[0], start[1]);
    let mut d = opendata::route("schweizmobil", id, title, start, &parts, geo::DETAIL_M)?;
    let technique = level(r.technique.as_deref());
    #[expect(clippy::cast_possible_truncation, reason = "an altitude in metres")]
    let top = top.round() as i32;
    // The file gives one name, in the language of the place, and does not say which.
    d.lang = None;
    d.activities = vec![land.activity.into()];
    d.elevation_max = (top > 0).then_some(top);
    d.height_diff_up = r.up.and_then(|m| i32::try_from(m).ok());
    d.grade = technique.map(|t| format!("technique {}", if t == "moyen" { "moyenne" } else { t }));
    d.ratings = json!({
        "technique": technique,
        "fitness": level(r.fitness.as_deref()),
        "duration": r.hours,
        "route_length": r.km.map(|km| (km * 1000.0).round()),
        "height_diff_down": r.down,
    });
    d.author = Some("SuisseMobile".into());
    d.license = "Opendata-BY".into();
    d.url = r.url.filter(|u| u.starts_with("https://schweizmobil.ch/")).unwrap_or(page);
    Some(d)
}

async fn rows(db: &mut SqliteConnection, land: &Land) -> Result<Vec<Row>> {
    Ok(sqlx::query_as(land.rows).fetch_all(db).await?)
}

/// SwitzerlandMobility's hiking, mountain bike and snowshoe routes, unless read in the last 30 days (`always`
/// reads them anyway). Returns how many are kept, None when not due.
pub async fn sync(pool: &PgPool, always: bool) -> Result<Option<usize>> {
    if !always && store::ran_within(pool, DONE, 30).await? {
        return Ok(None);
    }
    let http = opendata::client()?;
    let mut listed = Vec::new();
    for land in &LANDS {
        let file = format!("{}_2056.gpkg", land.layer);
        let url = format!("{FILES}/ch.astra.{0}/{0}/{file}", land.layer);
        let (mut db, _file) = opendata::fetch(&http, &url, &file).await?;
        let before = listed.len();
        for d in rows(&mut db, land).await?.into_iter().filter_map(|r| doc(land, r)) {
            store::upsert(pool, &d).await?;
            listed.push(d.id);
        }
        if listed.len() == before {
            bail!("{file} holds no route");
        }
    }
    let gone =
        store::drop_unlisted(&mut *pool.acquire().await?, "schweizmobil", Kind::Route, &listed).await?;
    store::set_state(pool, DONE, &chrono::Utc::now().to_rfc3339()).await?;
    info!(kept = listed.len(), gone, "SwitzerlandMobility routes");
    Ok(Some(listed.len()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Line;
    use sqlx::Connection;

    /// What the sync makes of a few rows of a land's real file.
    async fn read(land: &Land, file: &'static str) -> Vec<Doc> {
        let mut db = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(file).execute(&mut db).await.unwrap();
        rows(&mut db, land).await.unwrap().into_iter().filter_map(|r| doc(land, r)).collect()
    }

    #[tokio::test]
    async fn a_stage_of_a_long_route_is_a_day_out_with_its_own_page() {
        let docs = read(&LANDS[0], include_str!("../fixtures/schweizmobil/wanderland.sql")).await;
        let d = &docs[0];
        assert_eq!(
            (d.source, d.id, d.title.as_str()),
            ("schweizmobil", 100_000_101, "Via Alpina, étape 1 : Vaduz (Gaflei, FL) – Sargans")
        );
        assert_eq!(d.url, "https://schweizmobil.ch/fr/suisse-a-pied/itineraire-1/etape-1");
        assert_eq!(d.activities, ["hiking"]);
        assert_eq!((d.height_diff_up, d.grade.as_deref()), (Some(480), Some("technique facile")));
        assert_eq!(
            d.ratings,
            json!({ "technique": "facile", "fitness": "difficile", "duration": 7.5, "route_length": 28000.0,
                    "height_diff_down": 1600 })
        );
        assert_eq!(
            (d.author.as_deref(), d.license.as_str(), d.lang.as_deref()),
            (Some("SuisseMobile"), "Opendata-BY", None)
        );
    }

    #[tokio::test]
    async fn a_stage_starts_where_its_first_path_does_and_its_paths_that_follow_on_are_one_line() {
        let docs = read(&LANDS[0], include_str!("../fixtures/schweizmobil/wanderland.sql")).await;
        let d = &docs[0];
        // Gaflei, above Vaduz, at 1,597 m: the highest point of the stage.
        assert!((d.lon - 9.548_10).abs() < 1e-5 && (d.lat - 47.139_88).abs() < 1e-5, "{} {}", d.lon, d.lat);
        assert_eq!(d.elevation_max, Some(1597));
        let Line::Fetched(Some(line)) = &d.line else { panic!("no line") };
        assert_eq!(line["coordinates"][0][0], json!([9.5481, 47.13988]));
        // The fixture keeps the first two paths, which touch, and the last, far from them.
        assert_eq!(line["coordinates"].as_array().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn a_route_of_one_day_is_the_route_itself() {
        let docs = read(&LANDS[0], include_str!("../fixtures/schweizmobil/wanderland.sql")).await;
        assert_eq!(docs.len(), 2);
        let d = &docs[1];
        assert_eq!((d.id, d.title.as_str()), (100_010_100, "Sentier du Rhône"));
        assert_eq!(d.url, "https://schweizmobil.ch/fr/suisse-a-pied/itineraire-101");
    }

    #[tokio::test]
    async fn the_way_back_and_the_single_trails_of_no_route_are_left_out() {
        let docs = read(&LANDS[1], include_str!("../fixtures/schweizmobil/mountainbikeland.sql")).await;
        let titles: Vec<&str> = docs.iter().map(|d| d.title.as_str()).collect();
        assert_eq!(titles, ["Alpine Bike, étape 3 : Livigno (I) – St. Moritz"]);
        let d = &docs[0];
        assert_eq!(
            (d.id, d.activities.as_slice()),
            (200_000_103, ["mountain_biking".to_string()].as_slice())
        );
        assert_eq!(d.url, "https://schweizmobil.ch/fr/suisse-a-vtt/itineraire-1/etape-3");
        // The mountain bike file gives no time.
        assert_eq!(d.ratings["duration"], json!(null));
        assert_eq!(d.grade.as_deref(), Some("technique difficile"));
    }

    #[tokio::test]
    async fn a_snowshoe_trail_is_kept_when_it_is_switzerlandmobility_s_with_the_page_the_file_gives() {
        let docs = read(&LANDS[2], include_str!("../fixtures/schweizmobil/schneeschuhwanderwege.sql")).await;
        let titles: Vec<&str> = docs.iter().map(|d| d.title.as_str()).collect();
        assert_eq!(titles, ["Hannig Trail"]);
        let d = &docs[0];
        assert_eq!((d.id, d.activities.as_slice()), (300_037_700, ["snowshoeing".to_string()].as_slice()));
        // The address the file gives is the one a land's routes are given here.
        assert_eq!(d.url, "https://schweizmobil.ch/fr/randonnees-en-raquettes/itineraire-377");
        assert_eq!(d.url, format!("https://schweizmobil.ch/fr/{}/itineraire-377", LANDS[2].pages));
        assert_eq!((d.height_diff_up, d.grade.as_deref()), (Some(525), Some("technique facile")));
        assert_eq!(
            d.ratings,
            json!({ "technique": "facile", "fitness": "difficile", "duration": 2.25, "route_length": 3100.0,
                    "height_diff_down": 0 })
        );
    }

    #[test]
    fn a_word_that_is_not_one_of_the_three_is_no_grade() {
        assert_eq!(level(Some("medium")), Some("moyen"));
        assert_eq!(level(Some("mittel")), Some("moyen"));
        assert_eq!((level(Some("")), level(Some("blau")), level(None)), (None, None, None));
    }
}
