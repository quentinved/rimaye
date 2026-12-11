//! foto-webcam.eu: some 300 high-resolution cameras in the Eastern Alps (Austria, Bavaria, South Tyrol,
//! Switzerland), with where each stands, which way it looks and when it last took a picture, in the list its own
//! map reads. Each camera's info page allows showing its current image live, at a size it serves, neither stretched
//! nor cropped, if a click on it opens the camera's page and www.foto-webcam.eu is named as the source.
//! Partner cameras (other sites' cameras on its map) are left out: their own sites' terms apply.
use crate::webcams::Webcam;
use anyhow::{Context, Result};
use chrono::DateTime;
use serde_json::Value;

const LIST: &str = "https://www.foto-webcam.eu/webcam/include/metadata.php";
pub const SOURCE: &str = "foto-webcam";

pub async fn webcams(http: &reqwest::Client) -> Result<Vec<Webcam>> {
    let all: Value = http.get(LIST).send().await?.error_for_status()?.json().await?;
    parse(&all).context("foto-webcam.eu's list has no cameras")
}

/// The cameras of the list that are online, foto-webcam.eu's own.
pub fn parse(all: &Value) -> Option<Vec<Webcam>> {
    Some(all.get("cams")?.as_array()?.iter().filter_map(camera).collect())
}

fn camera(c: &Value) -> Option<Webcam> {
    let yes = |k: &str| c.get(k).and_then(Value::as_bool).unwrap_or(false);
    if yes("partner") || yes("offline") || yes("hidden") {
        return None;
    }
    let text = |k: &str| c.get(k).and_then(Value::as_str).map(str::to_string);
    let num = |k: &str| c.get(k).and_then(Value::as_f64);
    let id = text("id")?;
    Some(Webcam {
        source: SOURCE,
        name: text("title").or_else(|| text("name")).unwrap_or_else(|| id.clone()),
        lon: num("longitude")?,
        lat: num("latitude")?,
        #[expect(clippy::cast_possible_truncation, reason = "an altitude in metres")]
        ele: num("elevation").filter(|&e| e > 0.0).map(|e| e.round() as i32),
        dir: num("direction"),
        fov: num("sector"),
        // 400 px wide: the size the app shows it at, one of those the camera serves.
        image: Some(format!("https://www.foto-webcam.eu/webcam/{id}/current/400.jpg")),
        time: c.get("modtime").and_then(Value::as_i64).and_then(|t| DateTime::from_timestamp(t, 0)),
        url: format!("https://www.foto-webcam.eu/webcam/{id}/"),
        id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn list() -> Value {
        json!({"cams": [
            {"id": "zugspitze", "name": "Zugspitze Gipfel", "title": "Wetterwarte Zugspitze - Blick über den Gipfel nach Osten",
             "offline": false, "hidden": false, "partner": false, "modtime": 1_796_949_034, "latitude": 47.42083,
             "longitude": 10.98473, "elevation": 2962, "direction": 80, "sector": 63,
             "imgurl": "https://www.foto-webcam.eu/webcam/zugspitze/current/400.jpg"},
            {"id": "amlach", "partner": true, "latitude": 46.8, "longitude": 12.7,
             "imgurl": "https://www.megacam.at/webcam/amlach/current/400.jpg"},
            {"id": "dark", "offline": true, "latitude": 47.0, "longitude": 11.0},
        ]})
    }

    #[test]
    fn a_camera_keeps_its_place_its_view_and_the_time_of_its_picture() {
        let cams = parse(&list()).unwrap();
        let z = &cams[0];
        assert_eq!(z.name, "Wetterwarte Zugspitze - Blick über den Gipfel nach Osten");
        assert_eq!((z.ele, z.dir, z.fov), (Some(2962), Some(80.0), Some(63.0)));
        assert_eq!(z.image.as_deref(), Some("https://www.foto-webcam.eu/webcam/zugspitze/current/400.jpg"));
        assert_eq!(z.url, "https://www.foto-webcam.eu/webcam/zugspitze/");
        assert_eq!(z.time.unwrap().to_rfc3339(), "2026-12-11T00:30:34+00:00");
    }

    #[test]
    fn partner_and_offline_cameras_are_left_out() {
        assert_eq!(parse(&list()).unwrap().len(), 1);
    }
}
