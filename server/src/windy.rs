//! Windy Webcams API v3 (api.windy.com/webcams): webcams the world over, many in the Alps' resorts. Needs a key
//! (`WINDY_WEBCAMS_KEY`, free plan) and is left out without one. Its terms: an image only from the address the API
//! gives, which expires (10 minutes on the free plan), at its size or smaller, linked to the webcam's Windy page,
//! with "Webcams provided by windy.com" in sight beside them; the data not passed to anyone else.
use crate::geo::Bbox;
use crate::webcams::Webcam;
use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use serde_json::Value;

const API: &str = "https://api.windy.com/webcams/api/v3/webcams";
pub const SOURCE: &str = "windy";

/// The 50 most watched webcams in the box (the most the API gives at once).
pub async fn webcams(http: &reqwest::Client, key: &str, [w, s, e, n]: Bbox) -> Result<Vec<Webcam>> {
    let url = format!(
        "{API}?bbox={n},{e},{s},{w}&limit=50&include=images,location,urls&sortKey=popularity&sortDirection=desc"
    );
    let answer: Value =
        http.get(url).header("x-windy-api-key", key).send().await?.error_for_status()?.json().await?;
    parse(&answer).context("Windy's answer has no webcams")
}

pub fn parse(answer: &Value) -> Option<Vec<Webcam>> {
    Some(answer.get("webcams")?.as_array()?.iter().filter_map(webcam).collect())
}

fn webcam(c: &Value) -> Option<Webcam> {
    if c.get("status").and_then(Value::as_str) != Some("active") {
        return None;
    }
    let text = |p: &str| c.pointer(p).and_then(Value::as_str).map(str::to_string);
    let id = c.get("webcamId")?.as_i64()?.to_string();
    Some(Webcam {
        source: SOURCE,
        name: text("/title").unwrap_or_else(|| "Webcam".into()),
        lon: c.pointer("/location/longitude")?.as_f64()?,
        lat: c.pointer("/location/latitude")?.as_f64()?,
        ele: None,
        dir: None,
        fov: None,
        image: Some(text("/images/current/preview")?),
        time: text("/lastUpdatedOn").and_then(|t| t.parse::<DateTime<Utc>>().ok()),
        url: text("/urls/detail").unwrap_or_else(|| format!("https://www.windy.com/webcams/{id}")),
        id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn an_active_webcam_keeps_its_image_and_its_windy_page() {
        let answer = json!({"total": 2, "webcams": [
            {"webcamId": 1_179_853_135, "title": "Chamonix: Aiguille du Midi", "status": "active",
             "lastUpdatedOn": "2026-12-11T08:12:00.000Z", "location": {"latitude": 45.88, "longitude": 6.89},
             "images": {"current": {"preview": "https://imgproxy.windy.com/a.jpg?token=x"}},
             "urls": {"detail": "https://www.windy.com/webcams/1179853135"}},
            {"webcamId": 2, "title": "Gone", "status": "inactive", "location": {"latitude": 45.0, "longitude": 6.0}},
        ]});
        let cams = parse(&answer).unwrap();
        assert_eq!(cams.len(), 1);
        let c = &cams[0];
        assert_eq!((c.id.as_str(), c.lon, c.lat), ("1179853135", 6.89, 45.88));
        assert_eq!(c.image.as_deref(), Some("https://imgproxy.windy.com/a.jpg?token=x"));
        assert_eq!(c.url, "https://www.windy.com/webcams/1179853135");
        assert_eq!(c.time.unwrap().to_rfc3339(), "2026-12-11T08:12:00+00:00");
    }
}
