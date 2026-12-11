//! OpenStreetMap through Overpass (overpass-api.de): the webcams mappers have tagged with their page
//! (`contact:webcam`, `webcam`) in the Alps and the Pyrenees, once a day. ODbL: credited on the map. The pages are
//! other people's sites, so the app only links them and shows none of their images.
use crate::webcams::Webcam;
use anyhow::{Context, Result};
use serde_json::Value;

const OVERPASS: &str = "https://overpass-api.de/api/interpreter";
pub const SOURCE: &str = "osm";
/// The Alps, then the Pyrenees (south, west, north, east).
const QUERY: &str = r#"[out:json][timeout:180];
(
  nwr["contact:webcam"~"^https?://"](43.3,4.0,48.6,17.0);
  nwr["webcam"~"^https?://"](43.3,4.0,48.6,17.0);
  nwr["contact:webcam"~"^https?://"](42.0,-2.5,43.4,3.4);
  nwr["webcam"~"^https?://"](42.0,-2.5,43.4,3.4);
);
out tags center qt;"#;

pub async fn webcams(http: &reqwest::Client) -> Result<Vec<Webcam>> {
    let answer: Value = http
        .get(reqwest::Url::parse_with_params(OVERPASS, [("data", QUERY)])?)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    parse(&answer).context("Overpass answered no elements")
}

pub fn parse(answer: &Value) -> Option<Vec<Webcam>> {
    Some(answer.get("elements")?.as_array()?.iter().filter_map(webcam).collect())
}

fn webcam(e: &Value) -> Option<Webcam> {
    let tag = |k: &str| e.get("tags").and_then(|t| t.get(k)).and_then(Value::as_str);
    let url = tag("contact:webcam").or_else(|| tag("webcam")).filter(|u| u.starts_with("http"))?;
    // Weather beacons carry a link to their readings under the same tag; foto-webcam.eu's cameras come whole from
    // their own list.
    if tag("man_made") == Some("monitoring_station") || url.contains("foto-webcam.eu") {
        return None;
    }
    let (lon, lat) = match (e.get("lon"), e.get("center")) {
        (Some(lon), _) => (lon.as_f64()?, e.get("lat")?.as_f64()?),
        (None, Some(c)) => (c.get("lon")?.as_f64()?, c.get("lat")?.as_f64()?),
        _ => return None,
    };
    let degrees =
        |k: &str| tag(k).and_then(|d| d.trim().parse::<f64>().ok()).filter(|d| (0.0..=360.0).contains(d));
    Some(Webcam {
        source: SOURCE,
        id: format!("{}/{}", e.get("type")?.as_str()?, e.get("id")?.as_i64()?),
        name: tag("name").or_else(|| tag("operator")).unwrap_or("Webcam").to_string(),
        lon,
        lat,
        #[expect(clippy::cast_possible_truncation, reason = "an altitude in metres")]
        ele: tag("ele").and_then(|m| m.trim().parse::<f64>().ok()).map(|m| m.round() as i32),
        dir: degrees("camera:direction").or_else(|| degrees("direction")),
        fov: None,
        image: None,
        time: None,
        url: url.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_tagged_webcam_is_a_link_with_its_view_and_beacons_are_left_out() {
        let answer = json!({"elements": [
            {"type": "node", "id": 1, "lat": 45.9, "lon": 6.9, "tags": {"man_made": "surveillance",
             "contact:webcam": "https://www.skaping.com/chamonix/aiguille-du-midi", "name": "Aiguille du Midi",
             "ele": "3842", "camera:direction": "170"}},
            {"type": "way", "id": 2, "center": {"lat": 46.0, "lon": 7.0}, "tags": {"webcam": "http://example.ch/cam"}},
            {"type": "node", "id": 3, "lat": 45.0, "lon": 6.0, "tags": {"man_made": "monitoring_station",
             "contact:webcam": "https://pioupiou.com/fr/336"}},
            {"type": "node", "id": 4, "lat": 47.0, "lon": 11.0, "tags": {
             "contact:webcam": "https://www.foto-webcam.eu/webcam/zugspitze/"}},
            {"type": "node", "id": 5, "lat": 47.0, "lon": 11.0, "tags": {"contact:webcam": "yes"}},
        ]});
        let cams = parse(&answer).unwrap();
        assert_eq!(cams.len(), 2);
        let midi = &cams[0];
        assert_eq!((midi.name.as_str(), midi.ele, midi.dir), ("Aiguille du Midi", Some(3842), Some(170.0)));
        assert_eq!((midi.image.as_ref(), midi.id.as_str()), (None, "node/1"));
        assert_eq!((cams[1].lon, cams[1].lat, cams[1].name.as_str()), (7.0, 46.0, "Webcam"));
    }
}
