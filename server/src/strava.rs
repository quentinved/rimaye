//! Strava (strava.com): where the iPhone app sends a recording, as an activity of the athlete who asks.
//! The phone sends it itself, with the athlete's token. This file holds the two steps that need the
//! application's secret, which must stay on a server: starting the connection, and trading Strava's code or
//! a refresh token for tokens. Nothing is kept and no token is logged: they pass through to the phone.
//!
//! Strava's terms (API Agreement and API Policy of 1 June 2026, developers.strava.com):
//! - An application is made at strava.com/settings/api, by an account with a subscription. A new one takes
//!   one athlete, ten after an upgrade in those settings, more only after Strava's review.
//! - We ask for `activity:write` alone and read nothing of the athlete.
//!
//! The limits on requests and what the app must show are with the uploads, in the app's
//! `ios/Versant/Shared/Strava.swift`.
use crate::api::{ApiError, JsonBody, Query, bad};
use axum::extract::State;
use axum::http::uri::Authority;
use axum::http::{HeaderMap, StatusCode, header};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;
use tracing::{error, warn};

/// Strava's own address. The tests give the address of a fake one.
pub const API: &str = "https://www.strava.com";

/// The Strava application athletes connect the app through.
pub struct Client {
    http: reqwest::Client,
    api: String,
    id: String,
    secret: String,
}

impl Client {
    pub fn new(api: &str, id: String, secret: String) -> reqwest::Result<Self> {
        let http = reqwest::Client::builder()
            .user_agent(concat!("versant/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(20))
            .build()?;
        Ok(Self { http, api: api.trim_end_matches('/').to_string(), id, secret })
    }
}

type Strava = Option<Arc<Client>>;

/// What the iPhone app asks under `/api/strava/`. Without an application both routes say Strava is not set up.
pub fn routes<S: Clone + Send + Sync + 'static>(strava: Option<Client>) -> Router<S> {
    Router::new()
        .route("/api/strava/connect", get(connect))
        .route("/api/strava/token", post(token))
        .with_state(strava.map(Arc::new))
}

fn set_up(strava: Option<&Client>) -> Result<&Client, ApiError> {
    strava.ok_or_else(|| ApiError(StatusCode::NOT_IMPLEMENTED, "Strava is not set up on this server".into()))
}

/// A token, a code or a state: one short word, whatever Strava puts in it.
fn word(value: &str, name: &str) -> Result<(), ApiError> {
    if value.is_empty() || value.len() > 512 || !value.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(bad(&format!("{name}: one word of at most 512 characters")));
    }
    Ok(())
}

/// The page where Strava asks the athlete to let the app add activities. Strava sends them back to
/// `redirect_uri`, which it wants inside the application's "Authorization Callback Domain": our own host,
/// under the scheme the app answers to.
fn authorize_url(api: &str, client_id: &str, host: &str, state: &str) -> String {
    let redirect = format!("versant://{host}/strava");
    let query = [
        ("client_id", client_id),
        ("redirect_uri", redirect.as_str()),
        ("response_type", "code"),
        ("approval_prompt", "auto"),
        ("scope", "activity:write"),
        ("state", state),
    ];
    let mut url =
        reqwest::Url::parse(&format!("{api}/oauth/mobile/authorize")).expect("Strava's address is a URL");
    url.query_pairs_mut().extend_pairs(query);
    url.into()
}

#[derive(Deserialize)]
struct ConnectQuery {
    /// Made up by the app, given back by Strava: the app checks the answer is to its own question.
    state: String,
}

async fn connect(
    State(strava): State<Strava>,
    headers: HeaderMap,
    Query(q): Query<ConnectQuery>,
) -> Result<Json<Value>, ApiError> {
    let strava = set_up(strava.as_deref())?;
    word(&q.state, "state")?;
    let host = headers
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.parse::<Authority>().ok())
        .ok_or_else(|| bad("no Host header"))?;
    Ok(Json(json!({ "authorize": authorize_url(&strava.api, &strava.id, host.host(), &q.state) })))
}

#[derive(Deserialize)]
struct TokenForm {
    /// What Strava gave the app when the athlete agreed.
    code: Option<String>,
    /// Or the refresh token of an access that ran out (they last six hours).
    refresh_token: Option<String>,
}

async fn token(
    State(strava): State<Strava>,
    JsonBody(form): JsonBody<TokenForm>,
) -> Result<Json<Value>, ApiError> {
    let strava = set_up(strava.as_deref())?;
    let (grant, name, value) = match (&form.code, &form.refresh_token) {
        (Some(code), None) => ("authorization_code", "code", code.as_str()),
        (None, Some(refresh)) => ("refresh_token", "refresh_token", refresh.as_str()),
        _ => return Err(bad("code or refresh_token, one of the two")),
    };
    word(value, name)?;
    let asked = [
        ("client_id", strava.id.as_str()),
        ("client_secret", strava.secret.as_str()),
        ("grant_type", grant),
        (name, value),
    ];
    let sent = strava.http.post(format!("{}/oauth/token", strava.api)).form(&asked).send().await;
    let res = sent.map_err(|e| {
        error!(error = %e.without_url(), "strava");
        ApiError(StatusCode::BAD_GATEWAY, "Strava did not answer".into())
    })?;
    let status = res.status();
    if status == StatusCode::TOO_MANY_REQUESTS {
        return Err(ApiError(status, "Strava takes no more requests for now".into()));
    }
    if status.is_server_error() {
        return Err(ApiError(StatusCode::BAD_GATEWAY, "Strava is not answering".into()));
    }
    if !status.is_success() {
        // A code used twice, a refresh token Strava replaced or the athlete took back. Or our own secret is wrong.
        warn!(%status, grant, "strava refused");
        return Err(ApiError(StatusCode::UNAUTHORIZED, "Strava refused this connection".into()));
    }
    let unreadable = || ApiError(StatusCode::BAD_GATEWAY, "Strava's answer could not be read".into());
    let answer: Value = res.json().await.map_err(|_| unreadable())?;
    parse_tokens(&answer).map(Json).ok_or_else(unreadable)
}

/// What the app keeps of Strava's token answer. Strava gives a new refresh token with each access token.
fn parse_tokens(v: &Value) -> Option<Value> {
    Some(json!({
        "access_token": v.get("access_token")?.as_str()?,
        "refresh_token": v.get("refresh_token")?.as_str()?,
        "expires_at": v.get("expires_at")?.as_i64()?,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn the_athlete_is_sent_to_strava_and_back_to_the_app_on_our_host() {
        let url = authorize_url(API, "1234", "versant.quentinvedrenne.com", "abc-1");
        assert!(url.starts_with("https://www.strava.com/oauth/mobile/authorize?client_id=1234&"), "{url}");
        assert!(url.contains("redirect_uri=versant%3A%2F%2Fversant.quentinvedrenne.com%2Fstrava"), "{url}");
        assert!(url.contains("scope=activity%3Awrite") && url.ends_with("state=abc-1"), "{url}");
    }

    #[test]
    fn the_app_keeps_the_two_tokens_and_when_the_access_runs_out() {
        let strava = json!({ "token_type": "Bearer", "expires_at": 1_568_775_134, "expires_in": 21600,
            "refresh_token": "e5n", "access_token": "a4b", "athlete": { "id": 1, "firstname": "Meow" } });
        let kept = json!({ "access_token": "a4b", "refresh_token": "e5n", "expires_at": 1_568_775_134 });
        assert_eq!(parse_tokens(&strava), Some(kept));
        assert_eq!(parse_tokens(&json!({ "message": "Bad Request" })), None);
    }

    /// A Strava that knows our application (42, "secret"), one code and one refresh token.
    async fn fake_tokens(axum::Form(form): axum::Form<Vec<(String, String)>>) -> (StatusCode, Json<Value>) {
        let given = |name: &str| form.iter().find(|(k, _)| k == name).map_or("", |(_, v)| v.as_str());
        let known = given("client_id") == "42"
            && given("client_secret") == "secret"
            && matches!(
                (given("grant_type"), given("code"), given("refresh_token")),
                ("authorization_code", "code-1", "") | ("refresh_token", "", "refresh-1")
            );
        if known {
            let fresh = json!({ "access_token": "good", "refresh_token": "refresh-2", "expires_at": 2_000_000_000,
                "athlete": { "id": 1 } });
            (StatusCode::OK, Json(fresh))
        } else {
            (StatusCode::BAD_REQUEST, Json(json!({ "message": "Bad Request" })))
        }
    }

    /// The address of `router`, served for the length of the test.
    async fn served(router: Router) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, router).await });
        address
    }

    async fn ours(strava: &str) -> String {
        served(routes(Some(Client::new(strava, "42".into(), "secret".into()).unwrap()))).await
    }

    async fn json_of(res: reqwest::Response) -> (u16, Value) {
        (res.status().as_u16(), res.json().await.unwrap_or(Value::Null))
    }

    #[tokio::test]
    async fn the_app_connects_and_renews_its_access_with_our_secret() {
        let strava = served(Router::new().route("/oauth/token", post(fake_tokens))).await;
        let ours = ours(&strava).await;
        let http = reqwest::Client::new();

        let (status, link) =
            json_of(http.get(format!("{ours}/api/strava/connect?state=s1")).send().await.unwrap()).await;
        let authorize = link["authorize"].as_str().unwrap_or_default();
        assert!(
            status == 200 && authorize.starts_with(&format!("{strava}/oauth/mobile/authorize?client_id=42&"))
        );
        assert!(authorize.contains("redirect_uri=versant%3A%2F%2F127.0.0.1%2Fstrava"), "{authorize}");

        let token = format!("{ours}/api/strava/token");
        let first = http.post(&token).json(&json!({ "code": "code-1" })).send().await.unwrap();
        let kept =
            json!({ "access_token": "good", "refresh_token": "refresh-2", "expires_at": 2_000_000_000 });
        assert_eq!(json_of(first).await, (200, kept.clone()));
        let again = http.post(&token).json(&json!({ "refresh_token": "refresh-1" })).send().await.unwrap();
        assert_eq!(json_of(again).await, (200, kept));
        let stale = http.post(&token).json(&json!({ "refresh_token": "taken-back" })).send().await.unwrap();
        assert_eq!(stale.status(), 401);
        let both = json!({ "code": "code-1", "refresh_token": "refresh-1" });
        assert_eq!(http.post(&token).json(&both).send().await.unwrap().status(), 400);
    }

    #[tokio::test]
    async fn a_server_with_no_strava_application_says_so() {
        let ours = served(routes(None)).await;
        let asked = reqwest::get(format!("{ours}/api/strava/connect?state=s1")).await.unwrap();
        assert_eq!(json_of(asked).await, (501, json!({ "error": "Strava is not set up on this server" })));
    }

    #[tokio::test]
    async fn a_strava_that_is_down_or_out_of_requests_is_told_apart() {
        async fn busy() -> StatusCode {
            StatusCode::TOO_MANY_REQUESTS
        }
        async fn broken() -> StatusCode {
            StatusCode::SERVICE_UNAVAILABLE
        }
        let http = reqwest::Client::new();
        for (strava, status) in [(post(busy), 429), (post(broken), 502)] {
            let ours = ours(&served(Router::new().route("/oauth/token", strava)).await).await;
            let token = format!("{ours}/api/strava/token");
            let asked = http.post(token).json(&json!({ "code": "code-1" })).send().await.unwrap();
            assert_eq!(asked.status(), status);
        }
    }
}
