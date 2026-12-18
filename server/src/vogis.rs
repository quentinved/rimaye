//! VoGIS, Land Vorarlberg's geodata: the wildlife rest zones its hunting law sets (some fifty), for the map's
//! wildlife layer and a line's page. Its WFS sends no cross-origin header, so the browser asks us
//! (`/api/wildlife/vorarlberg`) and we pass its GeoJSON on, kept a day. Open government data, CC BY 4.0 (the
//! dataset's record links Vorarlberg's OGD terms): credit "Land Vorarlberg – data.vorarlberg.gv.at". No key.
use crate::api::ApiError;
use axum::Json;
use axum::http::StatusCode;
use serde_json::Value;
use std::sync::LazyLock;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;
use tracing::error;

const WFS: &str = "https://vogis.cnv.at/geoserver/vogis/wildruhezone/ows?service=WFS&version=2.0.0\
    &request=GetFeature&typeNames=wildruhezone&outputFormat=application/json&srsName=EPSG:4326";
/// The zones change a few times a year, by decree.
const KEEP: Duration = Duration::from_hours(24);

static KEPT: LazyLock<Mutex<Option<(Instant, Value)>>> = LazyLock::new(Mutex::default);
static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .user_agent(concat!("versant/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(20))
        .build()
        .expect("http client")
});

/// Every rest zone of Vorarlberg, as VoGIS gives them (a GeoJSON feature collection). When VoGIS does not answer,
/// the copy kept last, however old.
pub async fn zones() -> Result<Json<Value>, ApiError> {
    let mut kept = KEPT.lock().await;
    if let Some((at, zones)) = kept.as_ref()
        && at.elapsed() < KEEP
    {
        return Ok(Json(zones.clone()));
    }
    match fetch().await {
        Ok(zones) => {
            *kept = Some((Instant::now(), zones.clone()));
            Ok(Json(zones))
        }
        Err(e) => {
            error!(error = %e, "vogis wildlife zones");
            kept.as_ref()
                .map(|(_, zones)| Json(zones.clone()))
                .ok_or_else(|| ApiError(StatusCode::BAD_GATEWAY, "VoGIS n’a pas répondu".into()))
        }
    }
}

async fn fetch() -> reqwest::Result<Value> {
    HTTP.get(WFS).send().await?.error_for_status()?.json().await
}
