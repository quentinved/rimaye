//! The Autonomous Province of Bolzano's weather stations in South Tyrol, from its meteo open data
//! ("Misure meteo e idrografiche" on data.civis.bz.it, no key): CC0, no credit required; the app names the
//! Province's weather service anyway. Some 26 stations measure the snow depth (sensor HS); how it changed over a
//! day comes from each one's last 24 hours, one call a station.
use crate::snow_stations::{Station, day_change, depth};
use anyhow::Result;
use chrono::{DateTime, NaiveDateTime, TimeDelta, Utc};
use serde_json::Value;

const API: &str = "https://geoservices.buergernetz.bz.it/services/meteo/v1";
pub const SOURCE: &str = "south-tyrol";

pub async fn stations(http: &reqwest::Client) -> Result<Vec<Station>> {
    let get =
        |url: String| async move { http.get(url).send().await?.error_for_status()?.json::<Value>().await };
    let list = get(format!("{API}/stations")).await?;
    let sensors = get(format!("{API}/sensors?sensor_code=HS")).await?;
    let mut out = vec![];
    for code in sensors.as_array().into_iter().flatten().filter_map(|s| s["SCODE"].as_str()) {
        // Without a start, the series is the last 24 hours, newest first. One that fails leaves its station out.
        if let Ok(series) = get(format!("{API}/timeseries?station_code={code}&sensor_code=HS")).await {
            out.extend(parse(&list, code, &series));
        }
    }
    Ok(out)
}

/// A station of the list, with the latest depth of its series and the change since a day before.
pub fn parse(list: &Value, code: &str, series: &Value) -> Option<Station> {
    let s = &list["features"].as_array()?.iter().find(|f| f["properties"]["SCODE"] == code)?["properties"];
    let readings: Vec<(DateTime<Utc>, f64)> = series
        .as_array()?
        .iter()
        .filter_map(|r| Some((when(r["DATE"].as_str()?)?, r["VALUE"].as_f64().and_then(depth)?)))
        .collect();
    let &(at, depth) = readings.iter().max_by_key(|(t, _)| *t)?;
    let (de, it) = (s["NAME_D"].as_str()?, s["NAME_I"].as_str().unwrap_or_default());
    Some(Station {
        source: SOURCE,
        // Both names, as the Province writes them: "Sulden Madritsch / Solda Madriccio".
        name: if it.is_empty() || it == de { de.to_string() } else { format!("{de} / {it}") },
        lon: s["LONG"].as_f64()?,
        lat: s["LAT"].as_f64()?,
        #[expect(clippy::cast_possible_truncation, reason = "an altitude in metres")]
        ele: s["ALT"].as_f64().map(|e| e.round() as i32),
        depth,
        change: day_change(&readings, at, depth),
        at,
    })
}

/// A time as the Province writes it, in the Alps' own zone: "2026-12-18T11:10:00CET", "…CEST" in summer.
fn when(s: &str) -> Option<DateTime<Utc>> {
    let (local, hours) =
        s.strip_suffix("CEST").map(|l| (l, 2)).or_else(|| s.strip_suffix("CET").map(|l| (l, 1)))?;
    Some(
        (NaiveDateTime::parse_from_str(local, "%Y-%m-%dT%H:%M:%S").ok()? - TimeDelta::hours(hours)).and_utc(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_station_gives_its_latest_depth_both_its_names_and_its_change_over_a_day() {
        let list = json!({"features": [
            {"properties": {"SCODE": "06090SF", "NAME_D": "Sulden Madritsch", "NAME_I": "Solda Madriccio",
                            "ALT": 2825.0, "LONG": 10.6144, "LAT": 46.4938}},
        ]});
        let series = json!([
            {"DATE": "2026-12-18T11:20:00CET", "VALUE": 42.4},
            {"DATE": "2026-12-18T11:10:00CET", "VALUE": 42.0},
            {"DATE": "2026-12-17T11:30:00CET", "VALUE": 39.3},
        ]);
        let s = parse(&list, "06090SF", &series).unwrap();
        assert_eq!(
            (s.name.as_str(), s.ele, s.depth),
            ("Sulden Madritsch / Solda Madriccio", Some(2825), 42.4)
        );
        assert!((s.change.unwrap() - 3.1).abs() < 1e-9);
        assert_eq!(s.at.to_rfc3339(), "2026-12-18T10:20:00+00:00");
    }

    #[test]
    fn summer_time_is_an_hour_further_from_utc() {
        assert_eq!(when("2026-07-01T12:00:00CEST").unwrap().to_rfc3339(), "2026-07-01T10:00:00+00:00");
        assert_eq!(when("2026-07-01T12:00:00"), None);
    }
}
