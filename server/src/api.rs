//! HTTP API for the web app, plus the web app itself (static files). A handler checks what the request
//! asks, calls the store (`store.rs` holds every SQL statement) or a source, and shapes the answer.
use crate::answers::Answers;
use crate::anthropic::{self, Ask, Model};
use crate::geo::{Bbox, Point};
use crate::page;
use crate::store::{Kind, Line};
use crate::{
    assistant, avalanche, brouter, c2c, climbingaway, geo, open_meteo, plan, snow_stations, store, trips,
    trust, visitors, vogis, webcams, wish,
};
use axum::body::Bytes;
use axum::extract::rejection::{JsonRejection, PathRejection, QueryRejection};
use axum::extract::{DefaultBodyLimit, FromRequest, FromRequestParts, Request, State};
use axum::handler::HandlerWithoutStateExt;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{Html, IntoResponse, Redirect, Response};
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::PgPool;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::net::TcpListener;
use tokio::signal::unix::{SignalKind, signal};
use tokio::sync::Mutex;
use tokio::task::JoinSet;
use tower_http::compression::CompressionLayer;
use tower_http::compression::predicate::{DefaultPredicate, NotForContentType, Predicate};
use tower_http::services::ServeDir;
use tower_http::set_header::SetResponseHeaderLayer;
use tower_http::timeout::TimeoutLayer;
use tracing::{error, info, warn};

const STATS_KEPT: Duration = Duration::from_mins(5);
const ADMIN_KEPT: Duration = Duration::from_mins(1);
const HUBS_KEPT: Duration = Duration::from_hours(1);
/// The sync brings changes once an hour.
const VIEWS_KEPT: Duration = Duration::from_mins(5);
/// What the model may cost in a day (UTC), in millionths of a dollar: a month then stays under the $200 of
/// credit the key is paid from, whatever one night brings.
// shortcut: one budget for every visitor; give each a share of it when one of them empties it.
const DAILY_BUDGET: i64 = 6_000_000;
/// And in a month (UTC): the owner's first ceiling, well under the plan's monthly credit.
const MONTHLY_BUDGET: i64 = 50_000_000;

/// An answer kept a while, with when it was computed.
type Kept = Arc<Mutex<Option<(Instant, Value)>>>;
type KeptHubs = (Instant, Arc<page::Hubs>);

#[derive(Clone)]
struct App {
    pool: PgPool,
    /// The connections of the searches by words: a word in half the titles takes seconds to rank, and must not hold
    /// the ones the map and the pages need.
    words: PgPool,
    c2c: Arc<c2c::Client>,
    /// The last `/api/stats` answer (a scan of the whole table).
    stats: Kept,
    /// The last `/api/board/admin` answer (one such scan, and a few small reads).
    admin: Kept,
    /// The last views of the map and its lists (`views`).
    views: Arc<Answers<Bytes>>,
    /// How many routes each activity has in each area (`store::hubs`), for the pages that list them.
    hubs: Arc<Mutex<Option<KeptHubs>>>,
    started: chrono::DateTime<chrono::Utc>,
    /// What lets a request change the roadmap; None leaves it read only.
    owner: Option<Arc<str>>,
    /// The language model; None leaves out what it writes.
    model: Option<Arc<anthropic::Client>>,
    /// Windy's webcams key; None leaves them out.
    windy: Option<Arc<str>>,
    /// The web app's files.
    web: Arc<std::path::Path>,
}

impl App {
    /// The connections a search uses: its own when it is by words.
    fn searching(&self, q: &str) -> &PgPool {
        if q.is_empty() { &self.pool } else { &self.words }
    }
}

pub async fn serve(
    (pool, words): (PgPool, PgPool),
    addr: SocketAddr,
    web: &std::path::Path,
    owner_token: Option<String>,
    c2c: c2c::Client,
    model: Option<anthropic::Client>,
    windy: Option<String>,
) -> anyhow::Result<()> {
    // Short enough to be guessed by trying: better a read-only roadmap.
    let owner = owner_token.filter(|t| {
        let long = t.len() >= 32;
        if !long {
            warn!("VERSANT_OWNER_TOKEN is shorter than 32 characters: the roadmap stays read only");
        }
        // It travels in a cookie, which cannot carry spaces, quotes, commas or semicolons.
        let fits = t.bytes().all(|b| b.is_ascii_graphic() && !b"\",;\\".contains(&b));
        if !fits {
            warn!("VERSANT_OWNER_TOKEN has characters a cookie cannot carry: the roadmap stays read only");
        }
        long && fits
    });
    let app = App {
        pool,
        words,
        c2c: Arc::new(c2c),
        stats: Kept::default(),
        admin: Kept::default(),
        views: Arc::new(Answers::new(VIEWS_KEPT, 40)),
        hubs: Arc::default(),
        started: chrono::Utc::now(),
        owner: owner.map(Arc::from),
        model: model.map(Arc::new),
        windy: windy.map(Arc::from),
        web: Arc::from(web),
    };
    // What waits for the model: its answer takes 5 to 40 s, past the patience the other routes are given.
    let slow = Router::new()
        .route("/api/doc/{source}/{kind}/{id}/trust", get(trust))
        .route("/api/assistant", post(assistant).layer(DefaultBodyLimit::max(64 * 1024)))
        .layer(TimeoutLayer::with_status_code(StatusCode::GATEWAY_TIMEOUT, Duration::from_secs(60)));
    let router = Router::new()
        .route("/api/health", get(health))
        .route("/api/version", get(|| async { Json(json!({ "version": env!("CARGO_PKG_VERSION") })) }))
        .route("/api/board", get(board))
        .route("/api/board/session", get(session).post(sign_in).delete(sign_out))
        .route("/api/board/inbox", get(inbox))
        .route("/api/board/inbox/{id}", patch(file_feedback))
        .route("/api/board/cards", post(add_card))
        .route("/api/board/cards/{id}", put(save_card).delete(delete_card))
        .route("/api/stats", get(stats))
        .route("/api/board/admin", get(admin))
        .route("/api/board/codes", get(codes).post(add_code))
        .route("/api/board/codes/{id}", axum::routing::delete(revoke_code))
        .route("/api/access", get(has_access).post(give_access).delete(drop_access))
        .route("/api/wish", get(wish))
        .route("/api/places", get(places))
        .route("/api/ideas", get(ideas))
        .route("/api/trips", get(trip_parts))
        .route("/api/board/climbingaway", get(review))
        .route("/api/hikefly", get(hikefly_map))
        .route("/api/hikefly/{source}/{id}", get(hikefly))
        .route("/api/area", get(area))
        .route("/api/stays/near", get(stays_near))
        .route("/api/place/{source}/{id}", get(place))
        .route("/api/hiking-profile", get(brouter::hiking_profile))
        .route("/api/avalanche/ratings", get(avalanche::ratings))
        .route("/api/avalanche/bulletin", get(avalanche::bulletin))
        .route("/api/avalanches", get(avalanches))
        .route("/api/wildlife/vorarlberg", get(vogis::zones))
        .route("/api/doc/{source}/{kind}/{id}", get(doc))
        .route("/api/embed/{source}/{id}", get(embed_route))
        .route("/api/doc/{source}/{kind}/{id}/line.gpx", get(line_gpx))
        .route("/api/watch/lines", get(watch_lines))
        .route("/api/plan", get(plan))
        .route("/api/photos", get(photos))
        .route("/api/covers", get(covers))
        .route("/api/latest", get(latest))
        .route("/api/webcams", get(webcams_in_view))
        .route("/api/snow/stations", get(snow_stations_in_view))
        .route("/api/feedback", post(feedback).layer(DefaultBodyLimit::max(64 * 1024)))
        // A GPS track of a long day: some 20,000 points.
        .route("/api/lines", post(propose_line).layer(DefaultBodyLimit::max(1024 * 1024)))
        .route("/api/board/lines", get(proposed_lines))
        .route("/api/board/lines/{id}", patch(judge_line))
        .route("/api/contributions", post(contribute).layer(DefaultBodyLimit::max(1024 * 1024)))
        .route("/api/contributions/{id}", get(contribution_state))
        .route("/api/board/contributions", get(contributions))
        .route("/api/board/contributions/{id}", patch(judge_contribution))
        .merge(views(app.views.clone()))
        .merge(pages())
        // An itinerary page chains Camptocamp calls of 8 s each: past this, the visitor has given up.
        .layer(TimeoutLayer::with_status_code(StatusCode::GATEWAY_TIMEOUT, Duration::from_secs(30)))
        .merge(slow)
        .fallback_service(ServeDir::new(web).fallback(missing.into_service()))
        .layer(CompressionLayer::new().compress_when(compressible()))
        .layer(axum::middleware::from_fn(cache_assets))
        // Revalidate every time (cheap 304s): a new deploy must never run next to stale cached modules.
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-cache"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(axum::middleware::from_fn(keep_safe))
        .layer(axum::middleware::from_fn_with_state(visitors::Visitors::default(), visitors::fair_share))
        .with_state(app);
    info!(%addr, web = %web.display(), "listening");
    axum::serve(TcpListener::bind(addr).await?, router).with_graceful_shutdown(stop_asked()).await?;
    Ok(())
}

/// What the map and its list ask at every move, and every visitor on arriving: the same view, on the same screen.
fn views(kept: Arc<Answers<Bytes>>) -> Router<App> {
    Router::new()
        .route("/api/map", get(map))
        .route("/api/search", get(search))
        .route("/api/crags", get(crags))
        .route("/api/stays", get(stays))
        .route("/api/resorts", get(resorts))
        .layer(axum::middleware::from_fn_with_state(kept, keep_view))
}

/// Answers a view from the ones kept, by its whole address, unless it asks for a draw.
async fn keep_view(State(kept): State<Arc<Answers<Bytes>>>, req: Request, next: Next) -> Response {
    let asked = req.uri().to_string();
    if asked.contains("sort=random") {
        return next.run(req).await;
    }
    let answer = kept.get(&asked, || async {
        let res = next.run(req).await;
        if res.status() != StatusCode::OK {
            return Err(res);
        }
        let body = axum::body::to_bytes(res.into_body(), usize::MAX).await;
        body.map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response())
    });
    match answer.await {
        Ok(body) => ([(header::CONTENT_TYPE, "application/json")], body).into_response(),
        Err(res) => res,
    }
}

/// The pages, for people and search engines.
fn pages() -> Router<App> {
    Router::new()
        .route("/", get(home))
        .route("/sitemap.xml", get(sitemap))
        .route("/itineraire/{reference}", get(route_page))
        .route("/itineraire/{reference}/{slug}", get(route_page))
        .route("/itineraires", get(all_lists))
        .route("/itineraires/{sport}", get(sport_lists))
        .route("/itineraires/{sport}/{area}", get(route_list))
}

/// What the deploy and an uptime check ask: the server answers and so does its database.
async fn health(State(app): State<App>) -> Result<&'static str, ApiError> {
    store::ping(&app.pool).await?;
    Ok("ok")
}

/// Ctrl-C, or the SIGTERM systemd sends for a stop or a deploy: requests being answered finish first.
async fn stop_asked() {
    let mut terminate = signal(SignalKind::terminate()).expect("a SIGTERM handler");
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = terminate.recv() => {}
    }
}

/// Files under /assets/ carry a version or a content hash in their name (see build.ts), so a browser keeps
/// them for a year without asking again. Everything else falls through to the no-cache layer.
async fn cache_assets(req: Request, next: Next) -> Response {
    let named_by_content = req.uri().path().starts_with("/assets/");
    let mut res = next.run(req).await;
    if named_by_content && res.status().is_success() {
        res.headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=31536000, immutable"));
    }
    res
}

/// What browsers are told to refuse, on every answer. Other sites may show one page in a frame, the map made for it
/// (web/embed). Nothing there signs in or changes anything, so a click stolen on it is worth nothing.
async fn keep_safe(req: Request, next: Next) -> Response {
    let framed = matches!(req.uri().path(), "/embed" | "/embed/" | "/embed/index.html");
    let mut res = next.run(req).await;
    let headers = res.headers_mut();
    if !framed {
        headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("SAMEORIGIN"));
    }
    // Never ask in the clear again. Over plain http (a local server) they ignore it.
    headers.insert(header::STRICT_TRANSPORT_SECURITY, HeaderValue::from_static("max-age=31536000"));
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("object-src 'none'; base-uri 'self'; form-action 'self'"),
    );
    res
}

/// What a request that fails is answered: a status and `{ "error": ... }`.
pub struct ApiError(pub StatusCode, pub String);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(e: sqlx::Error) -> Self {
        error!(error = %e, "database");
        ApiError(StatusCode::INTERNAL_SERVER_ERROR, "erreur de base de données".into())
    }
}

// axum's own extractors, refusing a request in the API's shape instead of plain text.

#[derive(FromRequestParts)]
#[from_request(via(axum::extract::Query), rejection(ApiError))]
pub struct Query<T>(pub T);

#[derive(FromRequestParts)]
#[from_request(via(axum::extract::Path), rejection(ApiError))]
pub struct Path<T>(pub T);

/// A JSON request body.
#[derive(FromRequest)]
#[from_request(via(axum::Json), rejection(ApiError))]
pub struct JsonBody<T>(pub T);

impl From<QueryRejection> for ApiError {
    fn from(r: QueryRejection) -> Self {
        ApiError(r.status(), r.body_text())
    }
}

impl From<PathRejection> for ApiError {
    fn from(r: PathRejection) -> Self {
        ApiError(r.status(), r.body_text())
    }
}

impl From<JsonRejection> for ApiError {
    fn from(r: JsonRejection) -> Self {
        ApiError(r.status(), r.body_text())
    }
}

pub fn bad(msg: &str) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, msg.into())
}

fn not_found() -> ApiError {
    ApiError(StatusCode::NOT_FOUND, "introuvable".into())
}

/// What was typed in a search box, trimmed and cut to `max` characters.
fn typed(q: Option<&str>, max: usize) -> String {
    q.map_or("", str::trim).chars().take(max).collect()
}

#[derive(Deserialize)]
struct Filters {
    bbox: Option<String>,
    z: Option<f64>,
    act: Option<String>,
    kind: Option<String>,
    since: Option<chrono::NaiveDate>,
    q: Option<String>,
    limit: Option<i64>,
    #[serde(default)]
    sort: store::Sort,
    /// Itinerary filters: ascent (D+) and top altitude ranges in metres, aspects (N,NE...), max ski or hiking grade.
    dmin: Option<i32>,
    dmax: Option<i32>,
    emin: Option<i32>,
    emax: Option<i32>,
    asp: Option<String>,
    ski_max: Option<String>,
    hike_max: Option<String>,
    /// Max free climbing grade (6a) and max alpine grade (D+).
    rock_max: Option<String>,
    alp_max: Option<String>,
    /// Sources to keep (c2c, skitour), and whether the document has a line to follow (GPX) or not.
    src: Option<String>,
    line: Option<bool>,
    /// /api/crags only: styles (single, multi, bloc, psicobloc), a best month (jan…dec), the longest walk from
    /// the car in minutes, and whether a topo book, safety for children or shelter from rain is asked for.
    styles: Option<String>,
    month: Option<String>,
    walk: Option<i32>,
    #[serde(default)]
    topo: bool,
    #[serde(default)]
    kids: bool,
    #[serde(default)]
    rain: bool,
    /// /api/photos only: the pictures of one category.
    cat: Option<PhotoCategory>,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum PhotoCategory {
    /// What Camptocamp files as topos: a face with its lines drawn.
    Topo,
}

const SOURCES: [&str; 8] =
    ["c2c", "skitour", "swisstopo", "skitourenguru", "geotrek", "schweizmobil", "osm", store::OWN_SOURCE];
const ASPECTS: [&str; 8] = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const STYLES: [&str; 4] = ["single", "multi", "bloc", "psicobloc"];
const MONTHS: [&str; 12] =
    ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/// A comma-separated list whose items are all in `allowed`. None when the parameter is absent or empty.
fn list_of(raw: Option<&str>, allowed: &[&str], expected: &str) -> Result<Option<Vec<String>>, ApiError> {
    let Some(raw) = raw.filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let list: Vec<String> = raw.split(',').map(str::to_string).collect();
    if list.iter().any(|item| !allowed.contains(&item.as_str())) {
        return Err(bad(expected));
    }
    Ok(Some(list))
}

/// A grade, kept when `valid` knows it. None when the parameter is absent or empty.
fn grade(
    raw: Option<&str>,
    valid: impl Fn(&str) -> bool,
    expected: &str,
) -> Result<Option<String>, ApiError> {
    match raw.filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(g) if valid(g) => Ok(Some(g.to_string())),
        Some(_) => Err(bad(expected)),
    }
}

/// Activities as Camptocamp names them, comma-separated. None when the parameter is absent or empty.
fn activity_ids(raw: Option<&str>) -> Result<Option<Vec<String>>, ApiError> {
    let Some(raw) = raw.filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let list: Vec<String> = raw.split(',').map(str::to_string).collect();
    let is_id =
        |a: &String| !a.is_empty() && a.len() <= 30 && a.bytes().all(|b| b.is_ascii_lowercase() || b == b'_');
    if !list.iter().all(is_id) {
        return Err(bad("act: comma-separated activity ids"));
    }
    Ok(Some(list))
}

impl Filters {
    /// Checked: it goes straight into SQL as numbers. At most 3° high, and as wide as 3° of latitude are long:
    /// the largest box the web asks for is the zoomed-out map's, 300 km across (`viewBbox` in catalog.ts).
    fn bbox(&self) -> Result<Option<Bbox>, ApiError> {
        let Some(raw) = &self.bbox else {
            return Ok(None);
        };
        let refused = || bad("bbox: w,s,e,n in degrees, at most about 300 km across");
        let numbers: Vec<f64> =
            raw.split(',').map(|p| p.trim().parse()).collect::<Result<_, _>>().map_err(|_| refused())?;
        let [w, s, e, n] = numbers[..] else { return Err(refused()) };
        let valid = numbers.iter().all(|x| x.is_finite())
            && (-180.0..=e).contains(&w)
            && e <= 180.0
            && (-90.0..=n).contains(&s)
            && n <= 90.0
            && n - s <= 3.0
            && (e - w) * f64::midpoint(s, n).to_radians().cos() <= 3.0;
        if valid { Ok(Some([w, s, e, n])) } else { Err(refused()) }
    }

    fn activities(&self) -> Result<Option<Vec<String>>, ApiError> {
        activity_ids(self.act.as_deref())
    }

    /// The itinerary filters, checked: the store puts them in its SQL.
    fn extra(&self) -> Result<store::Extra, ApiError> {
        let metres = |v: Option<i32>, name: &str| match v {
            Some(m) if !(0..=9000).contains(&m) => Err(bad(&format!("{name}: 0 to 9000 m"))),
            _ => Ok(v),
        };
        // Ski and hiking grades have the shape of the stored ratings ("3.2", "T4"), so comparing them as text
        // orders them.
        let ski = |s: &str| matches!(s.as_bytes(), [b'1'..=b'5', b'.', b'1'..=b'6']);
        let hike = |s: &str| matches!(s.as_bytes(), [b'T', b'1'..=b'6']);
        Ok(store::Extra {
            dmin: metres(self.dmin, "dmin")?,
            dmax: metres(self.dmax, "dmax")?,
            emin: metres(self.emin, "emin")?,
            emax: metres(self.emax, "emax")?,
            asp: list_of(self.asp.as_deref(), &ASPECTS, "asp: comma-separated N, NE, E, SE, S, SW, W, NW")?,
            ski_max: grade(self.ski_max.as_deref(), ski, "ski_max: a ski rating, 1.1 to 5.6")?,
            hike_max: grade(self.hike_max.as_deref(), hike, "hike_max: a hiking rating, T1 to T6")?,
            rock_max: grade(
                self.rock_max.as_deref(),
                |s| store::ROCK.contains(&s),
                "rock_max: a free climbing grade, 2 to 9c",
            )?,
            alp_max: grade(
                self.alp_max.as_deref(),
                |s| store::ALPINE.contains(&s),
                "alp_max: an alpine grade, F to ED7",
            )?,
            src: list_of(
                self.src.as_deref(),
                &SOURCES,
                "src: comma-separated c2c, skitour, swisstopo, skitourenguru, geotrek, schweizmobil, osm, rimaye",
            )?,
            line: self.line,
        })
    }

    /// The crag filters, checked: the store puts them in its SQL. Aspect, altitude and grade are the itineraries'.
    fn crag(&self) -> Result<store::CragFilter, ApiError> {
        let x = self.extra()?;
        let month = list_of(self.month.as_deref(), &MONTHS, "month: jan to dec")?;
        Ok(store::CragFilter {
            rock_max: x.rock_max,
            emin: x.emin,
            emax: x.emax,
            faces: x.asp,
            styles: list_of(
                self.styles.as_deref(),
                &STYLES,
                "styles: comma-separated single, multi, bloc, psicobloc",
            )?,
            month: match month.as_deref() {
                None => None,
                Some([m]) => Some(m.clone()),
                Some(_) => return Err(bad("month: one of jan to dec")),
            },
            walk: match self.walk {
                Some(m) if !(1..=600).contains(&m) => return Err(bad("walk: 1 to 600 minutes")),
                w => w,
            },
            topo: self.topo,
            kids: self.kids,
            rain: self.rain,
        })
    }

    /// The month asked, as its number (1 for January). None when the parameter is absent or empty.
    fn month_number(&self) -> Result<Option<i32>, ApiError> {
        let Some(m) = self.month.as_deref().filter(|m| !m.is_empty()) else {
            return Ok(None);
        };
        (1..)
            .zip(MONTHS)
            .find(|&(_, name)| name == m)
            .map(|(n, _)| Some(n))
            .ok_or_else(|| bad("month: one of jan to dec"))
    }

    fn kinds(&self) -> Result<Vec<Kind>, ApiError> {
        let raw = self.kind.as_deref().unwrap_or("route,outing");
        raw.split(',').map(|k| Kind::parse(k).ok_or_else(|| bad("kind: route and/or outing"))).collect()
    }

    /// Which documents the request asks for, every value checked.
    fn wanted(&self) -> Result<store::Wanted, ApiError> {
        Ok(store::Wanted {
            activities: self.activities()?,
            kinds: self.kinds()?,
            since: self.since,
            extra: self.extra()?,
        })
    }
}

/// Counts for the home page, kept five minutes: every page load asks, and it reads the whole table. The
/// lock is held while counting, so requests arriving together wait for one scan instead of each starting one.
async fn stats(State(app): State<App>) -> Result<Json<Value>, ApiError> {
    let mut kept = app.stats.lock().await;
    if let Some((_, v)) = kept.as_ref().filter(|(at, _)| at.elapsed() < STATS_KEPT) {
        return Ok(Json(v.clone()));
    }
    let mut v = store::stats(&app.pool).await?;
    // The page offers what the model writes only where there is one.
    v["model"] = app.model.is_some().into();
    *kept = Some((Instant::now(), v.clone()));
    Ok(Json(v))
}

/// Everything the admin page shows: what each source brought, the latest documents, the sync's runs and the
/// database. It only reads, and keeps the feedback to counts: the messages and emails stay in the inbox.
/// The owner's alone: it names the database's version, its tables and what the sync last failed on.
async fn admin(State(app): State<App>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    owner(&app, &headers)?;
    let mut kept = app.admin.lock().await;
    if let Some((_, v)) = kept.as_ref().filter(|(at, _)| at.elapsed() < ADMIN_KEPT) {
        return Ok(Json(v.clone()));
    }
    let p = &app.pool;
    let (docs, latest, places, database, model) = tokio::try_join!(
        store::admin_docs(p),
        store::admin_latest(p),
        store::admin_places(p),
        store::admin_database(p),
        store::admin_model(p),
    )?;
    let v = json!({
        "at": chrono::Utc::now(),
        "server": { "version": env!("CARGO_PKG_VERSION"), "started": app.started },
        "docs": docs,
        "latest": latest,
        "places": places,
        "database": database,
        "model": { "on": app.model.is_some(), "daily_budget_micros": DAILY_BUDGET, "monthly_budget_micros": MONTHLY_BUDGET, "days": model },
    });
    *kept = Some((Instant::now(), v.clone()));
    Ok(Json(v))
}

/// Features in view: points when zoomed out, drawn lines (or a point when a document has none) closer in.
async fn map(State(app): State<App>, Query(f): Query<Filters>) -> Result<Json<Value>, ApiError> {
    let b = f.bbox()?.ok_or_else(|| bad("bbox required"))?;
    Ok(Json(store::map_features(&app.pool, b, f.z.unwrap_or(12.0), f.wanted()?).await?))
}

/// Text search over titles and areas (accents and case ignored, every word must match), best matches first,
/// nearer the map centre when a bbox is given. With no text: the best documents in view.
async fn search(State(app): State<App>, Query(f): Query<Filters>) -> Result<Json<Value>, ApiError> {
    let q = typed(f.q.as_deref(), 120);
    let b = f.bbox()?;
    let limit = f.limit.unwrap_or(40).clamp(1, 100);
    if q.is_empty() && b.is_none() {
        return Err(bad("q or bbox required"));
    }
    if too_short(&q, b.is_some()) {
        return Ok(Json(json!([])));
    }
    Ok(Json(store::search(app.searching(&q), &q, b, f.sort, limit, f.wanted()?).await?))
}

/// A text search that could only scan every itinerary for nothing: one letter is in most titles, and without a
/// box, words all under three letters can't use the trigram index (the place search answers "K2" fast).
fn too_short(q: &str, boxed: bool) -> bool {
    q.chars().count() == 1
        || (!boxed && !q.is_empty() && !q.split_whitespace().any(|w| w.chars().count() >= 3))
}

#[derive(Deserialize)]
struct PlaceQuery {
    /// What is typed: part of a name, in any language.
    q: Option<String>,
    /// One place, as "c2c/37558".
    id: Option<String>,
    /// The map centre (nearer places first), or with no `q` the point whose nearest places are asked.
    lon: Option<f64>,
    lat: Option<f64>,
    /// How much being near `lon`/`lat` counts against a better name match: 3 for a search of the whole
    /// index, more when building a route (the Nid d'Aigle hut 5 km away, not the summit of that name 40 km off).
    bias: Option<f64>,
    limit: Option<i64>,
}

/// The mountain index. `q`: places by name as it is typed, the best known first (an exact name, then names
/// starting with it; summits, high ones and those with many itineraries before the rest), and names a
/// letter or two off when nothing matches. `id`: one place. `lon`/`lat` alone: named places within ~500 m.
async fn places(State(app): State<App>, Query(f): Query<PlaceQuery>) -> Result<Json<Value>, ApiError> {
    let limit = f.limit.unwrap_or(8).clamp(1, 30);
    if f.lon.is_some_and(|v| !(-180.0..=180.0).contains(&v))
        || f.lat.is_some_and(|v| !(-90.0..=90.0).contains(&v))
    {
        return Err(bad("lon, lat: degrees"));
    }
    if let Some(id) = &f.id {
        let (source, id) = id
            .split_once('/')
            .and_then(|(s, i)| Some((s, i.parse::<i64>().ok()?)))
            .ok_or_else(|| bad("id: source/number"))?;
        return Ok(Json(store::places_by_id(&app.pool, source, id).await?));
    }
    let q = typed(f.q.as_deref(), 80);
    if q.is_empty() {
        let (Some(lon), Some(lat)) = (f.lon, f.lat) else {
            return Err(bad("q, id or lon and lat required"));
        };
        return Ok(Json(store::places_near(&app.pool, lon, lat, limit).await?));
    }
    if q.chars().count() < 2 {
        return Ok(Json(json!([])));
    }
    Ok(Json(
        store::places_named(&app.pool, &q, f.lon, f.lat, f.bias.unwrap_or(3.0).clamp(0.0, 20.0), limit)
            .await?,
    ))
}

/// The crags in view with the count and grades of their routes, those the filters keep (`Filters::crag`).
async fn crags(State(app): State<App>, Query(f): Query<Filters>) -> Result<Json<Value>, ApiError> {
    let b = f.bbox()?.ok_or_else(|| bad("bbox required"))?;
    Ok(Json(store::crags(&app.pool, b, f.crag()?).await?))
}

/// The routes of an area worth suggesting, those the filters keep, with the outings we hold on each and how many
/// of them fall around `month`: the ideas of Plan.
async fn ideas(State(app): State<App>, Query(f): Query<Filters>) -> Result<Json<Value>, ApiError> {
    let b = f.bbox()?.ok_or_else(|| bad("bbox required"))?;
    Ok(Json(store::ideas(&app.pool, b, f.activities()?, f.month_number()?, f.extra()?).await?))
}

/// What a trip of several days in an area is made of: its places to sleep, the routes the filters keep that pass
/// by one, and where along each route each place is passed (`trips::touches`). The web strings them into days.
/// Only what a trip can use goes back: a route that passes no place to sleep serves none.
async fn trip_parts(State(app): State<App>, Query(f): Query<Filters>) -> Result<Json<Value>, ApiError> {
    let b = f.bbox()?.ok_or_else(|| bad("bbox required"))?;
    let (routes, stays) = tokio::try_join!(
        store::trip_routes(&app.pool, b, f.activities()?, f.extra()?),
        store::stays(&app.pool, b)
    )?;
    let stays: Vec<&Value> =
        stays["features"].as_array().into_iter().flatten().map(|s| &s["properties"]).collect();
    let at: Vec<Point> = stays
        .iter()
        .map(|s| (s["lon"].as_f64().unwrap_or(f64::NAN), s["lat"].as_f64().unwrap_or(f64::NAN)))
        .collect();
    let lines: Vec<_> = routes.iter().map(|(_, line)| geo::parts(line).unwrap_or_default()).collect();
    let found = trips::touches(&lines, &at);
    let (mut route_ix, mut stay_ix) = (vec![None; routes.len()], vec![None; stays.len()]);
    let (mut kept_routes, mut kept_stays) = (Vec::new(), Vec::new());
    let mut list = Vec::with_capacity(found.len());
    for t in &found {
        let r = *route_ix[t.route].get_or_insert_with(|| {
            let (card, line) = &routes[t.route];
            let mut card = card.clone();
            card["line"] = line.clone();
            kept_routes.push(card);
            kept_routes.len() - 1
        });
        let s = *stay_ix[t.stay].get_or_insert_with(|| {
            kept_stays.push(stays[t.stay]);
            kept_stays.len() - 1
        });
        list.push(json!([r, s, t.along.round(), t.length.round()]));
    }
    Ok(Json(json!({ "stays": kept_stays, "routes": kept_routes, "touches": list })))
}

/// What the ClimbingAway sync made of each crag of its list, for the review sheet.
async fn review(State(app): State<App>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    owner(&app, &headers)?;
    Ok(Json(store::crag_review(&app.pool, climbingaway::SOURCE, climbingaway::INDEX).await?))
}

/// The huts, gîtes, shelters, bivouac spots and camps in view, with who keeps each hut.
async fn stays(State(app): State<App>, Query(f): Query<Filters>) -> Result<Json<Value>, ApiError> {
    let b = f.bbox()?.ok_or_else(|| bad("bbox required"))?;
    Ok(Json(store::stays(&app.pool, b).await?))
}

/// The avalanches the warning services recorded in view, at the point each started from.
async fn avalanches(State(app): State<App>, Query(f): Query<Filters>) -> Result<Json<Value>, ApiError> {
    let b = f.bbox()?.ok_or_else(|| bad("bbox required"))?;
    Ok(Json(store::avalanches(&app.pool, b).await?))
}

/// The ski resorts in view (OpenSkiMap's), the most runs first.
async fn resorts(State(app): State<App>, Query(f): Query<Filters>) -> Result<Json<Value>, ApiError> {
    let b = f.bbox()?.ok_or_else(|| bad("bbox required"))?;
    Ok(Json(store::resorts(&app.pool, b).await?))
}

/// The hike & fly walks in view: each one's line up to its take-off, or the take-off alone.
async fn hikefly_map(State(app): State<App>, Query(f): Query<Filters>) -> Result<Json<Value>, ApiError> {
    let b = f.bbox()?.ok_or_else(|| bad("bbox required"))?;
    Ok(Json(store::hikefly_map(&app.pool, b).await?))
}

/// One walk with its take-off, its landing and the trip reports around it.
async fn hikefly(
    State(app): State<App>,
    Path((source, id)): Path<(String, i64)>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(store::hikefly(&app.pool, &source, id).await?.ok_or_else(not_found)?))
}

/// Everything the iPhone app keeps of an area to answer the map with no network: the itineraries in it and its
/// places to sleep. Built from the store alone, so a download sends Camptocamp nothing.
async fn area(State(app): State<App>, Query(f): Query<Filters>) -> Result<Json<Value>, ApiError> {
    let b = f.bbox()?.ok_or_else(|| bad("bbox required"))?;
    if !kept_area(b) {
        return Err(bad("bbox: an area at most 3° wide and 2° high"));
    }
    let (routes, stays) = tokio::try_join!(store::area_routes(&app.pool, b), store::stays(&app.pool, b))?;
    Ok(Json(json!({ "routes": routes, "stays": stays })))
}

/// The largest area the app keeps is about 150 km across (`Offline.limit` on the phone).
fn kept_area(b: Bbox) -> bool {
    b[2] - b[0] <= 3.0 && b[3] - b[1] <= 2.0
}

#[derive(Deserialize)]
struct NearQuery {
    lon: f64,
    lat: f64,
    limit: Option<i64>,
}

/// The places to sleep nearest the point however far, the nearest first, each with when it is kept: where to look
/// when none is in view. Up to 60, as the Huts card leaves out those closed on the day: in winter, most huts are.
async fn stays_near(State(app): State<App>, Query(f): Query<NearQuery>) -> Result<Json<Value>, ApiError> {
    if !(-180.0..=180.0).contains(&f.lon) || !(-90.0..=90.0).contains(&f.lat) {
        return Err(bad("lon, lat: degrees"));
    }
    Ok(Json(store::stays_near(&app.pool, f.lon, f.lat, f.limit.unwrap_or(12).clamp(1, 60)).await?))
}

/// One place with what only the source has right now: its description and photos, a hut's beds and phone,
/// and the itineraries Camptocamp links to it (those we hold, as cards). A refuge Skitour lists brings
/// what Skitour says of it (`stay`). `parking`: where to leave the car for it (`store::parking_for`).
async fn place(
    State(app): State<App>,
    Path((source, id)): Path<(String, i64)>,
) -> Result<Json<Value>, ApiError> {
    let mut p = store::place(&app.pool, &source, id).await?.ok_or_else(not_found)?;
    let live = if source == "c2c" { app.c2c.waypoint(id).await } else { None };
    let routes = live.as_ref().map(c2c::linked_routes).unwrap_or_default();
    let mut linked = Vec::new();
    if let Some(live) = &live {
        p["live"] = c2c::place_live(live);
        if let Value::Array(cards) = store::route_cards(&app.pool, "c2c", &routes).await? {
            linked = cards;
        }
    }
    // Skitour links no topo to a Camptocamp place: its topos come by the summit's name.
    if source == "c2c"
        && let (Some(name), Some(lon), Some(lat)) = (p["name"].as_str(), p["lon"].as_f64(), p["lat"].as_f64())
        && let Value::Array(topos) = store::skitour_topos(&app.pool, name, lon, lat).await?
    {
        linked.extend(topos);
    }
    if !linked.is_empty() {
        p["linked"] = Value::Array(linked);
    }
    // A trailhead is its own parking.
    if let (Some(lon), Some(lat)) = (p["lon"].as_f64(), p["lat"].as_f64())
        && p["kind"] != "access"
    {
        p["parking"] = store::parking_for(&app.pool, &routes, lon, lat).await.unwrap_or_else(|e| {
            error!(error = %e, "parking");
            Value::Null
        });
    }
    if let (Some(lon), Some(lat)) = (p["lon"].as_f64(), p["lat"].as_f64())
        && p["kind"] == "climbing_outdoor"
    {
        p["crags_near"] = logged(store::crags_near(&app.pool, &source, id, lon, lat).await, "crags near")
            .unwrap_or(Value::Null);
    }
    Ok(Json(p))
}

/// A Camptocamp document's line and a card saying whose it is: the stored one, else (`ask`) the live one,
/// stored for next time.
async fn c2c_line(app: &App, kind: Kind, id: i64, ask: bool) -> Option<(Value, Value)> {
    let stored = logged(store::line(&app.pool, "c2c", kind, id).await, "stored line")?;
    if stored.is_some() || !ask {
        return stored;
    }
    logged(store::upsert(&app.pool, &app.c2c.doc(kind, id).await?).await, "store live line")?;
    logged(store::line(&app.pool, "c2c", kind, id).await, "stored line")?
}

/// The value, or None with the error logged: for what a page can do without.
fn logged<T>(r: Result<T, impl std::fmt::Display>, what: &str) -> Option<T> {
    r.map_err(|e| error!(error = %e, "{what}")).ok()
}

/// The line the store already knows for a document that has none of its own (`store::borrowed_line`), into
/// `doc` with `line_from` naming it. False when there is none.
async fn stored_track(app: &App, source: &str, kind: Kind, id: i64, doc: &mut Value) -> bool {
    match store::borrowed_line(&app.pool, source, kind, id).await {
        Ok(Some((line, from))) => {
            (doc["line"], doc["line_from"]) = (line, from);
            true
        }
        Ok(None) => false,
        Err(e) => {
            error!(error = %e, "stored track");
            false
        }
    }
}

/// A Camptocamp route or outing without a line of its own, and none in the store (`stored_track`), asks
/// Camptocamp: for an outing the drawn line of its route, then the GPS track of the best outing on the same
/// route (`c2c::Client::tracks_on`), which the route then keeps (`line_from`) so the map draws it too.
/// `outings_checked` says how many outings were looked at when none has a track.
async fn borrow_line(
    app: &App,
    kind: Kind,
    id: i64,
    doc: &mut Value,
    live: Option<&Value>,
    first_page: Option<Value>,
) -> Option<()> {
    let (route, up, page) = match kind {
        Kind::Route => (id, doc["height_diff_up"].as_i64(), first_page),
        Kind::Outing => {
            let (route, up) = c2c::only_route(live?)?;
            if let Some((line, from)) = c2c_line(app, Kind::Route, route, false).await {
                (doc["line"], doc["line_from"]) = (line, from);
                return Some(());
            }
            (route, up, app.c2c.outings_on(route, 0).await)
        }
    };
    let (tracked, checked) = app.c2c.tracks_on(route, up, page).await;
    doc["outings_checked"] = checked.into();
    for outing in tracked.into_iter().take(3) {
        if let Some((line, from)) = c2c_line(app, Kind::Outing, outing, true).await {
            (doc["line"], doc["line_from"]) = (line, from);
            if let Err(e) = store::keep_line_from(&app.pool, "c2c", route, outing).await {
                error!(error = %e, "keep borrowed track");
            }
            return Some(());
        }
    }
    None
}

#[derive(Deserialize)]
struct HomeQuery {
    doc: Option<String>,
}

/// The app's page. An itinerary's link (`/?doc=c2c/route/42`) leads to that route's own address, or, when it says
/// more (a camera, a tool), gets the itinerary in its head (page.rs). A link to nothing known, or a query the app
/// reads itself, gets the page as it is.
async fn home(
    State(app): State<App>,
    uri: axum::http::Uri,
    q: Result<axum::extract::Query<HomeQuery>, QueryRejection>,
) -> Response {
    let wanted = q.ok().and_then(|q| q.0.doc).and_then(|d| {
        let mut parts = d.splitn(3, '/');
        let source = parts.next()?.to_owned();
        let kind = Kind::parse(parts.next()?)?;
        Some((source, kind, parts.next()?.parse::<i64>().ok()?))
    });
    let html = app_page(&app).await;
    let Ok(Html(html)) = html else { return html.into_response() };
    let Some((source, kind, id)) = wanted else { return Html(page::home(&html)).into_response() };
    // A busy database must not hold back the page itself.
    let held = tokio::time::timeout(Duration::from_secs(2), store::doc(&app.pool, &source, kind, id)).await;
    match held {
        Ok(Ok(Some((doc, _)))) if kind == Kind::Route => {
            let path = page::route_path(&source, id, doc["title"].as_str().unwrap_or_default());
            if uri.query().is_some_and(|q| !q.contains('&')) {
                return Redirect::permanent(&path).into_response();
            }
            Html(page::with_doc(&html, &doc, &format!("{}{path}", page::SITE), true)).into_response()
        }
        // An outing's text is its author's, no derivatives: its page is for who follows the link.
        Ok(Ok(Some((doc, _)))) => {
            let url = format!("{}/?doc={source}/{}/{id}", page::SITE, kind.as_str());
            Html(page::with_doc(&html, &doc, &url, false)).into_response()
        }
        Ok(Err(e)) => {
            error!(error = %e, "an itinerary's page head");
            Html(html).into_response()
        }
        Ok(Ok(None)) | Err(_) => Html(html).into_response(),
    }
}

/// The app's page as it was built.
async fn app_page(app: &App) -> Result<Html<String>, ApiError> {
    Ok(Html(tokio::fs::read_to_string(app.web.join("index.html")).await.map_err(|_| not_found())?))
}

/// What an address that leads nowhere is answered.
async fn missing() -> Response {
    (StatusCode::NOT_FOUND, Html(page::missing())).into_response()
}

#[derive(Deserialize)]
struct RoutePath {
    reference: String,
}

/// A route's own page (page.rs). Its address without the route's name, or with an older one, leads to the one it
/// has now.
async fn route_page(
    State(app): State<App>,
    Path(asked): Path<RoutePath>,
    uri: axum::http::Uri,
) -> Result<Response, ApiError> {
    let Some((source, id)) = page::parse_reference(&asked.reference) else { return Ok(missing().await) };
    let Some((doc, listed)) = store::route(&app.pool, source, id).await? else { return Ok(missing().await) };
    let path = page::route_path(source, id, doc["title"].as_str().unwrap_or_default());
    if uri.path() != path {
        return Ok(Redirect::permanent(&path).into_response());
    }
    let activities: Vec<&str> =
        doc["activities"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    let at = (doc["lon"].as_f64().unwrap_or_default(), doc["lat"].as_f64().unwrap_or_default());
    let (html, outings, months, near) = tokio::join!(
        app_page(&app),
        store::outings_on(&app.pool, source, id, 8),
        store::outing_months(&app.pool, source, id),
        store::routes_near(&app.pool, (source, id), at, &activities, 8),
    );
    // Its own facts are the page: it goes without what is around it when that fails.
    let around = page::Around {
        outings: logged(outings, "outings on a route").unwrap_or_default(),
        months: logged(months, "outings by month").unwrap_or_default(),
        near: logged(near, "routes near a route").unwrap_or_default(),
    };
    Ok(Html(page::route_page(&html?.0, &doc, &around, listed)).into_response())
}

/// The routes counted by activity and area, kept an hour: it reads every route.
async fn hubs(app: &App) -> Result<Arc<page::Hubs>, ApiError> {
    let mut kept = app.hubs.lock().await;
    if let Some((_, h)) = kept.as_ref().filter(|(at, _)| at.elapsed() < HUBS_KEPT) {
        return Ok(h.clone());
    }
    let h: Arc<page::Hubs> = store::hubs(&app.pool).await?.into();
    *kept = Some((Instant::now(), h.clone()));
    Ok(h)
}

async fn all_lists(State(app): State<App>) -> Result<Html<String>, ApiError> {
    Ok(Html(page::all_lists(&hubs(&app).await?)))
}

async fn sport_lists(State(app): State<App>, Path(sport): Path<String>) -> Result<Response, ApiError> {
    let Some(sport) = page::sport_named(&sport) else { return Ok(missing().await) };
    Ok(Html(page::sport_lists(sport, &page::areas_of(&hubs(&app).await?, sport))).into_response())
}

#[derive(Deserialize)]
struct PageQuery {
    page: Option<i64>,
}

/// One page of an activity's routes in an area, named as addresses write it.
async fn route_list(
    State(app): State<App>,
    Path((sport, area)): Path<(String, String)>,
    Query(q): Query<PageQuery>,
) -> Result<Response, ApiError> {
    let Some(sport) = page::sport_named(&sport) else { return Ok(missing().await) };
    let areas = page::areas_of(&hubs(&app).await?, sport);
    let wanted = if area == page::ELSEWHERE { "" } else { &area };
    let Some((name, written, _)) = areas.iter().find(|(name, ..)| page::slug(name) == wanted) else {
        return Ok(missing().await);
    };
    let written: &[String] = if name.is_empty() { &[] } else { written };
    let n = q.page.unwrap_or(1);
    if !(1..=1000).contains(&n) {
        return Ok(missing().await);
    }
    let (total, cards) =
        store::hub_routes(&app.pool, sport.ids, written, (n - 1) * page::PER_LIST, page::PER_LIST).await?;
    if n > page::pages(total) {
        return Ok(missing().await);
    }
    Ok(Html(page::route_list(sport, name, (n, total, &cards), &areas)).into_response())
}

/// The sitemaps' index, or with `?page=` one of the sitemaps it lists, for search engines: 0 the pages and the
/// lists, from 1 the routes.
async fn sitemap(State(app): State<App>, Query(q): Query<PageQuery>) -> Result<Response, ApiError> {
    let body = match q.page {
        None => page::sitemap_index(store::route_count(&app.pool).await?),
        Some(0) => page::sitemap(&page::list_paths(&hubs(&app).await?)),
        Some(p @ 1..=1000) => {
            let routes =
                store::routes_page(&app.pool, (p - 1) * page::PER_SITEMAP, page::PER_SITEMAP).await?;
            if routes.is_empty() && p > 1 {
                return Err(not_found());
            }
            let paths: Vec<_> = routes
                .iter()
                .map(|(source, id, title, told)| (page::route_path(source, *id, title), *told))
                .collect();
            page::sitemap(&paths)
        }
        Some(_) => return Err(bad("page")),
    };
    Ok(([(header::CONTENT_TYPE, "application/xml; charset=utf-8")], body).into_response())
}

/// One document with its full line, plus what only the source has right now: description, photos, the
/// latest outings on a route.
async fn doc(
    State(app): State<App>,
    Path((source, kind, id)): Path<(String, String, i64)>,
) -> Result<Json<Value>, ApiError> {
    let kind = Kind::parse(&kind).ok_or_else(|| bad("kind"))?;
    let mut held = store::doc(&app.pool, &source, kind, id).await?;
    // Posted since the last sync (a route's page lists its outings live): fetch it now, as the sync would.
    if held.is_none()
        && source == "c2c"
        && let Some(d) = app.c2c.doc(kind, id).await
    {
        logged(store::upsert(&app.pool, &d).await, "store a document not synced yet");
        held = store::doc(&app.pool, &source, kind, id).await?;
    }
    let (mut doc, line_pending) = held.ok_or_else(not_found)?;

    let mut trailheads = Vec::new();
    if source == "c2c" {
        let (live, outings) = match kind {
            Kind::Route => tokio::join!(app.c2c.page(kind, id), app.c2c.outings_on(id, 0)),
            Kind::Outing => (app.c2c.page(kind, id).await, None),
        };
        // Not fetched by the backfill yet: the live document has the line, so store it now.
        if line_pending && let Some(d) = live.as_ref().and_then(|v| c2c::parse(kind, v, true)) {
            if let Err(e) = store::upsert(&app.pool, &d).await {
                error!(error = %e, "store live line");
            }
            doc["line"] = match d.line {
                Line::Fetched(Some(geometry)) => geometry,
                _ => Value::Null,
            };
        }
        doc["recent_outings"] = outings.as_ref().map_or(Value::Null, c2c::recent_outings);
        if let Some(page) = &outings {
            doc["months"] = json!({ "counts": c2c::outing_months(page), "total": c2c::total(page) });
        }
        if doc["line"].is_null() && !stored_track(&app, &source, kind, id, &mut doc).await {
            borrow_line(&app, kind, id, &mut doc, live.as_ref(), outings).await;
        }
        trailheads = live.as_ref().map(c2c::linked_trailheads).unwrap_or_default();
        // The route an outing was on, so its page can say what the route is under what was done on it.
        if kind == Kind::Outing {
            doc["route_id"] =
                live.as_ref().and_then(c2c::only_route).map_or(Value::Null, |(route, _)| json!(route));
        }
        doc["live"] = live.as_ref().map_or(Value::Null, c2c::live_fields);
    } else if doc["line"].is_null() {
        stored_track(&app, &source, kind, id, &mut doc).await;
    }
    // Last resort: other itineraries whose line passes around the same spot. Suggestions, not this route's line.
    if doc["line"].is_null() {
        let around = logged(store::lines_around(&app.pool, &source, kind, id).await, "lines around");
        doc["around"] = around.flatten().unwrap_or(Value::Null);
    }
    // Skitour's outings, and Camptocamp's when it did not answer: the ones we hold.
    if kind == Kind::Route && doc["recent_outings"].as_array().is_none_or(Vec::is_empty) {
        let held = logged(store::outings_on(&app.pool, &source, id, 8).await, "outings on a route");
        doc["recent_outings"] = held.unwrap_or(Value::Null);
    }
    if kind == Kind::Route
        && doc["months"].is_null()
        && let Some(counts) = logged(store::outing_months(&app.pool, &source, id).await, "outings by month")
    {
        let total: i64 = counts.iter().sum();
        doc["months"] = json!({ "counts": counts, "total": total });
    }
    doc["has_line"] = Value::Bool(!doc["line"].is_null());
    doc["parking"] = parking(&app, &trailheads, &doc["line"]).await;
    Ok(Json(doc))
}

/// A model's answer in `schema`, paid from the budget and counted. 503 when there is no model, when the day's or
/// the month's budget is spent, or when the model gave no answer: the page then goes without.
async fn ask_model(
    app: &App,
    code: i64,
    feature: &str,
    ask: &Ask<'_>,
    schema: &Value,
) -> Result<Value, ApiError> {
    let model = model_in_budget(app, feature).await?;
    let (usage, answer) = model.json(ask, schema).await;
    spent(app, code, feature, ask.model, usage).await;
    answer.map_err(|e| {
        error!(feature, error = %format!("{e:#}"), "the model gave no answer");
        no_model()
    })
}

/// The model, while the day's budget and the month's last.
async fn model_in_budget<'a>(app: &'a App, feature: &str) -> Result<&'a anthropic::Client, ApiError> {
    let model = app.model.as_deref().ok_or_else(no_model)?;
    let (day, month) = store::model_spent(&app.pool).await?;
    if day >= DAILY_BUDGET || month >= MONTHLY_BUDGET {
        warn!(feature, day, month, "the model's budget is spent");
        return Err(no_model());
    }
    Ok(model)
}

/// Counts a call to the model, answered or not, under the access code it was made for: its tokens were paid for.
async fn spent(app: &App, code: i64, feature: &str, model: Model, usage: anthropic::Usage) {
    let cost = usage.micros(model);
    if cost > 0
        && let Err(e) =
            store::add_model_call(&app.pool, feature, model.id(), (usage.input, usage.output), cost, code)
                .await
    {
        error!(error = %e, "count a call to the model");
    }
}

fn no_model() -> ApiError {
    ApiError(StatusCode::SERVICE_UNAVAILABLE, "not available right now".into())
}

#[derive(Deserialize)]
struct WishQuery {
    q: Option<String>,
}

/// What a sentence typed in the search box asks for, as the filters of `web/src/wish.ts`, when the page's own
/// patterns did not read it (`wish.rs`); `null` when it reads as a name. A sentence keeps its reading a month.
async fn wish(
    State(app): State<App>,
    headers: HeaderMap,
    Query(q): Query<WishQuery>,
) -> Result<Json<Value>, ApiError> {
    let code = access(&app, &headers).await?;
    let Some(sentence) = wish::sentence(&typed(q.q.as_deref(), 160)) else {
        return Ok(Json(Value::Null));
    };
    let key = wish::key(&sentence);
    if let Some(kept) = store::model_answer(&app.pool, &key).await? {
        return Ok(Json(kept));
    }
    let told = [json!({ "role": "user", "content": sentence })];
    let ask =
        Ask { model: Model::Haiku, effort: "low", max_tokens: 2000, system: wish::SYSTEM, messages: &told };
    let read = wish::checked(&ask_model(&app, code, "wish", &ask, &wish::schema()).await?);
    store::keep_model_answer(&app.pool, &key, &read, wish::KEPT_HOURS).await?;
    Ok(Json(read))
}

#[derive(Deserialize)]
struct TrustQuery {
    /// The avalanche warning region the itinerary is in, as the map names it ("FR-01"), when it has one: the
    /// reading asked for then reads its bulletins.
    region: Option<String>,
    /// Have the model read the itinerary when no reading is kept. Without it only a kept reading is given.
    #[serde(default)]
    ask: bool,
}

/// The confidence reading of an itinerary for today and the days after (`trust.rs`), with what it was
/// read from; `null` when none is kept and none is asked for. One reading answers every visitor for six hours.
// shortcut: two visitors asking at the same second for the same itinerary both pay; share the call when the
// logs show it happening.
async fn trust(
    State(app): State<App>,
    headers: HeaderMap,
    Path((source, kind, id)): Path<(String, String, i64)>,
    Query(q): Query<TrustQuery>,
) -> Result<Json<Value>, ApiError> {
    let code = access(&app, &headers).await?;
    let kind = Kind::parse(&kind).ok_or_else(|| bad("kind"))?;
    let region = q.region.filter(|r| !r.is_empty());
    if region.as_deref().is_some_and(|r| !avalanche::is_region(r)) {
        return Err(bad("region: a warning region, like FR-01"));
    }
    let today = avalanche::today();
    let key = trust::key(&source, kind.as_str(), id, today);
    if let Some(kept) = store::model_answer(&app.pool, &key).await? {
        return Ok(Json(kept));
    }
    if !q.ask {
        return Ok(Json(Value::Null));
    }
    let dossier = dossier(&app, &source, kind, id, region.as_deref()).await?;
    let told = [json!({ "role": "user", "content": dossier.to_string() })];
    let ask = Ask {
        model: Model::Opus,
        effort: "medium",
        max_tokens: 8000,
        system: trust::SYSTEM,
        messages: &told,
    };
    let answer = ask_model(&app, code, "trust", &ask, &trust::schema()).await?;
    let Some(mut reading) = trust::checked(&answer, today) else {
        error!(%answer, "a reading without all its days");
        return Err(no_model());
    };
    reading["read_from"] = trust::sources(&dossier);
    reading["made_at"] = json!(chrono::Utc::now());
    store::keep_model_answer(&app.pool, &key, &reading, trust::KEPT_HOURS).await?;
    Ok(Json(reading))
}

/// What is known today of an itinerary's conditions (`trust::dossier`): the forecast at its top, its latest
/// outings' ratings, and the avalanche bulletins of `region` when one is named.
async fn dossier(
    app: &App,
    source: &str,
    kind: Kind,
    id: i64,
    region: Option<&str>,
) -> Result<Value, ApiError> {
    let (doc, _) = store::doc(&app.pool, source, kind, id).await?.ok_or_else(not_found)?;
    let (Some(lon), Some(lat)) = (doc["lon"].as_f64(), doc["lat"].as_f64()) else {
        return Err(not_found());
    };
    let bulletins = async {
        match region {
            Some(r) => avalanche::told(r).await,
            None => Value::Null,
        }
    };
    let (weather, bulletins) =
        tokio::join!(open_meteo::forecast(lat, lon, doc["elevation_max"].as_i64(), trust::DAYS), bulletins);
    let weather = logged(weather, "forecast for a reading").unwrap_or_default();
    // An outing is its own latest report.
    let outings = match kind {
        Kind::Route => store::outings_rated(&app.pool, source, id, 8).await?,
        Kind::Outing => json!([{ "date": doc["date"], "condition": doc["condition"] }]),
    };
    Ok(trust::dossier(&doc, &outings, &bulletins, &weather, avalanche::today()))
}

/// The planning assistant (`assistant.rs`): the conversation so far, text only, and where the map looks; the
/// model's answer, with the cards of the itineraries it names. The model looks in our own catalogue through
/// its tools, a few turns at most, and each turn is paid from the budget.
// shortcut: the answer comes whole after 10 to 40 s; stream it when people wait on it every day.
async fn assistant(
    State(app): State<App>,
    headers: HeaderMap,
    JsonBody(body): JsonBody<Value>,
) -> Result<Json<Value>, ApiError> {
    let code = access(&app, &headers).await?;
    let mut messages =
        assistant::history(&body).ok_or_else(|| bad("messages: the conversation, ending with a question"))?;
    let system = assistant::system(
        avalanche::today(),
        assistant::centre(&body),
        assistant::open(&body).as_ref(),
        assistant::level(&body),
    );
    let region = assistant::region(&body);
    let tools = assistant::tools(region.is_some());
    let started = Instant::now();
    let mut seen = Vec::new();
    for turn in 1..=assistant::TURNS {
        let model = model_in_budget(&app, "assistant").await?;
        let ask = Ask {
            model: Model::Opus,
            effort: "medium",
            max_tokens: 8000,
            system: &system,
            messages: &messages,
        };
        // Past the last turn, or the time the route is given, it answers with what it has found.
        let may_call = turn < assistant::TURNS && started.elapsed() < Duration::from_secs(25);
        let (usage, answer) = model.turn(&ask, &tools, may_call).await;
        spent(&app, code, "assistant", ask.model, usage).await;
        let (blocks, calls) = answer.map_err(|e| {
            error!(error = %format!("{e:#}"), "the assistant gave no answer");
            no_model()
        })?;
        if !calls {
            return Ok(Json(assistant::reply(&anthropic::texts(&blocks), &seen)));
        }
        let mut results = Vec::new();
        for call in blocks.as_array().into_iter().flatten().filter(|b| b["type"] == "tool_use") {
            results.push(assistant::result(call, assistant_tool(&app, call, region, &mut seen).await));
        }
        messages.push(json!({ "role": "assistant", "content": blocks }));
        messages.push(json!({ "role": "user", "content": results }));
    }
    error!("the assistant never answered");
    Err(no_model())
}

/// What a tool of the assistant finds, as the model reads it; a failure is its reason, for the model to ask
/// otherwise. The cards found are kept in `seen`: the answer may only name those.
async fn assistant_tool(
    app: &App,
    call: &Value,
    region: Option<&str>,
    seen: &mut Vec<Value>,
) -> Result<Value, String> {
    let said = |ApiError(_, why): ApiError| why;
    let input = &call["input"];
    let point = || match (input["lon"].as_f64(), input["lat"].as_f64()) {
        (Some(lon), Some(lat)) => Ok((lon, lat)),
        _ => Err("lon and lat required".to_string()),
    };
    // The search's filters, around the point the model gives.
    let filters = || -> Result<Filters, String> {
        let mut asked = input.clone();
        if let Ok((lon, lat)) = point() {
            asked["bbox"] = assistant::around(lon, lat, input["radius_km"].as_f64().unwrap_or(25.0)).into();
        }
        asked["kind"] = "route".into();
        serde_json::from_value(asked).map_err(|e| e.to_string())
    };
    match call["name"].as_str() {
        Some("find_places") => {
            let name = typed(input["name"].as_str(), 80);
            if name.chars().count() < 2 {
                return Err("name: two letters at least".into());
            }
            store::places_named(&app.pool, &name, None, None, 3.0, 6).await.map_err(|e| said(e.into()))
        }
        Some("search_itineraries") => {
            let f = filters()?;
            let (q, b) = (typed(f.q.as_deref(), 120), f.bbox().map_err(said)?);
            if q.is_empty() && b.is_none() {
                return Err("q, or lon and lat, required".into());
            }
            if too_short(&q, b.is_some()) {
                return Ok(json!([]));
            }
            let wanted = f.wanted().map_err(said)?;
            let found = store::search(app.searching(&q), &q, b, store::Sort::Best, 12, wanted)
                .await
                .map_err(|e| said(e.into()))?;
            let cards = found.as_array().map(Vec::as_slice).unwrap_or_default();
            seen.extend_from_slice(cards);
            Ok(cards.iter().map(assistant::told).collect())
        }
        Some("conditions") => {
            let (source, kind, id) = input["ref"]
                .as_str()
                .and_then(assistant::parse_ref)
                .and_then(|(source, kind, id)| Some((source, Kind::parse(kind)?, id)))
                .ok_or("ref: as search_itineraries gave it, like c2c/route/123")?;
            let mut known = dossier(app, source, kind, id, None).await.map_err(said)?;
            let key = trust::key(source, kind.as_str(), id, avalanche::today());
            known["reading"] = store::model_answer(&app.pool, &key).await.map_err(|e| said(e.into()))?.into();
            Ok(known)
        }
        Some("recent_outings") => {
            point()?;
            let f = filters()?;
            let b = f.bbox().map_err(said)?.ok_or("lon and lat required")?;
            let (act, extra) = (f.activities().map_err(said)?, f.extra().map_err(said)?);
            let found = store::ideas(&app.pool, b, act, None, extra).await.map_err(|e| said(e.into()))?;
            let done = assistant::recent(found.as_array().map(Vec::as_slice).unwrap_or_default());
            seen.extend(done.iter().map(|c| (*c).clone()));
            Ok(done.iter().map(|c| assistant::told_done(c)).collect())
        }
        Some("huts_near") => {
            let (lon, lat) = point()?;
            let huts = store::stays_near(&app.pool, lon, lat, 8).await.map_err(|e| said(e.into()))?;
            let keys = ["name", "kind", "elevation", "lon", "lat", "warden", "season", "winter_room"];
            Ok(huts.as_array().into_iter().flatten().map(|h| assistant::picked(h, &keys)).collect())
        }
        Some("crags_near") => {
            point()?;
            let b = filters()?.bbox().map_err(said)?.ok_or("lon and lat required")?;
            let found =
                store::crags(&app.pool, b, store::CragFilter::default()).await.map_err(|e| said(e.into()))?;
            Ok(found["features"].as_array().into_iter().flatten().take(10).map(assistant::crag).collect())
        }
        Some("avalanche_bulletin") => {
            let region = region.ok_or("no warning region under the map centre")?;
            let mut told = avalanche::told(region).await;
            told["region"] = region.into();
            Ok(told)
        }
        _ => Err("no such tool".into()),
    }
}

/// A document's line as a GPX file, for what follows a file and reads no JSON: a watch's own navigation opens
/// it as a course. The line is the one the store holds, the document's own or the one its page borrows, and the
/// file names whose it is.
// shortcut: a line Camptocamp has and the backfill has not fetched yet is not asked for here, as `doc` does;
// ask for it when watches are more than a prototype.
async fn line_gpx(
    State(app): State<App>,
    Path((source, kind, id)): Path<(String, String, i64)>,
) -> Result<Response, ApiError> {
    let kind = Kind::parse(&kind).ok_or_else(|| bad("kind"))?;
    let (line, card) = match store::line(&app.pool, &source, kind, id).await? {
        Some(own) => own,
        None => store::borrowed_line(&app.pool, &source, kind, id).await?.ok_or_else(not_found)?,
    };
    let parts = geo::parts(&line).ok_or_else(not_found)?;
    Ok(([(header::CONTENT_TYPE, "application/gpx+xml")], gpx(&card, &parts)).into_response())
}

/// A route with its own line, for the map other sites frame. From the database alone: a busy page elsewhere must not
/// become as many calls to Camptocamp. A line borrowed from an outing is its author's, and stays on our page.
async fn embed_route(
    State(app): State<App>,
    Path((source, id)): Path<(String, i64)>,
) -> Result<Json<Value>, ApiError> {
    match store::doc(&app.pool, &source, Kind::Route, id).await? {
        Some((doc, _)) if !doc["line"].is_null() => Ok(Json(doc)),
        _ => Err(not_found()),
    }
}

/// A line as a GPX 1.1 track, a segment for each part, named and credited from the card of the document it
/// comes from.
fn gpx(card: &Value, parts: &[Vec<Point>]) -> String {
    let text = |k: &str| card[k].as_str().unwrap_or_default();
    let title = xml(text("title"));
    let credit: Vec<&str> = [text("author"), text("license")].into_iter().filter(|t| !t.is_empty()).collect();
    let segment = |part: &Vec<Point>| {
        let points: Vec<String> =
            part.iter().map(|(lon, lat)| format!("<trkpt lat=\"{lat}\" lon=\"{lon}\"/>")).collect();
        format!("<trkseg>{}</trkseg>\n", points.concat())
    };
    let segments: Vec<String> = parts.iter().filter(|p| p.len() > 1).map(segment).collect();
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <gpx version=\"1.1\" creator=\"Rimaye\" xmlns=\"http://www.topografix.com/GPX/1/1\">\n\
         <metadata><name>{title}</name><desc>{}</desc><link href=\"{}\"/></metadata>\n\
         <trk><name>{title}</name>\n{}</trk>\n</gpx>\n",
        xml(&credit.join(", ")),
        xml(text("url")),
        segments.concat(),
    )
}

/// Text as XML holds it, between tags or inside a double-quoted attribute.
pub(crate) fn xml(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// The itineraries in a box as a watch takes them: a dozen at most, each a title, its climb and the document
/// to ask `line_gpx` for, inside an object (a Garmin watch reads no bare list). The search's filters apply.
async fn watch_lines(State(app): State<App>, Query(f): Query<Filters>) -> Result<Json<Value>, ApiError> {
    let b = f.bbox()?.ok_or_else(|| bad("bbox required"))?;
    let limit = f.limit.unwrap_or(12).clamp(1, 12);
    let cards = store::search(&app.pool, "", Some(b), f.sort, limit, f.wanted()?).await?;
    Ok(Json(json!({ "lines": brief(&cards) })))
}

/// The little of each card a watch keeps: an answer past a few kilobytes does not fit its memory.
fn brief(cards: &Value) -> Vec<Value> {
    let one = |c: &Value| {
        let doc = format!("{}/{}/{}", c["source"].as_str()?, c["kind"].as_str()?, c["id"].as_i64()?);
        Some(json!({ "doc": doc, "title": c["title"], "up": c["height_diff_up"] }))
    };
    cards.as_array().into_iter().flatten().filter_map(one).collect()
}

#[derive(Deserialize)]
struct PlanQuery {
    /// Where the day starts and where it goes, each as "lon,lat". One of them is enough.
    from: Option<String>,
    to: Option<String>,
    act: Option<String>,
}

/// "lon,lat" in degrees. None when the parameter is absent or empty.
fn lon_lat(raw: Option<&str>, name: &str) -> Result<Option<Point>, ApiError> {
    let Some(raw) = raw.filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let point =
        raw.split_once(',').and_then(|(lon, lat)| Some((lon.trim().parse().ok()?, lat.trim().parse().ok()?)));
    match point {
        Some((lon, lat)) if (-180.0..=180.0).contains(&lon) && (-90.0..=90.0).contains(&lat) => {
            Ok(Some((lon, lat)))
        }
        _ => Err(bad(&format!("{name}: lon,lat in degrees"))),
    }
}

/// What the itineraries we hold answer to a trip (`plan::ways`). `from` and `to`: the ways from one to the
/// other, the first being the one to look at first, then what else reaches the goal (`to_goal`) or leaves the
/// start (`from_start`). `to` alone: every way up it, each with where it starts. `from` alone: where the
/// lines leaving it go. A way is told by one site or by both (`docs`, the one whose `line` is given first)
/// and names the trailhead beside its start (`parking`, null when the index has none there); `passing`: it
/// is named after another place than the goal and only passes there. `start` and `goal`: the place of the
/// mountain index each end is called after.
async fn plan(State(app): State<App>, Query(q): Query<PlanQuery>) -> Result<Json<Value>, ApiError> {
    let (from, to) = (lon_lat(q.from.as_deref(), "from")?, lon_lat(q.to.as_deref(), "to")?);
    if from.is_none() && to.is_none() {
        return Err(bad("from or to required"));
    }
    let activities = activity_ids(q.act.as_deref())?;
    // A summit shares its spot with a take-off, a cross, a hut: a line to the goal may be named after any.
    let places_at = async |end: Option<Point>| match end {
        Some((lon, lat)) => logged(store::places_near(&app.pool, lon, lat, 6).await, "places at an end"),
        None => None,
    };
    let (starts, goals) = (places_at(from).await, places_at(to).await);
    let there = |p: &&Value| match (p["lon"].as_f64(), p["lat"].as_f64(), to) {
        (Some(lon), Some(lat), Some(goal)) => plan::at_goal((lon, lat), goal),
        _ => false,
    };
    let names: Vec<&str> = goals
        .iter()
        .filter_map(Value::as_array)
        .flatten()
        .filter(there)
        .filter_map(|p| p["name"].as_str())
        .collect();
    let known = store::routes_between(&app.pool, &plan::reach(from, to), &names, activities).await?;
    let found = plan::ways(&known, from, to, chrono::Utc::now().date_naive());
    let mut answer = Map::new();
    for (name, ways) in [("joins", found.joins), ("to_goal", found.to_goal), ("from_start", found.from_start)]
    {
        let mut list = Vec::with_capacity(ways.len());
        for way in ways {
            let lead = &known[way.docs[0]];
            let (lon, lat) = way.starts_at.unzip();
            let parking = match way.starts_at {
                Some(_) => {
                    logged(store::parking(&app.pool, &[], lon, lat).await, "parking").unwrap_or(Value::Null)
                }
                None => Value::Null,
            };
            list.push(json!({
                "docs": way.docs.iter().map(|&i| &known[i].card).collect::<Vec<_>>(),
                "line": lead.line,
                "line_from": lead.line_from,
                "passing": way.to_gap.is_some() && !way.named && !names.is_empty(),
                "from_gap": way.from_gap.map(f64::round),
                "to_gap": way.to_gap.map(f64::round),
                "starts_at": way.starts_at.map(|p| [p.0, p.1]),
                "ends_at": [way.ends_at.0, way.ends_at.1],
                "reports": way.reports,
                "last_report": way.last_report,
                "parking": parking.get(0),
            }));
        }
        answer.insert(name.into(), list.into());
    }
    // The one the most itineraries are named after, the nearest of them.
    let called = |places: Option<Value>| {
        let Some(Value::Array(near)) = places else { return Value::Null };
        near.into_iter().rev().max_by_key(|p| p["routes"].as_i64()).unwrap_or(Value::Null)
    };
    answer.insert("start".into(), called(starts));
    answer.insert("goal".into(), called(goals));
    Ok(Json(answer.into()))
}

/// Where to leave the car, as places of the mountain index: the trailheads Camptocamp links to the route,
/// else (Skitour, a route with none linked) those within ~500 m of where the line starts.
/// The nearest to that start first, four at most.
async fn parking(app: &App, linked: &[i64], line: &Value) -> Value {
    // A line in several parts starts with its first part.
    let start =
        line.pointer("/coordinates/0/0").filter(|p| p.is_array()).or_else(|| line.pointer("/coordinates/0"));
    let (lon, lat) = (start.and_then(|p| p[0].as_f64()), start.and_then(|p| p[1].as_f64()));
    store::parking(&app.pool, linked, lon, lat).await.unwrap_or_else(|e| {
        error!(error = %e, "parking");
        Value::Null
    })
}

/// Real photos taken in view, from Camptocamp, as GeoJSON points.
async fn photos(State(app): State<App>, Query(f): Query<Filters>) -> Result<Json<Value>, ApiError> {
    let b = f.bbox()?.ok_or_else(|| bad("bbox required"))?;
    let features = app.c2c.photos(b, f.cat == Some(PhotoCategory::Topo)).await;
    Ok(Json(json!({ "type": "FeatureCollection", "features": features })))
}

/// Webcams in view, as GeoJSON points (`webcams.rs`).
async fn webcams_in_view(State(app): State<App>, Query(f): Query<Filters>) -> Result<Json<Value>, ApiError> {
    let b = f.bbox()?.ok_or_else(|| bad("bbox required"))?;
    Ok(Json(webcams::in_box(b, app.windy.as_deref()).await))
}

/// The snow depth measured at the stations in the box (snow_stations.rs).
async fn snow_stations_in_view(Query(f): Query<Filters>) -> Result<Json<Value>, ApiError> {
    let b = f.bbox()?.ok_or_else(|| bad("bbox required"))?;
    Ok(Json(snow_stations::in_box(b).await))
}

#[derive(Deserialize)]
struct LatestQuery {
    /// Saved pages as the Saved tab names them, separated by commas: "c2c/route/123,c2c/place/45".
    pages: String,
}

/// The saved routes and places split by kind, each a list of sources and a list of ids as `store::latest` takes
/// them; outings, which the Saved tab does not compare, are left out.
type Pages = ((Vec<String>, Vec<i64>), (Vec<String>, Vec<i64>));

fn saved_pages(pages: &str) -> Result<Pages, ApiError> {
    let (mut routes, mut places): Pages = Default::default();
    for page in pages.split(',').filter(|p| !p.is_empty()) {
        let mut part = page.split('/');
        let (Some(source), Some(kind), Some(Ok(id)), None) =
            (part.next(), part.next(), part.next().map(str::parse::<i64>), part.next())
        else {
            return Err(bad("pages"));
        };
        let into = match kind {
            "route" => &mut routes,
            "place" => &mut places,
            "outing" => continue,
            _ => return Err(bad("pages")),
        };
        into.0.push(source.to_owned());
        into.1.push(id);
    }
    if routes.1.len() + places.1.len() > 60 {
        return Err(bad("60 pages at most"));
    }
    Ok((routes, places))
}

/// For the Saved tab: where each saved route and place is, its top, and the latest outing on it (`store::latest`).
async fn latest(State(app): State<App>, Query(q): Query<LatestQuery>) -> Result<Json<Value>, ApiError> {
    let (routes, places) = saved_pages(&q.pages)?;
    Ok(Json(store::latest(&app.pool, (&routes.0, &routes.1), (&places.0, &places.1)).await?))
}

#[derive(Deserialize)]
struct CoversQuery {
    kind: String,
    /// Camptocamp ids, separated by commas: the cards on screen.
    ids: String,
}

/// The photo of each card, as {id: thumbnail or null}. A document never read in full is fetched from Camptocamp
/// once and stored, so only the cards someone looks at cost a call.
async fn covers(State(app): State<App>, Query(q): Query<CoversQuery>) -> Result<Json<Value>, ApiError> {
    let kind = Kind::parse(&q.kind).ok_or_else(|| bad("kind"))?;
    let ids: Vec<i64> = q.ids.split(',').map(str::parse).collect::<Result<_, _>>().map_err(|_| bad("ids"))?;
    if !(1..=25).contains(&ids.len()) {
        return Err(bad("1 to 25 ids"));
    }
    let mut found = Map::new();
    let mut todo = JoinSet::new();
    for (id, photo, checked) in store::photos(&app.pool, kind, &ids).await? {
        if checked {
            found.insert(id.to_string(), photo.into());
            continue;
        }
        let app = app.clone();
        todo.spawn(async move {
            let d = app.c2c.doc(kind, id).await?;
            if let Err(e) = store::upsert(&app.pool, &d).await {
                error!(error = %e, "store cover");
            }
            Some((id, d.photo))
        });
    }
    while let Some(done) = todo.join_next().await {
        if let Ok(Some((id, photo))) = done {
            found.insert(id.to_string(), photo.into());
        }
    }
    Ok(Json(Value::Object(found)))
}

/// What the Feedback sheet sends: the message, an email to answer to if given, the page it was sent from.
#[derive(Deserialize)]
struct FeedbackForm {
    message: String,
    #[serde(default)]
    email: String,
    #[serde(default)]
    page: String,
}

impl FeedbackForm {
    /// Refuses an empty or overlong message and an email that cannot be one; a long page address is cut.
    fn checked(&self, agent: Option<&str>) -> Result<store::Feedback, ApiError> {
        let message = self.message.trim();
        if message.is_empty() || message.chars().count() > 4000 {
            return Err(bad("écris un message de 4\u{202f}000 caractères au plus"));
        }
        let email = sent_email(&self.email)?;
        let given = |s: String| (!s.is_empty()).then_some(s);
        Ok(store::Feedback {
            message: message.to_owned(),
            email,
            // A shared plan carries its whole line in the address.
            page: given(typed(Some(&self.page), 4000)),
            agent: given(typed(agent, 300)),
        })
    }
}

fn plausible_email(email: &str) -> bool {
    email.len() <= 254
        && email.split_once('@').is_some_and(|(name, host)| !name.is_empty() && host.contains('.'))
}

/// The address left to be answered at; None when none was.
fn sent_email(email: &str) -> Result<Option<String>, ApiError> {
    match email.trim() {
        "" => Ok(None),
        email if plausible_email(email) => Ok(Some(email.to_owned())),
        _ => Err(bad("cette adresse email n’a pas l’air juste")),
    }
}

/// Metres between two points.
fn gap(a: Point, b: Point) -> f64 {
    let (x, y) = plan::metres(a, b);
    x.hypot(y)
}

/// The parts of a line someone sends, refused when it is not one or is longer than `longest` kilometres.
fn sent_line(line: &Value, longest: u32) -> Result<Vec<Vec<Point>>, ApiError> {
    let parts: Vec<Vec<Point>> = geo::parts(line)
        .unwrap_or_default()
        .into_iter()
        .filter(|p| p.len() > 1 && p.iter().all(|&(lon, lat)| lon.abs() <= 180.0 && lat.abs() <= 90.0))
        .collect();
    let points: usize = parts.iter().map(Vec::len).sum();
    if parts.is_empty() || points > 20_000 {
        return Err(bad("une ligne de 2 à 20\u{202f}000 points"));
    }
    let length: f64 = parts.iter().flat_map(|p| p.windows(2)).map(|w| gap(w[0], w[1])).sum();
    if length > f64::from(longest) * 1000.0 {
        return Err(bad(&format!("une ligne de {longest} km au plus")));
    }
    Ok(parts)
}

/// What the form for a route without a line sends: the route, the line as GeoJSON, whether it was drawn on the
/// map or comes from a GPS file, who to credit, and their yes to the licence.
#[derive(Deserialize)]
struct LineForm {
    source: String,
    id: i64,
    line: Value,
    drawn: bool,
    #[serde(default)]
    author: String,
    #[serde(default)]
    email: String,
    #[serde(default)]
    link: String,
    #[serde(default)]
    note: String,
    agreed: bool,
}

/// What a proposed line is shared under, as the form says.
const PROPOSED_LICENSE: &str = "CC-BY-SA-4.0";
/// A proposed line must come this close to the route's point: it is for that route.
const PROPOSED_NEAR_M: f64 = 3000.0;

impl LineForm {
    /// Refuses a line that is not one, too long or far from `at` (the route's point), and fields that cannot be
    /// what they say.
    fn checked(&self, at: Point) -> Result<store::Proposal, ApiError> {
        if !self.agreed {
            return Err(bad("accepte de partager ta ligne sous CC BY-SA 4.0 pour l’envoyer"));
        }
        let parts = sent_line(&self.line, 80)?;
        if !parts.iter().flatten().any(|&p| gap(at, p) <= PROPOSED_NEAR_M) {
            return Err(bad("cette ligne passe à plus de 3 km de l’itinéraire"));
        }
        let email = sent_email(&self.email)?;
        let shown_at = self.link.trim();
        if !shown_at.is_empty() && (!shown_at.starts_with("https://") || shown_at.len() > 500) {
            return Err(bad("un lien commence par https://"));
        }
        let (line, bbox) = geo::lonlat_line_to_geojson(&parts, geo::DETAIL_M)
            .ok_or_else(|| bad("une ligne de 2 points au moins"))?;
        let given = |s: String| (!s.is_empty()).then_some(s);
        Ok(store::Proposal {
            source: self.source.clone(),
            route: self.id,
            line,
            line_lo: geo::lonlat_line_to_geojson(&parts, geo::OVERVIEW_M).map(|(g, _)| g),
            bbox,
            drawn: self.drawn,
            author: given(typed(Some(&self.author), 80)),
            email,
            link: given(shown_at.to_owned()),
            note: given(typed(Some(&self.note), 1000)),
            license: PROPOSED_LICENSE,
        })
    }
}

async fn propose_line(
    State(app): State<App>,
    JsonBody(form): JsonBody<LineForm>,
) -> Result<Json<Value>, ApiError> {
    let (lon, lat, has_line) =
        store::proposed_for(&app.pool, &form.source, form.id).await?.ok_or_else(not_found)?;
    if has_line {
        return Err(ApiError(StatusCode::CONFLICT, "cet itinéraire a déjà sa ligne".into()));
    }
    if !store::add_proposal(&app.pool, &form.checked((lon, lat))?).await? {
        return Err(ApiError(
            StatusCode::TOO_MANY_REQUESTS,
            "trop de lignes cette heure-ci, réessaie plus tard".into(),
        ));
    }
    Ok(Json(json!({ "sent": true })))
}

async fn proposed_lines(State(app): State<App>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    owner(&app, &headers)?;
    Ok(Json(store::proposals(&app.pool).await?))
}

/// The owner's answer to a proposed line.
#[derive(Deserialize)]
struct Judged {
    accept: bool,
}

async fn judge_line(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    JsonBody(j): JsonBody<Judged>,
) -> Result<Json<Value>, ApiError> {
    owner(&app, &headers)?;
    if !store::judge_proposal(&app.pool, id, j.accept).await? {
        return Err(not_found());
    }
    Ok(Json(json!({ "judged": true })))
}

/// A route or an outing someone sends from their recording: what it is, its line without its times, where its top is,
/// who to credit, and their yes to the licence.
#[derive(Deserialize)]
struct ContributionForm {
    kind: String,
    title: String,
    activity: String,
    /// The day of an outing.
    day: Option<chrono::NaiveDate>,
    #[serde(default)]
    text: String,
    #[serde(default)]
    condition: String,
    #[serde(default)]
    grade: String,
    line: Value,
    /// Longitude and latitude of the highest point: where the map puts it from afar.
    top: Point,
    elevation_max: Option<i32>,
    height_diff_up: Option<i32>,
    #[serde(default)]
    author: String,
    #[serde(default)]
    email: String,
    agreed: bool,
}

const CONDITIONS: [&str; 5] = ["excellent", "good", "average", "poor", "awful"];
/// A mountain bike day or a few days of ski touring recorded as one.
const CONTRIBUTED_LONGEST_KM: u32 = 200;

/// The rating a grade of `activity` is stored as, as `c2c::grade` reads it back; None for an activity nobody
/// may send, and whether `grade` is one of its scale.
fn rating_of(activity: &str, grade: &str) -> Option<(&'static str, bool)> {
    let figure = |letter: &str, top: u8| matches!(grade.strip_prefix(letter).map(str::as_bytes), Some([d]) if (b'1'..=b'0' + top).contains(d));
    Some(match activity {
        "skitouring" => ("ski_rating", matches!(grade.as_bytes(), [b'1'..=b'5', b'.', b'1'..=b'6'])),
        "snowshoeing" => ("snowshoe_rating", figure("R", 5)),
        "hiking" => ("hiking_rating", figure("T", 6)),
        "mountain_biking" => ("mtb_down_rating", figure("V", 5)),
        "rock_climbing" => ("rock_free_rating", store::ROCK.contains(&grade)),
        "ice_climbing" => ("ice_rating", figure("", 7)),
        "via_ferrata" => ("via_ferrata_rating", figure("K", 6)),
        "mountain_climbing" | "snow_ice_mixed" => ("global_rating", store::ALPINE.contains(&grade)),
        _ => return None,
    })
}

impl ContributionForm {
    fn checked(&self, today: chrono::NaiveDate) -> Result<store::Contribution, ApiError> {
        if !self.agreed {
            return Err(bad("accepte de partager ta trace sous CC BY-SA 4.0 pour l’envoyer"));
        }
        let kind = Kind::parse(&self.kind).ok_or_else(|| bad("kind"))?;
        let title = self.title.trim();
        if !(3..=120).contains(&title.chars().count()) {
            return Err(bad("un titre de 3 à 120 caractères"));
        }
        let text = self.text.trim();
        if text.chars().count() > 10_000 {
            return Err(bad("un texte de 10\u{202f}000 caractères au plus"));
        }
        let (rating, graded) = rating_of(&self.activity, &self.grade).ok_or_else(|| bad("activity"))?;
        if !graded && !self.grade.is_empty() {
            return Err(bad("cette cotation n’est pas celle de l’activité"));
        }
        let outing = kind == Kind::Outing;
        // A day further on somewhere: a phone east of the server is already tomorrow.
        let day = match self.day.filter(|_| outing) {
            Some(day) if day > today + chrono::Days::new(1) => return Err(bad("une sortie déjà faite")),
            None if outing => return Err(bad("le jour de la sortie")),
            day => day,
        };
        let condition = outing.then_some(self.condition.as_str()).filter(|c| !c.is_empty());
        if condition.is_some_and(|c| !CONDITIONS.contains(&c)) {
            return Err(bad("condition"));
        }
        let parts = sent_line(&self.line, CONTRIBUTED_LONGEST_KM)?;
        if !parts.iter().flatten().any(|&p| gap(self.top, p) <= 100.0) {
            return Err(bad("un sommet sur la ligne"));
        }
        if [self.elevation_max, self.height_diff_up].iter().flatten().any(|m| !(-500..=20_000).contains(m)) {
            return Err(bad("une altitude et un dénivelé en mètres"));
        }
        let (line, bbox) = geo::lonlat_line_to_geojson(&parts, geo::DETAIL_M)
            .ok_or_else(|| bad("une ligne de 2 points au moins"))?;
        let given = |s: String| (!s.is_empty()).then_some(s);
        Ok(store::Contribution {
            kind,
            title: title.to_owned(),
            activity: self.activity.clone(),
            day,
            summary: given(text.to_owned()),
            condition: condition.map(str::to_owned),
            grade: given(self.grade.clone()),
            ratings: if graded { json!({ rating: self.grade }) } else { json!({}) },
            top: self.top,
            line,
            line_lo: geo::lonlat_line_to_geojson(&parts, geo::OVERVIEW_M).map(|(g, _)| g),
            bbox,
            elevation_max: self.elevation_max,
            height_diff_up: self.height_diff_up,
            author: given(typed(Some(&self.author), 80)),
            email: sent_email(&self.email)?,
            license: PROPOSED_LICENSE,
        })
    }
}

async fn contribute(
    State(app): State<App>,
    JsonBody(form): JsonBody<ContributionForm>,
) -> Result<Json<Value>, ApiError> {
    let sent = form.checked(chrono::Utc::now().date_naive())?;
    let id = store::add_contribution(&app.pool, &sent).await?.ok_or_else(|| {
        ApiError(StatusCode::TOO_MANY_REQUESTS, "trop d’envois cette heure-ci, réessaie plus tard".into())
    })?;
    Ok(Json(json!({ "id": id })))
}

/// Whether the owner has read it: all that the page of whoever sent it needs, and all it says.
async fn contribution_state(State(app): State<App>, Path(id): Path<i64>) -> Result<Json<Value>, ApiError> {
    let state = store::contribution_state(&app.pool, id).await?.ok_or_else(not_found)?;
    Ok(Json(json!({ "state": state })))
}

async fn contributions(State(app): State<App>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    owner(&app, &headers)?;
    Ok(Json(store::contributions(&app.pool).await?))
}

/// The owner's answer: publishes one that waits, or refuses it; refusing one already published takes it down.
async fn judge_contribution(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    JsonBody(j): JsonBody<Judged>,
) -> Result<Json<Value>, ApiError> {
    owner(&app, &headers)?;
    let done = if j.accept {
        store::publish_contribution(&app.pool, id).await?
    } else {
        store::refuse_contribution(&app.pool, id).await?
    };
    if !done {
        return Err(not_found());
    }
    // Taken down, it is gone from the map at once; published, the owner sees it there.
    app.views.forget();
    Ok(Json(json!({ "judged": true })))
}

async fn feedback(
    State(app): State<App>,
    headers: HeaderMap,
    JsonBody(form): JsonBody<FeedbackForm>,
) -> Result<Json<Value>, ApiError> {
    let agent = headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok());
    if !store::add_feedback(&app.pool, &form.checked(agent)?).await? {
        return Err(ApiError(
            StatusCode::TOO_MANY_REQUESTS,
            "trop de messages cette heure-ci, réessaie plus tard".into(),
        ));
    }
    Ok(Json(json!({ "sent": true })))
}

const OWNER_COOKIE: &str = "versant_owner";
/// How long the owner stays signed in, in seconds: 30 days.
const SIGNED_IN: u32 = 30 * 24 * 3600;

/// Lets a request through when it carries the owner's token: the sign-in cookie, or a Bearer header (scripts).
fn owner(app: &App, headers: &HeaderMap) -> Result<(), ApiError> {
    let bearer = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "));
    is_owner(app, &[bearer, cookie(headers, OWNER_COOKIE)])
}

fn is_owner(app: &App, given: &[Option<&str>]) -> Result<(), ApiError> {
    let Some(token) = app.owner.as_deref() else {
        return Err(ApiError(StatusCode::FORBIDDEN, "this server has no owner token".into()));
    };
    if given.iter().flatten().any(|g| same(g, token)) {
        Ok(())
    } else {
        Err(ApiError(StatusCode::UNAUTHORIZED, "wrong owner token".into()))
    }
}

/// The value of cookie `name`; a browser may send several Cookie headers, each with several cookies.
fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.split_once('='))
        .find_map(|(n, v)| (n.trim() == name).then(|| v.trim()))
}

/// The sign-in cookie: sent only to the board's API and out of reach of the page's scripts.
fn owner_cookie(headers: &HeaderMap, value: &str, max_age: u32) -> String {
    a_cookie(headers, OWNER_COOKIE, "/api/board", value, max_age)
}

/// A cookie no script on the page can read, sent only to `path`. Secure when the front proxy says the request
/// came over HTTPS, so plain HTTP on localhost keeps working.
fn a_cookie(headers: &HeaderMap, name: &str, path: &str, value: &str, max_age: u32) -> String {
    let https = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|p| p.trim().eq_ignore_ascii_case("https"));
    let secure = if https { "; Secure" } else { "" };
    format!("{name}={value}; HttpOnly; SameSite=Strict; Path={path}; Max-Age={max_age}{secure}")
}

const ACCESS_COOKIE: &str = "rimaye_access";
/// How long a browser keeps its access code: 180 days.
const ACCESS_KEPT: u32 = 180 * 24 * 3600;

/// An access code as it is hashed: its hex digits, upper case, whatever was typed around them. None when it
/// cannot be one.
fn code_key(typed: &str) -> Option<String> {
    let key: String =
        typed.chars().filter(char::is_ascii_alphanumeric).map(|c| c.to_ascii_uppercase()).collect();
    (key.len() == 20 && key.bytes().all(|b| b.is_ascii_hexdigit())).then_some(key)
}

/// The access code this request carries, while the server has a model: the id the model's calls are counted
/// under. 503 without a model, 403 without a code the owner gave and has not taken back.
async fn access(app: &App, headers: &HeaderMap) -> Result<i64, ApiError> {
    if app.model.is_none() {
        return Err(no_model());
    }
    match cookie(headers, ACCESS_COOKIE).and_then(code_key) {
        Some(key) => store::use_access_code(&app.pool, &key).await?,
        None => None,
    }
    .ok_or_else(|| ApiError(StatusCode::FORBIDDEN, "an access code is needed".into()))
}

/// Whether this browser may use the features that call the model.
async fn has_access(State(app): State<App>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let ai = match access(&app, &headers).await {
        Ok(_) => true,
        Err(ApiError(StatusCode::FORBIDDEN | StatusCode::SERVICE_UNAVAILABLE, _)) => false,
        Err(e) => return Err(e),
    };
    Ok(Json(json!({ "ai": ai })))
}

#[derive(Deserialize)]
struct AccessForm {
    code: String,
}

/// Trades an access code, from the link the owner sent, for a cookie no script on the page can read.
async fn give_access(
    State(app): State<App>,
    headers: HeaderMap,
    JsonBody(form): JsonBody<AccessForm>,
) -> Result<impl IntoResponse, ApiError> {
    let wrong = || ApiError(StatusCode::UNAUTHORIZED, "unknown access code".into());
    let key = code_key(&form.code).ok_or_else(wrong)?;
    store::use_access_code(&app.pool, &key).await?.ok_or_else(wrong)?;
    let kept = a_cookie(&headers, ACCESS_COOKIE, "/api", &key, ACCESS_KEPT);
    Ok((StatusCode::NO_CONTENT, [(header::SET_COOKIE, kept)]))
}

async fn drop_access(headers: HeaderMap) -> impl IntoResponse {
    (StatusCode::NO_CONTENT, [(header::SET_COOKIE, a_cookie(&headers, ACCESS_COOKIE, "/api", "", 0))])
}

/// The access codes the owner gave, with what each cost this month.
async fn codes(State(app): State<App>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    owner(&app, &headers)?;
    Ok(Json(store::access_codes(&app.pool).await?))
}

#[derive(Deserialize)]
struct CodeForm {
    who: String,
}

/// A new access code for someone, shown this once: the server keeps only its hash.
async fn add_code(
    State(app): State<App>,
    headers: HeaderMap,
    JsonBody(form): JsonBody<CodeForm>,
) -> Result<Json<Value>, ApiError> {
    owner(&app, &headers)?;
    let who = typed(Some(&form.who), 80);
    if who.is_empty() {
        return Err(bad("who: the name of whom the code is for"));
    }
    let code = store::add_access_code(&app.pool, &who).await?;
    let shown: Vec<&str> = (0..4).map(|k| &code[k * 5..k * 5 + 5]).collect();
    Ok(Json(json!({ "who": who, "code": shown.join("-") })))
}

async fn revoke_code(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<StatusCode, ApiError> {
    owner(&app, &headers)?;
    if !store::revoke_access_code(&app.pool, id).await? {
        return Err(not_found());
    }
    Ok(StatusCode::NO_CONTENT)
}

/// What the board asks on opening: whether this browser is signed in as the owner.
async fn session(State(app): State<App>, headers: HeaderMap) -> Json<Value> {
    Json(json!({ "owner": owner(&app, &headers).is_ok() }))
}

#[derive(Deserialize)]
struct SignIn {
    token: String,
}

/// Trades the token, typed once, for a cookie no script on the page can read.
async fn sign_in(
    State(app): State<App>,
    headers: HeaderMap,
    JsonBody(form): JsonBody<SignIn>,
) -> Result<impl IntoResponse, ApiError> {
    let token = form.token.trim();
    is_owner(&app, &[Some(token)])?;
    Ok((StatusCode::NO_CONTENT, [(header::SET_COOKIE, owner_cookie(&headers, token, SIGNED_IN))]))
}

async fn sign_out(headers: HeaderMap) -> impl IntoResponse {
    (StatusCode::NO_CONTENT, [(header::SET_COOKIE, owner_cookie(&headers, "", 0))])
}

/// Takes as long wherever the first difference is, so a token cannot be found one character at a time.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

/// A card as the owner sends it; `from` is the message it is made from, if any.
#[derive(Deserialize)]
struct CardForm {
    lane: String,
    title: String,
    #[serde(default)]
    body: String,
    position: f64,
    from: Option<i64>,
}

impl CardForm {
    fn checked(&self) -> Result<store::Card, ApiError> {
        let lane = store::Lane::parse(&self.lane).ok_or_else(|| bad("unknown lane"))?;
        let title = self.title.trim();
        if title.is_empty() || title.chars().count() > 120 {
            return Err(bad("a title of up to 120 characters"));
        }
        let body = self.body.trim();
        if body.chars().count() > 2000 {
            return Err(bad("a text of up to 2,000 characters"));
        }
        if !self.position.is_finite() {
            return Err(bad("position must be a number"));
        }
        Ok(store::Card { lane, title: title.to_owned(), body: body.to_owned(), position: self.position })
    }
}

async fn board(State(app): State<App>) -> Result<Json<Value>, ApiError> {
    Ok(Json(store::board(&app.pool).await?))
}

async fn inbox(State(app): State<App>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    owner(&app, &headers)?;
    Ok(Json(store::inbox(&app.pool).await?))
}

async fn add_card(
    State(app): State<App>,
    headers: HeaderMap,
    JsonBody(form): JsonBody<CardForm>,
) -> Result<Json<Value>, ApiError> {
    owner(&app, &headers)?;
    let id = store::add_card(&app.pool, &form.checked()?, form.from).await?;
    Ok(Json(json!({ "id": id })))
}

async fn save_card(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    JsonBody(form): JsonBody<CardForm>,
) -> Result<Json<Value>, ApiError> {
    owner(&app, &headers)?;
    if !store::save_card(&app.pool, id, &form.checked()?).await? {
        return Err(not_found());
    }
    Ok(Json(json!({ "saved": true })))
}

async fn delete_card(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<Json<Value>, ApiError> {
    owner(&app, &headers)?;
    if !store::delete_card(&app.pool, id).await? {
        return Err(not_found());
    }
    Ok(Json(json!({ "deleted": true })))
}

/// Where the owner files a message: on a card, or aside (`card` null).
#[derive(Deserialize)]
struct Filing {
    card: Option<i64>,
}

async fn file_feedback(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    JsonBody(f): JsonBody<Filing>,
) -> Result<Json<Value>, ApiError> {
    owner(&app, &headers)?;
    if !store::file_feedback(&app.pool, id, f.card).await? {
        return Err(not_found());
    }
    Ok(Json(json!({ "filed": true })))
}

/// What the server gzips: what tower-http would, but no film. A browser seeks in a film by asking for byte ranges,
/// which a compressed answer cannot give: the films the showcase page plays with the scroll would stay on their
/// first frame.
fn compressible() -> impl Predicate {
    DefaultPredicate::new().and(NotForContentType::const_new("video/"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rstest::rstest;

    #[test]
    fn films_are_sent_as_they_are_so_a_browser_can_seek_in_them() {
        let response = |content_type: &str| {
            Response::builder()
                .header(header::CONTENT_TYPE, content_type)
                .body(axum::body::Body::from(vec![b'x'; 4096]))
                .unwrap()
        };
        assert!(!compressible().should_compress(&response("video/mp4")));
        assert!(compressible().should_compress(&response("text/html")));
    }

    fn query(q: &str) -> Filters {
        axum::extract::Query::<Filters>::try_from_uri(&format!("/api/map?{q}").parse().unwrap()).unwrap().0
    }

    #[test]
    fn a_line_becomes_a_gpx_track_named_and_credited_with_a_segment_for_each_part() {
        let card = json!({ "title": "Tête <Pelouse> & co", "author": "A. \"B\"", "license": "CC-BY-SA-4.0",
                           "url": "https://example.org/?a=1&b=2" });
        let parts =
            vec![vec![(6.5, 45.9), (6.51, 45.91)], vec![(6.6, 46.0)], vec![(6.7, 46.1), (6.71, 46.11)]];
        let file = gpx(&card, &parts);
        assert!(file.starts_with("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<gpx version=\"1.1\""));
        assert_eq!(file.matches("<name>Tête &lt;Pelouse&gt; &amp; co</name>").count(), 2);
        assert!(file.contains("<desc>A. &quot;B&quot;, CC-BY-SA-4.0</desc>"));
        assert!(file.contains("<link href=\"https://example.org/?a=1&amp;b=2\"/>"));
        // A part of one point is no line.
        assert_eq!(file.matches("<trkseg>").count(), 2);
        assert!(file.contains(
            "<trkseg><trkpt lat=\"45.9\" lon=\"6.5\"/><trkpt lat=\"45.91\" lon=\"6.51\"/></trkseg>"
        ));
        assert!(file.ends_with("</trk>\n</gpx>\n"));
    }

    #[test]
    fn a_watch_is_told_a_title_a_climb_and_the_document_of_each_line() {
        let cards = json!([
            { "source": "c2c", "kind": "route", "id": 45139, "title": "Bel Oiseau", "height_diff_up": 1252,
              "summary": "A long text a watch has no room for" },
            { "source": "skitour", "kind": "route", "id": 7, "title": "Tête Pelouse", "height_diff_up": null },
            { "title": "A card without its document" },
        ]);
        assert_eq!(
            json!(brief(&cards)),
            json!([
                { "doc": "c2c/route/45139", "title": "Bel Oiseau", "up": 1252 },
                { "doc": "skitour/route/7", "title": "Tête Pelouse", "up": null },
            ])
        );
        assert_eq!(brief(&Value::Null), Vec::<Value>::new());
    }

    #[test]
    fn itinerary_filters_are_checked() {
        let x = query("dmin=500&emax=3000&asp=N,NE&ski_max=3.2&hike_max=T3&rock_max=6a&alp_max=D%2B&src=skitour&line=false").extra().ok().unwrap();
        assert_eq!((x.rock_max.as_deref(), x.alp_max.as_deref()), (Some("6a"), Some("D+")));
        assert_eq!((x.src, x.line), (Some(vec!["skitour".to_string()]), Some(false)));
        assert_eq!((x.dmin, x.dmax, x.emax), (Some(500), None, Some(3000)));
        assert_eq!(x.asp, Some(vec!["N".to_string(), "NE".to_string()]));
        assert_eq!((x.ski_max.as_deref(), x.hike_max.as_deref()), (Some("3.2"), Some("T3")));
        assert!(query("asp=&ski_max=").extra().ok().unwrap().asp.is_none());
    }

    #[rstest]
    #[case::a_negative_ascent("dmin=-1")]
    #[case::an_altitude_above_every_summit("emax=12000")]
    #[case::an_aspect_that_is_not_a_compass_point("asp=N,UP")]
    #[case::a_ski_grade_past_the_scale("ski_max=6.1")]
    #[case::a_ski_grade_with_a_tail("ski_max=3.2;")]
    #[case::a_hiking_grade_past_t6("hike_max=T7")]
    #[case::a_hiking_grade_in_lower_case("hike_max=t3")]
    #[case::a_rock_grade_off_the_scale("rock_max=6d")]
    #[case::an_alpine_grade_with_a_quote("alp_max=D%2B'")]
    #[case::a_source_we_do_not_read("src=c2c,strava")]
    fn an_itinerary_filter_off_its_scale_is_refused(#[case] bad: &str) {
        assert!(query(bad).extra().is_err(), "{bad} should be refused");
    }

    #[test]
    fn crag_filters_take_the_itineraries_aspect_and_altitude_and_refuse_what_they_do_not_know() {
        let f =
            query("asp=S,SE&emin=800&rock_max=6a&styles=single,bloc&month=jul&walk=20&topo=true&kids=true")
                .crag()
                .ok()
                .unwrap();
        assert_eq!(f.faces, Some(vec!["S".to_string(), "SE".to_string()]));
        assert_eq!((f.emin, f.rock_max.as_deref()), (Some(800), Some("6a")));
        assert_eq!(f.styles, Some(vec!["single".to_string(), "bloc".to_string()]));
        assert_eq!((f.month.as_deref(), f.walk), (Some("jul"), Some(20)));
        assert!(f.topo && f.kids && !f.rain);
        for bad in ["styles=sport", "month=july", "month=jun,jul", "walk=0", "walk=999"] {
            assert!(query(bad).crag().is_err(), "{bad} should be refused");
        }
    }

    #[test]
    fn a_month_is_asked_by_its_short_english_name() {
        assert_eq!(query("month=jan").month_number().ok().unwrap(), Some(1));
        assert_eq!(query("month=dec").month_number().ok().unwrap(), Some(12));
        assert_eq!(query("month=").month_number().ok().unwrap(), None);
        assert!(query("month=13").month_number().is_err());
    }

    #[test]
    fn a_bbox_is_four_ordered_numbers() {
        assert_eq!(query("bbox=6.5,45.5,7,46").bbox().ok().unwrap(), Some([6.5, 45.5, 7.0, 46.0]));
        assert!(query("").bbox().ok().unwrap().is_none());
        // Seven degrees of longitude are 250 km in Lyngen, at 70° N.
        assert!(query("bbox=17,68.8,24,70.2").bbox().is_ok());
    }

    #[rstest]
    #[case::west_past_east("bbox=7,45,6,46")]
    #[case::three_numbers("bbox=6,45,7")]
    #[case::north_of_the_pole("bbox=6,45,7,91")]
    #[case::not_a_number("bbox=6,45,7,NaN")]
    #[case::letters("bbox=a,b,c,d")]
    #[case::west_of_the_antimeridian("bbox=-181,45,-180,46")]
    #[case::the_whole_world("bbox=-180,-90,180,90")]
    #[case::six_degrees_wide("bbox=4,44,10,46")]
    #[case::four_degrees_high("bbox=6,43,7,47")]
    fn a_bbox_that_is_no_map_view_is_refused(#[case] bad: &str) {
        assert!(query(bad).bbox().is_err(), "{bad} should be refused");
    }

    #[tokio::test]
    async fn a_malformed_query_is_refused_in_the_api_shape() {
        for (uri, named) in [("/api/search?limit=many", "limit"), ("/api/search?sort=newest", "sort")] {
            let (mut parts, ()) = axum::http::Request::builder().uri(uri).body(()).unwrap().into_parts();
            let Err(ApiError(status, error)) = Query::<Filters>::from_request_parts(&mut parts, &()).await
            else {
                panic!("{uri} should be refused");
            };
            assert!(status == StatusCode::BAD_REQUEST && error.contains(named), "{status} {error}");
        }
    }

    #[test]
    fn saved_pages_are_split_into_routes_and_places_and_outings_left_out() {
        let ((routes, route_ids), (places, place_ids)) =
            saved_pages("c2c/route/12,skitour/route/7,c2c/outing/3,c2c/place/45").ok().unwrap();
        assert_eq!((routes, route_ids), (vec!["c2c".to_owned(), "skitour".to_owned()], vec![12, 7]));
        assert_eq!((places, place_ids), (vec!["c2c".to_owned()], vec![45]));
        for bad in ["c2c/route", "c2c/route/x", "c2c/hut/1", "c2c/route/1/2"] {
            assert!(saved_pages(bad).is_err(), "{bad} should be refused");
        }
        assert!(saved_pages(&vec!["c2c/route/1"; 61].join(",")).is_err());
    }

    #[test]
    fn short_words_search_only_inside_a_box() {
        assert!(too_short("e", true) && too_short("ab", false) && too_short("k2 ab", false));
        assert!(!too_short("ab", true) && !too_short("la meije", false) && !too_short("", true));
    }

    #[test]
    fn a_kept_area_is_at_most_three_degrees_by_two() {
        assert!(kept_area([6.5, 45.5, 9.5, 47.5]));
        assert!(!kept_area([6.0, 45.5, 9.5, 46.0]));
        assert!(!kept_area([6.5, 45.0, 7.0, 47.5]));
    }

    fn feedback(message: &str, email: &str) -> FeedbackForm {
        FeedbackForm { message: message.into(), email: email.into(), page: String::new() }
    }

    #[test]
    fn feedback_keeps_the_message_and_the_email_trimmed() {
        let f = feedback("  The Cervin is in Italy too \n", "").checked(Some("Safari")).ok().unwrap();
        assert_eq!(f.message, "The Cervin is in Italy too");
        assert_eq!((f.email, f.page, f.agent.as_deref()), (None, None, Some("Safari")));
        assert_eq!(feedback("x", " a@b.ch ").checked(None).ok().unwrap().email.as_deref(), Some("a@b.ch"));
    }

    #[rstest]
    #[case::a_blank_message("  ", "")]
    #[case::a_message_past_4000_characters(&"x".repeat(4001), "")]
    #[case::an_email_without_an_at("x", "nobody")]
    #[case::an_email_without_a_name("x", "@b.ch")]
    #[case::an_email_without_a_domain("x", "a@local")]
    fn feedback_needs_a_message_and_a_real_looking_email(#[case] message: &str, #[case] email: &str) {
        assert!(feedback(message, email).checked(None).is_err(), "{message:.9} {email} should be refused");
    }

    fn proposed(line: Value) -> LineForm {
        LineForm {
            source: "c2c".into(),
            id: 1,
            line,
            drawn: true,
            author: " Lise ".into(),
            email: String::new(),
            link: String::new(),
            note: String::new(),
            agreed: true,
        }
    }

    const ROUTE: Point = (6.8652, 45.8326);

    #[test]
    fn a_proposed_line_is_kept_with_its_credit_and_licence() {
        let p = proposed(json!({ "type": "LineString", "coordinates": [[6.86, 45.83], [6.8652, 45.8326]] }))
            .checked(ROUTE)
            .ok()
            .unwrap();
        assert_eq!((p.author.as_deref(), p.license, p.email), (Some("Lise"), "CC-BY-SA-4.0", None));
        assert_eq!(p.line["type"], "LineString");
    }

    #[rstest]
    #[case::not_agreed(json!({ "type": "LineString", "coordinates": [[6.86, 45.83], [6.87, 45.84]] }), false, "")]
    #[case::one_point(json!({ "type": "LineString", "coordinates": [[6.86, 45.83]] }), true, "")]
    #[case::not_a_line(json!({ "type": "Polygon", "coordinates": [] }), true, "")]
    #[case::far_away(json!({ "type": "LineString", "coordinates": [[7.5, 46.0], [7.51, 46.0]] }), true, "")]
    #[case::off_the_globe(json!({ "type": "LineString", "coordinates": [[686.0, 45.83], [6.87, 45.84]] }), true, "")]
    #[case::too_long(json!({ "type": "LineString", "coordinates": [[6.86, 45.83], [6.86, 46.83]] }), true, "")]
    #[case::link_not_web(json!({ "type": "LineString", "coordinates": [[6.86, 45.83], [6.87, 45.84]] }), true, "javascript:x")]
    fn a_proposed_line_is_refused_when_it_cannot_be_the_route(
        #[case] line: Value,
        #[case] agreed: bool,
        #[case] link: &str,
    ) {
        let form = LineForm { agreed, link: link.into(), ..proposed(line) };
        assert!(form.checked(ROUTE).is_err());
    }

    fn contributed(kind: &str) -> ContributionForm {
        ContributionForm {
            kind: kind.into(),
            title: " Tête Pelouse ".into(),
            activity: "skitouring".into(),
            day: chrono::NaiveDate::from_ymd_opt(2026, 12, 20),
            text: "Belle neige.".into(),
            condition: "good".into(),
            grade: "2.3".into(),
            line: json!({ "type": "LineString", "coordinates": [[6.86, 45.83, 1200], [6.8652, 45.8326, 1500]] }),
            top: ROUTE,
            elevation_max: Some(2537),
            height_diff_up: Some(1200),
            author: " Lise ".into(),
            email: String::new(),
            agreed: true,
        }
    }

    const TODAY: chrono::NaiveDate = chrono::NaiveDate::from_ymd_opt(2026, 12, 23).unwrap();

    #[test]
    fn a_contribution_is_kept_with_its_grade_under_its_scale() {
        let c = contributed("outing").checked(TODAY).ok().unwrap();
        assert_eq!((c.title.as_str(), c.author.as_deref()), ("Tête Pelouse", Some("Lise")));
        assert_eq!(c.ratings, json!({ "ski_rating": "2.3" }));
        assert_eq!((c.day.is_some(), c.condition.as_deref()), (true, Some("good")));
        // A route is of no day and says no conditions.
        let r = contributed("route").checked(TODAY).ok().unwrap();
        assert_eq!((r.day, r.condition), (None, None));
    }

    #[rstest]
    #[case::not_agreed(ContributionForm { agreed: false, ..contributed("outing") })]
    #[case::no_such_kind(contributed("article"))]
    #[case::a_short_title(ContributionForm { title: " x ".into(), ..contributed("route") })]
    #[case::an_activity_unknown(ContributionForm { activity: "curling".into(), ..contributed("route") })]
    #[case::the_grade_of_another_scale(ContributionForm { grade: "T4".into(), ..contributed("route") })]
    #[case::an_outing_of_no_day(ContributionForm { day: None, ..contributed("outing") })]
    #[case::an_outing_to_come(ContributionForm { day: chrono::NaiveDate::from_ymd_opt(2027, 1, 2), ..contributed("outing") })]
    #[case::conditions_made_up(ContributionForm { condition: "superb".into(), ..contributed("outing") })]
    #[case::a_top_off_the_line(ContributionForm { top: (6.9, 45.9), ..contributed("route") })]
    #[case::no_line(ContributionForm { line: json!({}), ..contributed("route") })]
    #[case::a_height_out_of_this_world(ContributionForm { elevation_max: Some(90_000), ..contributed("route") })]
    #[case::an_email_that_is_none(ContributionForm { email: "nobody".into(), ..contributed("route") })]
    fn a_contribution_is_refused_when_it_cannot_be_what_it_says(#[case] form: ContributionForm) {
        assert!(form.checked(TODAY).is_err());
    }

    #[rstest]
    #[case("skitouring", "5.6")]
    #[case("snowshoeing", "R5")]
    #[case("hiking", "T6")]
    #[case("mountain_biking", "V5")]
    #[case("rock_climbing", "6a+")]
    #[case("ice_climbing", "4")]
    #[case("via_ferrata", "K3")]
    #[case("mountain_climbing", "PD+")]
    fn each_activity_takes_the_grades_of_its_scale(#[case] activity: &str, #[case] grade: &str) {
        assert!(rating_of(activity, grade).is_some_and(|(_, graded)| graded));
        assert!(rating_of(activity, "Z9").is_some_and(|(_, graded)| !graded));
    }

    fn card(lane: &str, title: &str, position: f64) -> CardForm {
        CardForm {
            lane: lane.into(),
            title: title.into(),
            body: " Every screen. ".into(),
            position,
            from: None,
        }
    }

    #[test]
    fn a_card_keeps_its_lane_and_its_trimmed_text() {
        let c = card("planned", " French interface ", 2.5).checked().ok().unwrap();
        assert_eq!(
            (c.lane, c.title.as_str(), c.body.as_str()),
            (store::Lane::Planned, "French interface", "Every screen.")
        );
    }

    #[rstest]
    #[case::a_lane_the_board_has_not("later", "x", 1.0)]
    #[case::a_blank_title("idea", " ", 1.0)]
    #[case::a_title_past_120_characters("idea", &"x".repeat(121), 1.0)]
    #[case::no_place_in_the_lane("idea", "x", f64::NAN)]
    fn a_card_needs_a_known_lane_and_a_short_title(
        #[case] lane: &str,
        #[case] title: &str,
        #[case] position: f64,
    ) {
        assert!(
            card(lane, title, position).checked().is_err(),
            "{lane} {title:.9} {position} should be refused"
        );
    }

    #[test]
    fn the_owner_token_must_match_exactly() {
        assert!(same("4f1c-token", "4f1c-token"));
        assert!(!same("4f1c-token", "4f1c-tokeN") && !same("4f1c", "4f1c-token") && !same("", "x"));
    }

    #[test]
    fn an_access_code_is_its_twenty_hex_digits_however_typed() {
        assert_eq!(code_key(" abcd1-23456-789ab-cdef0 ").as_deref(), Some("ABCD123456789ABCDEF0"));
        assert_eq!(code_key("ABCD1-23456-789AB-CDEF"), None, "one digit short");
        assert_eq!(code_key("GBCD1-23456-789AB-CDEF0"), None, "not hex");
    }

    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (name, value) in pairs {
            h.append(*name, value.parse().unwrap());
        }
        h
    }

    #[test]
    fn the_owner_cookie_is_found_among_the_others() {
        let one = headers(&[("cookie", "theme=dark;versant_owner= 4f1c ; lang=fr")]);
        let split = headers(&[("cookie", "theme=dark"), ("cookie", "lang=fr; versant_owner=4f1c")]);
        assert_eq!((cookie(&one, OWNER_COOKIE), cookie(&split, OWNER_COOKIE)), (Some("4f1c"), Some("4f1c")));
    }

    #[rstest]
    #[case::no_cookie("")]
    #[case::another_cookie("theme=dark")]
    #[case::the_name_without_a_value("versant_owner")]
    #[case::a_name_that_ends_like_it("old_versant_owner=4f1c")]
    #[case::a_name_that_starts_like_it("versant_owner_2=4f1c")]
    fn only_the_owner_cookie_itself_counts(#[case] other: &str) {
        assert_eq!(cookie(&headers(&[("cookie", other)]), OWNER_COOKIE), None, "{other}");
    }

    #[test]
    fn the_sign_in_cookie_is_secure_only_behind_https() {
        assert_eq!(
            owner_cookie(&HeaderMap::new(), "4f1c", 60),
            "versant_owner=4f1c; HttpOnly; SameSite=Strict; Path=/api/board; Max-Age=60"
        );
        assert!(owner_cookie(&headers(&[("x-forwarded-proto", "https")]), "4f1c", 60).ends_with("; Secure"));
        assert!(!owner_cookie(&headers(&[("x-forwarded-proto", "http")]), "4f1c", 60).contains("Secure"));
    }

    #[tokio::test]
    async fn the_owner_is_known_by_the_cookie_or_the_bearer_header() {
        let token = "4f1c".repeat(8);
        let app = App {
            pool: PgPool::connect_lazy("postgres://localhost/versant").unwrap(),
            words: PgPool::connect_lazy("postgres://localhost/versant").unwrap(),
            c2c: Arc::new(c2c::Client::new(c2c::API).unwrap()),
            stats: Kept::default(),
            admin: Kept::default(),
            views: Arc::new(Answers::new(VIEWS_KEPT, 40)),
            hubs: Arc::default(),
            started: chrono::Utc::now(),
            owner: Some(Arc::from(token.as_str())),
            model: None,
            windy: None,
            web: Arc::from(std::path::Path::new("../web")),
        };
        let refused = |app: &App, h: &HeaderMap| owner(app, h).err().map(|ApiError(status, _)| status);
        let by_cookie = headers(&[("cookie", &format!("lang=fr; versant_owner={token}"))]);
        assert_eq!(refused(&app, &by_cookie), None);
        assert_eq!(refused(&app, &headers(&[("authorization", &format!("Bearer {token}"))])), None);
        assert_eq!(refused(&app, &HeaderMap::new()), Some(StatusCode::UNAUTHORIZED));
        let wrong = headers(&[("cookie", "versant_owner=4f1c"), ("authorization", "Bearer 4f1c")]);
        assert_eq!(refused(&app, &wrong), Some(StatusCode::UNAUTHORIZED));
        assert_eq!(refused(&App { owner: None, ..app.clone() }, &by_cookie), Some(StatusCode::FORBIDDEN));
    }

    #[test]
    fn the_changelog_starts_with_this_version() {
        let changelog = include_str!("../../CHANGELOG.md");
        let newest = changelog.lines().find(|l| l.starts_with("## [") && !l.starts_with("## [Unreleased]"));
        let expected = format!("## [{}]", env!("CARGO_PKG_VERSION"));
        assert!(
            newest.is_some_and(|l| l.starts_with(&expected)),
            "server/Cargo.toml and CHANGELOG.md disagree: {newest:?}"
        );
    }
}
