//! The API as people meet it, told in `tests/features/*.feature`: the server runs on a throwaway database, in
//! front of a fake Camptocamp. It needs a Postgres where it may create that database, named by
//! `VERSANT_TEST_DATABASE_URL` (CI sets it); without it the features are skipped.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::{Json, Router, routing::get};
use cucumber::gherkin::Step;
use cucumber::writer::Stats as _;
use cucumber::{World, given, then, when};
use serde_json::{Value, json};
use sqlx::postgres::PgConnectOptions;
use sqlx::{AssertSqlSafe, ConnectOptions as _, Connection as _, PgConnection, PgPool};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::process::Command;

/// What every scenario shares: the server under test, its database, and the fake Camptocamp it asks.
struct Harness {
    base: String,
    pool: PgPool,
    camptocamp: Arc<Camptocamp>,
    http: reqwest::Client,
}

/// The fake Camptocamp: the summits it knows, each with the routes it links to it.
#[derive(Default)]
struct Camptocamp {
    down: AtomicBool,
    links: Mutex<HashMap<i64, Vec<i64>>>,
}

static HARNESS: OnceLock<Harness> = OnceLock::new();
/// The owner's token of the server under test.
const OWNER: &str = "the-owner-of-the-features-0123456789";
static NEXT_ID: AtomicI64 = AtomicI64::new(1);

fn harness() -> &'static Harness {
    HARNESS.get().expect("the harness starts before the features")
}

/// One scenario: the last answer the server gave.
#[derive(Debug, Default, World)]
#[world(init = Self::new)]
struct Versant {
    status: u16,
    answer: Value,
    /// The same answer as it came, for the ones that are no JSON, and what it said it was.
    text: String,
    content_type: String,
}

impl Versant {
    /// Every scenario starts on empty tables, with a Camptocamp that answers.
    async fn new() -> Self {
        let h = harness();
        sqlx::query("TRUNCATE docs, places").execute(&h.pool).await.expect("empty the tables");
        h.camptocamp.down.store(false, Ordering::SeqCst);
        h.camptocamp.links.lock().unwrap().clear();
        Self::default()
    }

    async fn get(&mut self, path: &str) {
        self.get_as(path, None).await;
    }

    async fn get_as(&mut self, path: &str, token: Option<&str>) {
        let h = harness();
        let mut request = h.http.get(format!("{}{path}", h.base));
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        let r = request.send().await.expect("the server answers");
        self.status = r.status().as_u16();
        let said = r.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or_default();
        self.content_type = said.to_string();
        self.text = r.text().await.unwrap_or_default();
        self.answer = serde_json::from_str(&self.text).unwrap_or(Value::Null);
    }
}

async fn summit_at(id: i64) -> (f64, f64) {
    sqlx::query_as("SELECT lon, lat FROM places WHERE source = 'c2c' AND id = $1")
        .bind(id)
        .fetch_one(&harness().pool)
        .await
        .expect("the summit was given first")
}

/// A route as the sync stores it, with the fields a card shows; its id comes back.
async fn route(source: &str, title: &str, lon: f64, lat: f64) -> i64 {
    let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    sqlx::query(
        "INSERT INTO docs (source, kind, id, title, activities, lon, lat, bbox, license, url, search, quality, rank)
         VALUES ($1, 'route', $2, $3, '{skitouring}', $4, $5, box(point($4, $5), point($4, $5)), 'CC-BY-SA-4.0',
                 $6, lower(unaccent($3)), 'fine', 3)",
    )
    .bind(source)
    .bind(id)
    .bind(title)
    .bind(lon)
    .bind(lat)
    .bind(format!("https://example.org/{source}/{id}"))
    .execute(&harness().pool)
    .await
    .expect("insert the route");
    id
}

/// The (source, title) of each card, in the order the server gave them.
fn cards(v: &Value) -> Vec<(String, String)> {
    let text = |d: &Value, k: &str| d[k].as_str().unwrap_or_default().to_string();
    v.as_array().into_iter().flatten().map(|d| (text(d, "source"), text(d, "title"))).collect()
}

/// The rows of a step's table, under its header.
fn rows(step: &Step) -> Vec<(String, String)> {
    let table = step.table.as_ref().expect("the step has a table");
    table.rows.iter().skip(1).map(|r| (r[0].clone(), r[1].clone())).collect()
}

/// The (source, kind, count) rows of one of the admin page's lists, its count read from `field`.
fn counted(list: &Value, field: &str) -> Vec<Vec<String>> {
    let text = |d: &Value, k: &str| d[k].as_str().unwrap_or_default().to_string();
    list.as_array()
        .into_iter()
        .flatten()
        .map(|d| vec![text(d, "source"), text(d, "kind"), d[field].to_string()])
        .collect()
}

/// A step's table under its header, every column.
fn table(step: &Step) -> Vec<Vec<String>> {
    step.table.as_ref().expect("the step has a table").rows.iter().skip(1).cloned().collect()
}

#[given(expr = "Camptocamp's summit {int} {string} at {float}, {float}")]
async fn summit(_: &mut Versant, id: i64, name: String, lon: f64, lat: f64) {
    sqlx::query(
        "INSERT INTO places (source, id, kind, name, names, folded, search, lon, lat, url)
         VALUES ('c2c', $1, 'summit', $2, ARRAY[$2], ARRAY[lower(unaccent($2))], lower(unaccent($2)), $3, $4, $5)",
    )
    .bind(id)
    .bind(&name)
    .bind(lon)
    .bind(lat)
    .bind(format!("https://www.camptocamp.org/waypoints/{id}"))
    .execute(&harness().pool)
    .await
    .expect("insert the summit");
    harness().camptocamp.links.lock().unwrap().entry(id).or_default();
}

#[given(expr = "Camptocamp's route {string} up summit {int}")]
async fn camptocamp_route(_: &mut Versant, title: String, summit: i64) {
    let (lon, lat) = summit_at(summit).await;
    let id = route("c2c", &title, lon, lat).await;
    harness().camptocamp.links.lock().unwrap().entry(summit).or_default().push(id);
}

#[given(expr = "Skitour's topo {string} starting at {float}, {float}")]
async fn skitour_topo(_: &mut Versant, title: String, lon: f64, lat: f64) {
    route("skitour", &title, lon, lat).await;
}

#[given(expr = "someone sent {string} from {string}")]
async fn feedback_sent(_: &mut Versant, message: String, email: String) {
    sqlx::query("INSERT INTO feedback (message, email) VALUES ($1, $2)")
        .bind(message)
        .bind(email)
        .execute(&harness().pool)
        .await
        .expect("insert the message");
}

#[given(expr = "an outing on {string} on {string} in {string} conditions")]
async fn outing(_: &mut Versant, route: String, date: String, condition: String) {
    let pool = &harness().pool;
    let (source, route_id): (String, i64) =
        sqlx::query_as("SELECT source, id FROM docs WHERE kind = 'route' AND title = $1")
            .bind(&route)
            .fetch_one(pool)
            .await
            .expect("the route was given first");
    let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    sqlx::query(
        "INSERT INTO docs (source, kind, id, title, activities, lon, lat, bbox, license, url, search, routes,
                           date_start, condition)
         SELECT source, 'outing', $2, title, activities, lon, lat, bbox, license, url || '/outing', search,
                ARRAY[id], $3::date, $4
         FROM docs WHERE source = $1 AND kind = 'route' AND id = $5",
    )
    .bind(&source)
    .bind(id)
    .bind(&date)
    .bind(&condition)
    .bind(route_id)
    .execute(pool)
    .await
    .expect("insert the outing");
}

#[given("Camptocamp does not answer")]
fn camptocamp_down(_: &mut Versant) {
    harness().camptocamp.down.store(true, Ordering::SeqCst);
}

#[when(expr = "I open the page of summit {int}")]
async fn open_summit(w: &mut Versant, id: i64) {
    w.get(&format!("/api/place/c2c/{id}")).await;
}

#[when(expr = "I look for {string} routes around summit {int}")]
async fn search_around(w: &mut Versant, src: String, summit: i64) {
    let (lon, lat) = summit_at(summit).await;
    let bbox = format!("{},{},{},{}", lon - 0.05, lat - 0.05, lon + 0.05, lat + 0.05);
    w.get(&format!("/api/search?bbox={bbox}&kind=route&src={src}&limit=12")).await;
}

#[when("a stranger opens the admin page")]
async fn stranger_opens_admin(w: &mut Versant) {
    w.get("/api/board/admin").await;
}

#[then("they are turned away")]
fn turned_away(w: &mut Versant) {
    assert_eq!(w.status, 401, "{}", w.text);
}

#[when("the owner opens the admin page")]
async fn open_admin(w: &mut Versant) {
    w.get_as("/api/board/admin", Some(OWNER)).await;
}

#[then("it counts these documents:")]
fn counts_documents(w: &mut Versant, step: &Step) {
    assert_eq!(w.status, 200, "{}", w.answer);
    assert_eq!(counted(&w.answer["docs"]["kinds"], "docs"), table(step));
}

#[then("it counts these places:")]
fn counts_places(w: &mut Versant, step: &Step) {
    assert_eq!(counted(&w.answer["places"], "places"), table(step));
}

#[then(expr = "it counts {int} message(s) to read")]
fn counts_messages(w: &mut Versant, n: i64) {
    assert_eq!(w.answer["database"]["feedback"]["inbox"], n, "{}", w.answer["database"]["feedback"]);
}

#[then(expr = "nothing in it reads {string} or {string}")]
#[expect(clippy::needless_pass_by_value, reason = "cucumber hands a step its captures as owned values")]
fn holds_neither(w: &mut Versant, message: String, email: String) {
    let answer = w.answer.to_string();
    assert!(!answer.contains(&message) && !answer.contains(&email), "{answer}");
}

#[when(expr = "I ask for ideas around summit {int} in {string}")]
async fn ideas_around(w: &mut Versant, summit: i64, month: String) {
    let (lon, lat) = summit_at(summit).await;
    let bbox = format!("{},{},{},{}", lon - 0.05, lat - 0.05, lon + 0.05, lat + 0.05);
    w.get(&format!("/api/ideas?bbox={bbox}&act=skitouring&month={month}")).await;
}

#[then("its ways up are:")]
fn ways_up(w: &mut Versant, step: &Step) {
    assert_eq!(w.status, 200, "{}", w.answer);
    assert_eq!(cards(&w.answer["linked"]), rows(step));
}

#[then("it lists no way up")]
fn no_way_up(w: &mut Versant) {
    assert_eq!(w.status, 200, "{}", w.answer);
    assert!(cards(&w.answer["linked"]).is_empty(), "{}", w.answer["linked"]);
}

#[then("I get:")]
fn found(w: &mut Versant, step: &Step) {
    assert_eq!(w.status, 200, "{}", w.answer);
    assert_eq!(cards(&w.answer), rows(step));
}

#[then(
    expr = "{string} has {int} trip reports, {int} around that month, the latest on {string} in {string} conditions"
)]
#[expect(clippy::needless_pass_by_value, reason = "cucumber hands a step its captures as owned values")]
fn idea_reports(w: &mut Versant, title: String, reports: i64, around: i64, last: String, condition: String) {
    assert_eq!(w.status, 200, "{}", w.answer);
    let idea = w.answer.as_array().into_iter().flatten().find(|d| d["title"] == title.as_str());
    let idea = idea.unwrap_or_else(|| panic!("no idea named {title} in {}", w.answer));
    assert_eq!(
        (idea["reports"].as_i64(), idea["in_season"].as_i64()),
        (Some(reports), Some(around)),
        "{idea}"
    );
    assert_eq!(
        (idea["last_report"].as_str(), idea["last_condition"].as_str()),
        (Some(&*last), Some(&*condition))
    );
}

#[then(expr = "the request is refused, naming {string}")]
#[expect(clippy::needless_pass_by_value, reason = "cucumber hands a step its captures as owned values")]
fn refused(w: &mut Versant, field: String) {
    assert_eq!(w.status, 400, "{}", w.answer);
    assert!(w.answer["error"].as_str().is_some_and(|e| e.contains(&field)), "{}", w.answer);
}

#[given(expr = "the line of {string} goes from {float}, {float} to {float}, {float}")]
async fn line_of(_: &mut Versant, title: String, lon0: f64, lat0: f64, lon1: f64, lat1: f64) {
    sqlx::query("UPDATE docs SET line = $2 WHERE title = $1")
        .bind(title)
        .bind(json!({ "type": "LineString", "coordinates": [[lon0, lat0], [lon1, lat1]] }))
        .execute(&harness().pool)
        .await
        .expect("store the line");
}

#[when(expr = "a watch at {float}, {float} asks for the lines around it")]
async fn lines_around(w: &mut Versant, lon: f64, lat: f64) {
    let bbox = format!("{},{},{},{}", lon - 0.1, lat - 0.1, lon + 0.1, lat + 0.1);
    w.get(&format!("/api/watch/lines?bbox={bbox}&kind=route&line=true")).await;
}

#[then(expr = "it is offered {string} and nothing else")]
#[expect(clippy::needless_pass_by_value, reason = "cucumber hands a step its captures as owned values")]
fn offered(w: &mut Versant, title: String) {
    assert_eq!(w.status, 200, "{}", w.text);
    let lines = w.answer["lines"].as_array().expect("an object holding the lines");
    assert_eq!(lines.iter().filter_map(|l| l["title"].as_str()).collect::<Vec<_>>(), [title.as_str()]);
    assert!(lines[0]["doc"].as_str().is_some_and(|d| d.starts_with("skitour/route/")), "{}", w.text);
}

#[when("it asks for the first of them as a file")]
async fn first_as_a_file(w: &mut Versant) {
    let doc = w.answer["lines"][0]["doc"].as_str().expect("a first line").to_string();
    w.get(&format!("/api/doc/{doc}/line.gpx")).await;
}

#[when(expr = "a watch asks for the file of {string}")]
async fn file_of(w: &mut Versant, title: String) {
    let id: i64 = sqlx::query_scalar("SELECT id FROM docs WHERE title = $1")
        .bind(title)
        .fetch_one(&harness().pool)
        .await
        .expect("the topo was given first");
    w.get(&format!("/api/doc/skitour/route/{id}/line.gpx")).await;
}

#[then(expr = "it gets a GPX track named {string} from {float}, {float} to {float}, {float}")]
#[expect(clippy::needless_pass_by_value, reason = "cucumber hands a step its captures as owned values")]
fn gpx_track(w: &mut Versant, name: String, lon0: f64, lat0: f64, lon1: f64, lat1: f64) {
    assert_eq!((w.status, w.content_type.as_str()), (200, "application/gpx+xml"), "{}", w.text);
    assert!(w.text.contains(&format!("<trk><name>{name}</name>")), "{}", w.text);
    let points = format!(
        "<trkseg><trkpt lat=\"{lat0}\" lon=\"{lon0}\"/><trkpt lat=\"{lat1}\" lon=\"{lon1}\"/></trkseg>"
    );
    assert!(w.text.contains(&points), "{}", w.text);
}

#[then(expr = "the file is credited to {string}")]
#[expect(clippy::needless_pass_by_value, reason = "cucumber hands a step its captures as owned values")]
fn credited(w: &mut Versant, license: String) {
    assert!(w.text.contains(&format!("<desc>{license}</desc>")), "{}", w.text);
}

#[then("there is none")]
fn no_file(w: &mut Versant) {
    assert_eq!(w.status, 404, "{}", w.text);
}

/// What the fake Camptocamp says of a waypoint: the routes it links to it, as `c2c::linked_routes` reads them.
async fn waypoint(State(c): State<Arc<Camptocamp>>, Path(id): Path<i64>) -> Result<Json<Value>, StatusCode> {
    if c.down.load(Ordering::SeqCst) {
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    }
    let routes = c.links.lock().unwrap().get(&id).cloned().ok_or(StatusCode::NOT_FOUND)?;
    let documents: Vec<Value> = routes.iter().map(|r| json!({ "document_id": r })).collect();
    Ok(Json(
        json!({ "document_id": id, "waypoint_type": "summit", "associations": { "all_routes": { "documents": documents } } }),
    ))
}

#[tokio::main]
async fn main() {
    let Ok(admin) = std::env::var("VERSANT_TEST_DATABASE_URL") else {
        eprintln!(
            "features skipped: VERSANT_TEST_DATABASE_URL names no Postgres to create their database on"
        );
        return;
    };
    let admin: PgConnectOptions = admin.parse().expect("VERSANT_TEST_DATABASE_URL is a Postgres URL");
    let name = format!("versant_features_{}", std::process::id());
    let mut conn = PgConnection::connect_with(&admin).await.expect("reach the test Postgres");
    sqlx::query(AssertSqlSafe(format!("CREATE DATABASE {name}")))
        .execute(&mut conn)
        .await
        .expect("create the database");
    let db = admin.clone().database(&name);

    let camptocamp = Arc::new(Camptocamp::default());
    let fake = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let fake_api = format!("http://{}", fake.local_addr().unwrap());
    let app = Router::new().route("/waypoints/{id}", get(waypoint)).with_state(camptocamp.clone());
    tokio::spawn(async move { axum::serve(fake, app).await });

    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let mut server = Command::new(env!("CARGO_BIN_EXE_versant"))
        .args(["serve", "--addr", &format!("127.0.0.1:{port}"), "--web"])
        .arg(std::env::temp_dir())
        .env("DATABASE_URL", db.to_url_lossy().as_str())
        .env("VERSANT_C2C_API", &fake_api)
        .env("VERSANT_OWNER_TOKEN", OWNER)
        .env("RUST_LOG", "warn")
        .kill_on_drop(true)
        .spawn()
        .expect("start the server");
    let base = format!("http://127.0.0.1:{port}");
    let http = reqwest::Client::new();
    // The server applies every migration before it listens.
    let mut up = false;
    for _ in 0..120 {
        if http.get(format!("{base}/api/health")).send().await.is_ok_and(|r| r.status().is_success()) {
            up = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    assert!(up, "the server did not answer /api/health within 30 s");
    let pool = PgPool::connect_with(db).await.expect("reach the test database");
    if HARNESS.set(Harness { base, pool, camptocamp, http }).is_err() {
        unreachable!("the harness starts once");
    }

    // One scenario at a time: each starts by emptying the tables the others fill.
    let run = Versant::cucumber().max_concurrent_scenarios(1).fail_on_skipped().run("tests/features").await;

    server.kill().await.ok();
    harness().pool.close().await;
    sqlx::query(AssertSqlSafe(format!("DROP DATABASE {name} WITH (FORCE)")))
        .execute(&mut conn)
        .await
        .expect("drop the database");
    if run.execution_has_failed() {
        std::process::exit(1);
    }
}
