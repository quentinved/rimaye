//! Avalanche bulletins of the European warning services (EAWS), as gathered each half hour by
//! avalanche.report (static.avalanche.report/eaws_bulletins): the danger level of every warning region for
//! a day, and the bulletin of one region. Fetched through here, kept 30 minutes: avalanche.report asks
//! automated readers for a named User-Agent, and one fetch then answers every visitor.
//! Each service's own terms apply to its bulletin: the app credits and links the service that wrote it.
use crate::api::{ApiError, Query, bad};
use axum::Json;
use axum::http::StatusCode;
use chrono::{Days, NaiveDate};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, OnceCell};
use tracing::warn;

const SOURCE: &str = "https://static.avalanche.report/eaws_bulletins";
const KEEP: Duration = Duration::from_mins(30);
const RETRY: Duration = Duration::from_mins(1);
/// The files a day's folder is split into, longest names first so "IT-32-BZ-01" is not read as "IT".
const PROVIDERS: &[&str] = &[
    "IT-MeteoMont",
    "IT-32-BZ",
    "IT-32-TN",
    "ES-CT-L",
    "ES-CT",
    "AT-02",
    "AT-03",
    "AT-04",
    "AT-05",
    "AT-06",
    "AT-07",
    "AT-08",
    "IT-21",
    "IT-23",
    "IT-25",
    "IT-34",
    "IT-36",
    "IT-57",
    "DE-BY",
    "PL-12",
    "FR",
    "CH",
    "ES",
    "AD",
    "NO",
    "SE",
    "FI",
    "GB",
    "SI",
    "SK",
    "PL",
    "RO",
    "CZ",
];

/// The file that holds a region's bulletin: "FR-01" -> "FR", "AT-07-14-03" -> "AT-07".
fn provider(region: &str) -> Option<&'static str> {
    PROVIDERS.iter().copied().find(|p| region.strip_prefix(p).is_some_and(|rest| rest.starts_with('-')))
}

/// What a fetch of one file found: the file, None when the day has none, Err when the site did not answer.
type Got = Result<Option<Arc<Value>>, ()>;
/// The files asked for, by URL, each with when it was first asked and its fetch, shared by every request
/// that waits for it.
type Cache = HashMap<String, (Instant, Arc<OnceCell<Got>>)>;

static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(Mutex::default);
static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .user_agent(concat!("versant/", env!("CARGO_PKG_VERSION"), " (free mountain map)"))
        .timeout(Duration::from_secs(20))
        .build()
        .expect("http client")
});

/// Whether a cache entry still answers: a file for 30 minutes, a failure for a minute, so an outage upstream
/// does not hold every visitor for the whole timeout.
fn fresh((at, got): &(Instant, Arc<OnceCell<Got>>)) -> bool {
    at.elapsed() < if matches!(got.get(), Some(Err(()))) { RETRY } else { KEEP }
}

/// One file of a day's folder, or None when the day has none (404). Requests arriving together wait for
/// one fetch instead of each asking upstream; the map is locked only to find or add the entry. Only fresh
/// entries stay, and the days `askable` lets through bound them.
async fn fetch(date: NaiveDate, name: &str) -> Result<Option<Arc<Value>>, ApiError> {
    let url = format!("{SOURCE}/{date}/{date}{name}.json");
    let got = {
        let mut cache = CACHE.lock().await;
        if !cache.get(&url).is_some_and(fresh) {
            cache.retain(|_, entry| fresh(entry));
            cache.insert(url.clone(), (Instant::now(), Arc::default()));
        }
        cache[&url].1.clone()
    };
    got.get_or_init(|| download(&url))
        .await
        .clone()
        .map_err(|()| ApiError(StatusCode::BAD_GATEWAY, "les bulletins d’avalanche n’ont pas répondu".into()))
}

async fn download(url: &str) -> Got {
    let got = async {
        let r = HTTP.get(url).send().await?;
        Ok(match r.status() {
            StatusCode::NOT_FOUND => None,
            _ => Some(Arc::new(r.error_for_status()?.json::<Value>().await?)),
        })
    };
    got.await.map_err(|e: reqwest::Error| warn!(error = %e, "avalanche bulletins"))
}

const ASKABLE: &str = "date: within the last week, or tomorrow";

/// The days one may ask for: the last week, and tomorrow, whose bulletin is out the evening before.
fn askable(date: NaiveDate, today: NaiveDate) -> bool {
    (today - Days::new(7)..=today + Days::new(1)).contains(&date)
}

/// Today in the Alps, where the bulletins' days begin.
pub fn today() -> NaiveDate {
    chrono::Utc::now().with_timezone(&chrono_tz::Europe::Zurich).date_naive()
}

#[derive(Deserialize)]
pub struct RatingsQuery {
    date: Option<NaiveDate>,
}

/// `{ date, ratings }`: for each warning region, the day's highest danger level (1 to 5; 0 no snow, -1 not
/// rated), and the same under "id:am", "id:pm", "id:high", "id:low" (above and below the bulletin's
/// elevation). Without `date`: today in the Alps, or yesterday's when today's is not out yet.
pub async fn ratings(Query(q): Query<RatingsQuery>) -> Result<Json<Value>, ApiError> {
    let today = today();
    let days = match q.date {
        Some(d) if askable(d, today) => vec![d],
        Some(_) => return Err(bad(ASKABLE)),
        None => vec![today, today - Days::new(1)],
    };
    for date in days {
        let Some(v) = fetch(date, ".ratings").await? else {
            continue;
        };
        let ratings = v.get("maxDangerRatings").cloned().unwrap_or(Value::Null);
        // A day whose folder exists but holds nothing yet is no better than no folder.
        if ratings.as_object().is_some_and(|r| !r.is_empty()) || q.date.is_some() {
            return Ok(Json(json!({ "date": date, "ratings": ratings })));
        }
    }
    Ok(Json(json!({ "date": today, "ratings": {} })))
}

#[derive(Deserialize)]
pub struct BulletinQuery {
    date: NaiveDate,
    /// A warning region, as the map names it: "FR-01", "CH-4113".
    id: String,
}

/// The bulletin that covers one region on one day (CAAML v6, as its service wrote it, without the
/// service's private extras), or `null` when there is none.
pub async fn bulletin(Query(q): Query<BulletinQuery>) -> Result<Json<Value>, ApiError> {
    if !askable(q.date, today()) {
        return Err(bad(ASKABLE));
    }
    Ok(Json(bulletin_of(q.date, &q.id).await?))
}

async fn bulletin_of(date: NaiveDate, id: &str) -> Result<Value, ApiError> {
    let Some(file) = provider(id) else {
        return Ok(Value::Null);
    };
    let all = fetch(date, &format!("-{file}")).await?;
    let covers = |bulletin: &&Value| {
        let regions = bulletin.get("regions").and_then(Value::as_array);
        regions.is_some_and(|r| r.iter().any(|x| x.get("regionID").and_then(Value::as_str) == Some(id)))
    };
    let bulletins = all.as_deref().and_then(|v| v.get("bulletins")).and_then(Value::as_array);
    let mut found = bulletins.and_then(|list| list.iter().find(covers)).cloned().unwrap_or(Value::Null);
    if let Some(o) = found.as_object_mut() {
        o.remove("customData");
        o.remove("regions"); // hundreds of ids for a Swiss bulletin; the page knows which one it asked for
    }
    Ok(found)
}

/// Whether this names a warning region whose bulletins we know where to find.
pub fn is_region(id: &str) -> bool {
    id.len() <= 24 && provider(id).is_some() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// What the bulletins of today and tomorrow say of a region, words included, for the confidence reading:
/// `{ today, tomorrow }`, each null when its bulletin is not out or the bulletins did not answer.
pub async fn told(id: &str) -> Value {
    let today = today();
    let (now, next) = tokio::join!(bulletin_of(today, id), bulletin_of(today + Days::new(1), id));
    let said = |b: Result<Value, ApiError>| b.ok().filter(|b| !b.is_null()).map_or(Value::Null, |b| said(&b));
    json!({ "today": said(now), "tomorrow": said(next) })
}

/// The parts of a bulletin that read without its markup.
const WORDS: [&str; 6] = [
    "avalancheActivity",
    "snowpackStructure",
    "travelAdvisory",
    "weatherForecast",
    "weatherReview",
    "tendency",
];

/// A bulletin as a reader needs it: who wrote it and for when, the danger levels, the problems with their
/// aspects and altitudes, and each part's words as plain text.
fn said(bulletin: &Value) -> Value {
    let mut out = Map::new();
    for key in ["publicationTime", "validTime", "dangerRatings", "avalancheProblems"] {
        if let Some(v) = bulletin.get(key) {
            out.insert(key.into(), v.clone());
        }
    }
    if let Some(name) = bulletin.pointer("/source/provider/name") {
        out.insert("service".into(), name.clone());
    }
    for key in WORDS {
        // A part is one text, or a list of them (the tendency of each day ahead).
        let parts = match bulletin.get(key) {
            Some(Value::Array(list)) => list.iter().collect(),
            Some(part) => vec![part],
            None => vec![],
        };
        let words =
            |p: &&Value| ["highlights", "comment"].map(|k| p.get(k).and_then(Value::as_str).map(plain));
        let text: Vec<String> = parts.iter().flat_map(words).flatten().filter(|t| !t.is_empty()).collect();
        if !text.is_empty() {
            out.insert(key.into(), text.join(" ").into());
        }
    }
    Value::Object(out)
}

/// A bulletin's text without its HTML tags, on one line. A part runs to a few hundred words: the cut at
/// 3,000 characters is for a broken file.
fn plain(html: &str) -> String {
    let mut text = String::with_capacity(html.len());
    let mut in_tag = false;
    for c in html.chars() {
        match c {
            '<' => in_tag = true,
            '>' if in_tag => {
                in_tag = false;
                text.push(' ');
            }
            _ if !in_tag => text.push(c),
            _ => {}
        }
    }
    let text = text.replace("&nbsp;", " ");
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(3000).collect()
}

// ---- The avalanches the services recorded (`sync avalanches`) ----
// avalanche.report's open data page (read 2026-12-18): the avalanche events it publishes are CC BY 4.0, "the
// rights holder is the avalanche warning service responsible for the respective region", with Tyrol, South Tyrol,
// Trentino and Carinthia named; credit the service, link to the original, name the licence; identify requests by
// a User-Agent of their own. Excluded: "avalanche events imported from LAWIS that were recorded before 1 October
// 2026", whose rights stay with their holders, and the photos and attachments, which are not read.

/// The regions whose recorded avalanches the incidents API gives, each kept as a source of its own, for the
/// service it credits: Tyrol and Carinthia. South Tyrol and Trentino, under the same terms, publish none there.
const RECORDERS: [(&str, &str); 2] = [("AT-07", "at-07"), ("AT-02", "at-02")];
/// The first season the terms let us copy, by the year it starts in (a season runs from October).
const FIRST_SEASON: i32 = 2026;
const INCIDENTS: &str = "https://avalanche.report/api/incidents";
/// Where a reader finds them: the API names no page for one avalanche.
const INCIDENTS_PAGE: &str = "https://avalanche.report/incidents";
/// When the recorded avalanches were last read: once a day is fresh enough for a history.
const RECORDED: &str = "avalanche-report.done";
const ASPECTS: [&str; 8] = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

/// The avalanches of one answer of the incidents API (a region's season) that the terms let us copy.
fn recorded(answer: &Value) -> Vec<crate::store::Avalanche> {
    let first = NaiveDate::from_ymd_opt(FIRST_SEASON, 10, 1).expect("a date");
    let one = |e: &Value| {
        let p = e.get("publicData")?;
        let at: chrono::DateTime<chrono::Utc> = p.get("dateTime")?.as_str()?.parse().ok()?;
        let day = at.with_timezone(&chrono_tz::Europe::Vienna).date_naive();
        let (lat, lon) = (p.get("latitude")?.as_f64()?, p.get("longitude")?.as_f64()?);
        if day < first || !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
            return None;
        }
        let int = |v: Option<&Value>| v.and_then(Value::as_i64).and_then(|n| i32::try_from(n).ok());
        let text = |k: &str| p.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
        let people = p.get("involvementsFatalitiesBurials");
        let dead = int(people.and_then(|f| f.get("fatalities"))).unwrap_or(0);
        let involved = int(people.and_then(|f| f.get("numberInvolved"))).unwrap_or(0).max(dead);
        // Nobody involved and not known are both written 0: only the report's yes or no tells them apart.
        let caught = match text("personInvolvement") {
            _ if involved > 0 => Some(involved),
            Some("No") => Some(0),
            _ => None,
        };
        let within = text("locationAccuracy").and_then(|a| match a {
            "exact" => Some(0),
            _ => a.strip_prefix("within")?.strip_suffix('m')?.parse().ok(),
        });
        Some(crate::store::Avalanche {
            id: e.get("id")?.as_str()?.into(),
            day,
            lon,
            lat,
            within_m: within,
            elevation: int(p.get("startZoneElevation")).filter(|m| (100..5000).contains(m)),
            aspect: text("startZoneAspect").filter(|a| ASPECTS.contains(a)).map(Into::into),
            place: text("location").map(Into::into),
            caught,
            dead: caught.map(|_| dead),
            url: INCIDENTS_PAGE.into(),
        })
    };
    answer.as_array().into_iter().flatten().filter_map(one).collect()
}

/// The season a day belongs to, by the year it starts in.
fn season(day: NaiveDate) -> i32 {
    use chrono::Datelike;
    if day.month() >= 10 { day.year() } else { day.year() - 1 }
}

/// The avalanches Tyrol and Carinthia recorded since `FIRST_SEASON`, unless read today (`always` reads them
/// anyway): a request per region and season. Returns how many are kept, None when not due.
pub async fn sync_recorded(pool: &sqlx::PgPool, always: bool) -> anyhow::Result<Option<usize>> {
    if !always && crate::store::ran_within(pool, RECORDED, 1).await? {
        return Ok(None);
    }
    let mut kept = 0;
    for (region, source) in RECORDERS {
        let mut list = Vec::new();
        for year in FIRST_SEASON..=season(today()) {
            let url = format!("{INCIDENTS}?region={region}&seasonYear={year}");
            let answer: Value = HTTP.get(&url).send().await?.error_for_status()?.json().await?;
            list.extend(recorded(&answer));
        }
        crate::store::save_avalanches(pool, source, &list).await?;
        kept += list.len();
    }
    crate::store::set_state(pool, RECORDED, &chrono::Utc::now().to_rfc3339()).await?;
    tracing::info!(kept, "avalanches recorded in Tyrol and Carinthia");
    Ok(Some(kept))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_region_belongs_to_its_longest_provider() {
        assert_eq!(provider("FR-01"), Some("FR"));
        assert_eq!(provider("CH-4113"), Some("CH"));
        assert_eq!(provider("AT-07-14-03"), Some("AT-07"));
        assert_eq!(provider("IT-32-BZ-01-01"), Some("IT-32-BZ"));
        assert_eq!(provider("ES-CT-L-04"), Some("ES-CT-L"));
        assert_eq!(provider("ES-CT-RF"), Some("ES-CT"));
        assert_eq!(provider("FRANCE"), None);
        assert_eq!(provider("XX-01"), None);
    }

    #[test]
    fn only_the_last_week_and_tomorrow_can_be_asked() {
        let day = |y, m, d| NaiveDate::from_ymd_opt(y, m, d).unwrap();
        let today = day(2026, 3, 1);
        assert!(askable(today, today) && askable(day(2026, 2, 22), today) && askable(day(2026, 3, 2), today));
        assert!(!askable(day(2026, 2, 21), today) && !askable(day(2026, 3, 3), today));
        assert!(!askable(day(1900, 1, 1), today));
    }

    #[test]
    fn a_region_is_a_short_id_of_a_service_we_read() {
        assert!(is_region("FR-01") && is_region("CH-4113") && is_region("AT-07-14-03"));
        assert!(!is_region("XX-01") && !is_region("FR") && !is_region("FR-01/../x") && !is_region("FR-01 "));
    }

    #[test]
    fn a_bulletin_is_told_with_its_levels_its_problems_and_its_words_as_plain_text() {
        let bulletin = json!({
            "bulletinID": "x",
            "publicationTime": "2026-12-09T15:00:00Z",
            "source": { "provider": { "name": "Météo-France", "website": "https://meteofrance.com" } },
            "dangerRatings": [{ "mainValue": "considerable", "elevation": { "lowerBound": "2000" } }],
            "avalancheProblems": [{ "problemType": "wind_slab", "aspects": ["N", "NE"] }],
            "avalancheActivity": { "highlights": "Plaques <b>sensibles</b>", "comment": "<p>Au-dessus de 2000&nbsp;m.</p>" },
            "snowpackStructure": { "comment": "" },
            "tendency": [{ "comment": "Stable." }, { "highlights": "Redoux." }],
        });
        let told = said(&bulletin);
        assert_eq!(told["service"], "Météo-France");
        assert_eq!(told["dangerRatings"][0]["mainValue"], "considerable");
        assert_eq!(told["avalancheProblems"][0]["aspects"], json!(["N", "NE"]));
        assert_eq!(told["avalancheActivity"], "Plaques sensibles Au-dessus de 2000 m.");
        assert_eq!(told["tendency"], "Stable. Redoux.");
        assert!(told.get("snowpackStructure").is_none() && told.get("bulletinID").is_none());
    }

    /// A recorded avalanche as the incidents API gives it, trimmed to what is read.
    fn incident(id: &str, at: &str, person: &str, involved: i64, dead: i64) -> Value {
        json!({ "id": id, "publishedAt": "2026-12-03T15:31:03Z", "publicData": {
            "dateTime": at, "location": "Gefrorene Wand ", "latitude": 47.07, "longitude": 11.66,
            "locationAccuracy": "within100m", "startZoneAspect": "NE", "startZoneElevation": 3050,
            "personInvolvement": person,
            "involvementsFatalitiesBurials": { "numberInvolved": involved, "fatalities": dead },
        }})
    }

    #[test]
    fn a_recorded_avalanche_is_kept_with_its_start_and_its_people() {
        let list = recorded(&json!([incident("a", "2026-11-13T13:41:00.000Z", "Yes", 3, 1)]));
        let a = &list[0];
        assert_eq!((a.id.as_str(), a.day), ("a", NaiveDate::from_ymd_opt(2026, 11, 13).unwrap()));
        assert_eq!(
            (a.place.as_deref(), a.aspect.as_deref(), a.elevation, a.within_m),
            (Some("Gefrorene Wand"), Some("NE"), Some(3050), Some(100))
        );
        assert_eq!((a.caught, a.dead), (Some(3), Some(1)));
        assert_eq!(a.url, "https://avalanche.report/incidents");
    }

    #[test]
    fn nobody_caught_is_told_apart_from_not_known() {
        let list = recorded(&json!([
            incident("no", "2026-12-01T10:00:00Z", "No", 0, 0),
            incident("yes", "2026-12-01T10:00:00Z", "Yes", 0, 0),
            incident("unknown", "2026-12-01T10:00:00Z", "Unknown", 0, 0),
        ]));
        let people: Vec<_> = list.iter().map(|a| (a.caught, a.dead)).collect();
        assert_eq!(people, [(Some(0), Some(0)), (None, None), (None, None)]);
    }

    #[test]
    fn avalanches_lawis_recorded_before_october_2026_are_not_copied() {
        let list = recorded(&json!([
            incident("lawis", "2026-05-17T10:34:00.000Z", "Yes", 1, 0),
            // Late on 30 September by the clock, already 1 October in Tyrol.
            incident("first", "2026-09-30T22:30:00.000Z", "Yes", 1, 0),
        ]));
        assert_eq!(list.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["first"]);
    }

    #[test]
    fn a_season_is_named_by_the_year_it_starts_in() {
        let day = |y, m, d| NaiveDate::from_ymd_opt(y, m, d).unwrap();
        assert_eq!(
            (season(day(2026, 10, 1)), season(day(2027, 5, 17)), season(day(2026, 9, 30))),
            (2026, 2026, 2025)
        );
    }
}
