//! The world's ski resorts, from OpenSkiMap's export of its ski areas (openskidata.org: one GeoJSON file rebuilt
//! every day, https://tiles.openskimap.org/geojson/ski_areas.geojson, no key): each area's name, extent, runs by
//! difficulty, lifts, lowest and highest points, website, region and country.
//! Terms, as openskidata.org gives them (read 2026-12-18): free to use, commercially too; made from OpenStreetMap,
//! so under the ODbL, share-alike for a modified copy given out; credit "Data from OpenSkiData / OpenSkiMap.org,
//! © OpenStreetMap contributors (ODbL), Skimap.org, Who's On First, © Mapterhorn"; automated downloads once a day
//! at most; its tiles are not for other sites to load; ids change from one build to the next, the OpenStreetMap
//! and Skimap.org ids do not. A resort's page and the map's credit line give that credit.
//! The resorts stay a source of their own (`openskimap` in `places`), never joined to another source's place, so
//! share-alike stops at them. Kept: the downhill areas in operation with a name. Left out: cross-country areas
//! alone, those abandoned, disused or only proposed, and the 5,000 with no name, which nobody can search for.
use crate::opendata;
use crate::store::{self, Place};
use anyhow::{Result, bail};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgPool;
use std::collections::{HashMap, HashSet};
use tracing::info;

const EXPORT: &str = "https://tiles.openskimap.org/geojson/ski_areas.geojson";
pub const SOURCE: &str = "openskimap";
/// When the export was last read: resorts change little, once a week is plenty.
pub const DONE: &str = "openskimap.done";
/// A resort is numbered after its OpenStreetMap way or relation, this far up, else after its Skimap.org id.
const WAY: i64 = 100_000_000_000;
const RELATION: i64 = 200_000_000_000;
/// Fewer than this in an export is a broken file, not resorts that closed: the map would empty.
const AT_LEAST: usize = 1000;

#[derive(Deserialize)]
struct Export {
    features: Vec<Feature>,
}

#[derive(Deserialize)]
struct Feature {
    geometry: Value,
    properties: Props,
}

/// What is read of an area. The export says its format changes: every field may be missing.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Props {
    name: Option<String>,
    #[serde(default)]
    activities: Vec<String>,
    status: Option<String>,
    #[serde(default)]
    sources: Vec<SourceRef>,
    #[serde(default)]
    places: Vec<Locality>,
    #[serde(default)]
    websites: Vec<String>,
    run_convention: Option<String>,
    statistics: Option<Statistics>,
}

#[derive(Deserialize)]
struct SourceRef {
    #[serde(rename = "type")]
    kind: String,
    id: String,
}

#[derive(Deserialize)]
struct Locality {
    #[serde(default)]
    localized: HashMap<String, Names>,
}

#[derive(Deserialize)]
struct Names {
    country: Option<String>,
    region: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Statistics {
    min_elevation: Option<f64>,
    max_elevation: Option<f64>,
    runs: Option<Runs>,
    lifts: Option<Lifts>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Runs {
    #[serde(default)]
    by_activity: HashMap<String, Difficulties>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Difficulties {
    #[serde(default)]
    by_difficulty: HashMap<String, Length>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Length {
    #[serde(default)]
    length_in_km: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Lifts {
    #[serde(default)]
    by_type: HashMap<String, Count>,
}

#[derive(Deserialize)]
struct Count {
    #[serde(default)]
    count: i64,
}

/// The countries resorts are in, as the export names them in English, in French.
fn country(name: &str) -> &str {
    match name {
        "Switzerland" => "Suisse",
        "Italy" => "Italie",
        "Austria" => "Autriche",
        "Germany" => "Allemagne",
        "Spain" => "Espagne",
        "Andorra" => "Andorre",
        "Slovenia" => "Slovénie",
        "Norway" => "Norvège",
        "Sweden" => "Suède",
        "Finland" => "Finlande",
        "Poland" => "Pologne",
        "Czechia" => "Tchéquie",
        "Slovakia" => "Slovaquie",
        "Bulgaria" => "Bulgarie",
        "Romania" => "Roumanie",
        "United States" => "États-Unis",
        "Japan" => "Japon",
        "Chile" => "Chili",
        "Argentina" => "Argentine",
        "New Zealand" => "Nouvelle-Zélande",
        "Australia" => "Australie",
        other => other,
    }
}

/// The box [w, s, e, n] around every position of a GeoJSON geometry, whatever its type.
fn extent(coordinates: &Value) -> Option<[f64; 4]> {
    let Value::Array(items) = coordinates else { return None };
    if let [Value::Number(lon), Value::Number(lat), ..] = items.as_slice() {
        let (lon, lat) = (lon.as_f64()?, lat.as_f64()?);
        return Some([lon, lat, lon, lat]);
    }
    items
        .iter()
        .filter_map(extent)
        .reduce(|a, b| [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])])
}

/// The id and the page of an area: its OpenStreetMap way or relation, else its Skimap.org area.
fn known_as(sources: &[SourceRef]) -> Option<(i64, String)> {
    let osm = sources.iter().filter(|s| s.kind == "openstreetmap").find_map(|s| {
        let (kind, n) = s.id.split_once('/')?;
        let base = match kind {
            "way" => WAY,
            "relation" => RELATION,
            _ => return None,
        };
        let n: i64 = n.parse().ok().filter(|n| (1..WAY).contains(n))?;
        Some((base + n, format!("https://www.openstreetmap.org/{kind}/{n}")))
    });
    osm.or_else(|| {
        sources.iter().filter(|s| s.kind == "skimap.org").find_map(|s| {
            let n: i64 = s.id.parse().ok().filter(|n| (1..WAY).contains(n))?;
            Some((n, format!("https://skimap.org/skiareas/view/{n}")))
        })
    })
}

#[expect(clippy::cast_possible_truncation, reason = "an altitude in metres")]
fn metres(v: Option<f64>) -> Option<i32> {
    v.filter(|m| m.is_finite() && (-500.0..9000.0).contains(m)).map(|m| m.round() as i32)
}

fn tenth(km: f64) -> f64 {
    (km * 10.0).round() / 10.0
}

/// A downhill area in operation, with a name and an id that lasts, as a place of the index, with what its page
/// shows: `km` of runs in all, `runs` by difficulty as OpenStreetMap grades them (novice, easy, intermediate,
/// advanced, expert, freeride, extreme, other), the `convention` their colours follow (europe, north_america,
/// japan), `lifts`, `top` and `bottom` in metres, `website`, and `bbox` [w, s, e, n].
fn resort(f: Feature) -> Option<(Place, Value)> {
    let p = f.properties;
    let name = p.name.as_deref().map(str::trim).filter(|n| !n.is_empty())?.to_string();
    if !p.activities.iter().any(|a| a == "downhill") || p.status.as_deref().is_some_and(|s| s != "operating")
    {
        return None;
    }
    let (id, url) = known_as(&p.sources)?;
    let [w, s, e, n] = extent(f.geometry.get("coordinates")?)?;
    if !((-180.0..=180.0).contains(&w) && (-90.0..=90.0).contains(&s) && e <= 180.0 && n <= 90.0) {
        return None;
    }
    let stats = p.statistics;
    let mut runs = serde_json::Map::new();
    let mut km = 0.0;
    if let Some(downhill) = stats.as_ref().and_then(|s| s.runs.as_ref()?.by_activity.get("downhill")) {
        let mut each: Vec<(&String, f64)> = downhill
            .by_difficulty
            .iter()
            .map(|(d, l)| (d, tenth(l.length_in_km)))
            .filter(|(_, k)| *k > 0.0)
            .collect();
        each.sort_by(|a, b| a.0.cmp(b.0));
        for (difficulty, length) in each {
            km += length;
            runs.insert(difficulty.clone(), json!(length));
        }
    }
    let lifts: i64 = stats
        .as_ref()
        .and_then(|s| s.lifts.as_ref())
        .map_or(0, |l| l.by_type.values().map(|c| c.count).sum());
    let top = metres(stats.as_ref().and_then(|s| s.max_elevation));
    let bottom = metres(stats.as_ref().and_then(|s| s.min_elevation));
    let named = |pick: fn(&Names) -> Option<&String>| -> Vec<String> {
        let mut seen = Vec::new();
        for n in p.places.iter().filter_map(|l| l.localized.get("en")).filter_map(pick) {
            if !seen.contains(n) {
                seen.push(n.clone());
            }
        }
        seen
    };
    let mut areas = named(|n| n.region.as_ref());
    areas.extend(named(|n| n.country.as_ref()).iter().map(|c| country(c).to_string()));
    let website = p.websites.into_iter().find(|u| u.starts_with("https://") || u.starts_with("http://"));
    let km = tenth(km);
    // How much a resort matters, as the index ranks its places: by its kilometres of runs.
    let rank = match km {
        k if k >= 150.0 => 4,
        k if k >= 60.0 => 3,
        k if k >= 20.0 => 2,
        k if k >= 5.0 => 1,
        _ => 0,
    };
    let round = |v: f64| (v * 1e5).round() / 1e5;
    let facts = json!({
        "km": km,
        "runs": runs,
        "convention": p.run_convention,
        "lifts": lifts,
        "top": top,
        "bottom": bottom,
        "website": website,
        "bbox": [round(w), round(s), round(e), round(n)],
    });
    let place = Place {
        source: SOURCE,
        id,
        kind: "resort".into(),
        names: vec![name.clone()],
        name,
        elevation: top,
        lon: round(f64::midpoint(w, e)),
        lat: round(f64::midpoint(s, n)),
        areas,
        rank,
        url,
        warden: None,
        stay: None,
    };
    Some((place, facts))
}

/// The resorts of an export, each once: two areas may share a Skimap.org id.
fn parse(bytes: &[u8]) -> Result<Vec<(Place, Value)>> {
    let export: Export = serde_json::from_slice(bytes)?;
    let mut seen = HashSet::new();
    Ok(export.features.into_iter().filter_map(resort).filter(|(p, _)| seen.insert(p.id)).collect())
}

/// OpenSkiMap's resorts, unless read in the last week (`always` reads them anyway); those gone from the export
/// leave the index. Returns how many are kept, None when not due.
pub async fn sync(pool: &PgPool, always: bool) -> Result<Option<usize>> {
    if !always && store::ran_within(pool, DONE, 7).await? {
        return Ok(None);
    }
    let body = opendata::client()?.get(EXPORT).send().await?.error_for_status()?.bytes().await?;
    let resorts = parse(&body)?;
    if resorts.len() < AT_LEAST {
        bail!("the export holds {} resorts only", resorts.len());
    }
    let mut ids = Vec::with_capacity(resorts.len());
    for (place, facts) in &resorts {
        store::save_resort(pool, place, facts).await?;
        ids.push(place.id);
    }
    let gone = store::drop_places_but(pool, SOURCE, &ids).await?;
    store::set_state(pool, DONE, &chrono::Utc::now().to_rfc3339()).await?;
    info!(kept = ids.len(), gone, "OpenSkiMap's ski resorts");
    Ok(Some(ids.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Vec<(Place, Value)> {
        parse(include_bytes!("../fixtures/openskimap/ski_areas.json")).unwrap()
    }

    #[test]
    fn closed_unnamed_and_cross_country_areas_are_left_out() {
        let names: Vec<String> = fixture().into_iter().map(|(p, _)| p.name).collect();
        assert_eq!(
            names,
            ["Tignes - Val d'Isère", "Les Portes du Soleil", "Whistler Blackcomb", "Montagne de Lure"]
        );
    }

    #[test]
    fn a_resort_has_its_runs_by_difficulty_its_lifts_its_heights_and_its_website() {
        let (p, facts) = fixture().remove(0);
        assert_eq!((p.source, p.id, p.kind.as_str()), ("openskimap", WAY + 45_421_423, "resort"));
        assert_eq!(p.url, "https://www.openstreetmap.org/way/45421423");
        assert_eq!((p.elevation, p.rank), (Some(3447), 4));
        assert_eq!(p.areas, ["Savoie", "France"]);
        assert_eq!(
            facts["runs"],
            json!({ "advanced": 20.7, "easy": 94.8, "expert": 11.4, "freeride": 6.6, "intermediate": 65.3,
                    "novice": 21.6, "other": 0.6 })
        );
        assert_eq!((facts["km"].as_f64(), facts["lifts"].as_i64()), (Some(221.0), Some(84)));
        assert_eq!((facts["top"].as_i64(), facts["bottom"].as_i64()), (Some(3447), Some(1559)));
        assert_eq!(
            (facts["website"].as_str(), facts["convention"].as_str()),
            (Some("https://www.espacekilly.com/"), Some("europe"))
        );
        // The pin is the middle of its extent.
        let b: Vec<f64> = facts["bbox"].as_array().unwrap().iter().filter_map(Value::as_f64).collect();
        assert!(b[0] < p.lon && p.lon < b[2] && b[1] < p.lat && p.lat < b[3], "{b:?} {} {}", p.lon, p.lat);
    }

    #[test]
    fn a_resort_across_a_border_names_both_regions_then_both_countries_in_french() {
        let (p, _) = fixture().remove(1);
        assert_eq!(
            (p.id, p.url.as_str()),
            (RELATION + 19_457_834, "https://www.openstreetmap.org/relation/19457834")
        );
        assert_eq!(p.areas, ["Haute-Savoie", "Valais", "France", "Suisse"]);
    }

    #[test]
    fn a_resort_skimap_alone_knows_is_numbered_and_linked_after_its_page_there() {
        let (p, facts) = fixture().remove(3);
        assert_eq!((p.id, p.url.as_str()), (5678, "https://skimap.org/skiareas/view/5678"));
        assert_eq!(facts["bbox"], json!([p.lon, p.lat, p.lon, p.lat]));
        assert_eq!((facts["km"].as_f64(), facts["lifts"].as_i64()), (Some(0.4), Some(1)));
    }

    #[test]
    fn north_american_resorts_say_so_for_their_colours() {
        let (_, facts) = fixture().remove(2);
        assert_eq!(facts["convention"], "north_america");
    }

    /// A resort saved is in the index: found by name, on the map of its box, with its facts on its page.
    #[tokio::test]
    #[ignore = "needs the local database, migrated"]
    async fn a_saved_resort_is_found_by_name_on_the_map_and_on_its_page() {
        let url = std::env::var("DATABASE_URL").unwrap_or_else(|_| "postgres://localhost/versant".into());
        let pool = PgPool::connect(&url).await.unwrap();
        let (mut p, facts) = fixture().remove(0);
        p.source = "nowhere resorts";
        store::save_resort(&pool, &p, &facts).await.unwrap();
        let page = store::place(&pool, p.source, p.id).await.unwrap().unwrap();
        let map = store::resorts(&pool, [6.8, 45.3, 7.2, 45.6]).await.unwrap();
        let found = store::places_named(&pool, "tignes val d'isere", None, None, 3.0, 30).await.unwrap();
        store::drop_places_but(&pool, p.source, &[]).await.unwrap();
        assert_eq!((page["kind"].as_str(), page["resort"]["lifts"].as_i64()), (Some("resort"), Some(84)));
        let ours = |v: &Value| v["source"] == p.source;
        let on_map = map["features"].as_array().unwrap().iter().find(|f| ours(&f["properties"]));
        assert_eq!(on_map.and_then(|f| f["properties"]["km"].as_f64()), Some(221.0), "{map}");
        assert!(found.as_array().unwrap().iter().any(ours), "{found}");
    }
}
