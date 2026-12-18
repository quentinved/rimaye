//! Land Tirol's weather stations (its avalanche and hydrographic services), the file the avalanche service publishes
//! every hour as open data ("Wetterstationsdaten Tirol" on data.gv.at): CC BY 4.0, credit "Land Tirol". The same
//! stations avalanche.report shows. Each gives its snow depth and how much it changed since the day before.
use crate::snow_stations::{Station, depth};
use anyhow::Result;
use serde_json::Value;

const FILE: &str = "https://wiski.tirol.gv.at/lawine/produkte/ogd.geojson";
pub const SOURCE: &str = "tirol";

pub async fn stations(http: &reqwest::Client) -> Result<Vec<Station>> {
    Ok(parse(&http.get(FILE).send().await?.error_for_status()?.json().await?))
}

/// The stations of the file that measure snow.
pub fn parse(file: &Value) -> Vec<Station> {
    let station = |f: &Value| {
        let p = &f["properties"];
        let at = &f["geometry"]["coordinates"];
        Some(Station {
            source: SOURCE,
            name: p["name"].as_str()?.to_string(),
            lon: at[0].as_f64()?,
            lat: at[1].as_f64()?,
            #[expect(clippy::cast_possible_truncation, reason = "an altitude in metres")]
            ele: at[2].as_f64().map(|e| e.round() as i32),
            depth: p["HS"].as_f64().and_then(depth)?,
            change: p["HSD24"].as_f64(),
            at: p["date"].as_str()?.parse().ok()?,
        })
    };
    file["features"].as_array().into_iter().flatten().filter_map(station).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_station_that_measures_snow_gives_its_depth_and_its_change_over_a_day() {
        let file = json!({"type": "FeatureCollection", "features": [
            {"geometry": {"type": "Point", "coordinates": [11.75, 47.18, 2020.0]},
             "properties": {"name": "Lämmerbichlalm", "HS": 51.5, "HSD24": 0.482, "date": "2026-12-18T11:10:00+01:00"}},
            {"geometry": {"type": "Point", "coordinates": [11.13, 47.24, 2419.0]},
             "properties": {"name": "Inzing Brechten", "LT": -0.4, "date": "2026-12-18T11:00:00+01:00"}},
        ]});
        let got = parse(&file);
        assert_eq!(got.len(), 1, "a station without a snow sensor is left out");
        let s = &got[0];
        assert_eq!(
            (s.name.as_str(), s.ele, s.depth, s.change),
            ("Lämmerbichlalm", Some(2020), 51.5, Some(0.482))
        );
        assert_eq!(s.at.to_rfc3339(), "2026-12-18T10:10:00+00:00");
    }
}
