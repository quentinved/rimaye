//! SLF (WSL Institute for Snow and Avalanche Research): the automatic IMIS stations of the Swiss Alps, from its
//! measurement API (measurement-api.slf.ch, no key; its terms are the SLF data service's). CC BY 4.0, with "a clearly
//! visible reference to the data source", in a digital product a link to www.slf.ch. Raw data, not always checked.
//! The API sends no CORS header, and SLF asks that its services not be overloaded: the server reads it every 30
//! minutes for everyone (snow_stations.rs).
use crate::snow_stations::{Station, day_change, depth};
use anyhow::Result;
use chrono::{DateTime, Utc};
use serde_json::Value;
use std::collections::HashMap;

const STATIONS: &str = "https://measurement-api.slf.ch/public/api/imis/stations";
/// Every station's readings of the last 24 hours, one each half hour (some 3 MB).
const MEASUREMENTS: &str = "https://measurement-api.slf.ch/public/api/imis/measurements";
pub const SOURCE: &str = "slf";

pub async fn stations(http: &reqwest::Client) -> Result<Vec<Station>> {
    let get = |url: &'static str| async move {
        http.get(url).send().await?.error_for_status()?.json::<Value>().await
    };
    let (list, readings) = tokio::try_join!(get(STATIONS), get(MEASUREMENTS))?;
    Ok(parse(&list, &readings))
}

/// The stations that measured a snow depth in the last 24 hours, each with its latest.
pub fn parse(list: &Value, readings: &Value) -> Vec<Station> {
    let mut by: HashMap<&str, Vec<(DateTime<Utc>, f64)>> = HashMap::new();
    for r in readings.as_array().into_iter().flatten() {
        let at = r["measure_date"].as_str().and_then(|t| t.parse().ok());
        if let (Some(code), Some(at), Some(hs)) =
            (r["station_code"].as_str(), at, r["HS"].as_f64().and_then(depth))
        {
            by.entry(code).or_default().push((at, hs));
        }
    }
    let station = |s: &Value| {
        let readings = by.get(s["code"].as_str()?)?;
        let &(at, depth) = readings.iter().max_by_key(|(t, _)| *t)?;
        Some(Station {
            source: SOURCE,
            name: s["label"].as_str()?.to_string(),
            lon: s["lon"].as_f64()?,
            lat: s["lat"].as_f64()?,
            #[expect(clippy::cast_possible_truncation, reason = "an altitude in metres")]
            ele: s["elevation"].as_f64().map(|e| e.round() as i32),
            depth,
            change: day_change(readings, at, depth),
            at,
        })
    };
    list.as_array().into_iter().flatten().filter_map(station).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_station_gives_its_latest_depth_and_the_change_since_a_day_before() {
        let list = json!([
            {"code": "DAV2", "label": "Bärentälli", "lon": 9.82, "lat": 46.70, "elevation": 2558.0, "type": "SNOW_FLAT"},
            {"code": "VSC1", "label": "Piz San Jon Dadaint", "lon": 10.34, "lat": 46.75, "elevation": 3092.0, "type": "WIND"},
        ]);
        let readings = json!([
            {"station_code": "DAV2", "measure_date": "2026-12-17T11:00:00Z", "HS": 77.8},
            {"station_code": "DAV2", "measure_date": "2026-12-18T11:00:00Z", "HS": 85.3},
            {"station_code": "DAV2", "measure_date": "2026-12-18T10:30:00Z", "HS": 85.0},
            {"station_code": "VSC1", "measure_date": "2026-12-18T11:00:00Z", "HS": null},
        ]);
        let got = parse(&list, &readings);
        assert_eq!(got.len(), 1, "a wind station measures no snow");
        let s = &got[0];
        assert_eq!((s.name.as_str(), s.ele, s.depth), ("Bärentälli", Some(2558), 85.3));
        assert!((s.change.unwrap() - 7.5).abs() < 1e-9);
        assert_eq!(s.at.to_rfc3339(), "2026-12-18T11:00:00+00:00");
    }
}
