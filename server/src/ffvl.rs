//! FFVL's flying sites (France), the file it republishes daily on data.gouv.fr: one request, no key.
//! Licence Ouverte 2.0 (Etalab): free reuse, commercial too, crediting FFVL. The web app reads the same file for
//! Fly; the server keeps the take-offs and landings that hike & fly needs, with the walk up their sheets describe.
use crate::store::{FlyingSite, SiteUse};
use anyhow::{Context, Result};
use serde_json::Value;
use std::time::Duration;

const SITES: &str = "https://www.data.gouv.fr/api/1/datasets/r/4375c95d-cf26-4e71-b72d-2e09be5a0e36";
pub const SOURCE: &str = "ffvl";

/// Every flying site in FFVL's file.
pub async fn sites() -> Result<Vec<FlyingSite>> {
    let http = reqwest::Client::builder()
        .user_agent(concat!(
            "versant-sync/",
            env!("CARGO_PKG_VERSION"),
            " (+https://versant.quentinvedrenne.com)"
        ))
        .timeout(Duration::from_mins(2))
        .build()?;
    let all: Value = http.get(SITES).send().await?.error_for_status()?.json().await?;
    parse(&all).context("FFVL's file is not a list of sites")
}

/// The take-offs and landings of FFVL's file. A site that is both is kept as a take-off; training slopes, winch
/// sites and the sites where flying is forbidden are left out.
pub fn parse(all: &Value) -> Option<Vec<FlyingSite>> {
    Some(all.as_array()?.iter().filter_map(site).collect())
}

fn text(v: &Value, k: &str) -> Option<String> {
    let t = match v.get(k)? {
        Value::String(s) => s.trim().to_string(),
        Value::Number(n) => n.to_string(),
        _ => return None,
    };
    (!t.is_empty()).then_some(t)
}

fn num<T: std::str::FromStr>(v: &Value, k: &str) -> Option<T> {
    text(v, k)?.parse().ok()
}

/// "L'ESSARD - SAINT CLAUDE" as a name is written: L'Essard - Saint Claude.
fn title_case(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut word_start = true;
    for c in s.chars() {
        if word_start {
            out.extend(c.to_uppercase());
        } else {
            out.extend(c.to_lowercase());
        }
        word_start = !c.is_alphanumeric();
    }
    out
}

/// "SO;O;NO" in English letters: SW, W, NW.
fn sectors(v: &Value, k: &str) -> Vec<String> {
    let Some(list) = text(v, k) else { return vec![] };
    list.split(';').map(|s| s.trim().to_uppercase().replace('O', "W")).filter(|s| !s.is_empty()).collect()
}

fn site(v: &Value) -> Option<FlyingSite> {
    let functions = text(v, "flying_functions_text").unwrap_or_default();
    let usage = if functions.contains("décollage") {
        SiteUse::Takeoff
    } else if functions.contains("atterrissage") {
        SiteUse::Landing
    } else {
        return None;
    };
    if text(v, "status").as_deref() == Some("interdit") {
        return None;
    }
    let (lon, lat): (f64, f64) = (num(v, "longitude")?, num(v, "latitude")?);
    if !(-180.0..=180.0).contains(&lon) || !(-90.0..=90.0).contains(&lat) || (lon == 0.0 && lat == 0.0) {
        return None;
    }
    let id: i64 = num(v, "suid")?;
    Some(FlyingSite {
        source: SOURCE,
        id,
        usage,
        name: title_case(&text(v, "toponym").or_else(|| text(v, "city")).unwrap_or_default()),
        lon,
        lat,
        elevation: num(v, "altitude").filter(|&a: &i32| a > 0),
        wind_ok: sectors(v, "wind_orientations_ok"),
        wind_bad: sectors(v, "wind_orientations_nok"),
        walk: text(v, "hike_and_fly_description").map(|t| t.replace("\r\n", "\n")),
        minutes: num(v, "walking_time_from_parking_minutes").filter(|&m: &i32| m > 0),
        group: num(v, "terrain_structure_id"),
        status: text(v, "status").filter(|s| s != "actif"),
        url: format!("https://federation.ffvl.fr/terrain/{id}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn file() -> Value {
        json!([
            {"suid": 54, "toponym": "SEPTMONCEL", "flying_functions_text": "décollage", "latitude": 46.371,
             "longitude": 5.8984, "altitude": 1027, "status": "actif", "wind_orientations_ok": "SO;O;NO",
             "wind_orientations_nok": "NE;E", "hike_and_fly_description": "Par le chemin des Moines.\r\n500 m.",
             "walking_time_from_parking_minutes": 0, "terrain_structure_id": 635},
            {"suid": 55, "toponym": "L'ESSARD", "flying_functions_text": "atterrissage", "latitude": "46.36",
             "longitude": "5.87", "altitude": "540", "status": "actif_autorisation_systematique_requise",
             "walking_time_from_parking_minutes": 5, "terrain_structure_id": "635"},
            {"suid": 56, "toponym": "Pente", "flying_functions_text": "pente-école", "latitude": 46.0, "longitude": 5.0},
            {"suid": 57, "toponym": "Fermé", "flying_functions_text": "décollage", "latitude": 46.0, "longitude": 5.0,
             "status": "interdit"},
            {"suid": 58, "toponym": "Nulle part", "flying_functions_text": "décollage", "latitude": 0, "longitude": 0}
        ])
    }

    #[test]
    fn a_take_off_keeps_its_winds_in_english_letters_and_the_walk_its_sheet_describes() {
        let sites = parse(&file()).unwrap();
        let t = &sites[0];
        assert_eq!(
            (t.id, t.usage, t.name.as_str(), t.elevation),
            (54, SiteUse::Takeoff, "Septmoncel", Some(1027))
        );
        assert_eq!(t.wind_ok, ["SW", "W", "NW"]);
        assert_eq!(t.wind_bad, ["NE", "E"]);
        assert_eq!(t.walk.as_deref(), Some("Par le chemin des Moines.\n500 m."));
        assert_eq!((t.minutes, t.group, t.status.as_deref()), (None, Some(635), None));
        assert_eq!(t.url, "https://federation.ffvl.fr/terrain/54");
    }

    #[test]
    fn names_in_capitals_are_written_as_names() {
        assert_eq!(title_case("L'ESSARD - SAINT CLAUDE"), "L'Essard - Saint Claude");
        assert_eq!(title_case("ÉCHALLON"), "Échallon");
    }

    #[test]
    fn numbers_sent_as_text_read_the_same_and_a_restriction_is_kept() {
        let l = &parse(&file()).unwrap()[1];
        assert_eq!(
            (l.usage, l.elevation, l.minutes, l.group),
            (SiteUse::Landing, Some(540), Some(5), Some(635))
        );
        assert_eq!(l.status.as_deref(), Some("actif_autorisation_systematique_requise"));
    }

    #[test]
    fn training_slopes_forbidden_sites_and_sites_nowhere_are_left_out() {
        let ids: Vec<i64> = parse(&file()).unwrap().iter().map(|s| s.id).collect();
        assert_eq!(ids, [54, 55]);
    }
}
