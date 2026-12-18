//! Snow depth measured at stations, from four networks' open data: SLF's IMIS stations in Switzerland, Land Tirol's,
//! the Province of Bolzano's in South Tyrol and Meteotrentino's snow fields in Trentino. Each list is read again every
//! 30 minutes in the background and kept in memory, so one reading answers every visitor; a request takes the
//! stations in its box.
use crate::geo::Bbox;
use crate::webcams::{HTTP, List, current, keep};
use crate::{meteotrentino, slf, south_tyrol, tirol};
use chrono::{DateTime, TimeDelta, Utc};
use serde::Serialize;
use serde_json::{Value, json};
use std::sync::{LazyLock, Once};
use std::time::Duration;
use tokio::sync::watch;

/// A station's latest snow depth, as the app shows it (`Station` in snow.ts).
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Station {
    /// The network that measured it: "slf", "tirol", "south-tyrol" or "trentino".
    pub source: &'static str,
    pub name: String,
    pub lon: f64,
    pub lat: f64,
    pub ele: Option<i32>,
    /// Snow on the ground, in cm.
    pub depth: f64,
    /// How much it changed over the 24 hours before, in cm; None when the network gives no reading a day earlier.
    pub change: Option<f64>,
    /// When it was measured.
    pub at: DateTime<Utc>,
}

static SLF: LazyLock<List<Station>> = LazyLock::new(|| watch::channel(None).0);
static TIROL: LazyLock<List<Station>> = LazyLock::new(|| watch::channel(None).0);
static SOUTH_TYROL: LazyLock<List<Station>> = LazyLock::new(|| watch::channel(None).0);
static TRENTINO: LazyLock<List<Station>> = LazyLock::new(|| watch::channel(None).0);
static STARTED: Once = Once::new();
const EVERY: Duration = Duration::from_mins(30);

/// Every station in the box, as GeoJSON points.
pub async fn in_box(b: Bbox) -> Value {
    STARTED.call_once(|| {
        keep(&SLF, EVERY, "SLF stations", || slf::stations(&HTTP));
        keep(&TIROL, EVERY, "Tirol stations", || tirol::stations(&HTTP));
        keep(&SOUTH_TYROL, EVERY, "South Tyrol stations", || south_tyrol::stations(&HTTP));
        keep(&TRENTINO, EVERY, "Meteotrentino stations", || meteotrentino::stations(&HTTP));
    });
    let lists = tokio::join!(current(&SLF), current(&TIROL), current(&SOUTH_TYROL), current(&TRENTINO));
    let inside = |s: &&Station| (b[0]..=b[2]).contains(&s.lon) && (b[1]..=b[3]).contains(&s.lat);
    let features: Vec<Value> = [lists.0, lists.1, lists.2, lists.3]
        .iter()
        .flat_map(|list| list.iter().filter(inside))
        .map(|s| json!({ "type": "Feature", "geometry": { "type": "Point", "coordinates": [s.lon, s.lat] }, "properties": s }))
        .collect();
    json!({ "type": "FeatureCollection", "features": features })
}

/// The change over a day from a station's readings: its depth now less the reading nearest a day before, if one
/// lies within an hour of it.
pub fn day_change(readings: &[(DateTime<Utc>, f64)], at: DateTime<Utc>, depth: f64) -> Option<f64> {
    let before = at - TimeDelta::hours(24);
    let (_, then) = readings
        .iter()
        .filter(|(t, _)| (*t - before).abs() <= TimeDelta::hours(1))
        .min_by_key(|(t, _)| (*t - before).abs())?;
    Some(depth - then)
}

/// A depth as a station sends it, in cm: a sensor reads a few cm below zero on bare ground, and nothing in the Alps
/// lies deeper than 15 m.
pub fn depth(cm: f64) -> Option<f64> {
    (cm.is_finite() && cm < 1500.0).then(|| cm.max(0.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(s: &str) -> DateTime<Utc> {
        s.parse().unwrap()
    }

    #[test]
    fn the_change_is_taken_from_the_reading_nearest_a_day_before() {
        let readings = [
            (t("2026-12-17T10:30:00Z"), 70.0),
            (t("2026-12-17T11:00:00Z"), 72.0),
            (t("2026-12-18T11:00:00Z"), 80.0),
        ];
        assert_eq!(day_change(&readings, t("2026-12-18T11:00:00Z"), 80.0), Some(8.0));
    }

    #[test]
    fn no_change_without_a_reading_near_a_day_before() {
        let readings = [(t("2026-12-18T05:00:00Z"), 70.0), (t("2026-12-18T11:00:00Z"), 80.0)];
        assert_eq!(day_change(&readings, t("2026-12-18T11:00:00Z"), 80.0), None);
    }

    #[test]
    fn a_depth_below_zero_is_bare_ground_and_an_absurd_one_is_left_out() {
        assert_eq!(depth(-3.0), Some(0.0));
        assert_eq!(depth(51.5), Some(51.5));
        assert_eq!(depth(9999.0), None);
        assert_eq!(depth(f64::NAN), None);
    }
}
