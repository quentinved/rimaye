//! Camptocamp (api.camptocamp.org): routes are CC BY-SA 3.0, outings CC BY-NC-ND 3.0.
//! Polite client: the sync jobs one request at a time, at most ~2.5 per second, backing off on errors; calls
//! for visitors four at once, at most ~6 per second.
use crate::answers::Answers;
use crate::geo::{self, Bbox};
use crate::season;
use crate::store::{self, Crag, Doc, Facts, FlyingSite, Kind, Line, Place, SiteUse};
use anyhow::{Context, Result, bail};
use chrono::NaiveDate;
use serde_json::{Map, Value, json};
use sqlx::PgPool;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{Mutex, Semaphore};
use tokio::time::Instant;
use tracing::{info, warn};

/// Camptocamp's API. The functional tests point the client at a fake one (`--c2c-api`).
pub const API: &str = "https://api.camptocamp.org";
const MEDIA: &str = "https://media.camptocamp.org/c2corg-active";
const PAGE: u64 = 100;
/// The API refuses offset + limit > 10 000, so bigger result sets are split by area.
const MAX_WINDOW: u64 = 9_900;
const MIN_INTERVAL: Duration = Duration::from_millis(400);
/// The least time between two calls made for visitors: a page view makes a few, and a crowd of them must
/// not flood Camptocamp.
const LIVE_INTERVAL: Duration = Duration::from_millis(150);
/// How long a visitor's call waits for its turn. Past that the page shows what is stored: a queue anyone can
/// fill must not hold every page for as long as it lasts.
const LIVE_WAIT: Duration = Duration::from_secs(3);
/// How long a visitor's answer is good for the next ones, and how many are kept (some 50 KB each).
const ANSWER_KEPT: Duration = Duration::from_mins(30);
const ANSWERS_KEPT: usize = 200;
/// How many of a route's latest outings are looked at for a track it can borrow: two pages, while a person waits.
const TRACKS_LOOKED_AT: usize = 200;
/// Activities whose lines we fetch first.
const PRIORITY_ACTIVITIES: &[&str] =
    &["skitouring", "snowshoeing", "hiking", "mountain_biking", "snow_ice_mixed", "mountain_climbing"];

pub struct Client {
    http: reqwest::Client,
    /// Where the API answers: `API`, but for a test.
    api: String,
    /// When the next request may leave.
    next: Mutex<Instant>,
    /// Calls made for visitors at once: page views must never become a crawl of Camptocamp.
    live: Semaphore,
    /// When the next call for a visitor may leave.
    live_next: Mutex<Instant>,
    /// What it answered them lately, by path: a page many open the same day is asked for once.
    answered: Answers<Arc<Value>>,
}

enum Fetched {
    Ok(Value),
    /// 404 or 410: Camptocamp has no such document any more.
    Deleted,
    /// 400 or 403: refused, perhaps only for a while (a block in front of the API answers 403 too).
    Refused,
}

impl Client {
    pub fn new(api: &str) -> Result<Self> {
        let http = reqwest::Client::builder()
            .user_agent(concat!(
                "versant-sync/",
                env!("CARGO_PKG_VERSION"),
                " (+https://versant.quentinvedrenne.com)"
            ))
            .timeout(Duration::from_secs(30))
            .build()?;
        Ok(Self {
            http,
            api: api.trim_end_matches('/').to_string(),
            next: Mutex::new(Instant::now()),
            live: Semaphore::new(4),
            live_next: Mutex::new(Instant::now()),
            answered: Answers::new(ANSWER_KEPT, ANSWERS_KEPT),
        })
    }

    /// A document or list, retried while Camptocamp fails. Err: Camptocamp could not be reached.
    async fn get(&self, path: &str) -> Result<Fetched> {
        let url = format!("{}{path}", self.api);
        let mut wait = Duration::from_secs(2);
        for attempt in 1..=6 {
            if attempt > 1 {
                tokio::time::sleep(wait).await;
                wait *= 2;
            }
            {
                let mut next = self.next.lock().await;
                tokio::time::sleep_until(*next).await;
                *next = Instant::now() + MIN_INTERVAL;
            }
            match self.http.get(&url).send().await {
                Ok(r) if r.status().is_success() => {
                    return Ok(Fetched::Ok(r.json().await.context("bad JSON")?));
                }
                Ok(r) if matches!(r.status().as_u16(), 404 | 410) => return Ok(Fetched::Deleted),
                Ok(r) if matches!(r.status().as_u16(), 400 | 403) => return Ok(Fetched::Refused),
                Ok(r) => warn!(%url, status = %r.status(), attempt, "retrying"),
                Err(e) => warn!(%url, error = %e, attempt, "retrying"),
            }
        }
        bail!("{url}: gave up after retries")
    }

    async fn json(&self, path: &str) -> Result<Value> {
        match self.get(path).await? {
            Fetched::Ok(v) => Ok(v),
            Fetched::Deleted | Fetched::Refused => bail!("{path}: refused or not found"),
        }
    }

    /// One quick try, for a person waiting on the page (no retries, short timeout), kept half an hour.
    async fn get_now(&self, path: &str) -> Option<Value> {
        let answer = self.answered.get(path, || async { self.ask_now(path).await.map(Arc::new).ok_or(()) });
        answer.await.ok().map(Arc::unwrap_or_clone)
    }

    async fn ask_now(&self, path: &str) -> Option<Value> {
        let turn = async {
            let turn = self.live.acquire().await.ok()?;
            let mut next = self.live_next.lock().await;
            tokio::time::sleep_until(*next).await;
            *next = Instant::now() + LIVE_INTERVAL;
            Some(turn)
        };
        let _turn = tokio::time::timeout(LIVE_WAIT, turn).await.ok()??;
        let r =
            self.http.get(format!("{}{path}", self.api)).timeout(Duration::from_secs(8)).send().await.ok()?;
        r.error_for_status().ok()?.json().await.ok()
    }
}

fn endpoint(kind: Kind) -> &'static str {
    match kind {
        Kind::Route => "routes",
        Kind::Outing => "outings",
    }
}

// ---------- Parsing ----------

fn text(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).filter(|x| !x.is_empty()).map(str::to_string)
}

/// Text without markup, for titles and summaries (belt and braces: sources sometimes embed HTML).
fn plain(text: Option<String>) -> Option<String> {
    let t = text?;
    if !t.contains('<') {
        return Some(t);
    }
    let mut out = String::with_capacity(t.len());
    let mut in_tag = false;
    for ch in t.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            c if !in_tag => out.push(c),
            _ => {}
        }
    }
    let out = out.trim().to_string();
    (!out.is_empty()).then_some(out)
}

fn int(v: &Value, k: &str) -> Option<i32> {
    v.get(k).and_then(Value::as_i64).and_then(|n| i32::try_from(n).ok())
}

/// The documents of a list page.
fn listed(page: &Value) -> &[Value] {
    page.get("documents").and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

/// How many documents the whole list holds, all pages together.
pub fn total(page: &Value) -> u64 {
    page.get("total").and_then(Value::as_u64).unwrap_or(0)
}

fn strings(v: &Value, k: &str) -> Vec<String> {
    v.get(k)
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default()
}

/// The headline difficulty of the main activity, as climbers and skiers read it.
fn grade(activities: &[String], r: &Map<String, Value>) -> Option<String> {
    let g = |k: &str| r.get(k).and_then(Value::as_str).map(str::to_string);
    match activities.first().map(String::as_str) {
        Some("skitouring") => match (g("ski_rating"), g("labande_global_rating")) {
            (Some(a), Some(b)) => Some(format!("{a} · {b}")),
            (a, b) => a.or(b),
        },
        Some("snowshoeing") => g("snowshoe_rating"),
        Some("hiking") => g("hiking_rating"),
        Some("mountain_biking") => g("mtb_down_rating").or_else(|| g("mtb_up_rating")),
        Some("rock_climbing") => g("rock_free_rating").or_else(|| g("global_rating")),
        Some("ice_climbing") => g("ice_rating").or_else(|| g("global_rating")),
        Some("via_ferrata") => g("via_ferrata_rating"),
        _ => g("global_rating"),
    }
}

/// The French locale, or the first one (lists asked with `pl=fr` carry a single locale).
fn french(locales: Option<&Value>) -> Option<&Value> {
    let l = locales?.as_array()?;
    l.iter().find(|x| x.get("lang").and_then(Value::as_str) == Some("fr")).or_else(|| l.first())
}

/// Names of the areas a document lies in: mountain range first, then region, then country.
fn area_names(v: &Value) -> Vec<String> {
    let mut named: Vec<(u8, String)> = v
        .get("areas")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|area| {
            let order = match area.get("area_type")?.as_str()? {
                "range" => 0,
                "admin_limits" => 1,
                _ => 2,
            };
            Some((order, text(french(area.get("locales"))?, "title")?))
        })
        .collect();
    named.sort();
    named.into_iter().map(|(_, n)| n).collect()
}

/// Waypoint types that are not places anyone flies to on a mountain map.
const OFF_THE_MAP: [&str; 7] =
    ["climbing_indoor", "local_product", "webcam", "weather_station", "virtual", "misc", "slackline_spot"];

/// A waypoint (summit, pass, hut, lake, trailhead...) for the mountain index, with its name in every language.
pub fn parse_place(v: &Value) -> Option<Place> {
    let id = v.get("document_id")?.as_i64()?;
    let (lon, lat) = geo::first_lonlat(v.pointer("/geometry/geom")?.as_str()?)?;
    let kind = text(v, "waypoint_type")?;
    if OFF_THE_MAP.contains(&kind.as_str()) {
        return None;
    }
    let name = plain(text(french(v.get("locales"))?, "title"))?;
    let mut names = vec![name.clone()];
    for l in v.get("locales").and_then(Value::as_array).into_iter().flatten() {
        if let Some(n) = plain(text(l, "title")).filter(|n| !names.contains(n)) {
            names.push(n);
        }
    }
    Some(Place {
        source: "c2c",
        id,
        kind,
        name,
        names,
        elevation: int(v, "elevation"),
        lon,
        lat,
        areas: area_names(v),
        rank: store::quality_rank(v.get("quality").and_then(Value::as_str)),
        url: format!("https://www.camptocamp.org/waypoints/{id}"),
        warden: v.get("hut_category").and_then(Value::as_str).and_then(store::Warden::parse),
        stay: None,
    })
}

/// What a crag's own page says of its routes. A grade off Camptocamp's scale is left out.
pub fn parse_crag(v: &Value) -> Crag {
    let grade = |k: &str| text(v, k).filter(|g| store::ROCK.contains(&g.as_str()));
    let list = |k: &str| -> Vec<String> {
        v.get(k)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect()
    };
    // Camptocamp's access times, as minutes on foot.
    let approach = text(v, "access_time").and_then(|t| match t.as_str() {
        "1min" => Some([1, 1]),
        "1_10min" => Some([1, 10]),
        "10_30min" => Some([10, 30]),
        "30min_1h" => Some([30, 60]),
        "1h_1h30" => Some([60, 90]),
        "1h30_2h" => Some([90, 120]),
        "2h_3h" => Some([120, 180]),
        "3h+" => Some([180, 180]),
        _ => None,
    });
    Crag {
        routes: int(v, "routes_quantity"),
        grade_min: grade("climbing_rating_min"),
        grade_max: grade("climbing_rating_max"),
        grade_median: grade("climbing_rating_median"),
        elevation: None,
        facts: Facts {
            faces: list("orientations"),
            rock: list("rock_types"),
            styles: list("climbing_outdoor_types"),
            approach,
            kids: text(v, "children_proof"),
            rain: text(v, "rain_proof"),
            months: list("best_periods"),
            ..Facts::default()
        },
    }
}

/// A route or outing from a list page (`detail == false`) or a document page (with its line).
pub fn parse(kind: Kind, v: &Value, detail: bool) -> Option<Doc> {
    let id = v.get("document_id")?.as_i64()?;
    let geometry = v.get("geometry")?;
    let (lon, lat) = geo::first_lonlat(geometry.get("geom")?.as_str()?)?;

    // Raw locales, French first: "cooked" ones are rendered HTML, even the title prefix.
    let locale = french(v.get("locales"))?;
    let title = match (plain(text(locale, "title_prefix")), plain(text(locale, "title"))) {
        (Some(p), Some(t)) if kind == Kind::Route => format!("{p} : {t}"),
        (_, Some(t)) => t,
        (Some(p), None) => p,
        (None, None) => return None,
    };

    let activities = strings(v, "activities");
    let mut ratings = Map::new();
    if let Some(obj) = v.as_object() {
        for (k, val) in obj {
            let rating_like = k.ends_with("_rating")
                || k == "ski_exposition"
                || k == "snow_quality"
                || k == "snow_quantity";
            if rating_like && val.is_string() {
                ratings.insert(k.clone(), val.clone());
            }
        }
    }
    let areas = area_names(v);

    let line_available = geometry.get("has_geom_detail").and_then(Value::as_bool).unwrap_or(false)
        || geometry.get("geom_detail").is_some_and(Value::is_string);
    let mut bbox = [lon, lat, lon, lat];
    let mut line_lo = None;
    let line = if detail {
        let parts = geometry
            .get("geom_detail")
            .and_then(Value::as_str)
            .and_then(geo::parse_parts)
            .filter(|p| geo::drawn_here(p, geo::from_lonlat(lon, lat)));
        let parsed = parts.as_ref().and_then(|p| geo::mercator_line_to_geojson(p, geo::DETAIL_M));
        if let Some((_, ext)) = &parsed {
            bbox = *ext;
        }
        line_lo =
            parts.as_ref().and_then(|p| geo::mercator_line_to_geojson(p, geo::OVERVIEW_M)).map(|(g, _)| g);
        Line::Fetched(parsed.map(|(g, _)| g))
    } else {
        Line::NotFetched
    };

    let default_license = match kind {
        Kind::Route => "CC-BY-SA-3.0",
        Kind::Outing => "CC-BY-NC-ND-3.0",
    };
    Some(Doc {
        source: "c2c",
        kind,
        id,
        version: int(v, "version").unwrap_or(0),
        title,
        lang: text(locale, "lang"),
        summary: plain(text(locale, "summary")),
        grade: grade(&activities, &ratings),
        activities,
        areas,
        lon,
        lat,
        bbox,
        line_available,
        line,
        line_lo,
        elevation_max: int(v, "elevation_max"),
        height_diff_up: int(v, "height_diff_up"),
        ratings: Value::Object(ratings),
        orientations: strings(v, "orientations"),
        date_start: text(v, "date_start").and_then(|d| NaiveDate::parse_from_str(&d, "%Y-%m-%d").ok()),
        condition: text(v, "condition_rating"),
        quality: text(v, "quality"),
        author: v.get("author").and_then(|a| text(a, "name")),
        license: v.get("license").and_then(|l| text(l, "id")).unwrap_or_else(|| default_license.into()),
        url: format!("https://www.camptocamp.org/{}/{id}", endpoint(kind)),
        // Only a document page lists an outing's routes.
        routes: (detail && kind == Kind::Outing).then(|| {
            let routes = v.pointer("/associations/routes").and_then(Value::as_array);
            routes.into_iter().flatten().filter_map(|r| r.get("document_id")?.as_i64()).collect()
        }),
        photo: if detail { cover(v) } else { None },
    })
}

/// The thumbnail a card shows: the first photo that is not a drawn topo (SVG), else the first image.
fn cover(v: &Value) -> Option<String> {
    let images = v.pointer("/associations/images")?.as_array()?;
    let names: Vec<&str> = images.iter().filter_map(|i| i.get("filename")?.as_str()).collect();
    let drawn = |n: &&str| n.rsplit_once('.').is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("svg"));
    let name = names.iter().find(|n| !drawn(n)).or(names.first())?;
    image_sizes(name).map(|(thumb, _)| thumb)
}

/// The outings of a route's list (`/outings?r=`) that carry a GPS track, the best stand-in for the route's
/// own line first: one day out with an ascent within 20 % of the route's (so not a link-up or a variant),
/// then the better written report, then the latest. Gives their ids.
fn tracked_outings(outings: &[Value], route_up: Option<i64>) -> Vec<i64> {
    let mut tracked: Vec<&Value> = outings
        .iter()
        .filter(|o| o.pointer("/geometry/has_geom_detail").and_then(Value::as_bool) == Some(true))
        .collect();
    tracked.sort_by_cached_key(|o| {
        let one_day =
            o.get("date_end").filter(|e| !e.is_null()).is_none_or(|e| Some(e) == o.get("date_start"));
        let up = o.get("height_diff_up").and_then(Value::as_i64);
        let same_ascent = matches!((route_up, up), (Some(r), Some(u)) if r > 0 && (u - r).abs() * 5 <= r);
        let quality = store::quality_rank(o.get("quality").and_then(Value::as_str));
        std::cmp::Reverse((one_day, same_ascent, quality, text(o, "date_start")))
    });
    tracked.into_iter().filter_map(|o| o.get("document_id")?.as_i64()).collect()
}

// ---------- Sync jobs ----------

/// Every document of a list (`path`) that has a location, by walking a quadtree of the world in Web
/// Mercator. `save` says whether it kept the document it was given; the count of those kept comes back.
/// shortcut: an interrupted run starts over from the top (upserts make that safe, ~30 min per kind).
async fn walk(
    c: &Client,
    path: &str,
    locale: &str,
    mut save: impl AsyncFnMut(&Value) -> Result<bool>,
) -> Result<usize> {
    let mut stack = vec![geo::WORLD_3857];
    let mut saved = 0usize;
    while let Some(b) = stack.pop() {
        let bbox = format!("{:.0},{:.0},{:.0},{:.0}", b[0], b[1], b[2], b[3]);
        let first = c.json(&format!("/{path}?bbox={bbox}&limit={PAGE}&offset=0{locale}")).await?;
        let total = total(&first);
        if total == 0 {
            continue;
        }
        if total > MAX_WINDOW && b[2] - b[0] > 2_000.0 {
            let (mx, my) = (f64::midpoint(b[0], b[2]), f64::midpoint(b[1], b[3]));
            stack.extend([
                [b[0], b[1], mx, my],
                [mx, b[1], b[2], my],
                [b[0], my, mx, b[3]],
                [mx, my, b[2], b[3]],
            ]);
            continue;
        }
        let mut page = first;
        let mut offset = 0;
        loop {
            for v in listed(&page) {
                saved += usize::from(save(v).await?);
            }
            offset += PAGE;
            if offset >= total.min(MAX_WINDOW) {
                break;
            }
            page = c.json(&format!("/{path}?bbox={bbox}&limit={PAGE}&offset={offset}{locale}")).await?;
        }
        info!(path, total, saved, remaining_boxes = stack.len(), "area done");
    }
    Ok(saved)
}

/// Every route or outing that has a location, from the list pages (no lines).
pub async fn sync_list(pool: &PgPool, c: &Client, kind: Kind) -> Result<usize> {
    walk(c, endpoint(kind), "&pl=fr", async |v| {
        let Some(doc) = parse(kind, v, false) else {
            return Ok(false);
        };
        store::upsert(pool, &doc).await?;
        Ok(true)
    })
    .await
}

const WAYPOINTS_DONE: &str = "c2c.waypoint.list_done";

/// The mountain index: every waypoint, with its name in every language (Cervin, Matterhorn, Cervino):
/// people search in their own.
pub async fn sync_waypoints(pool: &PgPool, c: &Client) -> Result<usize> {
    let saved = walk(c, "waypoints", "", async |v| {
        let Some(place) = parse_place(v) else {
            return Ok(false);
        };
        store::upsert_place(pool, &place).await?;
        Ok(true)
    })
    .await?;
    store::count_place_routes(pool).await?;
    store::set_state(pool, WAYPOINTS_DONE, &chrono::Utc::now().to_rfc3339()).await?;
    Ok(saved)
}

/// The count and grades of each crag's routes, read from its own page, for at most `budget`.
pub async fn sync_crags(pool: &PgPool, c: &Client, budget: Duration) -> Result<usize> {
    let started = Instant::now();
    let mut read = 0usize;
    while started.elapsed() < budget {
        let batch = store::crags_to_read(pool, "c2c").await?;
        if batch.is_empty() {
            break;
        }
        for (id, _) in batch {
            if started.elapsed() >= budget {
                break;
            }
            // A page gone is stored empty: it is asked again in a month. Camptocamp down stops the run.
            let crag = match c.get(&format!("/waypoints/{id}")).await? {
                Fetched::Ok(v) => parse_crag(&v),
                Fetched::Deleted | Fetched::Refused => Crag::default(),
            };
            store::set_crag(pool, "c2c", id, &crag).await?;
            read += 1;
        }
    }
    Ok(read)
}

/// When each hut and gîte is kept, read from its own page for at most `budget`: those never read first, then
/// each once a month, as wardens change their dates.
pub async fn sync_seasons(pool: &PgPool, c: &Client, budget: Duration) -> Result<usize> {
    let started = Instant::now();
    let mut read = 0usize;
    while started.elapsed() < budget {
        let batch = store::seasons_to_read(pool, "c2c").await?;
        if batch.is_empty() {
            break;
        }
        for (id, _) in batch {
            if started.elapsed() >= budget {
                break;
            }
            // A page gone is stored without a season: it is asked again in a month.
            let (periods, room) = match c.get(&format!("/waypoints/{id}")).await? {
                Fetched::Ok(v) => parse_season(&v),
                Fetched::Deleted | Fetched::Refused => (Vec::new(), None),
            };
            store::set_season(pool, "c2c", id, &periods, room).await?;
            read += 1;
        }
    }
    Ok(read)
}

/// The pages of outings that say paragliding, never read yet, for at most `budget`: their routes are walks up
/// to a take-off (`hikefly::sync`).
pub async fn read_flights(pool: &PgPool, c: &Client, budget: Duration) -> Result<usize> {
    let started = Instant::now();
    let mut read = 0usize;
    while started.elapsed() < budget {
        let batch = store::flights_to_read(pool).await?;
        if batch.is_empty() {
            break;
        }
        for id in batch {
            if started.elapsed() >= budget {
                break;
            }
            refresh(pool, c, Kind::Outing, id).await?;
            read += 1;
        }
    }
    Ok(read)
}

/// When a hut's page says it is kept, read from its French text first, then from its other languages; and
/// whether a room stays open while the warden is away.
pub fn parse_season(v: &Value) -> (Vec<season::Period>, Option<bool>) {
    let mut locales: Vec<&Value> = v.get("locales").and_then(Value::as_array).into_iter().flatten().collect();
    locales.sort_by_key(|l| l.get("lang").and_then(Value::as_str) != Some("fr"));
    let periods = locales
        .iter()
        .filter_map(|l| l.get("access_period")?.as_str())
        .map(season::periods)
        .find(|p| !p.is_empty())
        .unwrap_or_default();
    let room = match v.get("custodianship").and_then(Value::as_str) {
        Some("always_accessible") => Some(true),
        Some("accessible_when_wardened") => Some(false),
        _ => None,
    };
    (periods, room)
}

/// A paragliding take-off's page, with the routes Camptocamp links to it. None when the page is gone.
pub async fn takeoff(c: &Client, id: i64) -> Result<Option<(FlyingSite, Vec<i64>)>> {
    Ok(match c.get(&format!("/waypoints/{id}")).await? {
        Fetched::Ok(v) => parse_takeoff(&v),
        Fetched::Deleted | Fetched::Refused => None,
    })
}

/// A take-off waypoint as a flying site: the way its slope faces is the wind it takes.
pub fn parse_takeoff(v: &Value) -> Option<(FlyingSite, Vec<i64>)> {
    let p = parse_place(v)?;
    let site = FlyingSite {
        source: "c2c",
        id: p.id,
        usage: SiteUse::Takeoff,
        // Its title says what it is first ("Décollage : Fracette"); the page says it already.
        name: p.name.strip_prefix("Décollage : ").map_or_else(|| p.name.clone(), str::to_string),
        lon: p.lon,
        lat: p.lat,
        elevation: p.elevation,
        wind_ok: strings(v, "orientations"),
        wind_bad: vec![],
        walk: None,
        minutes: None,
        group: None,
        status: None,
        url: p.url,
    };
    Some((site, linked_routes(v)))
}

/// Summits rarely move: the index is walked again once a week (and on the first run).
pub async fn waypoints_are_stale(pool: &PgPool) -> Result<bool> {
    let done = store::get_state(pool, WAYPOINTS_DONE).await?;
    let fresh = done
        .and_then(|d| chrono::DateTime::parse_from_rfc3339(&d).ok())
        .is_some_and(|d| chrono::Utc::now().signed_duration_since(d) < chrono::Duration::days(7));
    Ok(!fresh)
}

/// One document, fully (with its line), into the store. Returns false when it no longer exists or is refused.
/// Err: Camptocamp or the database could not be reached, and the stored row is left as it was.
async fn refresh(pool: &PgPool, c: &Client, kind: Kind, id: i64) -> Result<bool> {
    let v = match c.get(&format!("/{}/{id}", endpoint(kind))).await? {
        Fetched::Ok(v) => v,
        // Deleted by its author or the moderators: it goes from here too.
        Fetched::Deleted => {
            store::delete(pool, "c2c", kind, id).await?;
            return Ok(false);
        }
        Fetched::Refused => {
            store::mark_line_gone(pool, "c2c", kind, id).await?;
            return Ok(false);
        }
    };
    // No location any more: it cannot be shown on a map.
    let Some(doc) = parse(kind, &v, true) else {
        store::delete(pool, "c2c", kind, id).await?;
        return Ok(false);
    };
    // A document the table refuses (a NUL byte in its text) is not asked again, or it would stop every run.
    if let Err(e) = store::upsert(pool, &doc).await {
        warn!(kind = kind.as_str(), id, error = %e, "document refused by the store");
        store::mark_line_gone(pool, "c2c", kind, id).await?;
    }
    Ok(true)
}

/// Fetch lines (drawn routes, GPS tracks) still missing, best documents first, for at most `budget`.
pub async fn sync_lines(pool: &PgPool, c: &Client, budget: Duration) -> Result<usize> {
    let started = Instant::now();
    let mut done = 0usize;
    while started.elapsed() < budget {
        let batch = store::c2c_lines_to_fetch(pool, PRIORITY_ACTIVITIES).await?;
        if batch.is_empty() {
            break;
        }
        for (kind, id) in batch {
            if started.elapsed() >= budget {
                break;
            }
            // shortcut: a document Camptocamp fails on every time stops each run there; skip it for the run
            // if that is ever seen.
            refresh(pool, c, kind, id).await?;
            done += 1;
            if done.is_multiple_of(500) {
                info!(done, elapsed_min = started.elapsed().as_secs() / 60, "lines");
            }
        }
    }
    Ok(done)
}

/// Asks Camptocamp again for the documents heard of longest ago, for at most `budget`, and takes off those it no
/// longer has: an outing its author deletes there goes from here too, and an edit the feeds missed comes in.
/// Five minutes an hour asks every document again within about a month. Returns (asked, gone).
pub async fn recheck(pool: &PgPool, c: &Client, budget: Duration) -> Result<(usize, usize)> {
    let started = Instant::now();
    let (mut asked, mut gone) = (0, 0);
    while started.elapsed() < budget {
        let batch = store::c2c_heard_of_longest_ago(pool).await?;
        if batch.is_empty() {
            break;
        }
        for (kind, id) in batch {
            if started.elapsed() >= budget {
                break;
            }
            asked += 1;
            gone += usize::from(!refresh(pool, c, kind, id).await?);
            if too_many_gone(asked, gone) {
                bail!("{gone} of the {asked} documents asked were gone: stopped, Camptocamp may be failing");
            }
        }
    }
    Ok((asked, gone))
}

/// Camptocamp saying "gone" to most of what it is asked is a fault on its side, not a wave of deletions.
fn too_many_gone(asked: usize, gone: usize) -> bool {
    asked >= 50 && gone * 2 > asked
}

/// New and edited documents since the last run. Routes come from the change feed; outings only from the
/// activity feed, which the change feed leaves out.
pub async fn sync_changes(pool: &PgPool, c: &Client) -> Result<usize> {
    const CHANGES: &str = "c2c.changes.since";
    const FEED: &str = "c2c.feed.since";
    let changes_since = store::get_state(pool, CHANGES).await?;
    // First read of the activity feed: a week back, past the end of the outing list import.
    let feed_since = match store::get_state(pool, FEED).await? {
        Some(s) => s,
        None => (chrono::Utc::now() - chrono::Duration::days(7)).to_rfc3339(),
    };
    let (mut todo, changes_newest) =
        read_feed(c, "/documents/changes", "written_at", changes_since.as_deref()).await?;
    let (outings, feed_newest) = read_feed(c, "/feed", "time", Some(&feed_since)).await?;
    for d in outings {
        if !todo.contains(&d) {
            todo.push(d);
        }
    }
    // A refresh that fails leaves both marks where they were: the next run reads these changes again.
    for &(kind, id) in &todo {
        refresh(pool, c, kind, id).await?;
    }
    if let Some(n) = changes_newest {
        store::set_state(pool, CHANGES, &n).await?;
    }
    if let Some(n) = feed_newest {
        store::set_state(pool, FEED, &n).await?;
    }
    Ok(todo.len())
}

/// The routes and outings a feed holds back to `since`, newest first, and the time of its newest item.
/// Without `since` only that time is read: the list sync already has everything older.
async fn read_feed(
    c: &Client,
    path: &str,
    at: &str,
    since: Option<&str>,
) -> Result<(Vec<(Kind, i64)>, Option<String>)> {
    let mut newest = None;
    let mut todo: Vec<(Kind, i64)> = Vec::new();
    let mut token: Option<String> = None;
    for _ in 0..200 {
        let url = match &token {
            Some(t) => format!("{path}?limit=50&token={t}"),
            None => format!("{path}?limit=50"),
        };
        let page = c.json(&url).await?;
        let (docs, first, reached) = feed_page(&page, at, since);
        newest = newest.or(first);
        for d in docs {
            if !todo.contains(&d) {
                todo.push(d);
            }
        }
        let next = page.get("pagination_token").and_then(|t| match t {
            Value::String(t) => Some(t.clone()),
            Value::Number(n) => Some(n.to_string()),
            _ => None,
        });
        match next {
            Some(t) if !reached => token = Some(t),
            _ => break,
        }
    }
    Ok((todo, newest))
}

/// One page of a Camptocamp feed: its routes and outings written after `since`, the time of its first item,
/// and whether it reached back to `since` (or ran out). `at` is the field saying when: `written_at` in
/// `/documents/changes`, `time` in `/feed`.
fn feed_page(page: &Value, at: &str, since: Option<&str>) -> (Vec<(Kind, i64)>, Option<String>, bool) {
    let feed = page.get("feed").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
    let first = feed.first().and_then(|item| text(item, at));
    let Some(since) = since else {
        return (Vec::new(), first, true);
    };
    let mut docs = Vec::new();
    for item in feed {
        if text(item, at).is_none_or(|t| t.as_str() <= since) {
            return (docs, first, true);
        }
        let doc = item.get("document");
        let kind = match doc.and_then(|d| text(d, "type")).as_deref() {
            Some("r") => Kind::Route,
            Some("o") => Kind::Outing,
            _ => continue,
        };
        if let Some(id) = doc.and_then(|d| d.get("document_id")).and_then(Value::as_i64) {
            docs.push((kind, id));
        }
    }
    (docs, first, feed.is_empty())
}

// ---------- Asked live, while somebody waits for the page ----------

impl Client {
    /// A route or outing as it is now, its texts rendered in French.
    pub async fn page(&self, kind: Kind, id: i64) -> Option<Value> {
        self.get_now(&format!("/{}/{id}?cook=fr", endpoint(kind))).await
    }

    /// The same document for the store, with its line.
    pub async fn doc(&self, kind: Kind, id: i64) -> Option<Doc> {
        parse(kind, &self.get_now(&format!("/{}/{id}", endpoint(kind))).await?, true)
    }

    pub async fn waypoint(&self, id: i64) -> Option<Value> {
        self.get_now(&format!("/waypoints/{id}?cook=fr")).await
    }

    /// The outings reported on a route, latest first, 100 a page.
    pub async fn outings_on(&self, route: i64, offset: usize) -> Option<Value> {
        self.get_now(&format!("/outings?r={route}&limit=100&offset={offset}&pl=fr")).await
    }

    /// The outings on a route that carry a GPS track, the best stand-in for its line first
    /// (`tracked_outings`), from the first page of its latest outings that has one (`page`: the first page,
    /// as asked by the caller). Gives them with how many outings were looked at, `TRACKS_LOOKED_AT` at most.
    pub async fn tracks_on(&self, route: i64, up: Option<i64>, mut page: Option<Value>) -> (Vec<i64>, usize) {
        let mut checked = 0;
        while let Some(p) = page.take() {
            let list = listed(&p);
            checked += list.len();
            let tracked = tracked_outings(list, up);
            if !tracked.is_empty()
                || list.is_empty()
                || checked >= TRACKS_LOOKED_AT
                || checked as u64 >= total(&p)
            {
                return (tracked, checked);
            }
            page = self.outings_on(route, checked).await;
        }
        (vec![], checked)
    }

    /// Photos taken inside `b`, as GeoJSON points; `topos` keeps those filed as topos (a face with its lines
    /// drawn). Photos are not synced. Their licence is per photo (CC BY-SA for collaborative ones, CC BY-NC-ND
    /// for personal ones): the app links each one to its Camptocamp page, which names the author.
    pub async fn photos(&self, b: Bbox, topos: bool) -> Vec<Value> {
        let (w, s) = geo::from_lonlat(b[0], b[1]);
        let (e, n) = geo::from_lonlat(b[2], b[3]);
        let cat = if topos { "&cat=topo" } else { "" };
        let list =
            self.get_now(&format!("/images?bbox={w:.0},{s:.0},{e:.0},{n:.0}&limit=100&pl=fr{cat}")).await;
        list.as_ref().map(photo_features).unwrap_or_default()
    }
}

/// The two sizes of an image the app shows, as (thumbnail, large).
fn image_sizes(filename: &str) -> Option<(String, String)> {
    let (base, ext) = filename.rsplit_once('.')?;
    // Camptocamp serves the sizes of an SVG (many topos) as JPEG.
    let ext = if ext == "svg" { "jpg" } else { ext };
    Some((format!("{MEDIA}/{base}MI.{ext}"), format!("{MEDIA}/{base}BI.{ext}")))
}

/// An image as the app shows it (`Photo` in photos.ts), with its page, which names the author and the licence.
fn photo(d: &Value) -> Option<Value> {
    let id = d.get("document_id")?.as_i64()?;
    let (thumb, large) = image_sizes(d.get("filename")?.as_str()?)?;
    Some(json!({
        "id": id,
        "title": d.pointer("/locales/0/title"),
        "thumb": thumb,
        "large": large,
        "date": d.get("date_time"),
        "url": format!("https://www.camptocamp.org/images/{id}"),
    }))
}

fn photo_features(list: &Value) -> Vec<Value> {
    let feature = |d: &Value| {
        let properties = photo(d)?;
        let (lon, lat) = geo::first_lonlat(d.pointer("/geometry/geom")?.as_str()?)?;
        Some(json!({
            "type": "Feature", "id": properties["id"],
            "geometry": { "type": "Point", "coordinates": [lon, lat] },
            "properties": properties,
        }))
    };
    listed(list).iter().filter_map(feature).collect()
}

/// Text (Camptocamp markdown) and conditions worth showing, from a cooked document.
pub fn live_fields(v: &Value) -> Value {
    let cooked = v.get("cooked");
    let text = |k: &str| cooked?.get(k)?.as_str().filter(|s| !s.trim().is_empty());
    let images: Vec<Value> = v
        .pointer("/associations/images")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .take(8)
        .filter_map(photo)
        .collect();
    json!({
        "lang": text("lang"),
        "summary": text("summary"),
        "description": text("description"),
        "route_description": text("route_description"),
        "conditions": text("conditions"),
        "weather": text("weather"),
        "avalanches": text("avalanches"),
        "timing": text("timing"),
        "access": text("access_comment"),
        "remarks": text("remarks"),
        "gear": text("gear"),
        "images": images,
        "snow_quality": v.get("snow_quality"),
        "snow_quantity": v.get("snow_quantity"),
        "elevation_up_snow": v.get("elevation_up_snow"),
        "elevation_down_snow": v.get("elevation_down_snow"),
        "avalanche_signs": v.get("avalanche_signs"),
        "durations": v.get("durations"),
        "height_diff_down": v.get("height_diff_down"),
        "route_length": v.get("route_length"),
        "glacier_gear": v.get("glacier_gear"),
    })
}

/// The same for a waypoint, with what a hut or a trailhead adds: beds, phone, how to get there.
pub fn place_live(v: &Value) -> Value {
    const OWN: [&str; 22] = [
        "prominence",
        "capacity",
        "capacity_staffed",
        "phone",
        "phone_custodian",
        "url",
        "custodianship",
        "lift_access",
        "parking_fee",
        "snow_clearance_rating",
        "public_transportation_rating",
        "routes_quantity",
        "climbing_rating_min",
        "climbing_rating_max",
        "climbing_rating_median",
        "height_min",
        "height_max",
        "orientations",
        // What the room open without a warden has.
        "matress_unstaffed",
        "blanket_unstaffed",
        "gas_unstaffed",
        "heating_unstaffed",
    ];
    let mut live = live_fields(v);
    for k in OWN {
        live[k] = v.get(k).cloned().unwrap_or(Value::Null);
    }
    for k in ["access", "access_period"] {
        if live[k].is_null() {
            let cooked = v.pointer(&format!("/cooked/{k}"));
            live[k] = cooked
                .filter(|t| t.as_str().is_some_and(|t| !t.trim().is_empty()))
                .cloned()
                .unwrap_or(Value::Null);
        }
    }
    // Read again here: the stored season is up to a month old, or not read yet.
    let (periods, _) = parse_season(v);
    live["season"] = json!(periods);
    live
}

/// The routes Camptocamp links to a waypoint.
pub fn linked_routes(waypoint: &Value) -> Vec<i64> {
    let docs = waypoint.pointer("/associations/all_routes/documents").and_then(Value::as_array);
    docs.into_iter().flatten().filter_map(|d| d.get("document_id")?.as_i64()).collect()
}

/// The trailheads ("access" waypoints) Camptocamp links to a route, or to the routes of an outing.
pub fn linked_trailheads(live: &Value) -> Vec<i64> {
    let linked = ["waypoints", "route_waypoints"]
        .into_iter()
        .filter_map(|k| live["associations"][k].as_array())
        .flatten();
    linked.filter(|w| w["waypoint_type"] == "access").filter_map(|w| w["document_id"].as_i64()).collect()
}

/// The one route an outing was on, with that route's ascent. None for a link-up of several routes: no
/// single route stands for it.
pub fn only_route(outing: &Value) -> Option<(i64, Option<i64>)> {
    let [route] = outing.pointer("/associations/routes")?.as_array()?.as_slice() else {
        return None;
    };
    Some((route.get("document_id")?.as_i64()?, route.get("height_diff_up").and_then(Value::as_i64)))
}

/// The latest outings of a route's list, as the cards its page shows.
pub fn recent_outings(page: &Value) -> Value {
    let Some(list) = page.get("documents").and_then(Value::as_array) else {
        return Value::Null;
    };
    let card = |o: &Value| {
        let id = o.get("document_id")?;
        Some(json!({
            "id": id,
            "title": o.get("locales")?.get(0)?.get("title"),
            "date": o.get("date_start"),
            "condition": o.get("condition_rating"),
            "author": o.get("author").and_then(|a| a.get("name")),
            "has_line": o.pointer("/geometry/has_geom_detail"),
            "photos": o.get("img_count"),
            "quality": o.get("quality"),
            "url": format!("https://www.camptocamp.org/outings/{id}"),
        }))
    };
    list.iter().take(8).filter_map(card).collect()
}

/// How many outings of a route's list were done in each month, January first: when the route is in condition.
pub fn outing_months(page: &Value) -> [u32; 12] {
    let mut months = [0; 12];
    for o in listed(page) {
        let month =
            o.get("date_start").and_then(Value::as_str).and_then(|d| d.get(5..7)?.parse::<usize>().ok());
        if let Some(n) = month.and_then(|m| months.get_mut(m.checked_sub(1)?)) {
            *n += 1;
        }
    }
    months
}

#[cfg(test)]
mod tests {
    use super::*;
    use rstest::{fixture, rstest};

    #[tokio::test(start_paused = true)]
    async fn a_visitors_call_gives_up_when_the_queue_is_full() {
        let c = Client::new("http://127.0.0.1:9").unwrap();
        let _held = c.live.acquire_many(4).await.unwrap();
        assert!(c.get_now("/routes/1").await.is_none());
    }

    /// A page of `/feed`: an outing, a waypoint's photos, a route, then an outing of the day before.
    #[fixture]
    fn feed() -> Value {
        json!({ "feed": [
            { "time": "2026-11-30T14:10:57+00:00", "document": { "type": "o", "document_id": 3 } },
            { "time": "2026-11-30T13:37:07+00:00", "document": { "type": "w", "document_id": 9 } },
            { "time": "2026-11-30T13:35:52+00:00", "document": { "type": "r", "document_id": 2 } },
            { "time": "2026-11-29T08:00:00+00:00", "document": { "type": "o", "document_id": 1 } },
        ]})
    }

    #[rstest]
    #[case::since_this_morning_it_stops_at_yesterday(
        Some("2026-11-30T00:00:00+00:00"),
        &[(Kind::Outing, 3), (Kind::Route, 2)],
        true
    )]
    #[case::since_the_first_of_the_month_the_next_page_is_wanted(
        Some("2026-11-01T00:00:00+00:00"),
        &[(Kind::Outing, 3), (Kind::Route, 2), (Kind::Outing, 1)],
        false
    )]
    #[case::a_first_run_only_notes_where_the_feed_is(None, &[], true)]
    fn a_feed_page_gives_the_routes_and_outings_written_since_the_mark(
        feed: Value,
        #[case] since: Option<&str>,
        #[case] docs: &[(Kind, i64)],
        #[case] reached: bool,
    ) {
        let (read, first, done) = feed_page(&feed, "time", since);
        assert_eq!((read.as_slice(), done), (docs, reached));
        assert_eq!(first.as_deref(), Some("2026-11-30T14:10:57+00:00"));
    }

    #[test]
    fn an_empty_feed_page_ends_the_walk() {
        assert!(feed_page(&json!({ "feed": [] }), "time", Some("x")).2);
    }

    #[test]
    fn only_access_waypoints_are_trailheads() {
        let route = json!({ "associations": { "waypoints": [
            { "document_id": 42099, "waypoint_type": "summit" },
            { "document_id": 113_000, "waypoint_type": "access" },
        ] } });
        assert_eq!(linked_trailheads(&route), [113_000]);
        let outing = json!({ "associations": { "route_waypoints": [{ "document_id": 113_000, "waypoint_type": "access" }] } });
        assert_eq!(linked_trailheads(&outing), [113_000]);
        assert_eq!(linked_trailheads(&json!({ "associations": {} })), Vec::<i64>::new());
    }

    #[test]
    fn a_routes_outings_are_counted_by_the_month_they_were_done() {
        let page = json!({ "total": 140, "documents": [
            { "date_start": "2019-06-24" }, { "date_start": "2021-06-02" }, { "date_start": "2024-02-11" },
            { "date_start": "2024-13-01" }, { "date_start": null }, {},
        ] });
        let months = outing_months(&page);
        assert_eq!((months[1], months[5]), (1, 2));
        assert_eq!(months.iter().sum::<u32>(), 3);
        assert_eq!(total(&page), 140);
    }

    #[test]
    fn a_link_up_has_no_route_of_its_own() {
        let on = |routes: Value| json!({ "associations": { "routes": routes } });
        let one = on(json!([{ "document_id": 7, "height_diff_up": 1200 }]));
        assert_eq!(only_route(&one), Some((7, Some(1200))));
        assert_eq!(only_route(&on(json!([{ "document_id": 7 }, { "document_id": 8 }]))), None);
        assert_eq!(only_route(&on(json!([]))), None);
    }

    #[test]
    fn a_photo_is_placed_and_an_svg_topo_is_shown_as_jpeg() {
        let list = json!({ "documents": [
            { "document_id": 5, "filename": "face.svg", "locales": [{ "title": "Face N" }],
              "geometry": { "geom": "{\"type\": \"Point\", \"coordinates\": [764231.0, 5753564.0]}" } },
            { "document_id": 6, "filename": "no-place.jpg" },
        ] });
        let photos = photo_features(&list);
        assert_eq!(photos.len(), 1);
        assert_eq!(photos[0]["properties"]["thumb"], format!("{MEDIA}/faceMI.jpg"));
        assert!((photos[0]["geometry"]["coordinates"][1].as_f64().unwrap() - 45.8326).abs() < 1e-3);
    }

    #[test]
    fn a_page_photo_links_to_its_own_camptocamp_page() {
        let doc = json!({ "associations": { "images": [
            { "document_id": 9, "filename": "ridge.jpg", "date_time": "2019-08-17T15:53:00+00:00" },
        ] } });
        let images = &live_fields(&doc)["images"];
        assert_eq!(images[0]["large"], format!("{MEDIA}/ridgeBI.jpg"));
        assert_eq!(images[0]["url"], "https://www.camptocamp.org/images/9");
        assert_eq!(images[0]["date"], "2019-08-17T15:53:00+00:00");
    }

    #[test]
    fn a_card_shows_a_photo_before_a_drawn_topo() {
        let doc = |files: Value| json!({ "associations": { "images": files } });
        let topo_first = doc(json!([{ "filename": "face.svg" }, { "filename": "summit.jpg" }]));
        assert_eq!(cover(&topo_first), Some(format!("{MEDIA}/summitMI.jpg")));
        assert_eq!(cover(&doc(json!([{ "filename": "face.svg" }]))), Some(format!("{MEDIA}/faceMI.jpg")));
        assert_eq!(cover(&doc(json!([]))), None);
        assert_eq!(cover(&json!({})), None);
    }

    #[test]
    fn strips_markup_from_titles() {
        assert_eq!(plain(Some("<p>Bel Oiseau</p>".into())).as_deref(), Some("Bel Oiseau"));
        assert_eq!(plain(Some("Col <3".into())).as_deref(), Some("Col"));
    }

    #[test]
    fn ranks_the_outings_that_have_a_track() {
        let o = |id: i64, track: bool, up: i64, quality: &str, start: &str, end: &str| {
            json!({ "document_id": id, "geometry": { "has_geom_detail": track }, "height_diff_up": up,
                    "quality": quality, "date_start": start, "date_end": end })
        };
        let list = [
            o(1, false, 1100, "great", "2026-03-01", "2026-03-01"), // no track: never offered
            o(2, true, 2900, "great", "2026-02-01", "2026-02-01"), // a link-up: far more ascent than the route
            o(3, true, 1150, "medium", "2025-01-10", "2025-01-10"),
            o(4, true, 1080, "fine", "2024-01-10", "2024-01-10"),
            o(5, true, 1100, "great", "2026-01-05", "2026-01-07"), // three days out
        ];
        assert_eq!(tracked_outings(&list, Some(1120)), [4, 3, 2, 5]);
        // Route ascent unknown: quality, then date.
        assert_eq!(tracked_outings(&list, None), [2, 4, 3, 5]);
    }

    #[test]
    fn a_latest_outing_says_how_many_photos_it_has_and_how_complete_it_is() {
        let page = json!({ "documents": [{
            "document_id": 7, "locales": [{ "title": "Belle neige" }], "date_start": "2026-11-30",
            "condition_rating": "good", "author": { "name": "Léa" }, "geometry": { "has_geom_detail": false },
            "img_count": 6, "quality": "fine" }] });
        let card = &recent_outings(&page)[0];
        assert_eq!(
            (&card["photos"], &card["quality"], &card["has_line"]),
            (&json!(6), &json!("fine"), &json!(false))
        );
    }

    #[test]
    fn parses_a_list_route() {
        let v = json!({
            "document_id": 42, "version": 3, "activities": ["skitouring"], "quality": "fine",
            "ski_rating": "3.2", "labande_global_rating": "AD", "elevation_max": 3200, "height_diff_up": 1400,
            "orientations": ["N"], "license": {"id": "CC-BY-SA-3.0"},
            "areas": [{"area_type": "country", "locales": [{"title": "France"}]},
                      {"area_type": "range", "locales": [{"title": "Mont Blanc"}]}],
            "geometry": {"geom": "{\"type\": \"Point\", \"coordinates\": [764231.0, 5753564.0]}", "has_geom_detail": true},
            "locales": [{"lang": "fr", "title": "Face N", "title_prefix": "Aiguille du Tour", "summary": "Belle pente"}]
        });
        let d = parse(Kind::Route, &v, false).unwrap();
        assert_eq!(d.title, "Aiguille du Tour : Face N");
        assert_eq!(d.grade.as_deref(), Some("3.2 · AD"));
        assert_eq!(d.areas, vec!["Mont Blanc", "France"]);
        assert!(d.line_available && matches!(d.line, Line::NotFetched));
        assert!((d.lat - 45.8326).abs() < 1e-3);
        assert_eq!(d.url, "https://www.camptocamp.org/routes/42");
    }

    #[test]
    fn parses_a_waypoint_with_every_language() {
        let v = json!({
            "document_id": 37558, "waypoint_type": "summit", "elevation": 4478, "quality": "fine",
            "geometry": {"geom": "{\"type\": \"Point\", \"coordinates\": [852547.4, 5776576.9]}"},
            "areas": [{"area_type": "country", "locales": [{"lang": "zh", "title": "瑞士"}, {"lang": "fr", "title": "Suisse"}]},
                      {"area_type": "range", "locales": [{"lang": "fr", "title": "Valais W"}]}],
            "locales": [{"lang": "it", "title": "Cervino"}, {"lang": "fr", "title": "Cervin"},
                        {"lang": "de", "title": "Matterhorn"}, {"lang": "en", "title": "Matterhorn"}]
        });
        let p = parse_place(&v).unwrap();
        assert_eq!((p.name.as_str(), p.kind.as_str(), p.elevation), ("Cervin", "summit", Some(4478)));
        assert_eq!(p.names, vec!["Cervin", "Cervino", "Matterhorn"]);
        assert_eq!(p.areas, vec!["Valais W", "Suisse"]);
        assert!((p.lat - 45.976).abs() < 1e-2 && (p.lon - 7.658).abs() < 1e-2, "{} {}", p.lon, p.lat);
        assert_eq!(p.warden, None);
    }

    #[test]
    fn a_take_off_takes_the_wind_its_slope_faces_and_names_the_routes_up_to_it() {
        let v = json!({
            "document_id": 528_941, "waypoint_type": "paragliding_takeoff", "elevation": 1440, "orientations": ["SE"],
            "geometry": {"geom": "{\"type\": \"Point\", \"coordinates\": [764000.0, 5841000.0]}"},
            "locales": [{"lang": "fr", "title": "Décollage : Fracette"}],
            "associations": {"all_routes": {"total": 2, "documents": [{"document_id": 535_786}, {"document_id": 528_945}]}}
        });
        let (site, routes) = parse_takeoff(&v).unwrap();
        assert_eq!((site.id, site.usage, site.name.as_str()), (528_941, SiteUse::Takeoff, "Fracette"));
        assert_eq!((site.elevation, site.wind_ok.as_slice()), (Some(1440), ["SE".to_string()].as_slice()));
        assert_eq!(site.url, "https://www.camptocamp.org/waypoints/528941");
        assert_eq!(routes, [535_786, 528_945]);
    }

    #[test]
    fn a_hut_says_who_keeps_it() {
        let hut = |category: &str| {
            parse_place(&json!({
                "document_id": 1_962_993, "waypoint_type": "hut", "hut_category": category,
                "geometry": {"geom": "{\"type\": \"Point\", \"coordinates\": [366336.5, 5624668.9]}"},
                "locales": [{"lang": "fr", "title": "Abri de berger de Masset"}]
            }))
            .unwrap()
            .warden
        };
        assert_eq!(hut("no_warden"), Some(store::Warden::Unwardened));
        assert_eq!(hut("always_accessible"), Some(store::Warden::AlwaysOpen));
        assert_eq!(hut("something_new"), None);
    }

    #[test]
    fn a_hut_season_is_read_in_french_first_then_in_its_other_languages() {
        let hut = |locales: Value, custodianship: &str| {
            parse_season(&json!({ "locales": locales, "custodianship": custodianship }))
        };
        let both = json!([
            { "lang": "de", "access_period": "Mitte Juli bis Mitte September" },
            { "lang": "fr", "access_period": "Fin juin à mi-septembre" },
        ]);
        assert_eq!(hut(both, "always_accessible"), (vec![[621, 915]], Some(true)));
        let vague = json!([
            { "lang": "fr", "access_period": "Gardienné en été." },
            { "lang": "it", "access_period": "Dal 25 Giugno al 23 Settembre" },
        ]);
        assert_eq!(hut(vague, "accessible_when_wardened"), (vec![[625, 923]], Some(false)));
        assert_eq!(hut(json!([]), "no_warden"), (vec![], None));
    }

    #[test]
    fn a_crag_keeps_its_route_count_and_only_grades_on_the_scale() {
        let v = json!({ "routes_quantity": 39, "climbing_rating_min": "4c", "climbing_rating_max": "8a",
                        "climbing_rating_median": "6b++" });
        let c = parse_crag(&v);
        assert_eq!(c.routes, Some(39));
        assert_eq!(
            (c.grade_min.as_deref(), c.grade_max.as_deref(), c.grade_median),
            (Some("4c"), Some("8a"), None)
        );
        assert_eq!(parse_crag(&json!({})), Crag::default());
    }

    #[test]
    fn a_crag_says_its_faces_rock_style_walk_and_whether_it_suits_children_and_rain() {
        let v = json!({ "orientations": ["S", "SW"], "rock_types": ["calcaire"], "climbing_outdoor_types": ["single"],
                        "access_time": "10_30min", "children_proof": "safe", "rain_proof": "exposed",
                        "best_periods": ["apr", "may"] });
        let f = parse_crag(&v).facts;
        assert_eq!(
            (f.faces, f.rock, f.styles),
            (vec!["S".into(), "SW".into()], vec!["calcaire".into()], vec!["single".into()])
        );
        assert_eq!(f.approach, Some([10, 30]));
        assert_eq!((f.kids.as_deref(), f.rain.as_deref()), (Some("safe"), Some("exposed")));
        assert_eq!(f.months, ["apr", "may"]);
    }

    #[rstest]
    #[case::a_few_deletions_are_normal(100, 3, false)]
    #[case::most_gone_is_a_fault(100, 51, true)]
    #[case::too_few_answers_to_tell(10, 10, false)]
    fn the_recheck_stops_when_most_documents_seem_gone(
        #[case] asked: usize,
        #[case] gone: usize,
        #[case] stop: bool,
    ) {
        assert_eq!(too_many_gone(asked, gone), stop);
    }

    /// Two outings with ids Camptocamp never gives, removed at the end.
    #[tokio::test]
    #[ignore = "needs the local database"]
    async fn a_deleted_outing_goes_and_a_refused_one_stays() {
        let url = std::env::var("DATABASE_URL").unwrap_or_else(|_| "postgres://localhost/versant".into());
        let pool = PgPool::connect(&url).await.unwrap();
        for id in [-1_i64, -2] {
            sqlx::query(
                "INSERT INTO docs (source, kind, id, title, lon, lat, bbox, license, url, search)
                 VALUES ('c2c', 'outing', $1, 'x', 0, 0, box(point(0, 0), point(0, 0)), 'x', 'x', 'x')
                 ON CONFLICT DO NOTHING",
            )
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        }
        let fake = axum::Router::new()
            .route("/outings/-1", axum::routing::get(|| async { axum::http::StatusCode::NOT_FOUND }))
            .route("/outings/-2", axum::routing::get(|| async { axum::http::StatusCode::FORBIDDEN }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let c = Client::new(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        tokio::spawn(async move { axum::serve(listener, fake).await });

        let answers =
            (refresh(&pool, &c, Kind::Outing, -1).await, refresh(&pool, &c, Kind::Outing, -2).await);
        let left: Vec<(i64, bool)> =
            sqlx::query_as("SELECT id, line_available FROM docs WHERE source = 'c2c' AND id IN (-1, -2)")
                .fetch_all(&pool)
                .await
                .unwrap();
        sqlx::query("DELETE FROM docs WHERE source = 'c2c' AND id IN (-1, -2)").execute(&pool).await.unwrap();
        assert_eq!((answers.0.unwrap(), answers.1.unwrap()), (false, false));
        assert_eq!(left, [(-2, false)]);
    }
}
