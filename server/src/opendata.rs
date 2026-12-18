//! Routes published as open data files, each downloaded whole and read with SQLite.
//! - swisstopo × SAC (data.geo.admin.ch): the SAC's ski and snowshoe routes, as LV95 GeoPackages. "Opendata BY":
//!   any use, swisstopo named as the source. Only the rows the SAC keeps; the network holds others whose
//!   rights differ (DAV/ÖAV/AVS, topo.verlag) and sections with no route.
//! - Skitourenguru × Petzl Foundation (download.skitourenguru.com/public): France's ski routes, as Lambert-93
//!   SpatiaLite files. CC BY-ND 4.0: each line is kept whole, every point of it, and never cut into another
//!   line (store.rs gives an ND line no `own`, so the drawing tool does not follow it).
use crate::geo::{self, Point};
use crate::store::{self, Doc, Kind, Line};
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{AssertSqlSafe, Connection, PgPool, SqliteConnection};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::time::Duration;
use tracing::info;

const SWISSTOPO: &str = "https://data.geo.admin.ch";
const SKITOURENGURU: &str = "https://download.skitourenguru.com";
/// When each was last read: swisstopo publishes a few times a year, Skitourenguru most days.
pub const SWISSTOPO_DONE: &str = "swisstopo.done";
pub const SKITOURENGURU_DONE: &str = "skitourenguru.done";

pub fn client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .user_agent(concat!(
            "versant-sync/",
            env!("CARGO_PKG_VERSION"),
            " (+https://rimaye.quentinvedrenne.com)"
        ))
        .timeout(Duration::from_secs(300))
        .build()?)
}

async fn download(http: &reqwest::Client, url: &str) -> Result<Vec<u8>> {
    let response = http.get(url).send().await?.error_for_status()?;
    Ok(response.bytes().await?.to_vec())
}

/// The file of `zip` whose name ends with `suffix`.
fn unzip(zip: &[u8], suffix: &str) -> Result<Vec<u8>> {
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(zip))?;
    let name =
        archive.file_names().filter_map(Result::ok).find(|n| n.ends_with(suffix)).map(|n| n.to_string());
    let name = name.with_context(|| format!("no file ending in {suffix} in the zip"))?;
    let mut bytes = Vec::new();
    archive.by_name(&name)?.read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// A database file written out for SQLite to open, removed once read.
pub struct Unzipped(PathBuf);

impl Drop for Unzipped {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

impl Unzipped {
    fn named(name: &str) -> Self {
        Self(std::env::temp_dir().join(format!("versant-{}-{name}", std::process::id())))
    }

    async fn read(self) -> Result<(SqliteConnection, Self)> {
        let db =
            SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&self.0).read_only(true))
                .await?;
        Ok((db, self))
    }
}

async fn open(bytes: &[u8], name: &str) -> Result<(SqliteConnection, Unzipped)> {
    let file = Unzipped::named(name);
    std::fs::write(&file.0, bytes)?;
    file.read().await
}

/// A database file downloaded straight to disk: SwitzerlandMobility's are over 100 MB, too much to hold in
/// memory beside the server.
pub async fn fetch(http: &reqwest::Client, url: &str, name: &str) -> Result<(SqliteConnection, Unzipped)> {
    let file = Unzipped::named(name);
    let mut response = http.get(url).send().await?.error_for_status()?;
    let mut out = std::fs::File::create(&file.0)?;
    while let Some(chunk) = response.chunk().await? {
        out.write_all(&chunk)?;
    }
    drop(out);
    file.read().await
}

/// The line as WGS84 GeoJSON at `tolerance` metres, its extent, and a coarse copy for zoomed-out maps.
fn lines(parts: &[Vec<Point>], tolerance: f64) -> Option<(Value, geo::Bbox, Option<Value>)> {
    let (line, bbox) = geo::lonlat_line_to_geojson(parts, tolerance)?;
    Some((line, bbox, geo::lonlat_line_to_geojson(parts, geo::OVERVIEW_M).map(|(g, _)| g)))
}

pub fn route(
    source: &'static str,
    id: i64,
    title: String,
    (lon, lat): Point,
    parts: &[Vec<Point>],
    tolerance: f64,
) -> Option<Doc> {
    let (line, bbox, line_lo) = lines(parts, tolerance)?;
    Some(Doc {
        source,
        kind: Kind::Route,
        id,
        version: 0,
        title,
        lang: Some("fr".into()),
        summary: None,
        activities: vec!["skitouring".into()],
        areas: vec![],
        lon,
        lat,
        bbox,
        line_available: true,
        line: Line::Fetched(Some(line)),
        line_lo,
        elevation_max: None,
        height_diff_up: None,
        grade: None,
        ratings: json!({}),
        orientations: vec![],
        date_start: None,
        condition: None,
        quality: Some("fine".into()),
        author: None,
        license: String::new(),
        url: String::new(),
        routes: None,
        photo: None,
    })
}

#[derive(sqlx::FromRow)]
struct SacRoute {
    sacid: i64,
    geom: Vec<u8>,
    name: Option<String>,
    name_fr: Option<String>,
    target_name: Option<String>,
    target_altitude: Option<f64>,
    ascent_altitude: Option<i64>,
    difficulty_fr: Option<String>,
    url_sac_fr: Option<String>,
}

/// A SAC route: "summit : route" as Camptocamp titles them, at its highest point, the grade on the scale of
/// the activity (F to TD for ski, WT1 to WT6 for snowshoes).
fn sac_doc(r: SacRoute, activity: &str) -> Option<Doc> {
    let lines = geo::wkb_lines(geo::gpkg_wkb(&r.geom)?)?;
    let top = lines.iter().flatten().max_by(|a, b| a[2].total_cmp(&b[2]))?;
    let parts: Vec<Vec<Point>> =
        lines.iter().map(|l| l.iter().map(|p| geo::lv95_to_lonlat(p[0], p[1])).collect()).collect();
    let lang = if r.name_fr.is_some() { "fr" } else { "de" };
    let name = r.name_fr.or(r.name)?;
    let title = r.target_name.map_or_else(|| name.clone(), |t| format!("{t} : {name}"));
    let mut d =
        route("swisstopo", r.sacid, title, geo::lv95_to_lonlat(top[0], top[1]), &parts, geo::DETAIL_M)?;
    let scale = if activity == "skitouring" { "labande_global_rating" } else { "snowshoe_rating" };
    #[expect(clippy::cast_possible_truncation, reason = "an altitude in metres")]
    let top = r.target_altitude.unwrap_or(top[2]).round() as i32;
    d.lang = Some(lang.into());
    d.activities = vec![activity.into()];
    d.elevation_max = Some(top);
    d.height_diff_up = r.ascent_altitude.and_then(|m| i32::try_from(m).ok());
    d.ratings = json!({ scale: r.difficulty_fr });
    d.grade = r.difficulty_fr;
    d.license = "Opendata-BY".into();
    d.url = r.url_sac_fr.unwrap_or_default();
    Some(d)
}

/// The SAC's ski and snowshoe routes from swisstopo's files, unless read in the last 30 days (`always` reads
/// them anyway). Returns how many are kept, None when not due.
pub async fn sync_swisstopo(pool: &PgPool, always: bool) -> Result<Option<usize>> {
    if !always && store::ran_within(pool, SWISSTOPO_DONE, 30).await? {
        return Ok(None);
    }
    let http = client()?;
    let mut listed = Vec::new();
    for (item, table, activity) in [
        ("ch.swisstopo-karto.skitouren/skitouren/skitouren", "ski_routes_2056", "skitouring"),
        (
            "ch.swisstopo-karto.schneeschuhrouten/schneeschuhrouten/schneeschuhrouten",
            "snowshoe_routes_2056",
            "snowshoeing",
        ),
    ] {
        let zip = download(&http, &format!("{SWISSTOPO}/{item}_2056.gpkg.zip")).await?;
        let (mut db, _file) = open(&unzip(&zip, &format!("{table}.gpkg"))?, &format!("{table}.gpkg")).await?;
        let rows: Vec<SacRoute> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT sacid, geom, name, name_fr, target_name, target_altitude, ascent_altitude, difficulty_fr, url_sac_fr
             FROM {table} WHERE source = 'swisstopo_sac' AND sacid IS NOT NULL"
        )))
        .fetch_all(&mut db)
        .await?;
        for d in rows.into_iter().filter_map(|r| sac_doc(r, activity)) {
            store::upsert(pool, &d).await?;
            listed.push(d.id);
        }
    }
    if listed.is_empty() {
        bail!("swisstopo's files hold no SAC route");
    }
    let gone = store::drop_unlisted(&mut *pool.acquire().await?, "swisstopo", Kind::Route, &listed).await?;
    store::set_state(pool, SWISSTOPO_DONE, &chrono::Utc::now().to_rfc3339()).await?;
    info!(kept = listed.len(), gone, "swisstopo × SAC routes");
    Ok(Some(listed.len()))
}

#[derive(sqlx::FromRow)]
struct GuruRoute {
    id: i64,
    start: Option<String>,
    stop: Option<String>,
    #[sqlx(rename = "GEOMETRY")]
    geometry: Vec<u8>,
}

/// A Skitourenguru route, "summit : depuis start", at its end, with every point its authors drew.
fn guru_doc(r: GuruRoute, massif: Option<&String>) -> Option<Doc> {
    let parts: Vec<Vec<Point>> = geo::wkb_lines(&r.geometry)?
        .iter()
        .map(|l| l.iter().map(|p| geo::lambert93_to_lonlat(p[0], p[1])).collect())
        .collect();
    let end = *parts.last()?.last()?;
    let name = |n: Option<String>| n.map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
    let title = match (name(r.stop), name(r.start)) {
        (Some(stop), Some(start)) => format!("{stop} : depuis {start}"),
        (stop, start) => stop.or(start)?,
    };
    let mut d = route("skitourenguru", r.id, title, end, &parts, 0.0)?;
    d.areas = massif.into_iter().cloned().collect();
    d.license = "CC-BY-ND-4.0".into();
    d.url = "https://www.skitourenguru.com/".into();
    Some(d)
}

/// The newest of the zips a Skitourenguru folder lists: their names start with the day they were made.
fn newest_zip(listing: &str) -> Option<&str> {
    listing
        .split("HREF=\"")
        .skip(1)
        .filter_map(|s| s.split('"').next())
        .filter(|h| h.contains("/France-Ski-"))
        .max()
}

/// Each route's massif, from the file listing which sections make up each route.
fn massifs(compositions: &[u8]) -> Result<HashMap<i64, String>> {
    let v: Value = serde_json::from_slice(compositions)?;
    let features = v["features"].as_array().context("the compositions are not a FeatureCollection")?;
    Ok(features
        .iter()
        .filter_map(|f| {
            Some((f["properties"]["id"].as_i64()?, f["properties"]["massif"].as_str()?.to_string()))
        })
        .collect())
}

/// France's ski routes, the Alps and the Pyrenees, unless read in the last 7 days (`always` reads them anyway).
/// Returns how many are kept, None when not due.
pub async fn sync_skitourenguru(pool: &PgPool, always: bool) -> Result<Option<usize>> {
    if !always && store::ran_within(pool, SKITOURENGURU_DONE, 7).await? {
        return Ok(None);
    }
    let http = client()?;
    let mut listed = Vec::new();
    for region in ["Alps", "Pyrenees"] {
        let listing =
            http.get(format!("{SKITOURENGURU}/public/France-{region}/")).send().await?.text().await?;
        let zip = newest_zip(&listing).with_context(|| format!("Skitourenguru lists no zip for {region}"))?;
        let zip = download(&http, &format!("{SKITOURENGURU}{zip}")).await?;
        let massifs = massifs(&unzip(&zip, "_Compositions.geojson")?)?;
        let file = format!("France-{region}-Smoothed.sqlite");
        let (mut db, _file) = open(&unzip(&zip, &file)?, &file).await?;
        let table = format!("france_{}_smoothed", region.to_lowercase());
        let rows: Vec<GuruRoute> =
            sqlx::query_as(AssertSqlSafe(format!("SELECT id, start, stop, GEOMETRY FROM {table}")))
                .fetch_all(&mut db)
                .await?;
        for r in rows {
            let massif = massifs.get(&r.id);
            if let Some(d) = guru_doc(r, massif) {
                store::upsert(pool, &d).await?;
                listed.push(d.id);
            }
        }
    }
    if listed.is_empty() {
        bail!("Skitourenguru's files hold no route");
    }
    let gone =
        store::drop_unlisted(&mut *pool.acquire().await?, "skitourenguru", Kind::Route, &listed).await?;
    store::set_state(pool, SKITOURENGURU_DONE, &chrono::Utc::now().to_rfc3339()).await?;
    info!(kept = listed.len(), gone, "Skitourenguru routes");
    Ok(Some(listed.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_newest_zip_is_the_latest_day() {
        let listing = r#"<A HREF="/public/">[To Parent Directory]</A>
            <A HREF="/public/France-Alps/France-Ski-2026.03.08-32e9.zip">x</A>
            <A HREF="/public/France-Alps/France-Ski-2026.12.17-9767.zip">x</A>
            <A HREF="/public/France-Alps/France-Ski-2026.12.09-ce09.zip">x</A>"#;
        assert_eq!(newest_zip(listing), Some("/public/France-Alps/France-Ski-2026.12.17-9767.zip"));
        assert_eq!(newest_zip("<pre></pre>"), None);
    }

    fn line(points: &[[f64; 3]], code: u32) -> Vec<u8> {
        let n = u32::try_from(points.len()).unwrap();
        let coords = points.iter().flatten().flat_map(|v| v.to_le_bytes());
        [vec![1], code.to_le_bytes().to_vec(), n.to_le_bytes().to_vec(), coords.collect()].concat()
    }

    #[test]
    fn a_sac_route_stands_at_its_summit_with_its_grade() {
        let header = [b"GP".as_slice(), &[0, 1], &2056u32.to_le_bytes()].concat();
        let up = [[2_690_000.0, 1_170_000.0, 1330.0], [2_691_000.0, 1_171_000.0, 2415.0]];
        let r = SacRoute {
            sacid: 874,
            geom: [header, line(&up, 1002)].concat(),
            name: Some("Vom Haldi (Schattdorf)".into()),
            name_fr: None,
            target_name: Some("Bälmeten".into()),
            target_altitude: Some(2415.0),
            ascent_altitude: Some(1330),
            difficulty_fr: Some("PD+".into()),
            url_sac_fr: Some("https://www.sac-cas.ch/fr/874".into()),
        };
        let d = sac_doc(r, "skitouring").unwrap();
        assert_eq!(d.title, "Bälmeten : Vom Haldi (Schattdorf)");
        assert_eq!((d.lon, d.lat), geo::lv95_to_lonlat(2_691_000.0, 1_171_000.0));
        assert_eq!(
            (d.elevation_max, d.height_diff_up, d.grade.as_deref()),
            (Some(2415), Some(1330), Some("PD+"))
        );
        assert_eq!(d.ratings, json!({ "labande_global_rating": "PD+" }));
        assert_eq!(d.lang.as_deref(), Some("de"));
    }

    #[test]
    fn a_skitourenguru_route_keeps_every_point() {
        // Three points on one straight line: a simplified copy would drop the middle one.
        let points =
            [[964_000.0, 6_430_000.0, 0.0], [964_100.0, 6_430_100.0, 0.0], [964_200.0, 6_430_200.0, 0.0]];
        let r = GuruRoute {
            id: 2034,
            start: Some("Ailefroide".into()),
            stop: Some("Dôme des Écrins ".into()),
            geometry: line(&points, 0x8000_0002),
        };
        let d = guru_doc(r, Some(&"Briançonnais".to_string())).unwrap();
        assert_eq!(d.title, "Dôme des Écrins : depuis Ailefroide");
        let Line::Fetched(Some(g)) = &d.line else { panic!("no line") };
        assert_eq!(g["coordinates"].as_array().unwrap().len(), 3);
        assert_eq!((d.areas, d.license.as_str()), (vec!["Briançonnais".to_string()], "CC-BY-ND-4.0"));
    }

    #[test]
    fn massifs_come_from_the_compositions() {
        let file = br#"{"type":"FeatureCollection","features":[{"properties":{"id":1,"massif":"Chablais"},"geometry":null}]}"#;
        assert_eq!(massifs(file).unwrap().get(&1).map(String::as_str), Some("Chablais"));
    }
}
