//! Skitour (skitour.fr/api): needs a personal API key (`SKITOUR_KEY`, from a skitour.fr profile page).
//! Limits: 60 requests a minute, 1000 a day. Topos are CC BY-SA 4.0, outings (sorties) CC BY-NC-ND 4.0;
//! every page that shows them must link back to skitour.fr and credit the author.
use crate::geo::{self, Point};
use crate::season;
use crate::store::{self, Doc, Kind, Line, Place, Warden};
use anyhow::{Result, bail};
use chrono::{DateTime, Datelike};
use chrono_tz::Europe::Paris;
use serde_json::{Value, json};
use sqlx::PgPool;
use std::time::Duration;
use tokio::time::Instant;
use tracing::info;

const API: &str = "https://skitour.fr/api";
const DAILY_QUOTA: u32 = 950; // stay under the 1000/day limit
const INTERVAL: Duration = Duration::from_millis(1100); // under 60 a minute
const PAGE: usize = 1000; // sorties a page

struct Client {
    http: reqwest::Client,
    key: String,
    /// When the next request may leave.
    next: Instant,
    used_today: u32,
}

/// A field as text, whether Skitour sends it as a string or a number. Empty and "0" mean it has none.
fn text(v: &Value, k: &str) -> Option<String> {
    let text = match v.get(k)? {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.as_i64()?.to_string(),
        _ => return None,
    };
    (!text.is_empty() && text != "0").then_some(text)
}

fn num<T: std::str::FromStr>(v: &Value, k: &str) -> Option<T> {
    text(v, k)?.parse().ok()
}

/// (lon, lat) of a summit or start: topos give `"latlon": ["45.3", "5.7"]`, outings `"lat"` and `"lng"`.
fn latlon(v: Option<&Value>) -> Option<Point> {
    let v = v?;
    let num = |x: &Value| x.as_str().and_then(|s| s.parse::<f64>().ok()).or_else(|| x.as_f64());
    if let Some(ll) = v.get("latlon").and_then(Value::as_array) {
        return Some((num(ll.get(1)?)?, num(ll.first()?)?));
    }
    Some((num(v.get("lng")?)?, num(v.get("lat")?)?))
}

/// Text with its HTML entities decoded: Skitour escapes its text fields ("Guillestre &gt; Pont du Roy"), and
/// ClimbingAway's pages theirs.
pub fn unescape(s: &str) -> String {
    s.replace("&gt;", ">")
        .replace("&lt;", "<")
        .replace("&quot;", "\"")
        .replace("&#039;", "'")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
}

fn orientations(o: Option<&str>) -> Vec<String> {
    match o {
        None | Some("T") => vec![], // "T": all aspects (tour)
        Some(x) => vec![x.to_string()],
    }
}

/// What topos and sorties say the same way: the id, where it is (the first summit, else the start), that
/// summit's altitude and the massif.
struct Common {
    id: i64,
    lon: f64,
    lat: f64,
    elevation_max: Option<i32>,
    areas: Vec<String>,
}

fn common(v: &Value) -> Option<Common> {
    let summit = v.pointer("/sommets/0");
    let (lon, lat) = latlon(summit).or_else(|| latlon(v.get("depart")))?;
    Some(Common {
        id: num(v, "id")?,
        lon,
        lat,
        elevation_max: summit.and_then(|s| num(s, "altitude")),
        areas: v.get("massif").and_then(|m| text(m, "nom")).map(|m| unescape(&m)).into_iter().collect(),
    })
}

pub fn parse_topo(v: &Value) -> Option<Doc> {
    let Common { id, lon, lat, elevation_max, areas } = common(v)?;
    let ski = text(v, "dif_ski");
    Some(Doc {
        source: "skitour",
        kind: Kind::Route,
        id,
        version: 0,
        title: unescape(&text(v, "nom")?),
        lang: Some("fr".into()),
        summary: None,
        activities: vec!["skitouring".into()],
        areas,
        lon,
        lat,
        bbox: [lon, lat, lon, lat],
        line_available: text(v, "gpx").is_some(),
        line: Line::NotFetched,
        line_lo: None,
        elevation_max,
        height_diff_up: num(v, "denivele"),
        grade: ski.clone(),
        ratings: json!({ "ski_rating": ski, "ski_exposition": text(v, "expo").map(|e| format!("E{e}")) }),
        orientations: orientations(text(v, "orientation").as_deref()),
        date_start: None,
        condition: None,
        quality: Some("fine".into()),
        author: None,
        license: "CC-BY-SA-4.0".into(),
        url: format!("https://skitour.fr/topos/{id}"),
        routes: None,
        photo: None,
    })
}

pub fn parse_sortie(v: &Value) -> Option<Doc> {
    let Common { id, lon, lat, elevation_max, areas } = common(v)?;
    // The day at midnight in Paris: in UTC, the evening before.
    let date = num(v, "date")
        .and_then(|t| DateTime::from_timestamp(t, 0))
        .map(|d| d.with_timezone(&Paris).date_naive());
    let ski = text(v, "dif_ski");
    // The conditions report, then the story: HTML as Skitour writes it, sanitized by the app when shown.
    // (The live API says "cond", its documentation "conditions".)
    let report: Vec<String> =
        [text(v, "cond").or_else(|| text(v, "conditions")), text(v, "recit")].into_iter().flatten().collect();
    // The list carries the track itself, simplified by Skitour to a few hundred points ("encoded").
    // shortcut: that copy is kept as the line (the full GPX is one request each against 1000 a day); fetch
    // the GPX files when finer tracks matter.
    let track = text(v, "encoded").map(|e| vec![decode_polyline(&e)]);
    let line = track.as_ref().and_then(|t| geo::lonlat_line_to_geojson(t, geo::DETAIL_M));
    let topos = v.get("topos").and_then(Value::as_array);
    Some(Doc {
        source: "skitour",
        kind: Kind::Outing,
        id,
        version: 0,
        title: unescape(&text(v, "titre")?),
        lang: Some("fr".into()),
        summary: (!report.is_empty()).then(|| report.join("<br><br>")),
        activities: vec!["skitouring".into()],
        areas,
        lon,
        lat,
        bbox: line.as_ref().map_or([lon, lat, lon, lat], |(_, ext)| *ext),
        line_available: text(v, "gpx").is_some(),
        line_lo: track.as_ref().and_then(|t| geo::lonlat_line_to_geojson(t, geo::OVERVIEW_M)).map(|(g, _)| g),
        line: line.map_or(Line::NotFetched, |(g, _)| Line::Fetched(Some(g))),
        elevation_max,
        height_diff_up: num(v, "denivele"),
        grade: ski.clone(),
        ratings: json!({ "ski_rating": ski, "skiability": text(v, "skiabilite") }),
        orientations: orientations(text(v, "orientation").as_deref()),
        date_start: date,
        condition: None,
        quality: Some("medium".into()),
        author: v.get("auteur").and_then(|a| text(a, "pseudo")),
        license: "CC-BY-NC-ND-4.0".into(),
        url: format!("https://skitour.fr/sorties/{id}"),
        routes: Some(topos.into_iter().flatten().filter_map(|t| num(t, "id")).collect()),
        photo: None,
    })
}

/// Contributors' text without its markup, written either way (`<div>` or `&lt;div&gt;`): HTML tags become line
/// breaks, an address in angle brackets stays, BBCode (`[url]…[/url]`, `[b]`, `[color=red]`) goes and leaves
/// what it wrapped.
fn plain(s: &str) -> String {
    const BBCODE: [&str; 8] = ["url", "b", "i", "s", "u", "color", "size", "img"];
    let s = unescape(s);
    let mut out = String::with_capacity(s.len());
    let mut rest = s.as_str();
    while let Some(at) = rest.find(['<', '[']) {
        out.push_str(&rest[..at]);
        let tail = &rest[at..];
        let html = tail.starts_with('<');
        let tag = tail.find(if html { '>' } else { ']' }).map(|end| (&tail[1..end], end));
        match tag {
            Some((t, end)) if html && (t.starts_with("http") || t.starts_with("www.")) => {
                if !out.is_empty() && !out.ends_with(char::is_whitespace) {
                    out.push(' ');
                }
                out.push_str(t);
                rest = &tail[end + 1..];
            }
            Some((t, end)) if html && t.starts_with(|c: char| c.is_ascii_alphabetic() || c == '/') => {
                out.push('\n');
                rest = &tail[end + 1..];
            }
            Some((t, end))
                if !html && BBCODE.contains(&t.trim_start_matches('/').split('=').next().unwrap_or("")) =>
            {
                rest = &tail[end + 1..];
            }
            _ => {
                out.push_str(&tail[..1]);
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    // One blank line between paragraphs, however many tags stood there.
    let mut lines: Vec<&str> = out.lines().map(str::trim_end).collect();
    lines.dedup_by(|a, b| a.is_empty() && b.is_empty());
    lines.join("\n").trim().to_string()
}

/// What a winter room holds, as Skitour's form asks it (run together: "Nombre de Places : 30Matelas : oui…"):
/// each item in our words with its answer, and the rest of the text as a note.
fn winter_room(text: &str) -> (Vec<(&'static str, String)>, String) {
    const KIT: [(&str, &str); 8] = [
        ("Nombre de Places", "Places"),
        ("Matelas", "Mattresses"),
        ("Couvertures", "Blankets"),
        ("Gaz/bois", "Gas or wood"),
        ("Poële/Gazinière", "Stove"),
        ("Poël/Gazinière", "Stove"),
        ("Table/Bancs", "Table and benches"),
        ("Vaisselle", "Dishes"),
    ];
    let cleaned = plain(text).replace('\n', " ");
    let text = cleaned.as_str();
    let mut labels: Vec<(usize, usize, &str)> = KIT
        .iter()
        .flat_map(|&(theirs, ours)| {
            text.match_indices(theirs).filter_map(move |(at, _)| {
                let after = text[at + theirs.len()..].trim_start();
                let value = after.strip_prefix(':')?;
                Some((at, text.len() - value.len(), ours))
            })
        })
        .collect();
    labels.sort_unstable();
    let mut notes = vec![text[..labels.first().map_or(text.len(), |l| l.0)].trim().to_string()];
    let mut items = vec![];
    for (i, &(_, from, label)) in labels.iter().enumerate() {
        let value = text[from..labels.get(i + 1).map_or(text.len(), |l| l.0)].trim();
        // "ouiAttention, le refuge est fermé…": the answer, then a sentence of its own.
        let answer = ["oui", "non"].into_iter().find(|a| {
            value.get(..3).is_some_and(|w| w.eq_ignore_ascii_case(a))
                && value[3..].chars().next().is_none_or(char::is_uppercase)
        });
        let value = match answer {
            Some(a) => {
                notes.push(value[3..].trim().to_string());
                (if a == "oui" { "yes" } else { "no" }).to_string()
            }
            None => value.to_string(),
        };
        if !value.is_empty() && value != "?" {
            items.push((label, value));
        }
    }
    notes.retain(|n| !n.is_empty());
    (items, notes.join(" "))
}

/// A refuge of Skitour's list as a place of the index. The list is all Skitour says of a refuge, so its
/// beds, winter room, access and notes are kept in `stay`.
pub fn parse_refuge(v: &Value) -> Option<Place> {
    let id = num(v, "id")?;
    let (lon, lat) = latlon(Some(v)).filter(|&(lon, lat)| lon != 0.0 && lat != 0.0)?;
    let kind_of = text(v, "type")?;
    let (kind, warden) = match kind_of.as_str() {
        "Refuge gardé" => ("hut", Some(Warden::Wardened)),
        "Refuge non gardé" => ("hut", Some(Warden::Unwardened)),
        // The documented sample says "Cabane", the live list "Cabane/Bivouac" and "Gite/Auberge".
        t if t.starts_with("Cabane") => ("shelter", None),
        t if t.starts_with("Gite") => ("gite", None),
        _ => return None,
    };
    let name = plain(&text(v, "refuge")?);
    let url = format!("https://skitour.fr/refuges/{id}");
    let (winter, winter_note) = text(v, "hiver").map(|h| winter_room(&h)).unwrap_or_default();
    let said = |k: &str| text(v, k).map(|t| plain(&t)).filter(|t| !t.is_empty());
    let stay = json!({
        "name": name,
        "url": url,
        "type": kind_of,
        "beds": num::<i32>(v, "nb_places"),
        "winter_room": text(v, "refuge_hiver").is_some(),
        "winter": winter,
        "winter_note": Some(winter_note).filter(|n| !n.is_empty()),
        "access": said("acces"),
        "notes": said("remarques"),
    });
    Some(Place {
        source: "skitour",
        id,
        kind: kind.into(),
        names: vec![name.clone()],
        name,
        elevation: num(v, "altitude"),
        lon,
        lat,
        areas: text(v, "massif").map(|m| unescape(&m)).into_iter().collect(),
        rank: 1,
        warden,
        stay: Some(stay),
        url,
    })
}

/// Points of a Google encoded polyline (5 decimals) as (lon, lat). Stops at the first malformed byte.
#[expect(
    clippy::cast_precision_loss,
    reason = "degrees times 1e5 are far inside the integers f64 holds exactly"
)]
fn decode_polyline(text: &str) -> Vec<Point> {
    let mut bytes = text.bytes();
    let mut delta = || {
        let (mut value, mut shift) = (0i64, 0);
        loop {
            let b = i64::from(bytes.next()?) - 63;
            if !(0..64).contains(&b) || shift > 30 {
                return None;
            }
            value |= (b & 31) << shift;
            shift += 5;
            if b < 32 {
                return Some(if value & 1 == 1 { !(value >> 1) } else { value >> 1 });
            }
        }
    };
    let (mut lat, mut lon, mut out) = (0i64, 0i64, Vec::new());
    while let (Some(dlat), Some(dlon)) = (delta(), delta()) {
        lat += dlat;
        lon += dlon;
        out.push((lon as f64 / 1e5, lat as f64 / 1e5));
    }
    out
}

/// Track points of a GPX file as [(lon, lat)] parts, one per <trkseg> (or the <rte>).
fn parse_gpx(text: &str) -> Vec<Vec<Point>> {
    let attr = |tag: &str, name: &str| -> Option<f64> {
        let (_, value) = tag.split_once(&format!(" {name}="))?;
        let q = value.chars().next().filter(|c| matches!(c, '"' | '\''))?;
        let rest = &value[1..];
        rest[..rest.find(q)?].parse().ok()
    };
    let mut parts = Vec::new();
    for seg in text.split("<trkseg").skip(1).chain(text.split("<rte>").skip(1)) {
        let seg = seg.split("</trkseg>").next().unwrap_or(seg).split("</rte>").next().unwrap_or(seg);
        let pts: Vec<_> = seg
            .split('<')
            .filter(|t| t.starts_with("trkpt ") || t.starts_with("rtept "))
            .filter_map(|t| Some((attr(t, "lon")?, attr(t, "lat")?)))
            .collect();
        if pts.len() > 1 {
            parts.push(pts);
        }
    }
    parts
}

impl Client {
    async fn new(pool: &PgPool, key: String) -> Result<Self> {
        let used_today = match store::get_state(pool, "skitour.quota").await? {
            Some(v) if v.starts_with(&today()) => {
                v.split(':').nth(1).and_then(|n| n.parse().ok()).unwrap_or(0)
            }
            _ => 0,
        };
        let http = reqwest::Client::builder()
            .user_agent(concat!("versant-sync/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(30))
            .build()?;
        Ok(Self { http, key, next: Instant::now(), used_today })
    }

    fn quota_left(&self) -> bool {
        self.used_today < DAILY_QUOTA
    }

    /// A page of the API, as the list it holds.
    async fn list(&mut self, pool: &PgPool, path: &str) -> Result<Vec<Value>> {
        match serde_json::from_str(&self.call(pool, &format!("{API}{path}"), true).await?)? {
            Value::Array(items) => Ok(items),
            _ => Ok(vec![]),
        }
    }

    async fn call(&mut self, pool: &PgPool, url: &str, keyed: bool) -> Result<String> {
        if !self.quota_left() {
            bail!("daily Skitour quota reached");
        }
        tokio::time::sleep_until(self.next).await;
        self.next = Instant::now() + INTERVAL;
        let mut req = self.http.get(url);
        if keyed {
            req = req.header("cle", &self.key);
        }
        let text = req.send().await?.error_for_status()?.text().await?;
        self.used_today += 1;
        store::set_state(pool, "skitour.quota", &format!("{}:{}", today(), self.used_today)).await?;
        if text.contains("\"ERROR\"") {
            bail!("{url}: {}", text.chars().take(200).collect::<String>());
        }
        Ok(text)
    }
}

/// Skitour answered that the file does not exist.
fn not_found(e: &anyhow::Error) -> bool {
    let status = e.downcast_ref::<reqwest::Error>().and_then(reqwest::Error::status);
    status.is_some_and(|s| matches!(s.as_u16(), 404 | 410))
}

fn today() -> String {
    chrono::Utc::now().format("%Y-%m-%d").to_string()
}

/// The refuges once a week, topos (newest first) until a page brings nothing new, recent sorties, then GPX
/// lines while quota lasts.
pub async fn sync(pool: &PgPool, key: String) -> Result<usize> {
    let mut c = Client::new(pool, key).await?;
    let saved = sync_refuges(pool, &mut c).await?
        + sync_topos(pool, &mut c).await?
        + sync_sorties(pool, &mut c).await?;
    let gone = sync_withdrawn(pool, &mut c).await?;
    sync_lines(pool, &mut c).await?;
    info!(saved, gone, calls_today = c.used_today, "skitour");
    Ok(saved)
}

/// Every refuge in one request, then each paired with the Camptocamp hut it is, if Camptocamp lists it.
async fn sync_refuges(pool: &PgPool, c: &mut Client) -> Result<usize> {
    const DONE: &str = "skitour.refuges_done";
    if store::ran_within(pool, DONE, 7).await? {
        return Ok(0);
    }
    let mut saved = 0;
    for place in c.list(pool, "/refuges").await?.iter().filter_map(parse_refuge) {
        store::upsert_place(pool, &place).await?;
        saved += 1;
    }
    store::match_refuges(pool).await?;
    store::set_state(pool, DONE, &chrono::Utc::now().to_rfc3339()).await?;
    Ok(saved)
}

/// When each refuge is kept, as its notes say, read from what the refuge list stored: no request to Skitour, and
/// no key needed. Monthly, like Camptocamp's huts.
pub async fn sync_seasons(pool: &PgPool) -> Result<usize> {
    let mut read = 0;
    loop {
        let batch = store::seasons_to_read(pool, "skitour").await?;
        if batch.is_empty() {
            return Ok(read);
        }
        for (id, stay) in batch {
            let (periods, room) = stay.as_ref().map(season_of).unwrap_or_default();
            store::set_season(pool, "skitour", id, &periods, room).await?;
            read += 1;
        }
    }
}

/// A refuge's season from its notes and what it says of its winter room, and whether it has one.
fn season_of(stay: &Value) -> (Vec<season::Period>, Option<bool>) {
    let said = |k: &str| stay.get(k).and_then(Value::as_str).unwrap_or_default();
    let periods = season::kept_periods(&format!("{}\n{}", said("notes"), said("winter_note")));
    (periods, stay.get("winter_room").and_then(Value::as_bool))
}

async fn sync_topos(pool: &PgPool, c: &mut Client) -> Result<usize> {
    const DONE: &str = "skitour.topos_done";
    // Until one run has read to the last page, a page with nothing new is no reason to stop: an import cut
    // short by the quota goes on from the top next time.
    let done = store::get_state(pool, DONE).await?.is_some();
    let mut saved = 0;
    for p in 1.. {
        let items = c.list(pool, &format!("/topos?p={p}")).await?;
        let mut new = 0;
        for doc in items.iter().filter_map(parse_topo) {
            let known = store::exists(pool, "skitour", Kind::Route, doc.id).await?;
            new += usize::from(!known);
            store::upsert(pool, &doc).await?;
            saved += 1;
        }
        if items.is_empty() {
            store::set_state(pool, DONE, &chrono::Utc::now().to_rfc3339()).await?;
            break;
        }
        if (done && new == 0) || !c.quota_left() {
            break;
        }
    }
    Ok(saved)
}

/// Sorties after the newest one we have. The first run takes every season, the latest first (`a=2023` is
/// September 2022 to August 2023), back to the first season that has none: about 130 requests.
async fn sync_sorties(pool: &PgPool, c: &mut Client) -> Result<usize> {
    const KEY: &str = "skitour.sorties.last_id";
    let since = store::get_state(pool, KEY).await?;
    let mut newest = since.as_deref().and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
    let filters: Vec<String> = match &since {
        Some(id) => vec![format!("f={id}")],
        None => (2000..=chrono::Utc::now().year() + 1).rev().map(|season| format!("a={season}")).collect(),
    };
    let mut saved = 0;
    'filters: for filter in &filters {
        for p in 1.. {
            // c=1: without it the feed has no summits or start, so no location.
            // Out of quota here is an error: the cursor below is not saved, the next run starts over.
            let items = c.list(pool, &format!("/sorties?{filter}&l={PAGE}&p={p}&c=1")).await?;
            for doc in items.iter().filter_map(parse_sortie) {
                newest = newest.max(doc.id);
                store::upsert(pool, &doc).await?;
                saved += 1;
            }
            if items.is_empty() && p == 1 && newest > 0 && since.is_none() {
                break 'filters; // a season before Skitour's first
            }
            if items.len() < PAGE {
                break;
            }
        }
    }
    store::set_state(pool, KEY, &newest.to_string()).await?;
    Ok(saved)
}

/// Once a month, every topo and sortie Skitour still lists, and those stored but no longer listed taken off: an
/// outing its author deletes there goes from here too. About 300 calls, so only on a day that has them left; a
/// call that fails stops it before anything is taken off, and the next run tries again.
async fn sync_withdrawn(pool: &PgPool, c: &mut Client) -> Result<u64> {
    const DONE: &str = "skitour.withdrawn_done";
    if store::ran_within(pool, DONE, 30).await? || c.used_today + 400 > DAILY_QUOTA {
        return Ok(0);
    }
    let mut topos = Vec::new();
    for p in 1.. {
        let items = c.list(pool, &format!("/topos?p={p}")).await?;
        if items.is_empty() {
            break;
        }
        topos.extend(items.iter().filter_map(parse_topo).map(|d| d.id));
    }
    let mut sorties = Vec::new();
    for season in (2000..=chrono::Utc::now().year() + 1).rev() {
        for p in 1.. {
            let items = c.list(pool, &format!("/sorties?a={season}&l={PAGE}&p={p}&c=1")).await?;
            sorties.extend(items.iter().filter_map(parse_sortie).map(|d| d.id));
            if items.len() < PAGE {
                break;
            }
        }
    }
    let mut db = pool.acquire().await?;
    let gone = store::drop_unlisted(&mut db, "skitour", Kind::Route, &topos).await?
        + store::drop_unlisted(&mut db, "skitour", Kind::Outing, &sorties).await?;
    store::set_state(pool, DONE, &chrono::Utc::now().to_rfc3339()).await?;
    Ok(gone)
}

/// Lines from the public GPX files, topos first.
async fn sync_lines(pool: &PgPool, c: &mut Client) -> Result<()> {
    for (kind, id) in store::skitour_lines_to_fetch(pool).await? {
        if !c.quota_left() {
            break;
        }
        let folder = match kind {
            Kind::Route => "topos",
            Kind::Outing => "sorties",
        };
        // No file: the document has no line after all. Any other failure stops the run and leaves the row
        // to ask again next time.
        let parts = match c.call(pool, &format!("https://skitour.fr/{folder}/gpx/{id}.gpx"), false).await {
            Ok(gpx) => parse_gpx(&gpx),
            Err(e) if not_found(&e) => vec![],
            Err(e) => return Err(e),
        };
        let line = geo::lonlat_line_to_geojson(&parts, geo::DETAIL_M);
        let line_lo = geo::lonlat_line_to_geojson(&parts, geo::OVERVIEW_M).map(|(g, _)| g);
        store::set_line(pool, "skitour", kind, id, line, line_lo).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    #[test]
    fn parses_documented_samples() {
        let topos: Value = serde_json::from_str(include_str!("../fixtures/skitour/topos.json")).unwrap();
        let t = parse_topo(&topos[0]).unwrap();
        assert_eq!((t.id, t.kind, t.grade.as_deref()), (2, Kind::Route, Some("2.3")));
        assert_eq!(t.areas, vec!["Chartreuse"]);
        assert!(!t.line_available); // "gpx": "0"

        let topo: Value = serde_json::from_str(include_str!("../fixtures/skitour/topo.json")).unwrap();
        let t = parse_topo(&topo).unwrap();
        assert!(t.line_available);
        assert_eq!(t.elevation_max, Some(2776));

        let sorties: Value = serde_json::from_str(include_str!("../fixtures/skitour/sorties.json")).unwrap();
        let s = parse_sortie(&sorties[0]).unwrap();
        assert_eq!(s.kind, Kind::Outing);
        assert_eq!(s.author.as_deref(), Some("exemple"));
        assert_eq!(s.date_start, NaiveDate::from_ymd_opt(2022, 11, 30));
        assert_eq!(s.orientations, Vec::<String>::new()); // "T"
    }

    #[test]
    fn parses_a_real_outing() {
        // Shape of /api/sorties?c=1 as the live API returns it (differs from the documented sample).
        let v: Value = serde_json::from_str(r#"{"id":"188932","titre":"Un tour dans les Aravis","date":"1795647600",
            "orientation":"NW","denivele":"1000","dif_ski":"3.1","skiabilite":"2","massif":{"id":"3","nom":"Aravis"},
            "sommets":[{"id":"26","sommet":"Tête Pelouse","altitude":"2537","lat":"45.9092","lng":"6.50947"}],
            "depart":{"id":"253","depart":"Les Confins","altitude_dep":"1430","lat":"45.9231","lng":"6.4836"},
            "auteur":{"id":"42796","pseudo":"foulquierhugo"}}"#).unwrap();
        let s = parse_sortie(&v).unwrap();
        assert_eq!((s.lon, s.lat), (6.50947, 45.9092));
        assert_eq!(s.elevation_max, Some(2537));
        assert_eq!(s.author.as_deref(), Some("foulquierhugo"));
        // 1795647600: 2026-11-26 at midnight in Paris, 23:00 the day before in UTC.
        assert_eq!(s.date_start, NaiveDate::from_ymd_opt(2026, 11, 26));
        // In summer Paris is two hours ahead: 2026-07-14 at midnight.
        let summer = json!({ "id": "1", "titre": "x", "date": "1783980000", "depart": { "lat": "45.9", "lng": "6.4" } });
        assert_eq!(parse_sortie(&summer).unwrap().date_start, NaiveDate::from_ymd_opt(2026, 7, 14));
    }

    #[test]
    fn an_outing_brings_its_topo_and_its_track() {
        // "encoded": Google's documented sample, (38.5, -120.2), (40.7, -120.95), (43.252, -126.453).
        let v: Value = serde_json::from_str(
            r#"{"id":"7","titre":"Sortie","date":"1795647600","gpx":"/sorties/gpx/7.gpx",
            "encoded":"_p~iF~ps|U_ulLnnqC_mqNvxq`@","topos":[{"id":"1651","nom":"Par les pistes"}],
            "depart":{"lat":"45.9","lng":"6.4"}}"#,
        )
        .unwrap();
        assert_eq!(
            decode_polyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@"),
            vec![(-120.2, 38.5), (-120.95, 40.7), (-126.453, 43.252)]
        );
        let s = parse_sortie(&v).unwrap();
        assert_eq!(s.routes, Some(vec![1651]));
        assert!(s.line_available && matches!(s.line, Line::Fetched(Some(_))) && s.line_lo.is_some());
        assert!(s.bbox.iter().zip([-126.453, 38.5, -120.2, 43.252]).all(|(a, b)| (a - b).abs() < 1e-9));
        // No track, no topo: the stored line is left alone, the outing is known to be on no topo.
        let v: Value =
            serde_json::from_str(r#"{"id":"8","titre":"Sortie","depart":{"lat":"45.9","lng":"6.4"}}"#)
                .unwrap();
        let s = parse_sortie(&v).unwrap();
        assert!(matches!(s.line, Line::NotFetched) && s.routes == Some(vec![]));
        assert_eq!(decode_polyline("_p~iF~ps|U\n_ul").len(), 1);
    }

    #[test]
    fn a_refuge_keeps_what_the_list_says_of_it() {
        let list: Value = serde_json::from_str(include_str!("../fixtures/skitour/refuges.json")).unwrap();
        let p = parse_refuge(&list[0]).unwrap();
        assert_eq!((p.source, p.id, p.kind.as_str(), p.warden), ("skitour", 1, "shelter", None));
        assert_eq!(
            (p.name.as_str(), p.elevation, p.areas.as_slice()),
            ("Habert d'Aiguebelle", Some(1741), &["Belledonne".to_string()][..])
        );
        let stay = p.stay.unwrap();
        assert_eq!((stay["beds"].as_i64(), stay["winter_room"].as_bool()), (Some(6), Some(true)));
        assert_eq!(stay["winter"][0], json!(["Mattresses", "4"])); // its "Nombre de Places" is empty
        assert_eq!(stay["url"], "https://skitour.fr/refuges/1");

        let guarded = json!({"id": "142", "refuge": "Refuge du Pelvoux", "type": "Refuge gardé", "latlon": ["44.8826", "6.4056"]});
        assert_eq!(parse_refuge(&guarded).unwrap().warden, Some(Warden::Wardened));
        let nowhere = json!({"id": "9", "refuge": "Sans place", "type": "Refuge gardé", "latlon": ["", ""]});
        assert!(parse_refuge(&nowhere).is_none());
    }

    #[test]
    fn a_refuge_is_kept_when_its_notes_say() {
        let cosmiques = json!({
            "notes": "Refuge privé appartenant à la mairie de Chamonix.\n\nPériode de gardiennage : du 15 Février \
                      au 30 septembre.\n\nTarifs 2023 :\n\n1/2 pension à 77€",
            "winter_note": "Oui. refuge Simond à proximité (12 places).",
            "winter_room": true,
        });
        assert_eq!(season_of(&cosmiques), (vec![[215, 930]], Some(true)));
        let silent =
            json!({ "notes": "Construit en 1907, rénové de mai à juillet 1998.", "winter_room": false });
        assert_eq!(season_of(&silent), (vec![], Some(false)));
    }

    #[test]
    fn reads_a_winter_room_written_in_one_run() {
        let (items, note) = winter_room(
            "période gardée du 25/12 au 15/04Nombre de Places : 68Matelas : ouiCouvertures : ouiGaz/bois : non\
             Poël/Gazinière : ?Vaisselle : ouiAttention, le refuge est fermé hors des périodes d'ouverture",
        );
        let items: Vec<(&str, &str)> = items.iter().map(|(k, v)| (*k, v.as_str())).collect();
        assert_eq!(
            items,
            [
                ("Places", "68"),
                ("Mattresses", "yes"),
                ("Blankets", "yes"),
                ("Gas or wood", "no"),
                ("Dishes", "yes")
            ]
        );
        assert_eq!(
            note,
            "période gardée du 25/12 au 15/04 Attention, le refuge est fermé hors des périodes d'ouverture"
        );
        let (items, _) =
            winter_room("Nombre de Places : une dixaineTable/Bancs : oui</div><div>Vaisselle : non");
        assert_eq!(
            items,
            [("Places", "une dixaine".into()), ("Table and benches", "yes".into()), ("Dishes", "no".into())]
        );
    }

    #[test]
    fn contributors_text_loses_its_markup() {
        assert_eq!(
            plain(
                "Site : [url]http://www.lerefugedebostan.com[/url]<br>[b]Ouvert[/b] l'hiver &amp; [color=red]réservé[/color]"
            ),
            "Site : http://www.lerefugedebostan.com\nOuvert l'hiver & réservé"
        );
        assert_eq!(plain("pente < 30° [AT] 2 [x]"), "pente < 30° [AT] 2 [x]");
        assert_eq!(
            plain("CAF Clermont&lt;http://caf.fr/&gt;</div><div></div><div><br></div><div>Tarifs"),
            "CAF Clermont http://caf.fr/\n\nTarifs"
        );
    }

    #[test]
    fn reads_gpx_segments() {
        let gpx = r#"<gpx><trk><trkseg><trkpt lat="45.1" lon="6.1"><ele>1</ele></trkpt><trkpt lon='6.2' lat='45.2'/></trkseg></trk></gpx>"#;
        assert_eq!(parse_gpx(gpx), vec![vec![(6.1, 45.1), (6.2, 45.2)]]);
    }

    #[test]
    fn a_gpx_point_with_an_odd_byte_after_its_attribute_is_left_out() {
        let gpx = r#"<trkseg><trkpt lat=é45.0é lon="6.0"/><trkpt lat="45.1" lon="6.1"/><trkpt lat=45.2 lon="6.2"/><trkpt lat="45.3" lon="6.3"/></trkseg>"#;
        assert_eq!(parse_gpx(gpx), vec![vec![(6.1, 45.1), (6.3, 45.3)]]);
    }
}
