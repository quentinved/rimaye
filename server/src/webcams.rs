//! Webcams in view, from three sources: foto-webcam.eu's own cameras (their list every 10 minutes), Windy's
//! webcams (asked per view, with a key) and the webcam pages OpenStreetMap links (once a day). The lists are kept
//! in memory, read again from the first time someone asks: nothing here is worth a table.
// shortcut: the lists live in the server's memory and are read again after a restart; store them when a second
// server shares the work.
use crate::geo::Bbox;
use crate::{foto_webcam, osm, windy};
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, LazyLock, Once};
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, watch};
use tracing::warn;

/// A webcam as the app shows it (`Webcam` in webcams.ts).
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Webcam {
    pub source: &'static str,
    pub id: String,
    pub name: String,
    pub lon: f64,
    pub lat: f64,
    pub ele: Option<i32>,
    /// Which way it looks, in degrees from north, and how wide it sees, in degrees, when its source says.
    pub dir: Option<f64>,
    pub fov: Option<f64>,
    /// Its latest image, when the source lets the app show it; None: the app only links its page.
    pub image: Option<String>,
    /// When that image was taken.
    pub time: Option<DateTime<Utc>>,
    /// Its own page, which every image of it links to, as each source asks.
    pub url: String,
}

type Kept = (Instant, Arc<Vec<Webcam>>);
/// A list read again in the background, None until its first reading.
pub type List<T> = watch::Sender<Option<Arc<Vec<T>>>>;

static FOTO: LazyLock<List<Webcam>> = LazyLock::new(|| watch::channel(None).0);
static OSM: LazyLock<List<Webcam>> = LazyLock::new(|| watch::channel(None).0);
static STARTED: Once = Once::new();
/// Windy's answers by view, kept less than its image addresses live (10 minutes on the free plan).
static WINDY: LazyLock<Mutex<HashMap<String, Kept>>> = LazyLock::new(Mutex::default);
const WINDY_KEPT: Duration = Duration::from_mins(5);
/// Views kept at most (some 15 KB each), and Windy calls a minute for the whole site.
const WINDY_VIEWS: usize = 2000;
const WINDY_PER_MINUTE: u32 = 30;
static WINDY_BUDGET: LazyLock<Mutex<(Instant, u32)>> = LazyLock::new(|| Mutex::new((Instant::now(), 0)));

pub static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .user_agent(concat!("versant/", env!("CARGO_PKG_VERSION"), " (+https://versant.quentinvedrenne.com)"))
        .timeout(Duration::from_mins(3))
        .build()
        .expect("http client")
});

/// Reads a list again every `every`. After a failure it tries again a minute later, then twice as long each time,
/// never past `every`: Overpass bans a heavy query sent every minute. A list never read is empty meanwhile, so no
/// request waits for it.
pub fn keep<T: Send + Sync + 'static, F: Future<Output = anyhow::Result<Vec<T>>> + Send>(
    list: &'static List<T>,
    every: Duration,
    name: &'static str,
    read: impl Fn() -> F + Send + 'static,
) {
    tokio::spawn(async move {
        let mut retry = Duration::from_mins(1);
        loop {
            let wait = match read().await {
                Ok(items) => {
                    list.send_replace(Some(Arc::new(items)));
                    retry = Duration::from_mins(1);
                    every
                }
                Err(e) => {
                    warn!(error = %e, "{name}");
                    if list.borrow().is_none() {
                        list.send_replace(Some(Arc::default()));
                    }
                    let wait = retry;
                    retry = (retry * 2).min(every);
                    wait
                }
            };
            tokio::time::sleep(wait).await;
        }
    });
}

/// What a list holds now. The first visitor after a start waits a few seconds for it.
pub async fn current<T>(list: &'static List<T>) -> Arc<Vec<T>> {
    let mut rx = list.subscribe();
    let _ = tokio::time::timeout(Duration::from_secs(4), rx.wait_for(Option::is_some)).await;
    rx.borrow().clone().unwrap_or_default()
}

/// Windy's webcams in a box, the box first widened to a 0.2° grid so that nearby views share one answer.
async fn windy_in(key: &str, b: Bbox) -> Arc<Vec<Webcam>> {
    let snap = |v: f64, up: bool| (if up { (v * 5.0).ceil() } else { (v * 5.0).floor() }) / 5.0;
    let wide = [snap(b[0], false), snap(b[1], false), snap(b[2], true), snap(b[3], true)];
    let at = format!("{wide:?}");
    if let Some((when, cams)) = WINDY.lock().await.get(&at)
        && when.elapsed() < WINDY_KEPT
    {
        return cams.clone();
    }
    {
        // The free plan's quota is the owner's: a crawler walking the map must not spend it.
        let mut budget = WINDY_BUDGET.lock().await;
        if budget.0.elapsed() >= Duration::from_mins(1) {
            *budget = (Instant::now(), 0);
        }
        if budget.1 >= WINDY_PER_MINUTE {
            return Arc::default();
        }
        budget.1 += 1;
    }
    // A slow Windy leaves its cameras out rather than the whole answer.
    let answer = tokio::time::timeout(Duration::from_secs(5), windy::webcams(&HTTP, key, wide)).await;
    let cams = Arc::new(match answer {
        Ok(Ok(cams)) => cams,
        Ok(Err(e)) => {
            warn!(error = %e, "windy webcams");
            vec![]
        }
        Err(_) => {
            warn!("windy webcams: no answer in 5 s");
            vec![]
        }
    });
    let mut kept = WINDY.lock().await;
    kept.retain(|_, (when, _)| when.elapsed() < WINDY_KEPT);
    if kept.len() >= WINDY_VIEWS {
        return cams;
    }
    kept.insert(at, (Instant::now(), cams.clone()));
    cams
}

/// Every webcam in the box, as GeoJSON points: foto-webcam.eu's first, then Windy's, then OpenStreetMap's links,
/// one camera kept where two sources place theirs within 150 m.
pub async fn in_box(b: Bbox, windy_key: Option<&str>) -> Value {
    STARTED.call_once(|| {
        keep(&FOTO, Duration::from_mins(10), "foto-webcam webcams", || foto_webcam::webcams(&HTTP));
        keep(&OSM, Duration::from_hours(24), "OpenStreetMap webcams", || osm::webcams(&HTTP));
    });
    let windy = async {
        match windy_key {
            Some(key) => windy_in(key, b).await,
            None => Arc::default(),
        }
    };
    let (foto, windy, osm) = tokio::join!(current(&FOTO), windy, current(&OSM));
    let inside = |c: &&Webcam| (b[0]..=b[2]).contains(&c.lon) && (b[1]..=b[3]).contains(&c.lat);
    let all = foto.iter().filter(inside).chain(windy.iter().filter(inside)).chain(osm.iter().filter(inside));
    let features: Vec<Value> = merge(all.cloned())
        .into_iter()
        .map(|c| {
            json!({
                "type": "Feature",
                "geometry": { "type": "Point", "coordinates": [c.lon, c.lat] },
                "properties": c,
            })
        })
        .collect();
    json!({ "type": "FeatureCollection", "features": features })
}

/// The cameras in the order given, less any within 150 m of one kept before it: the same camera listed by two
/// sources, the first one's kept.
pub fn merge(cams: impl IntoIterator<Item = Webcam>) -> Vec<Webcam> {
    let mut kept: Vec<Webcam> = vec![];
    for c in cams {
        if !kept.iter().any(|k| metres(k, &c) < 150.0) {
            kept.push(c);
        }
    }
    kept
}

/// The distance between two cameras, flat: exact enough under a kilometre.
fn metres(a: &Webcam, b: &Webcam) -> f64 {
    let x = (a.lon - b.lon).to_radians() * f64::midpoint(a.lat, b.lat).to_radians().cos();
    let y = (a.lat - b.lat).to_radians();
    x.hypot(y) * 6_371_000.0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cam(source: &'static str, id: &str, lon: f64, lat: f64) -> Webcam {
        Webcam {
            source,
            id: id.into(),
            name: id.into(),
            lon,
            lat,
            ele: None,
            dir: None,
            fov: None,
            image: None,
            time: None,
            url: format!("https://example.org/{id}"),
        }
    }

    #[test]
    fn a_camera_two_sources_list_is_kept_once_from_the_first() {
        let kept = merge([
            cam("foto-webcam", "a", 11.0, 47.0),
            cam("windy", "b", 11.001, 47.0005),
            cam("osm", "c", 11.01, 47.0),
        ]);
        let ids: Vec<&str> = kept.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids, ["a", "c"]);
    }
}
