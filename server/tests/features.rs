//! The API as people meet it, told in `tests/features/*.feature`: the server runs on a throwaway database, in
//! front of a fake Camptocamp and a fake language model. It needs a Postgres where it may create that database, named by
//! `VERSANT_TEST_DATABASE_URL` (CI sets it); without it the features are skipped.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::{Json, Router, routing::get, routing::post};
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

/// What every scenario shares: the server under test, its database, and the fake sites it asks.
struct Harness {
    base: String,
    pool: PgPool,
    camptocamp: Arc<Camptocamp>,
    model: Arc<Model>,
    http: reqwest::Client,
}

/// The fake language model: the answers it gives, in turn, and the questions it was asked.
#[derive(Default)]
struct Model {
    answers: Mutex<Vec<Value>>,
    asked: Mutex<Vec<Value>>,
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
    /// Where it sent the browser, if it did.
    location: String,
    /// The cookie the server last set, as it came, and the access code this browser keeps.
    set_cookie: String,
    access: Option<String>,
    /// The code the owner made last.
    code: String,
    /// The contribution sent last.
    sent: i64,
}

impl Versant {
    /// Every scenario starts on empty tables, with a Camptocamp that answers.
    async fn new() -> Self {
        let h = harness();
        sqlx::query("TRUNCATE docs, places, model_answers, model_calls, access_codes, contributions")
            .execute(&h.pool)
            .await
            .expect("empty the tables");
        h.camptocamp.down.store(false, Ordering::SeqCst);
        h.camptocamp.links.lock().unwrap().clear();
        h.model.answers.lock().unwrap().clear();
        h.model.asked.lock().unwrap().clear();
        Self::default()
    }

    async fn get(&mut self, path: &str) {
        self.get_as(path, None).await;
    }

    async fn get_as(&mut self, path: &str, token: Option<&str>) {
        let h = harness();
        self.send(h.http.get(format!("{}{path}", h.base)), token).await;
    }

    async fn post(&mut self, path: &str, body: &Value) {
        self.post_as(path, body, None).await;
    }

    async fn post_as(&mut self, path: &str, body: &Value, token: Option<&str>) {
        let h = harness();
        self.send(h.http.post(format!("{}{path}", h.base)).json(body), token).await;
    }

    /// Sends as the browser would: with the access code it keeps, and the owner's token when given.
    async fn send(&mut self, mut request: reqwest::RequestBuilder, token: Option<&str>) {
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        if let Some(code) = &self.access {
            request = request.header("cookie", format!("rimaye_access={code}"));
        }
        self.read(request.send().await.expect("the server answers")).await;
    }

    async fn read(&mut self, r: reqwest::Response) {
        self.status = r.status().as_u16();
        let cookie = r.headers().get("set-cookie").and_then(|v| v.to_str().ok());
        self.set_cookie = cookie.unwrap_or_default().to_string();
        let said = r.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or_default();
        self.content_type = said.to_string();
        let to = r.headers().get("location").and_then(|v| v.to_str().ok()).unwrap_or_default();
        self.location = to.to_string();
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
    // The server keeps a view's answer by its address: each scenario has its own.
    let own = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    w.get(&format!("/api/search?bbox={bbox}&kind=route&src={src}&limit=12&scenario={own}")).await;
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

#[when(expr = "Lise sends the outing {string} with the email {string}")]
async fn sends_outing(w: &mut Versant, title: String, email: String) {
    let line =
        json!({ "type": "LineString", "coordinates": [[6.51, 45.88], [6.52, 45.89], [6.5203, 45.8904]] });
    let sent = json!({
        "kind": "outing", "title": title, "activity": "skitouring", "day": "2026-12-20", "text": "Belle neige.",
        "condition": "good", "grade": "2.3", "line": line, "top": [6.5203, 45.8904], "elevation_max": 2537,
        "height_diff_up": 1200, "author": "Lise", "email": email, "agreed": true,
    });
    w.post("/api/contributions", &sent).await;
    assert_eq!(w.status, 200, "{}", w.text);
    w.sent = w.answer["id"].as_i64().expect("the contribution's id");
}

#[then("it waits for the owner")]
async fn waits_for_owner(w: &mut Versant) {
    w.get(&format!("/api/contributions/{}", w.sent)).await;
    assert_eq!(w.answer, json!({ "state": "new" }));
    w.get_as("/api/board/contributions", Some(OWNER)).await;
    assert_eq!(w.answer[0]["id"], w.sent, "{}", w.text);
}

async fn judge(w: &mut Versant, accept: bool, token: Option<&str>) {
    let h = harness();
    let url = format!("{}/api/board/contributions/{}", h.base, w.sent);
    w.send(h.http.patch(url).json(&json!({ "accept": accept })), token).await;
}

#[when("a stranger tries to publish it")]
async fn stranger_publishes(w: &mut Versant) {
    judge(w, true, None).await;
}

#[when("the owner publishes it")]
async fn owner_publishes(w: &mut Versant) {
    judge(w, true, Some(OWNER)).await;
    assert_eq!(w.status, 200, "{}", w.text);
}

#[when("the owner takes it down")]
async fn owner_takes_down(w: &mut Versant) {
    judge(w, false, Some(OWNER)).await;
    assert_eq!(w.status, 200, "{}", w.text);
}

#[then(expr = "the search for {string} finds nothing")]
async fn finds_nothing(w: &mut Versant, q: String) {
    w.get(&format!("/api/search?q={}", q.replace(' ', "%20"))).await;
    assert_eq!(w.answer, json!([]), "{}", w.text);
}

#[then(expr = "the search for {string} finds {string} by {string}")]
async fn finds_by(w: &mut Versant, q: String, title: String, author: String) {
    w.get(&format!("/api/search?q={}", q.replace(' ', "%20"))).await;
    let found = (w.answer[0]["title"].as_str(), w.answer[0]["author"].as_str());
    assert_eq!(found, (Some(&*title), Some(&*author)), "{}", w.text);
}

#[then(expr = "its page draws its line and never says {string}")]
async fn page_of_sent(w: &mut Versant, email: String) {
    w.get(&format!("/api/doc/rimaye/outing/{}", w.sent)).await;
    assert_eq!((w.status, w.answer["has_line"].as_bool()), (200, Some(true)), "{}", w.text);
    assert!(!w.text.contains(&email), "{}", w.text);
}

#[then(expr = "the map draws it around {float}, {float}")]
async fn map_draws(w: &mut Versant, lon: f64, lat: f64) {
    let bbox = format!("{},{},{},{}", lon - 0.05, lat - 0.05, lon + 0.05, lat + 0.05);
    w.get(&format!("/api/map?bbox={bbox}&z=13&kind=outing&src=rimaye")).await;
    let drawn = &w.answer["features"][0];
    assert_eq!(drawn["geometry"]["type"], "LineString", "{}", w.text);
    assert_eq!(drawn["id"], 12_000_000_000 + w.sent);
}

#[then("its page is gone")]
async fn page_gone(w: &mut Versant) {
    w.get(&format!("/api/doc/rimaye/outing/{}", w.sent)).await;
    assert_eq!(w.status, 404, "{}", w.text);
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

/// A route's reference in its page's address, "skitour-12".
async fn reference(title: &str) -> String {
    sqlx::query_scalar("SELECT source || '-' || id FROM docs WHERE kind = 'route' AND title = $1")
        .bind(title)
        .fetch_one(&harness().pool)
        .await
        .expect("the route was given first")
}

#[given(expr = "{string} is graded {string}, with {int} m to climb")]
async fn graded(_: &mut Versant, title: String, grade: String, climb: i32) {
    sqlx::query("UPDATE docs SET grade = $2, height_diff_up = $3 WHERE title = $1")
        .bind(title)
        .bind(grade)
        .bind(climb)
        .execute(&harness().pool)
        .await
        .expect("grade the route");
}

#[when(expr = "I follow an old link to {string}")]
async fn old_link(w: &mut Versant, title: String) {
    let doc = reference(&title).await.replace('-', "/route/");
    w.get(&format!("/?doc={doc}")).await;
}

#[then(expr = "I am sent for good to the page of {string}, named {string}")]
async fn sent_to_page(w: &mut Versant, title: String, name: String) {
    assert_eq!(w.status, 308);
    assert_eq!(w.location, format!("/itineraire/{}/{name}", reference(&title).await));
}

#[when(expr = "I open the page of {string}")]
async fn route_page(w: &mut Versant, title: String) {
    w.get(&format!("/itineraire/{}", reference(&title).await)).await;
    let page = w.location.clone();
    w.get(&page).await;
    assert_eq!(w.status, 200);
}

#[when(expr = "I open {string}")]
async fn open_address(w: &mut Versant, path: String) {
    w.get(&path).await;
}

#[then(expr = "the page reads {string}")]
#[expect(clippy::needless_pass_by_value, reason = "cucumber hands a step its captures as owned values")]
fn page_reads(w: &mut Versant, words: String) {
    assert!(w.text.contains(&words), "the page has no {words:?}");
}

#[then(expr = "it links to the page of {string}")]
async fn page_links(w: &mut Versant, title: String) {
    let link = format!("href=\"/itineraire/{}/", reference(&title).await);
    assert!(w.text.contains(&link), "the page has no {link}");
}

#[then(expr = "search engines are given {string}")]
async fn listed(w: &mut Versant, title: String) {
    assert!(!w.text.contains("noindex"));
    w.get("/sitemap.xml?page=1").await;
    assert!(w.text.contains(&format!("/itineraire/{}/", reference(&title).await)));
}

#[then(expr = "search engines are told to leave {string} out")]
async fn left_out(w: &mut Versant, title: String) {
    assert!(w.text.contains("<meta name=\"robots\" content=\"noindex\">"));
    w.get("/sitemap.xml?page=1").await;
    assert!(!w.text.contains(&format!("/itineraire/{}/", reference(&title).await)));
}

#[then("there is no such page")]
fn no_page(w: &mut Versant) {
    assert_eq!(w.status, 404);
    assert!(w.content_type.starts_with("text/html"), "{}", w.content_type);
}

#[given("the model answers:")]
fn model_answers(_: &mut Versant, step: &Step) {
    let said = step.docstring.as_deref().expect("what the model writes").trim();
    let answer = json!({ "content": [{ "type": "text", "text": said }], "stop_reason": "end_turn" });
    harness().model.answers.lock().unwrap().push(answer);
}

/// "source/kind/id" of the document of that title, as the model and the page name it.
async fn ref_of(title: &str) -> (String, String, i64) {
    sqlx::query_as("SELECT source, kind, id FROM docs WHERE title = $1")
        .bind(title)
        .fetch_one(&harness().pool)
        .await
        .expect("a document of that title")
}

#[given(
    expr = "the model searches around {float}, {float}, then proposes {string} and an itinerary it made up"
)]
async fn model_proposes(_: &mut Versant, lon: f64, lat: f64, title: String) {
    let (source, kind, id) = ref_of(&title).await;
    let search = json!({
        "content": [{ "type": "tool_use", "id": "toolu_1", "name": "search_itineraries",
                      "input": { "lon": lon, "lat": lat, "radius_km": 10 } }],
        "stop_reason": "tool_use",
    });
    let text =
        format!("Essaie {title} [[{source}/{kind}/{id}]], ou la Pointe Imaginaire [[c2c/route/999999]].");
    let proposal = json!({ "content": [{ "type": "text", "text": text }], "stop_reason": "end_turn" });
    harness().model.answers.lock().unwrap().extend([search, proposal]);
}

#[given(expr = "a confidence reading of {string} is kept")]
async fn reading_kept(_: &mut Versant, title: String) {
    let (source, kind, id) = ref_of(&title).await;
    sqlx::query(
        "INSERT INTO model_answers (key, answer, good_until)
         VALUES (format('trust:%s:%s:%s:%s', $1::text, $2::text, $3::bigint, (now() AT TIME ZONE 'Europe/Zurich')::date), '{\"summary\": \"kept\"}', now() + interval '1 hour')",
    )
    .bind(source)
    .bind(kind)
    .bind(id)
    .execute(&harness().pool)
    .await
    .expect("keep the reading");
}

#[when(expr = "I ask what {string} asks for")]
async fn ask_wish(w: &mut Versant, sentence: String) {
    w.get(&with_query("/api/wish", "q", &sentence)).await;
}

#[when(expr = "I open the confidence reading of {string} in region {string}")]
async fn open_reading(w: &mut Versant, title: String, region: String) {
    let (source, kind, id) = ref_of(&title).await;
    w.get(&with_query(&format!("/api/doc/{source}/{kind}/{id}/trust"), "region", &region)).await;
}

/// `path?name=value`, the value encoded.
fn with_query(path: &str, name: &str, value: &str) -> String {
    let url = reqwest::Url::parse_with_params(&format!("http://x{path}"), [(name, value)]).expect("a URL");
    format!("{}?{}", url.path(), url.query().unwrap_or_default())
}

#[when(expr = "I ask the assistant {string}")]
async fn ask_assistant(w: &mut Versant, question: String) {
    let body = json!({ "messages": [{ "role": "user", "content": question }], "lon": 6.5, "lat": 45.9 });
    w.post("/api/assistant", &body).await;
}

#[given(expr = "the owner makes an access code for {string}")]
async fn owner_makes_code(w: &mut Versant, who: String) {
    w.post_as("/api/board/codes", &json!({ "who": who }), Some(OWNER)).await;
    assert_eq!(w.status, 200, "{}", w.text);
    w.code = w.answer["code"].as_str().expect("the code, shown once").to_string();
}

#[given("the owner gave me an access code")]
async fn given_a_code(w: &mut Versant) {
    owner_makes_code(w, "me".into()).await;
    give_that_code(w).await;
    assert_eq!(w.status, 204, "{}", w.text);
}

#[when("I give that code, typed in small letters")]
async fn give_that_code(w: &mut Versant) {
    let typed = w.code.to_lowercase();
    give_code(w, typed).await;
}

/// As the page does with the code of the link it was opened from, keeping the cookie it is given.
#[when(expr = "I give the code {string}")]
async fn give_code(w: &mut Versant, code: String) {
    w.post("/api/access", &json!({ "code": code })).await;
    if let Some(kept) = w.set_cookie.strip_prefix("rimaye_access=") {
        w.access = kept.split(';').next().map(String::from);
    }
}

#[then("it is kept in a cookie no script can read")]
fn kept_in_cookie(w: &mut Versant) {
    assert_eq!(w.status, 204, "{}", w.text);
    assert!(
        w.set_cookie.contains("HttpOnly") && w.set_cookie.contains("SameSite=Strict"),
        "{}",
        w.set_cookie
    );
}

#[then(expr = "I have {word} access")]
async fn have_access(w: &mut Versant, how: String) {
    w.get("/api/access").await;
    assert_eq!(w.answer, json!({ "ai": how == "my" }), "{}", w.text);
}

#[then("the server keeps only the code's hash")]
async fn only_hash(w: &mut Versant) {
    let key: String = w.code.chars().filter(|c| *c != '-').collect();
    let (hashed, plain): (i64, i64) = sqlx::query_as(
        "SELECT count(*) FILTER (WHERE hash = sha256(convert_to($1, 'UTF8'))),
                count(*) FILTER (WHERE position($1 in upper(who || encode(hash, 'hex'))) > 0)
         FROM access_codes",
    )
    .bind(key)
    .fetch_one(&harness().pool)
    .await
    .expect("read the codes");
    assert_eq!((hashed, plain), (1, 0));
}

#[when(expr = "the owner takes back the code of {string}")]
async fn owner_takes_back(w: &mut Versant, who: String) {
    w.get_as("/api/board/codes", Some(OWNER)).await;
    let id = w.answer.as_array().into_iter().flatten().find(|c| c["who"] == who.as_str()).expect("the code")
        ["id"]
        .as_i64()
        .expect("its id");
    let h = harness();
    let r = h.http.delete(format!("{}/api/board/codes/{id}", h.base)).bearer_auth(OWNER).send().await;
    assert_eq!(r.expect("the server answers").status().as_u16(), 204);
}

#[then("I am asked for a code")]
fn asked_for_code(w: &mut Versant) {
    assert_eq!(w.status, 403, "{}", w.text);
}

#[then("the answer is:")]
fn answer_is(w: &mut Versant, step: &Step) {
    let expected: Value = serde_json::from_str(step.docstring.as_deref().expect("the answer")).expect("JSON");
    assert_eq!(w.status, 200, "{}", w.text);
    assert_eq!(w.answer, expected);
}

#[then("the reading is the one kept")]
fn reading_is_kept(w: &mut Versant) {
    assert_eq!(w.status, 200, "{}", w.text);
    assert_eq!(w.answer["summary"], "kept");
}

#[then(expr = "it proposes {string} and nothing else")]
#[expect(clippy::needless_pass_by_value, reason = "cucumber hands a step its captures as owned values")]
fn proposes(w: &mut Versant, title: String) {
    assert_eq!(w.status, 200, "{}", w.text);
    let titles: Vec<&str> =
        w.answer["docs"].as_array().into_iter().flatten().filter_map(|d| d["title"].as_str()).collect();
    assert_eq!(titles, [title.as_str()], "{}", w.answer);
    assert!(w.answer["text"].as_str().is_some_and(|t| t.starts_with("Essaie")), "{}", w.answer);
}

#[then(expr = "the model was asked {int} time(s)")]
fn model_asked(_: &mut Versant, n: usize) {
    assert_eq!(harness().model.asked.lock().unwrap().len(), n);
}

#[then("the model was given what the search found")]
fn model_given_results(_: &mut Versant) {
    let asked = harness().model.asked.lock().unwrap();
    let results =
        &asked[1]["messages"].as_array().and_then(|m| m.last()).expect("the second question")["content"][0];
    assert_eq!(results["type"], "tool_result", "{results}");
    assert!(results["content"].as_str().is_some_and(|c| c.contains("Tête Pelouse")), "{results}");
}

#[then(expr = "{int} call(s) to the model is/are counted for {string}")]
async fn calls_counted(_: &mut Versant, n: i64, feature: String) {
    let (calls, micros): (i64, i64) = sqlx::query_as(
        "SELECT count(*), coalesce(sum(micros), 0)::bigint FROM model_calls WHERE feature = $1",
    )
    .bind(feature)
    .fetch_one(&harness().pool)
    .await
    .expect("count the calls");
    assert_eq!(calls, n);
    assert!(micros > 0, "each call has its cost");
}

/// What the fake model answers: the next answer it was given, with what it cost; a 500 when it has none left.
async fn messages(State(m): State<Arc<Model>>, Json(asked): Json<Value>) -> Result<Json<Value>, StatusCode> {
    m.asked.lock().unwrap().push(asked);
    let mut answers = m.answers.lock().unwrap();
    if answers.is_empty() {
        return Err(StatusCode::INTERNAL_SERVER_ERROR);
    }
    let mut answer = answers.remove(0);
    answer["usage"] = json!({ "input_tokens": 1000, "output_tokens": 100 });
    Ok(Json(answer))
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
    let model = Arc::new(Model::default());
    let app = Router::new()
        .route("/waypoints/{id}", get(waypoint))
        .with_state(camptocamp.clone())
        .merge(Router::new().route("/v1/messages", post(messages)).with_state(model.clone()));
    tokio::spawn(async move { axum::serve(fake, app).await });

    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let mut server = Command::new(env!("CARGO_BIN_EXE_versant"))
        .args(["serve", "--addr", &format!("127.0.0.1:{port}"), "--web"])
        .arg("../web")
        .env("DATABASE_URL", db.to_url_lossy().as_str())
        .env("VERSANT_C2C_API", &fake_api)
        .env("VERSANT_OWNER_TOKEN", OWNER)
        .env("VERSANT_ANTHROPIC_API", &fake_api)
        .env("ANTHROPIC_API_KEY", "a fake key")
        .env("RUST_LOG", "warn")
        .kill_on_drop(true)
        .spawn()
        .expect("start the server");
    let base = format!("http://127.0.0.1:{port}");
    let http = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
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
    if HARNESS.set(Harness { base, pool, camptocamp, model, http }).is_err() {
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
