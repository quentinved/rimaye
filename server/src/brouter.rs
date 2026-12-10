//! BRouter (brouter.de), the trail router the web app asks from the browser. The one thing our server does
//! for it: make a hiking profile with another difficulty limit (`/api/hiking-profile`).
use crate::api::{ApiError, Query, bad};
use axum::Json;
use axum::http::StatusCode;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;
use tracing::error;

const BROUTER: &str = "https://brouter.de/brouter";
/// A profile younger than this is not made again, whoever asks `fresh`: one upload serves every visitor.
const REMAKE_AFTER: Duration = Duration::from_mins(10);

/// The profile BRouter made for each difficulty limit asked so far, and when.
static IDS: LazyLock<Mutex<HashMap<u8, (Instant, String)>>> = LazyLock::new(Mutex::default);
static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .user_agent(concat!("versant/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(15))
        .build()
        .expect("http client")
});

#[derive(Deserialize)]
pub struct ProfileQuery {
    /// Hardest path allowed, on the Swiss hiking scale: 1 (T1) to 6 (T6).
    sac: u8,
    /// The id given before no longer works on BRouter: make a new one.
    #[serde(default)]
    fresh: bool,
}

/// BRouter's mountain-hiking profile with another difficulty limit: the limit on a path's `sac_scale`, and
/// the grade it prefers two below it (stock: T3 at most, T1 preferred).
fn with_sac_limit(profile: &str, limit: u8) -> String {
    let preferred = limit.saturating_sub(2).max(1);
    profile
        .lines()
        .map(|line| {
            let mut words = line.split_whitespace();
            match (words.next(), words.next()) {
                (Some("assign"), Some(name @ ("SAC_scale_limit" | "SAC_scale_preferred"))) => {
                    let value = if name == "SAC_scale_limit" { limit } else { preferred };
                    let comment = line.find('#').map_or("", |i| &line[i..]);
                    format!("assign   {name}   {value}    {comment}")
                }
                _ => line.to_string(),
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The id of a BRouter profile that routes on paths up to the asked difficulty. BRouter's public server takes
/// a profile's text and gives back an id to route with; the stock profile stops at T3, so paths marked T4 to
/// T6 (many alpine approaches) do not exist for it. The browser cannot read the profile from brouter.de
/// (no cross-origin header), so the server fetches it, changes the limit and uploads it, once per limit.
pub async fn hiking_profile(Query(q): Query<ProfileQuery>) -> Result<Json<Value>, ApiError> {
    if !(1..=6).contains(&q.sac) {
        return Err(bad("sac: 1 to 6"));
    }
    let mut ids = IDS.lock().await;
    if let Some((made, id)) = ids.get(&q.sac)
        && (!q.fresh || made.elapsed() < REMAKE_AFTER)
    {
        return Ok(Json(json!({ "profile": id })));
    }
    let made = upload(q.sac).await.map_err(|e| {
        error!(error = %e, "brouter profile");
        ApiError(StatusCode::BAD_GATEWAY, "BRouter n’a pas répondu".into())
    })?;
    let id = made.ok_or_else(|| ApiError(StatusCode::BAD_GATEWAY, "BRouter a refusé le profil".into()))?;
    ids.insert(q.sac, (Instant::now(), id.clone()));
    Ok(Json(json!({ "profile": id })))
}

/// Uploads the stock profile with `limit` written in; gives the id BRouter routes it by, when it gives one.
async fn upload(limit: u8) -> reqwest::Result<Option<String>> {
    let stock =
        HTTP.get(format!("{BROUTER}/profiles2/hiking-mountain.brf")).send().await?.error_for_status()?;
    let profile = with_sac_limit(&stock.text().await?, limit);
    let made: Value = HTTP
        .post(format!("{BROUTER}/profile"))
        .body(profile)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    Ok(made.get("profileid").and_then(Value::as_str).map(str::to_string))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sac_limit_is_rewritten_in_a_profile() {
        let stock = "# hiking\nassign   SAC_scale_limit          3    # %SAC_scale_limit% | forbidden above\nassign   SAC_scale_preferred      1    # %SAC_scale_preferred%\nassign   iswet 0";
        let p = with_sac_limit(stock, 5);
        assert!(p.contains("assign   SAC_scale_limit   5    # %SAC_scale_limit% | forbidden above"), "{p}");
        assert!(p.contains("assign   SAC_scale_preferred   3    # %SAC_scale_preferred%"));
        assert!(p.starts_with("# hiking\n") && p.ends_with("assign   iswet 0"));
        assert!(with_sac_limit(stock, 2).contains("SAC_scale_preferred   1 "));
    }
}
