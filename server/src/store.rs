//! Postgres, and the only file that writes SQL: the `docs` table (one row per route or outing, whatever the
//! source) and the `places` table, written by the sync jobs and read by the API.
use crate::geo::{Bbox, Point};
use crate::plan::Reach;
use crate::season;
use anyhow::Result;
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{AssertSqlSafe, Connection, PgConnection, PgPool};

/// What a document is: an itinerary as it is described, or one day somebody spent on it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Route,
    Outing,
}

impl Kind {
    /// The name the `docs` table and the API use.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Route => "route",
            Self::Outing => "outing",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "route" => Some(Self::Route),
            "outing" => Some(Self::Outing),
            _ => None,
        }
    }
}

/// What a record says of its document's line.
#[derive(Debug, Clone)]
pub enum Line {
    /// A list record: the line was not looked up, the stored one stays.
    NotFetched,
    /// A detail fetch: it replaces the stored line. None when the document has no line.
    Fetched(Option<Value>),
}

#[derive(Debug, Clone)]
pub struct Doc {
    pub source: &'static str,
    pub kind: Kind,
    pub id: i64,
    pub version: i32,
    pub title: String,
    pub lang: Option<String>,
    pub summary: Option<String>,
    pub activities: Vec<String>,
    pub areas: Vec<String>,
    pub lon: f64,
    pub lat: f64,
    pub bbox: Bbox,
    pub line_available: bool,
    pub line: Line,
    /// Coarser copy of `line` for zoomed-out maps.
    pub line_lo: Option<Value>,
    pub elevation_max: Option<i32>,
    pub height_diff_up: Option<i32>,
    pub grade: Option<String>,
    pub ratings: Value,
    pub orientations: Vec<String>,
    pub date_start: Option<NaiveDate>,
    pub condition: Option<String>,
    pub quality: Option<String>,
    pub author: Option<String>,
    pub license: String,
    pub url: String,
    /// Outings: ids of the routes they were on (same source). None: not known from this record, keep the stored ones.
    pub routes: Option<Vec<i64>>,
    /// The thumbnail a card shows. Only a detail record (`Line::Fetched`) knows it; a list record keeps the stored one.
    pub photo: Option<String>,
}

/// Who keeps a hut, in Camptocamp's words (its `hut_category`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Warden {
    /// Open while the warden is in, in season.
    Wardened,
    /// Open all year: nobody keeps it, or a winter room stays open when the warden is away.
    AlwaysOpen,
    Unwardened,
    /// Locked: the key is asked for in the valley.
    KeyNeeded,
}

impl Warden {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Wardened => "wardened",
            Self::AlwaysOpen => "always_accessible",
            Self::Unwardened => "no_warden",
            Self::KeyNeeded => "key_needed",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "wardened" => Some(Self::Wardened),
            "always_accessible" => Some(Self::AlwaysOpen),
            "no_warden" => Some(Self::Unwardened),
            "key_needed" => Some(Self::KeyNeeded),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Place {
    pub source: &'static str,
    pub id: i64,
    pub kind: String,
    pub name: String,
    pub names: Vec<String>,
    pub elevation: Option<i32>,
    pub lon: f64,
    pub lat: f64,
    pub areas: Vec<String>,
    pub rank: i16,
    pub url: String,
    pub warden: Option<Warden>,
    /// What a source that has no page to read live says of a place to sleep (Skitour's refuges).
    pub stay: Option<Value>,
}

pub async fn upsert_place(pool: &PgPool, p: &Place) -> Result<()> {
    sqlx::query(
        r"
        INSERT INTO places (source, id, kind, name, names, folded, search, elevation, lon, lat, areas, rank, url,
                            warden, stay)
        SELECT $1, $2, $3, $4, $5, f.folded, array_to_string(f.folded, ' | '), $6, $7, $8, $9, $10, $11, $12, $13
        -- Distinct: 'Mont Vélan' and 'Mont Velan' fold alike, and would count its routes twice.
        FROM (SELECT array(SELECT DISTINCT lower(unaccent(n)) FROM unnest($5::text[]) n) AS folded) f
        ON CONFLICT (source, id) DO UPDATE SET
            kind = EXCLUDED.kind, name = EXCLUDED.name, names = EXCLUDED.names, folded = EXCLUDED.folded,
            search = EXCLUDED.search, elevation = EXCLUDED.elevation, lon = EXCLUDED.lon, lat = EXCLUDED.lat,
            areas = EXCLUDED.areas, rank = EXCLUDED.rank, url = EXCLUDED.url, warden = EXCLUDED.warden,
            stay = EXCLUDED.stay, updated_at = now()
        ",
    )
    .bind(p.source)
    .bind(p.id)
    .bind(&p.kind)
    .bind(&p.name)
    .bind(&p.names)
    .bind(p.elevation)
    .bind(p.lon)
    .bind(p.lat)
    .bind(&p.areas)
    .bind(p.rank)
    .bind(&p.url)
    .bind(p.warden.map(Warden::as_str))
    .bind(&p.stay)
    .execute(pool)
    .await?;
    Ok(())
}

/// How many itineraries are named after each place ("Cervin : Arête du Hörnli") within ~6 km of it: the
/// Cervin with 60 routes then comes before a crag called Petit Cervin.
pub async fn count_place_routes(pool: &PgPool) -> Result<()> {
    sqlx::query(
        r"
        WITH prefixes AS (
            SELECT lower(unaccent(split_part(title, ' : ', 1))) AS prefix, lon, lat
            FROM docs WHERE kind = 'route' AND title LIKE '% : %'
        ), counted AS (
            SELECT p.source, p.id, count(*)::int AS n
            FROM (SELECT source, id, lon, lat, unnest(folded) AS f FROM places) p
            JOIN prefixes d ON d.prefix = p.f AND abs(d.lat - p.lat) < 0.055 AND abs(d.lon - p.lon) < 0.08
            GROUP BY p.source, p.id
        )
        UPDATE places SET routes = coalesce(c.n, 0)
        FROM places p LEFT JOIN counted c ON c.source = p.source AND c.id = p.id
        WHERE places.source = p.source AND places.id = p.id AND places.routes <> coalesce(c.n, 0)
        ",
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// A crag's routes as its own page counts and grades them (on the `ROCK` scale), its altitude, and the rest it
/// says of the crag.
#[derive(Debug, Default, PartialEq)]
pub struct Crag {
    pub routes: Option<i32>,
    pub grade_min: Option<String>,
    pub grade_max: Option<String>,
    pub grade_median: Option<String>,
    pub elevation: Option<i32>,
    pub facts: Facts,
}

/// What a crag's page says of it beyond its routes (`places.crag_facts`). Rock and style are in Camptocamp's
/// words (`calcaire`, `granit`; `single`, `multi`, `bloc`), so that one filter reads both sources.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Facts {
    /// N, NE, E, SE, S, SW, W, NW.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub faces: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub rock: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub styles: Vec<String>,
    /// Minutes on foot from the car, as a span ("between 10 and 30").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approach: Option<[i32; 2]>,
    /// The walk ("sur du plat", "en montée") and the ground at the foot of the routes ("correct", "accidenté"),
    /// in the source's words.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub walk: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    /// Where to leave the car, [lon, lat].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parking: Option<[f64; 2]>,
    /// The path from the car to the crag, a GeoJSON line.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<Value>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub topos: Vec<Topo>,
    /// How many photos the page shows, which stay there.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub photos: Option<i32>,
    /// How safe the foot of the routes is for children, and how well the crag keeps out the rain, in Camptocamp's
    /// words (`very_safe` … `very_dangerous`; `exposed` … `inside`), and its best months (`jan` … `dec`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kids: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rain: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub months: Vec<String>,
}

/// A topo book a crag's page names, and where to read about it: the source's page for the book, or the website
/// the "book" is.
#[derive(Debug, PartialEq, Serialize)]
pub struct Topo {
    pub title: String,
    /// Its authors, as the page writes them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub by: Option<String>,
    pub url: String,
}

/// A source's crags whose page was never read, or not since `crag_facts` came, then those read over a month ago,
/// with the page's address.
pub async fn crags_to_read(pool: &PgPool, source: &str) -> Result<Vec<(i64, String)>> {
    Ok(sqlx::query_as(
        "SELECT id, url FROM places
         WHERE source = $1 AND kind = 'climbing_outdoor'
           AND (crag_read_at IS NULL OR crag_facts IS NULL OR crag_read_at < now() - interval '30 days')
         ORDER BY crag_facts IS NOT NULL, crag_read_at NULLS FIRST, rank DESC
         LIMIT 100",
    )
    .bind(source)
    .fetch_all(pool)
    .await?)
}

pub async fn set_crag(pool: &PgPool, source: &str, id: i64, c: &Crag) -> Result<()> {
    sqlx::query(
        "UPDATE places SET crag_routes = $3, grade_min = $4, grade_max = $5, grade_median = $6,
                elevation = coalesce(elevation, $7), crag_facts = $8, crag_read_at = now()
         WHERE source = $1 AND id = $2",
    )
    .bind(source)
    .bind(id)
    .bind(c.routes)
    .bind(&c.grade_min)
    .bind(&c.grade_max)
    .bind(&c.grade_median)
    .bind(c.elevation)
    .bind(sqlx::types::Json(&c.facts))
    .execute(pool)
    .await?;
    Ok(())
}

/// The huts and gîtes of `source` whose season was never read, or not for a month, with what Skitour's list
/// said of them (`stay`), which is where a Skitour refuge's season is read from.
pub async fn seasons_to_read(pool: &PgPool, source: &str) -> Result<Vec<(i64, Option<Value>)>> {
    Ok(sqlx::query_as(
        "SELECT id, stay FROM places
         WHERE source = $1 AND kind IN ('hut', 'gite')
           AND (season_read_at IS NULL OR season_read_at < now() - interval '30 days')
         ORDER BY season_read_at NULLS FIRST, rank DESC
         LIMIT 100",
    )
    .bind(source)
    .fetch_all(pool)
    .await?)
}

/// When a place to sleep is kept (none: its page gives no date), and whether a room stays open when its warden
/// is away.
pub async fn set_season(
    pool: &PgPool,
    source: &str,
    id: i64,
    periods: &[season::Period],
    winter_room: Option<bool>,
) -> Result<()> {
    sqlx::query(
        "UPDATE places SET season = $3, winter_room = $4, season_read_at = now() WHERE source = $1 AND id = $2",
    )
    .bind(source)
    .bind(id)
    .bind((!periods.is_empty()).then_some(sqlx::types::Json(periods)))
    .bind(winter_room)
    .execute(pool)
    .await?;
    Ok(())
}

pub fn quality_rank(q: Option<&str>) -> i16 {
    match q {
        Some("great") => 4,
        Some("fine") => 3,
        Some("medium") => 2,
        Some("draft") => 1,
        _ => 0,
    }
}

pub async fn upsert(pool: &PgPool, d: &Doc) -> Result<()> {
    let (detailed, line) = match &d.line {
        Line::NotFetched => (false, None),
        Line::Fetched(line) => (true, line.as_ref()),
    };
    sqlx::query(
        r"
        INSERT INTO docs (source, kind, id, version, title, lang, summary, activities, areas, lon, lat, bbox,
            line_available, line, line_lo, line_checked_at, elevation_max, height_diff_up, grade, ratings, orientations,
            date_start, condition, quality, rank, author, license, url, search, updated_at, routes, photo, photo_checked_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, box(point($12, $13), point($14, $15)),
            $16, $17, $31, CASE WHEN $18 THEN now() END, $19, $20, $21, $22, $23,
            $24, $25, $26, $27, $28, $29, $30, lower(unaccent($5 || ' ' || array_to_string($9, ' '))), now(), $32,
            $33, CASE WHEN $18 THEN now() END)
        ON CONFLICT (source, kind, id) DO UPDATE SET
            version = EXCLUDED.version, title = EXCLUDED.title, lang = EXCLUDED.lang,
            summary = coalesce(EXCLUDED.summary, docs.summary), activities = EXCLUDED.activities,
            areas = EXCLUDED.areas, lon = EXCLUDED.lon, lat = EXCLUDED.lat,
            -- A list record (no line) keeps the stored line and its extent until the detail is fetched again. A
            -- line someone proposed stays until the source draws its own.
            bbox = CASE WHEN ($18 AND (EXCLUDED.line IS NOT NULL OR docs.line_by IS NULL)) OR docs.line IS NULL
                        THEN EXCLUDED.bbox ELSE docs.bbox END,
            line_available = EXCLUDED.line_available,
            line = CASE WHEN $18 AND (EXCLUDED.line IS NOT NULL OR docs.line_by IS NULL) THEN EXCLUDED.line ELSE docs.line END,
            line_lo = CASE WHEN $18 AND (EXCLUDED.line IS NOT NULL OR docs.line_by IS NULL) THEN EXCLUDED.line_lo
                           ELSE docs.line_lo END,
            line_by = CASE WHEN $18 AND EXCLUDED.line IS NOT NULL THEN NULL ELSE docs.line_by END,
            line_checked_at = CASE WHEN $18 THEN now()
                                   WHEN docs.version = EXCLUDED.version THEN docs.line_checked_at END,
            elevation_max = EXCLUDED.elevation_max, height_diff_up = EXCLUDED.height_diff_up,
            grade = EXCLUDED.grade, ratings = EXCLUDED.ratings, orientations = EXCLUDED.orientations,
            date_start = EXCLUDED.date_start, condition = EXCLUDED.condition, quality = EXCLUDED.quality,
            rank = EXCLUDED.rank, author = coalesce(EXCLUDED.author, docs.author), license = EXCLUDED.license,
            url = EXCLUDED.url, search = EXCLUDED.search, updated_at = now(),
            routes = coalesce(EXCLUDED.routes, docs.routes),
            photo = CASE WHEN $18 THEN EXCLUDED.photo ELSE docs.photo END,
            photo_checked_at = CASE WHEN $18 THEN now() ELSE docs.photo_checked_at END
        ",
    )
    .bind(d.source)
    .bind(d.kind.as_str())
    .bind(d.id)
    .bind(d.version)
    .bind(&d.title)
    .bind(&d.lang)
    .bind(&d.summary)
    .bind(&d.activities)
    .bind(&d.areas)
    .bind(d.lon)
    .bind(d.lat)
    .bind(d.bbox[0])
    .bind(d.bbox[1])
    .bind(d.bbox[2])
    .bind(d.bbox[3])
    .bind(d.line_available)
    .bind(line)
    .bind(detailed)
    .bind(d.elevation_max)
    .bind(d.height_diff_up)
    .bind(&d.grade)
    .bind(&d.ratings)
    .bind(&d.orientations)
    .bind(d.date_start)
    .bind(&d.condition)
    .bind(&d.quality)
    .bind(quality_rank(d.quality.as_deref()))
    .bind(&d.author)
    .bind(&d.license)
    .bind(&d.url)
    .bind(&d.line_lo)
    .bind(&d.routes)
    .bind(&d.photo)
    .execute(pool)
    .await?;
    Ok(())
}

/// Gives every route that has no line of its own the GPS track of its best outing (`line_from`): an outing
/// on that route alone (not a link-up), ascent within 20 % of the route's first, then the better written,
/// then the latest. Returns how many routes changed. Run after a sync; cheap when nothing moved.
pub async fn link_tracks(pool: &PgPool) -> Result<u64> {
    let done = sqlx::query(
        "UPDATE docs r SET line_from = best.id
         FROM (SELECT DISTINCT ON (o.source, o.routes[1]) o.source, o.routes[1] AS route, o.id
               FROM docs o JOIN docs r ON r.source = o.source AND r.kind = 'route' AND r.id = o.routes[1]
               WHERE o.kind = 'outing' AND o.line IS NOT NULL AND cardinality(o.routes) = 1 AND r.line IS NULL
               ORDER BY o.source, o.routes[1],
                        (abs(o.height_diff_up - r.height_diff_up) * 5 <= r.height_diff_up) IS TRUE DESC,
                        o.rank DESC, o.date_start DESC NULLS LAST, o.id DESC) best
         WHERE r.source = best.source AND r.kind = 'route' AND r.id = best.route AND r.line_from IS DISTINCT FROM best.id",
    )
    .execute(pool)
    .await?;
    Ok(done.rows_affected())
}

/// Gives every Skitour topo without a top altitude the summit altitude its outings name most, counting only
/// outings on that topo alone. Skitour's topo list names no summit, only the start (`skitour::parse_topo`).
/// Returns how many topos changed. Run after a sync: a topo read again from the list loses its top until then.
// shortcut: a topo nobody reported on keeps no top; read its own page (one request each, against 1000 a day)
// if those matter.
pub async fn skitour_tops_from_outings(db: impl sqlx::PgExecutor<'_>) -> Result<u64> {
    let done = sqlx::query(
        "UPDATE docs t SET elevation_max = named.top
         FROM (SELECT DISTINCT ON (routes[1]) routes[1] AS topo, elevation_max AS top
               FROM docs
               WHERE source = 'skitour' AND kind = 'outing' AND cardinality(routes) = 1 AND elevation_max IS NOT NULL
               GROUP BY routes[1], elevation_max
               ORDER BY routes[1], count(*) DESC, elevation_max DESC) named
         WHERE t.source = 'skitour' AND t.kind = 'route' AND t.id = named.topo AND t.elevation_max IS NULL",
    )
    .execute(db)
    .await?;
    Ok(done.rows_affected())
}

/// The source no longer serves this document's line (deleted, made private): stop asking for it.
pub async fn mark_line_gone(pool: &PgPool, source: &str, kind: Kind, id: i64) -> Result<()> {
    sqlx::query(
        "UPDATE docs SET line_available = false, line_checked_at = now(), routes = coalesce(routes, '{}')
         WHERE source = $1 AND kind = $2 AND id = $3",
    )
    .bind(source)
    .bind(kind.as_str())
    .bind(id)
    .execute(pool)
    .await?;
    Ok(())
}

/// Takes off a source's documents of one kind that its whole list, `listed`, no longer holds. Refuses when that
/// would be more than one in twenty: a list cut short or misread, not authors deleting. Returns how many went.
pub async fn drop_unlisted(db: &mut PgConnection, source: &str, kind: Kind, listed: &[i64]) -> Result<u64> {
    drop_unlisted_in(db, source, kind, i64::MIN..i64::MAX, listed).await
}

/// The same among the documents numbered in `ids` only: a source read from several sites, each with its own
/// span of numbers and its own list.
pub async fn drop_unlisted_in(
    db: &mut PgConnection,
    source: &str,
    kind: Kind,
    ids: std::ops::Range<i64>,
    listed: &[i64],
) -> Result<u64> {
    let mut tx = db.begin().await?;
    let gone = sqlx::query(
        "DELETE FROM docs d WHERE source = $1 AND kind = $2 AND id >= $4 AND id < $5
           AND NOT EXISTS (SELECT 1 FROM unnest($3::bigint[]) AS l(id) WHERE l.id = d.id)",
    )
    .bind(source)
    .bind(kind.as_str())
    .bind(listed)
    .bind(ids.start)
    .bind(ids.end)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    let left: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM docs WHERE source = $1 AND kind = $2 AND id >= $3 AND id < $4",
    )
    .bind(source)
    .bind(kind.as_str())
    .bind(ids.start)
    .bind(ids.end)
    .fetch_one(&mut *tx)
    .await?;
    let stored = gone + u64::try_from(left)?;
    if gone * 20 > stored {
        anyhow::bail!(
            "{gone} of {stored} {source} {}s are no longer listed: kept, the list looks cut short",
            kind.as_str()
        );
    }
    tx.commit().await?;
    Ok(gone)
}

/// Takes off a source's routes that no read has written for `days`: gone from the source, or no longer kept.
/// For a source read a piece at a time, once every piece has been read again.
pub async fn drop_stale(pool: &PgPool, source: &str, days: i32) -> Result<u64> {
    let gone = sqlx::query(
        "DELETE FROM docs WHERE source = $1 AND kind = 'route' AND updated_at < now() - make_interval(days => $2)",
    )
    .bind(source)
    .bind(days)
    .execute(pool)
    .await?;
    Ok(gone.rows_affected())
}

pub async fn delete(pool: &PgPool, source: &str, kind: Kind, id: i64) -> Result<()> {
    sqlx::query("DELETE FROM docs WHERE source = $1 AND kind = $2 AND id = $3")
        .bind(source)
        .bind(kind.as_str())
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn get_state(pool: &PgPool, key: &str) -> Result<Option<String>> {
    Ok(sqlx::query_scalar("SELECT value FROM sync_state WHERE key = $1")
        .bind(key)
        .fetch_optional(pool)
        .await?)
}

pub async fn set_state(pool: &PgPool, key: &str, value: &str) -> Result<()> {
    sqlx::query(
        "INSERT INTO sync_state (key, value) VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
    )
    .bind(key)
    .bind(value)
    .execute(pool)
    .await?;
    Ok(())
}

/// The advisory lock the sync jobs take; the admin page looks it up in `pg_locks` to tell a sync is running.
const SYNC_LOCK: i64 = 72_420_001;

/// The lock that keeps the sync jobs one at a time, held for as long as the connection given back lives.
/// None when another sync holds it. The connection leaves the pool: back in it, it would keep the lock.
pub async fn sync_lock(pool: &PgPool) -> Result<Option<PgConnection>> {
    let mut conn = pool.acquire().await?;
    let locked: bool =
        sqlx::query_scalar("SELECT pg_try_advisory_lock($1)").bind(SYNC_LOCK).fetch_one(&mut *conn).await?;
    Ok(locked.then(|| conn.detach()))
}

// ---- What the sync jobs ask ----

pub async fn exists(pool: &PgPool, source: &str, kind: Kind, id: i64) -> Result<bool> {
    Ok(sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM docs WHERE source = $1 AND kind = $2 AND id = $3)")
        .bind(source)
        .bind(kind.as_str())
        .bind(id)
        .fetch_one(pool)
        .await?)
}

/// Rows of (kind, id) as the sync jobs take them.
fn with_kinds(rows: Vec<(String, i64)>) -> Vec<(Kind, i64)> {
    rows.into_iter().filter_map(|(kind, id)| Some((Kind::parse(&kind)?, id))).collect()
}

/// Camptocamp documents whose line is still to fetch, as (kind, id), 100 at a time, the best first
/// (`priority`: the activities the app shows).
pub async fn c2c_lines_to_fetch(pool: &PgPool, priority: &[&str]) -> Result<Vec<(Kind, i64)>> {
    let rows = sqlx::query_as(
        "SELECT kind, id FROM docs WHERE source = 'c2c' AND line_available AND line_checked_at IS NULL
         ORDER BY (kind = 'route') DESC, (activities && $1) DESC, rank DESC, date_start DESC NULLS LAST
         LIMIT 100",
    )
    .bind(priority)
    .fetch_all(pool)
    .await?;
    Ok(with_kinds(rows))
}

/// The Camptocamp documents heard of longest ago, as (kind, id): stored (`updated_at`), or refused
/// (`line_checked_at`, which `mark_line_gone` sets), the longest time back. Each answer moves its document to
/// the end, so `c2c::recheck` never asks one twice in a row. A thousand, more than one run asks: the query reads
/// the whole table (about a second), once an hour.
pub async fn c2c_heard_of_longest_ago(pool: &PgPool) -> Result<Vec<(Kind, i64)>> {
    let rows = sqlx::query_as(
        "SELECT kind, id FROM docs WHERE source = 'c2c' ORDER BY greatest(updated_at, line_checked_at) LIMIT 1000",
    )
    .fetch_all(pool)
    .await?;
    Ok(with_kinds(rows))
}

/// Skitour documents whose GPX line is still to fetch, as (kind, id), topos first.
pub async fn skitour_lines_to_fetch(pool: &PgPool) -> Result<Vec<(Kind, i64)>> {
    let rows = sqlx::query_as(
        "SELECT kind, id FROM docs WHERE source = 'skitour' AND line_available AND line_checked_at IS NULL
         ORDER BY (kind = 'route') DESC, date_start DESC NULLS LAST LIMIT 500",
    )
    .fetch_all(pool)
    .await?;
    Ok(with_kinds(rows))
}

/// Keeps a line fetched on its own (Skitour's GPX files): the line with its extent, and its coarse copy.
/// None: the source has no line after all, stop asking.
pub async fn set_line(
    pool: &PgPool,
    source: &str,
    kind: Kind,
    id: i64,
    line: Option<(Value, Bbox)>,
    line_lo: Option<Value>,
) -> Result<()> {
    let ext = line.as_ref().map(|(_, e)| *e);
    sqlx::query(
        "UPDATE docs SET line = coalesce($4, CASE WHEN line_by IS NOT NULL THEN line END),
             line_lo = coalesce($5, CASE WHEN line_by IS NOT NULL THEN line_lo END), line_checked_at = now(),
             line_by = CASE WHEN $4 IS NULL THEN line_by END,
             bbox = CASE WHEN $4 IS NULL THEN bbox ELSE box(point($6, $7), point($8, $9)) END
         WHERE source = $1 AND kind = $2 AND id = $3",
    )
    .bind(source)
    .bind(kind.as_str())
    .bind(id)
    .bind(line.map(|(g, _)| g))
    .bind(line_lo)
    .bind(ext.map(|e| e[0]))
    .bind(ext.map(|e| e[1]))
    .bind(ext.map(|e| e[2]))
    .bind(ext.map(|e| e[3]))
    .execute(pool)
    .await?;
    Ok(())
}

// ---- What the API reads ----
// These give back `sqlx::Result`, which the API turns into its "database error" answer, and JSON built by
// Postgres, sent to the browser as it is. Every value they take is checked by the API first (`api::Filters`).

/// Climbing and alpine grades as Camptocamp writes them, easiest first: their order is not the text order.
pub const ROCK: [&str; 36] = [
    "2", "3a", "3b", "3c", "4a", "4b", "4c", "5a", "5a+", "5b", "5b+", "5c", "5c+", "6a", "6a+", "6b", "6b+",
    "6c", "6c+", "7a", "7a+", "7b", "7b+", "7c", "7c+", "8a", "8a+", "8b", "8b+", "8c", "8c+", "9a", "9a+",
    "9b", "9b+", "9c",
];
pub const ALPINE: [&str; 21] = [
    "F", "F+", "PD-", "PD", "PD+", "AD-", "AD", "AD+", "D-", "D", "D+", "TD-", "TD", "TD+", "ED-", "ED",
    "ED+", "ED4", "ED5", "ED6", "ED7",
];

/// The itinerary filters, ready to bind as `$n` onwards (see `extra_sql`).
pub struct Extra {
    pub dmin: Option<i32>,
    pub dmax: Option<i32>,
    pub emin: Option<i32>,
    pub emax: Option<i32>,
    pub asp: Option<Vec<String>>,
    pub ski_max: Option<String>,
    pub hike_max: Option<String>,
    pub rock_max: Option<String>,
    pub alp_max: Option<String>,
    pub src: Option<Vec<String>>,
    pub line: Option<bool>,
}

/// Which documents the map or a list asks for.
pub struct Wanted {
    pub activities: Option<Vec<String>>,
    pub kinds: Vec<Kind>,
    pub since: Option<NaiveDate>,
    pub extra: Extra,
}

impl Wanted {
    fn kind_names(&self) -> Vec<&'static str> {
        self.kinds.iter().map(|k| k.as_str()).collect()
    }
}

/// SQL for `Extra`, its eleven values bound from `$n` on. Documents without the value do not match a set filter.
/// A line counts once it is stored: one still waiting to be fetched from its source cannot be drawn yet.
fn extra_sql(n: usize) -> String {
    let [d0, d1, e0, e1, a, s, h, r, g, src, l] = std::array::from_fn(|i| format!("${}", n + i));
    let (rock, alpine) =
        (format!("ARRAY['{}']", ROCK.join("','")), format!("ARRAY['{}']", ALPINE.join("','")));
    format!(
        "AND ({d0}::int IS NULL OR height_diff_up >= {d0}) AND ({d1}::int IS NULL OR height_diff_up <= {d1})
         AND ({e0}::int IS NULL OR elevation_max >= {e0}) AND ({e1}::int IS NULL OR elevation_max <= {e1})
         AND ({a}::text[] IS NULL OR orientations && {a})
         AND ({s}::text IS NULL OR ratings->>'ski_rating' <= {s})
         AND ({h}::text IS NULL OR ratings->>'hiking_rating' <= {h})
         AND ({r}::text IS NULL OR array_position({rock}, ratings->>'rock_free_rating') <= array_position({rock}, {r}))
         AND ({g}::text IS NULL OR array_position({alpine}, ratings->>'global_rating') <= array_position({alpine}, {g}))
         AND ({src}::text[] IS NULL OR source = ANY({src}))
         AND ({l}::bool IS NULL OR (line IS NOT NULL OR line_from IS NOT NULL) = {l})"
    )
}

/// SQL put together in this file: its own constants (`CARD`, `PLACE`, `extra_sql`), an `ORDER BY` chosen from
/// a fixed list, a row limit and one placeholder per searched word. No text from a request goes into it; every
/// value is bound.
fn built(sql: String) -> AssertSqlSafe<String> {
    AssertSqlSafe(sql)
}

/// The fields a list or a map popup needs, as SQL producing JSON. A route drawn with its best outing's track
/// (`line_from`) has a line to follow, as it has on the map and on its page.
/// `summary || ''`: PostgreSQL 16.12 / 17.8 / 18.2 raise "invalid byte sequence" when `left()` slices a long
/// compressed text with accents; joining first hands it the whole text.
const CARD: &str = "json_build_object(
    'source', source, 'kind', kind, 'id', id, 'title', title, 'activities', activities, 'areas', areas[1:2],
    'elevation_max', elevation_max, 'height_diff_up', height_diff_up, 'grade', grade, 'orientations', orientations,
    'date', date_start, 'condition', condition, 'author', author, 'lon', lon, 'lat', lat,
    'has_line', line IS NOT NULL OR line_from IS NOT NULL, 'url', url, 'license', license, 'summary', left(summary || '', 280),
    'photo', photo, 'quality', quality)";

/// Whether a document's line is its own to follow and cut into a new one: not a borrowed track, and not under a
/// licence forbidding derivatives (Skitourenguru's CC BY-ND).
const OWN: &str = "(line IS NOT NULL AND license NOT LIKE '%-ND-%')";

const PLACE: &str =
    "json_build_object('source', source, 'id', id, 'kind', kind, 'name', name, 'names', names,
    'elevation', elevation, 'lon', lon, 'lat', lat, 'areas', areas[1:2], 'routes', routes, 'url', url)";

/// Counts for the home page. It reads the whole table: the API keeps the answer five minutes.
pub async fn stats(pool: &PgPool) -> sqlx::Result<Value> {
    sqlx::query_scalar(
        "SELECT json_build_object(
            'routes', count(*) FILTER (WHERE kind = 'route'),
            'outings', count(*) FILTER (WHERE kind = 'outing'),
            'lines', count(line),
            'sources', json_build_object('c2c', count(*) FILTER (WHERE source = 'c2c'),
                                         'skitour', count(*) FILTER (WHERE source = 'skitour'),
                                         'swisstopo', count(*) FILTER (WHERE source = 'swisstopo'),
                                         'skitourenguru', count(*) FILTER (WHERE source = 'skitourenguru'),
                                         'geotrek', count(*) FILTER (WHERE source = 'geotrek'),
                                         'schweizmobil', count(*) FILTER (WHERE source = 'schweizmobil'),
                                         'osm', count(*) FILTER (WHERE source = 'osm'),
                                         'rimaye', count(*) FILTER (WHERE source = 'rimaye')))
         FROM docs",
    )
    .fetch_one(pool)
    .await
}

/// The documents in the box `b` ([w, s, e, n]) as GeoJSON: points when zoomed out (`z` under 10), drawn
/// lines (or a point when a document has none) closer in. `own`: the line is the document's own, not the track
/// of a route's best outing, whose licence forbids derivatives: the planner follows only own lines.
pub async fn map_features(pool: &PgPool, b: Bbox, z: f64, w: Wanted) -> sqlx::Result<Value> {
    let lines = z >= 10.0;
    let limit = if lines { 1500 } else { 4000 };
    let kinds = w.kind_names();
    let x = w.extra;
    sqlx::query_scalar(built(format!(
        "SELECT json_build_object('type', 'FeatureCollection', 'features', coalesce(json_agg(json_build_object(
            'type', 'Feature',
            'id', id + CASE source WHEN 'c2c' THEN 0 WHEN 'swisstopo' THEN 7000000000 WHEN 'skitourenguru' THEN 8000000000
                                   WHEN 'geotrek' THEN 9000000000 WHEN 'schweizmobil' THEN 10000000000
                                   WHEN 'osm' THEN 11000000000 WHEN 'rimaye' THEN 12000000000
                                   ELSE CASE kind WHEN 'route' THEN 2000000000 ELSE 3000000000 END END,
            'geometry', CASE WHEN $8 AND geom IS NOT NULL THEN geom
                             ELSE json_build_object('type', 'Point', 'coordinates', json_build_array(lon, lat))::jsonb END,
            'properties', json_build_object('source', source, 'kind', kind, 'id', id, 'title', title,
                'activity', activities[1], 'grade', grade, 'date', date_start, 'condition', condition,
                'rank', rank, 'line', geom IS NOT NULL, 'own', {OWN}, 'up', height_diff_up, 'top', elevation_max,
                'asp', array_to_string(orientations, ' '), 'author', author)
         )), '[]'::json))
         FROM (SELECT *, CASE WHEN $9 >= 13 THEN coalesce(line, track) ELSE coalesce(line_lo, track_lo) END AS geom
               -- A route without a line is drawn with the track of its best outing (docs.line_from). It is
               -- still found by its own point, so it shows once that point is in view.
               FROM docs LEFT JOIN LATERAL (SELECT t.line AS track, t.line_lo AS track_lo FROM docs t
                   WHERE t.source = docs.source AND t.kind = 'outing' AND t.id = docs.line_from) t ON true
               WHERE bbox && box(point($1, $2), point($3, $4))
                 AND ($5::text[] IS NULL OR activities && $5)
                 AND kind = ANY($6)
                 AND ($7::date IS NULL OR kind = 'route' OR date_start >= $7)
                 {extra}
               ORDER BY (line IS NOT NULL OR track IS NOT NULL) DESC, rank DESC, date_start DESC NULLS LAST
               LIMIT {limit}) d",
        extra = extra_sql(10)
    )))
    .bind(b[0])
    .bind(b[1])
    .bind(b[2])
    .bind(b[3])
    .bind(w.activities)
    .bind(kinds)
    .bind(w.since)
    .bind(lines)
    .bind(z)
    .bind(x.dmin)
    .bind(x.dmax)
    .bind(x.emin)
    .bind(x.emax)
    .bind(x.asp)
    .bind(x.ski_max)
    .bind(x.hike_max)
    .bind(x.rock_max)
    .bind(x.alp_max)
    .bind(x.src)
    .bind(x.line)
    .fetch_one(pool)
    .await
}

/// How a list of documents is ordered.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Sort {
    /// The best match, or with no text the best documented.
    #[default]
    Best,
    /// The newest outings first.
    Date,
    /// A draw, the better documented a little likelier.
    Random,
}

/// A word as a `LIKE` pattern finds it: its `%`, `_` and `\` are letters, not wildcards.
fn like_escaped(word: &str) -> String {
    word.replace('\\', r"\\").replace('%', r"\%").replace('_', r"\_")
}

/// How many of a search's matches have their text compared with what was typed.
const COMPARED: i64 = 10_000;

/// Text search over titles and areas (accents and case ignored, every word must match), best matches first,
/// nearer the centre of the box `b` when there is one. With no text: the best documents in the box.
pub async fn search(
    pool: &PgPool,
    q: &str,
    b: Option<Bbox>,
    sort: Sort,
    limit: i64,
    w: Wanted,
) -> sqlx::Result<Value> {
    let (cx, cy) = b.map(|b| (f64::midpoint(b[0], b[2]), f64::midpoint(b[1], b[3]))).unzip();
    let order = match sort {
        Sort::Best => "score DESC",
        Sort::Date => "date_start DESC NULLS LAST, score DESC",
        Sort::Random => "draw DESC",
    };
    let words: Vec<String> = q.split_whitespace().map(like_escaped).collect();
    // What costs nothing to weigh: how near, how well told, how fresh.
    let plain = "rank * 0.15 + CASE WHEN kind = 'route' THEN 1 ELSE 0 END
                 + CASE WHEN $2::float8 IS NULL THEN 0
                        ELSE 1.5 / (1 + sqrt(power((lon - $2) * cos(radians($3)), 2) + power(lat - $3, 2)) * 111 / 25) END
                 + CASE WHEN kind = 'outing' AND date_start > now() - interval '30 days' THEN 0.5 ELSE 0 END";
    let kept = format!(
        "($8::text[] IS NULL OR activities && $8)
         AND kind = ANY($9)
         AND ($10::date IS NULL OR kind = 'route' OR date_start >= $10)
         {}",
        extra_sql(11)
    );
    // One condition per word, bound from $22 on: the trigram index answers `LIKE` one pattern at a time.
    let (score, matching) = if words.is_empty() {
        // A box alone is ranked by quality more than by place.
        ("rank * 0.85", "bbox && box(point($4, $5), point($6, $7))".to_owned())
    } else {
        let each = (22..22 + words.len()).map(|n| format!("search LIKE '%' || lower(unaccent(${n})) || '%'"));
        let each = each.collect::<Vec<_>>().join(" AND ");
        let first = match sort {
            Sort::Best => format!("{plain} DESC"),
            Sort::Date => "date_start DESC NULLS LAST".into(),
            Sort::Random => "power(random(), 1.0 / (rank + 1)) DESC".into(),
        };
        // Comparing texts takes seconds over the 200,000 documents that say "france": past the first ones, the
        // plain weights choose which are compared.
        let matching = format!(
            "docs.ctid = ANY(ARRAY(SELECT ctid FROM docs WHERE {each} AND {kept} ORDER BY {first} LIMIT {COMPARED}))"
        );
        // Whole words and the exact phrase beat fragments ('tour' in 'Tournier').
        let score = "strict_word_similarity(q.text, search) * 4 + similarity(search, q.text) * 2
                     + CASE WHEN strpos(search, q.text) > 0 THEN 1.5 ELSE 0 END";
        (score, matching)
    };
    let kinds = w.kind_names();
    let x = w.extra;
    let mut query = sqlx::query_scalar::<_, Value>(built(format!(
        "WITH q AS (SELECT lower(unaccent($1)) AS text)
         SELECT coalesce(json_agg({CARD} ORDER BY {order}), '[]'::json) FROM (
           -- A weighted draw: a document comes first with a chance proportional to rank + 1.
           SELECT docs.*, power(random(), 1.0 / (rank + 1)) AS draw, {score} + {plain} AS score
           FROM docs, q
           WHERE {matching} AND {kept}
           ORDER BY {order}
           LIMIT {limit}) docs"
    )))
    .bind(q)
    .bind(cx)
    .bind(cy)
    .bind(b.map(|b| b[0]))
    .bind(b.map(|b| b[1]))
    .bind(b.map(|b| b[2]))
    .bind(b.map(|b| b[3]))
    .bind(w.activities)
    .bind(kinds)
    .bind(w.since)
    .bind(x.dmin)
    .bind(x.dmax)
    .bind(x.emin)
    .bind(x.emax)
    .bind(x.asp)
    .bind(x.ski_max)
    .bind(x.hike_max)
    .bind(x.rock_max)
    .bind(x.alp_max)
    .bind(x.src)
    .bind(x.line);
    for word in words {
        query = query.bind(word);
    }
    query.fetch_one(pool).await
}

/// One place of the mountain index, as a list (empty when there is none).
pub async fn places_by_id(pool: &PgPool, source: &str, id: i64) -> sqlx::Result<Value> {
    sqlx::query_scalar(built(format!(
        "SELECT coalesce(json_agg({PLACE}), '[]'::json) FROM places WHERE source = $1 AND id = $2"
    )))
    .bind(source)
    .bind(id)
    .fetch_one(pool)
    .await
}

/// The named places within ~500 m of a point, the nearest first.
pub async fn places_near(pool: &PgPool, lon: f64, lat: f64, limit: i64) -> sqlx::Result<Value> {
    sqlx::query_scalar(built(format!(
        "SELECT coalesce(json_agg({PLACE} ORDER BY d), '[]'::json) FROM (
           SELECT *, power((lon - $1) * cos(radians($2)), 2) + power(lat - $2, 2) AS d FROM places
           WHERE twin IS NULL AND lat BETWEEN $2 - 0.0045 AND $2 + 0.0045 AND lon BETWEEN $1 - 0.0065 AND $1 + 0.0065
           ORDER BY d LIMIT {limit}) p"
    )))
    .bind(lon)
    .bind(lat)
    .fetch_one(pool)
    .await
}

/// Places by name as it is typed, the best known first (an exact name, then names starting with it; summits,
/// high ones and those with many itineraries before the rest), and names a letter or two off when nothing
/// matches. `lon`/`lat`: nearer places first, as much as `bias` says.
pub async fn places_named(
    pool: &PgPool,
    q: &str,
    lon: Option<f64>,
    lat: Option<f64>,
    bias: f64,
    limit: i64,
) -> sqlx::Result<Value> {
    // Exact matching first; only when it finds nothing, names that merely look alike ("matterhron").
    for matching in ["search LIKE ALL (q.words)", "word_similarity(q.text, search) > 0.45"] {
        let v: Value = sqlx::query_scalar(built(format!(
            "WITH q AS (SELECT lower(unaccent($1)) AS text,
                               array(SELECT '%' || w || '%' FROM unnest(string_to_array(lower(unaccent($1)), ' ')) w WHERE w <> '') AS words)
             SELECT coalesce(json_agg({PLACE} ORDER BY score DESC), '[]'::json) FROM (
               SELECT places.*,
                      CASE WHEN q.text = ANY (folded) THEN 6
                           WHEN EXISTS (SELECT 1 FROM unnest(folded) n WHERE n LIKE q.text || '%') THEN 4
                           WHEN EXISTS (SELECT 1 FROM unnest(folded) n WHERE ' ' || n LIKE '% ' || q.text || '%') THEN 3
                           ELSE word_similarity(q.text, search) * 2 END
                      + ln(1 + routes) * 0.7 + coalesce(elevation, 0) / 4000.0 + rank * 0.1
                      + CASE kind WHEN 'summit' THEN 1 WHEN 'pass' THEN 0.6 WHEN 'hut' THEN 0.6 WHEN 'lake' THEN 0.4
                                  WHEN 'locality' THEN 0.4 WHEN 'access' THEN 0.2 ELSE 0 END
                      + CASE WHEN $2::float8 IS NULL OR $3::float8 IS NULL THEN 0
                             ELSE $4 / (1 + sqrt(power((lon - $2) * cos(radians($3)), 2) + power(lat - $3, 2)) * 111 / 15) END AS score
               FROM places, q
               WHERE twin IS NULL AND {matching}
               ORDER BY score DESC
               LIMIT {limit}) p"
        )))
        .bind(q)
        .bind(lon)
        .bind(lat)
        .bind(bias)
        .fetch_one(pool)
        .await?;
        if v.as_array().is_some_and(|a| !a.is_empty()) {
            return Ok(v);
        }
    }
    Ok(Value::Array(vec![]))
}

/// One place, with its warden and what Skitour says of it: of its own refuge, or of the Camptocamp hut it
/// is the twin of. A crag comes with its count and grades as stored, and `from`, the page of its twin when that
/// filled them; with its `facts`, and the `twin` of another source a Camptocamp crag has, whose name reads most
/// alike, with its own.
pub async fn place(pool: &PgPool, source: &str, id: i64) -> sqlx::Result<Option<Value>> {
    sqlx::query_scalar(built(format!(
        "SELECT {PLACE}::jsonb || jsonb_build_object('warden', warden, 'stay', coalesce(stay,
            (SELECT t.stay FROM places t WHERE places.source = 'c2c' AND t.source = 'skitour' AND t.twin = places.id
             LIMIT 1)),
            'crag', CASE WHEN crag_read_at IS NOT NULL OR fill_url IS NOT NULL THEN jsonb_build_object(
                'routes', {CRAG_ROUTES}, 'grade_min', {CRAG_MIN}, 'grade_max', {CRAG_MAX},
                'from', CASE WHEN (crag_routes IS NULL AND fill_routes IS NOT NULL)
                               OR (grade_min IS NULL AND fill_min IS NOT NULL) THEN fill_url END) END,
            'facts', crag_facts, 'resort', resort,
            'twin', CASE WHEN twin_url IS NOT NULL THEN
                jsonb_build_object('name', twin_name, 'url', twin_url, 'facts', twin_facts) END, {SEASON})
         FROM places {fill} {TWIN} {REFUGE_TWIN} WHERE source = $1 AND id = $2",
        fill = fill()
    )))
    .bind(source)
    .bind(id)
    .fetch_optional(pool)
    .await
}

/// The Skitour refuge a Camptocamp hut is: when the hut's page gives no season, the refuge's notes may.
const REFUGE_TWIN: &str = "LEFT JOIN LATERAL (
        SELECT t.season AS twin_season, t.winter_room AS twin_room FROM places t
        WHERE places.source = 'c2c' AND t.source = 'skitour' AND t.twin = places.id LIMIT 1) refuge ON true";

/// When a place to sleep is kept and whether a room stays open without its warden, beside `REFUGE_TWIN`.
const SEASON: &str =
    "'season', coalesce(places.season, twin_season), 'winter_room', coalesce(places.winter_room, twin_room)";

/// Places where one can spend the night.
const STAYS: &str = "('hut', 'gite', 'shelter', 'bivouac', 'camp_site', 'base_camp')";

/// Drops the places of `source` whose ids are not in `ids`: those its newest list no longer holds.
pub async fn drop_places_but(pool: &PgPool, source: &str, ids: &[i64]) -> Result<u64> {
    Ok(sqlx::query("DELETE FROM places WHERE source = $1 AND NOT (id = ANY($2))")
        .bind(source)
        .bind(ids)
        .execute(pool)
        .await?
        .rows_affected())
}

/// How alike two crags' names must read (trigram similarity) to be one crag a few hundred metres apart. Closer
/// than 300 m, names that read apart are mostly an area on one site and one of its sectors on the other: one
/// marker on the map is enough.
const ALIKE: &str = "0.3";

/// How alike they must read for one's count and grades to be the other's. Between `ALIKE` and this, it is mostly
/// an area against one of its sectors ("Brison" and "Brison - Grandes voies"), whose grades are not the area's.
// shortcut: a few pairs above it are still area and sector ("Mouriès" and "Mouriès - Face N"); the page says
// where a filled figure comes from. Tell them apart by the sector after " - " if they become a nuisance.
const FILLS: &str = "0.5";

/// What fills a Camptocamp crag's gaps: its twin of another source whose name reads much the same
/// (`match_crags`, `FILLS`), with its count and grades as `fill_routes`, `fill_min` and `fill_max`, and its page
/// as `fill_url`.
fn fill() -> String {
    format!(
        "LEFT JOIN LATERAL (
            SELECT t.crag_routes AS fill_routes, t.grade_min AS fill_min, t.grade_max AS fill_max, t.url AS fill_url
            FROM places t
            WHERE places.source = 'c2c' AND t.twin = places.id AND t.kind = 'climbing_outdoor'
              AND similarity(t.search, places.search) >= {FILLS}
            ORDER BY t.grade_min IS NULL, t.crag_routes IS NULL LIMIT 1) fill ON true"
    )
}

/// A crag's count and grades beside `fill()`: Camptocamp's own, or the twin's where its page has none. The two
/// grades come from the same page.
const CRAG_ROUTES: &str = "coalesce(crag_routes, fill_routes)";
const CRAG_MIN: &str = "CASE WHEN grade_min IS NULL THEN fill_min ELSE grade_min END";
const CRAG_MAX: &str = "CASE WHEN grade_min IS NULL THEN fill_max ELSE grade_max END";

/// Links each crag of `source` to the Camptocamp crag it is, when Camptocamp lists it too: the nearest within
/// 300 m, within 1 km under a name that reads alike, or within 5 km under one that reads much the same (the two
/// often place a crag apart). The twin stays off the map and out of search; Camptocamp's crag stands for both.
pub async fn match_crags(pool: &PgPool, source: &str) -> Result<u64> {
    let metres = "111195 * sqrt(power((c.lon - s.lon) * cos(radians(s.lat)), 2) + power(c.lat - s.lat, 2))";
    Ok(sqlx::query(built(format!(
        "UPDATE places s SET twin = (
            SELECT c.id FROM places c
            WHERE c.source = 'c2c' AND c.kind = 'climbing_outdoor'
              AND c.lat BETWEEN s.lat - 0.045 AND s.lat + 0.045 AND abs(c.lon - s.lon) * cos(radians(s.lat)) < 0.045
              AND ({metres} < 300 OR ({metres} < 1000 AND similarity(c.search, s.search) >= {ALIKE})
                   OR ({metres} < 5000 AND similarity(c.search, s.search) >= 0.7))
            ORDER BY similarity(c.search, s.search) >= {ALIKE} DESC, {metres} LIMIT 1)
         WHERE s.source = $1 AND s.kind = 'climbing_outdoor'"
    )))
    .bind(source)
    .execute(pool)
    .await?
    .rows_affected())
}

/// Every crag of `source` with what became of it, for the review sheet: its count and grades once its page was
/// read (`read`), and the Camptocamp crag it is the twin of, how far and how alike, and whether it `fills` a gap
/// there now. The newest list's own count and what it left out come from the sync (`state`).
pub async fn crag_review(pool: &PgPool, source: &str, state: &str) -> sqlx::Result<Value> {
    let metres = "111195 * sqrt(power((c.lon - s.lon) * cos(radians(s.lat)), 2) + power(c.lat - s.lat, 2))";
    sqlx::query_scalar(built(format!(
        "SELECT json_build_object(
            'index', (SELECT value::json FROM sync_state WHERE key = $2),
            'indexed_at', (SELECT updated_at FROM sync_state WHERE key = $2),
            'crags', coalesce(json_agg(json_build_object(
                'id', s.id, 'name', s.name, 'area', s.areas[1], 'url', s.url, 'read', s.crag_read_at IS NOT NULL,
                'routes', s.crag_routes, 'grade_min', s.grade_min, 'grade_max', s.grade_max,
                'twin', CASE WHEN c.id IS NOT NULL THEN json_build_object(
                    'id', c.id, 'name', c.name, 'metres', round({metres}),
                    'alike', round(similarity(c.search, s.search)::numeric, 2),
                    'routes', c.crag_routes, 'grade_min', c.grade_min, 'grade_max', c.grade_max,
                    'fills', similarity(c.search, s.search) >= {FILLS}
                        AND ((c.crag_routes IS NULL AND s.crag_routes IS NOT NULL)
                             OR (c.grade_min IS NULL AND s.grade_min IS NOT NULL))) END
            ) ORDER BY s.name), '[]'::json))
         FROM places s LEFT JOIN places c ON c.source = 'c2c' AND c.id = s.twin
         WHERE s.source = $1 AND s.kind = 'climbing_outdoor'"
    )))
    .bind(source)
    .bind(state)
    .fetch_one(pool)
    .await
}

/// Links each Skitour refuge to the Camptocamp place it is, when Camptocamp lists it too: the nearest place to
/// sleep within 300 m, within 1 km under a name that reads alike, or within 2 km under one that reads much the
/// same. The twin then stands for both. Gîtes go by name only: a village has several, side by side.
pub async fn match_refuges(pool: &PgPool) -> Result<()> {
    let metres = "111195 * sqrt(power((c.lon - s.lon) * cos(radians(s.lat)), 2) + power(c.lat - s.lat, 2))";
    sqlx::query(built(format!(
        "UPDATE places s SET twin = (
            SELECT c.id FROM places c
            WHERE c.source = 'c2c' AND c.kind IN ('hut', 'gite', 'shelter', 'bivouac')
              AND c.lat BETWEEN s.lat - 0.018 AND s.lat + 0.018 AND abs(c.lon - s.lon) < 0.026
              AND (({metres} < 300 AND 'gite' NOT IN (s.kind, c.kind))
                   OR ({metres} < 1000 AND similarity(c.search, s.search) >= 0.45)
                   OR similarity(c.search, s.search) > 0.6)
            ORDER BY {metres} LIMIT 1)
         WHERE s.source = 'skitour'"
    )))
    .execute(pool)
    .await?;
    Ok(())
}

/// Whether the job that sets `key` when it ends ran in the last `days`.
pub async fn ran_within(pool: &PgPool, key: &str, days: i32) -> Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM sync_state WHERE key = $1 AND updated_at > now() - make_interval(days => $2))",
    )
    .bind(key)
    .bind(days)
    .fetch_one(pool)
    .await?)
}

/// A ski resort (openskimap.rs): its place in the index, then what its page shows of its runs and lifts.
pub async fn save_resort(pool: &PgPool, p: &Place, resort: &Value) -> Result<()> {
    upsert_place(pool, p).await?;
    sqlx::query("UPDATE places SET resort = $3 WHERE source = $1 AND id = $2")
        .bind(p.source)
        .bind(p.id)
        .bind(resort)
        .execute(pool)
        .await?;
    Ok(())
}

/// The ski resorts in the box `b` ([w, s, e, n]) as GeoJSON points, the most runs first, with their `km`.
pub async fn resorts(pool: &PgPool, b: Bbox) -> sqlx::Result<Value> {
    sqlx::query_scalar(built(format!(
        "SELECT json_build_object('type', 'FeatureCollection', 'features', coalesce(json_agg(json_build_object(
            'type', 'Feature',
            'id', id,
            'geometry', json_build_object('type', 'Point', 'coordinates', json_build_array(lon, lat)),
            'properties', {PLACE}::jsonb || jsonb_build_object('km', km)) ORDER BY km DESC), '[]'::json))
         FROM (SELECT *, coalesce((resort->>'km')::float8, 0) AS km FROM places
               WHERE kind = 'resort' AND lon BETWEEN $1 AND $3 AND lat BETWEEN $2 AND $4
               ORDER BY km DESC LIMIT 2000) places"
    )))
    .bind(b[0])
    .bind(b[1])
    .bind(b[2])
    .bind(b[3])
    .fetch_one(pool)
    .await
}

/// The places to sleep in the box `b` ([w, s, e, n]) as GeoJSON, the best documented first, a Skitour refuge
/// left out when its Camptocamp twin is there.
pub async fn stays(pool: &PgPool, b: Bbox) -> sqlx::Result<Value> {
    // Skitour ids are offset, as in /api/map: both sources count from 1.
    sqlx::query_scalar(built(format!(
        "SELECT json_build_object('type', 'FeatureCollection', 'features', coalesce(json_agg(json_build_object(
            'type', 'Feature',
            'id', CASE source WHEN 'skitour' THEN 2000000000 + id ELSE id END,
            'geometry', json_build_object('type', 'Point', 'coordinates', json_build_array(lon, lat)),
            'properties', {PLACE}::jsonb || jsonb_build_object('warden', warden, 'rank', rank, {SEASON}))
         ), '[]'::json))
         FROM (SELECT * FROM places
               WHERE kind IN {STAYS} AND twin IS NULL AND lon BETWEEN $1 AND $3 AND lat BETWEEN $2 AND $4
               ORDER BY rank DESC, routes DESC LIMIT 3000) places {REFUGE_TWIN}"
    )))
    .bind(b[0])
    .bind(b[1])
    .bind(b[2])
    .bind(b[3])
    .fetch_one(pool)
    .await
}

/// Every itinerary in the box `b`, for the iPhone app to keep and answer the map, the lists and an itinerary's page
/// with no network: its card, grades and summary, its extent [w, s, e, n], and its detailed line, or the track of
/// its best outing with a card saying whose (`own` false), as `/api/doc` gives them. The best documented first.
// shortcut: 6,000 routes at most (about the busiest 2° of the Alps), to send several areas once some are refused.
pub async fn area_routes(pool: &PgPool, b: Bbox) -> sqlx::Result<Value> {
    sqlx::query_scalar(built(format!(
        "SELECT coalesce(json_agg(json_build_object('card', {CARD}, 'ratings', ratings, 'summary', summary,
            'rank', rank, 'box', json_build_array((bbox[1])[0], (bbox[1])[1], (bbox[0])[0], (bbox[0])[1]),
            'line', coalesce(line, track), 'own', {OWN}, 'line_from', from_card)), '[]'::json)
         FROM (SELECT docs.*, t.line AS track,
                      CASE WHEN docs.line IS NULL AND t.id IS NOT NULL THEN jsonb_build_object('kind', t.kind, 'id', t.id, 'title', t.title,
                          'author', t.author, 'date', t.date_start, 'license', t.license, 'url', t.url) END AS from_card
               FROM docs LEFT JOIN docs t ON t.source = docs.source AND t.kind = 'outing' AND t.id = docs.line_from
                                         AND t.line IS NOT NULL
               WHERE docs.kind = 'route' AND docs.bbox && box(point($1, $2), point($3, $4))
               ORDER BY docs.rank DESC LIMIT 6000) docs"
    )))
    .bind(b[0])
    .bind(b[1])
    .bind(b[2])
    .bind(b[3])
    .fetch_one(pool)
    .await
}

/// The places to sleep nearest the point, the nearest first however far, with who keeps each hut.
pub async fn stays_near(pool: &PgPool, lon: f64, lat: f64, limit: i64) -> sqlx::Result<Value> {
    sqlx::query_scalar(built(format!(
        "SELECT coalesce(json_agg({PLACE}::jsonb || jsonb_build_object('warden', warden, {SEASON}) ORDER BY d),
                         '[]'::json) FROM (
           SELECT *, power((lon - $1) * cos(radians($2)), 2) + power(lat - $2, 2) AS d FROM places
           WHERE kind IN {STAYS} AND twin IS NULL ORDER BY d LIMIT {limit}) places {REFUGE_TWIN}"
    )))
    .bind(lon)
    .bind(lat)
    .fetch_one(pool)
    .await
}

/// What the map's crags are filtered by, every value checked (`api.rs`). A crag whose pages do not say what a
/// filter asks is left out by it, as a route without a grade is by a grade.
#[derive(Default)]
pub struct CragFilter {
    /// A route at most this hard.
    pub rock_max: Option<String>,
    /// Its altitude, in metres.
    pub emin: Option<i32>,
    pub emax: Option<i32>,
    /// A face, a style, or a best month among these (`Facts`).
    pub faces: Option<Vec<String>>,
    pub styles: Option<Vec<String>>,
    pub month: Option<String>,
    /// At most this many minutes on foot from the car.
    pub walk: Option<i32>,
    /// A topo book named, safe at the foot for children, sheltered from rain.
    pub topo: bool,
    pub kids: bool,
    pub rain: bool,
}

/// The best twin of another source a Camptocamp crag has, the one whose name reads most alike: its name, page and
/// facts, as `twin_name`, `twin_url` and `twin_facts`.
const TWIN: &str = "LEFT JOIN LATERAL (
        SELECT t.name AS twin_name, t.url AS twin_url, t.crag_facts AS twin_facts FROM places t
        WHERE places.source = 'c2c' AND t.twin = places.id AND t.kind = 'climbing_outdoor' AND t.crag_facts IS NOT NULL
        ORDER BY similarity(t.search, places.search) DESC LIMIT 1) best_twin ON true";

/// A crag's facts beside `TWIN`: its own, and its twin's where its own say nothing.
const FACTS: &str = "coalesce(twin_facts, '{}'::jsonb) || coalesce(crag_facts, '{}'::jsonb)";

/// The crags within 15 km of a crag, the nearest first, as places with how far they are (`metres`), the count
/// (`n`) and grades of their routes and their styles. Twins are left out, as on the map.
pub async fn crags_near(pool: &PgPool, source: &str, id: i64, lon: f64, lat: f64) -> sqlx::Result<Value> {
    let metres = "111195 * sqrt(power((lon - $3) * cos(radians($4)), 2) + power(lat - $4, 2))";
    sqlx::query_scalar(built(format!(
        "SELECT coalesce(json_agg({PLACE}::jsonb || jsonb_build_object('metres', round(m), 'n', n,
                    'grade_min', lo, 'grade_max', hi, 'styles', facts->'styles') ORDER BY m), '[]'::json)
         FROM (SELECT * FROM (
                   SELECT places.*, {metres} AS m, {CRAG_ROUTES} AS n, {CRAG_MIN} AS lo, {CRAG_MAX} AS hi,
                          {FACTS} AS facts
                   FROM places {fill} {TWIN}
                   WHERE kind = 'climbing_outdoor' AND twin IS NULL AND NOT (source = $1 AND id = $2)
                     AND lat BETWEEN $4 - 0.135 AND $4 + 0.135 AND abs(lon - $3) * cos(radians($4)) < 0.135) c
               WHERE m < 15000 ORDER BY m LIMIT 12) p",
        fill = fill()
    )))
    .bind(source)
    .bind(id)
    .bind(lon)
    .bind(lat)
    .fetch_one(pool)
    .await
}

/// The crags in the box `b` ([w, s, e, n]) as GeoJSON, with what the map's crag marker shows: `n` routes, their
/// `grades` ("4c–8a") and the median `grade`, those `f` keeps (`CragFilter`). The best documented first.
pub async fn crags(pool: &PgPool, b: Bbox, f: CragFilter) -> sqlx::Result<Value> {
    let rock = format!("ARRAY['{}']", ROCK.join("','"));
    // Feature ids apart from those of /api/map (documents: Skitour's offset by 2e9 and 3e9, swisstopo's by 7e9,
    // Skitourenguru's by 8e9, the parks' by 9e9, SwitzerlandMobility's by 10e9, OpenStreetMap's by 11e9; crags.ts's
    // by 4e9), and apart for each source: their ids overlap.
    sqlx::query_scalar(built(format!(
        "SELECT json_build_object('type', 'FeatureCollection', 'features', coalesce(json_agg(json_build_object(
            'type', 'Feature',
            'id', CASE source WHEN 'c2c' THEN 5000000000 ELSE 6000000000 END + id,
            'geometry', json_build_object('type', 'Point', 'coordinates', json_build_array(lon, lat)),
            'properties', json_build_object('source', source, 'kind', 'crag', 'id', id, 'title', name,
                'activity', 'rock_climbing', 'grade', coalesce(grade_median, grade_max), 'rank', rank,
                'n', coalesce(crag_routes, 0),
                'grades', CASE WHEN grade_min = grade_max THEN grade_min ELSE concat_ws('–', grade_min, grade_max) END)
         )), '[]'::json))
         FROM (SELECT * FROM (
                   SELECT source, id, name, lon, lat, rank, elevation, grade_median, {CRAG_ROUTES} AS crag_routes,
                          {CRAG_MIN} AS grade_min, {CRAG_MAX} AS grade_max, {FACTS} AS facts
                   FROM places {fill} {TWIN}
                   WHERE kind = 'climbing_outdoor' AND twin IS NULL
                     AND lon BETWEEN $1 AND $3 AND lat BETWEEN $2 AND $4) crags
               WHERE ($5::text IS NULL OR array_position({rock}, grade_min) <= array_position({rock}, $5))
                 AND ($6::int IS NULL OR elevation >= $6) AND ($7::int IS NULL OR elevation <= $7)
                 AND ($8::text[] IS NULL OR facts->'faces' ?| $8)
                 AND ($9::text[] IS NULL OR facts->'styles' ?| $9)
                 AND ($10::text IS NULL OR facts->'months' ? $10)
                 AND ($11::int IS NULL OR (facts->'approach'->>0)::int <= $11)
                 AND (NOT $12 OR jsonb_array_length(facts->'topos') > 0)
                 AND (NOT $13 OR facts->>'kids' IN ('very_safe', 'safe'))
                 AND (NOT $14 OR facts->>'rain' IN ('partly_protected', 'protected', 'inside'))
               ORDER BY rank DESC, crag_routes DESC NULLS LAST LIMIT 3000) places",
        fill = fill()
    )))
    .bind(b[0])
    .bind(b[1])
    .bind(b[2])
    .bind(b[3])
    .bind(f.rock_max)
    .bind(f.emin)
    .bind(f.emax)
    .bind(f.faces)
    .bind(f.styles)
    .bind(f.month)
    .bind(f.walk)
    .bind(f.topo)
    .bind(f.kids)
    .bind(f.rain)
    .fetch_one(pool)
    .await
}

/// The routes with these ids that we hold, as cards, the best documented first.
pub async fn route_cards(pool: &PgPool, source: &str, ids: &[i64]) -> sqlx::Result<Value> {
    sqlx::query_scalar(built(format!(
        "SELECT coalesce(json_agg({CARD} ORDER BY rank DESC, id), '[]'::json) FROM docs WHERE source = $1 AND kind = 'route' AND id = ANY($2)"
    )))
    .bind(source)
    .bind(ids)
    .fetch_one(pool)
    .await
}

/// Skitour's topos up a place, as cards. Skitour gives a topo's start, not its summit, but names the summit
/// before a comma ("Tête Pelouse, Face S depuis la Giettaz"): a topo is the place's when that name reads like
/// the place's and it starts within 8 km.
/// shortcut: two places of one name within 8 km of a start both list its topo; keep the nearer if that is seen.
pub async fn skitour_topos(pool: &PgPool, name: &str, lon: f64, lat: f64) -> sqlx::Result<Value> {
    sqlx::query_scalar(built(format!(
        "SELECT coalesce(json_agg({CARD} ORDER BY rank DESC, id), '[]'::json) FROM docs
         WHERE source = 'skitour' AND kind = 'route'
           AND bbox && box(point($2 - 0.072 / cos(radians($3)), $3 - 0.072), point($2 + 0.072 / cos(radians($3)), $3 + 0.072))
           AND similarity(lower(unaccent(split_part(title, ',', 1))), lower(unaccent($1))) >= 0.6"
    )))
    .bind(name)
    .bind(lon)
    .bind(lat)
    .fetch_one(pool)
    .await
}

/// One document as a card, with its full line, its ratings and its whole summary; and whether the source has a
/// line for it that was never fetched.
pub async fn doc(pool: &PgPool, source: &str, kind: Kind, id: i64) -> sqlx::Result<Option<(Value, bool)>> {
    sqlx::query_as(built(format!(
        "SELECT {CARD}::jsonb || jsonb_build_object('line', line, 'ratings', ratings, 'summary', summary,
                    'line_by', (SELECT jsonb_build_object('author', author, 'link', link, 'license', license, 'at', at)
                                FROM proposed_lines WHERE id = docs.line_by)),
                line_available AND line_checked_at IS NULL
         FROM docs WHERE source = $1 AND kind = $2 AND id = $3"
    )))
    .bind(source)
    .bind(kind.as_str())
    .bind(id)
    .fetch_optional(pool)
    .await
}

/// Whether a route says enough for a page of its own in a search engine: two of its grade, ascent and top, and a
/// line, a text or an outing (`told`: how the query knows of one). The others stay on the map and in the app's
/// search: thousands of near-empty pages would weigh on the good ones.
fn worth(told: &str) -> String {
    format!(
        "(num_nonnulls(grade, height_diff_up, elevation_max) >= 2
          AND (line IS NOT NULL OR line_from IS NOT NULL OR summary IS NOT NULL OR {told}))"
    )
}

/// A route for its own page: what `doc` gives, every area it lies in, and whether search engines are offered it.
pub async fn route(pool: &PgPool, source: &str, id: i64) -> sqlx::Result<Option<(Value, bool)>> {
    let told = "EXISTS (SELECT 1 FROM docs o WHERE o.source = docs.source AND o.kind = 'outing'
                                                   AND o.routes @> ARRAY[docs.id])";
    sqlx::query_as(built(format!(
        "SELECT {CARD}::jsonb || jsonb_build_object('line', line, 'ratings', ratings, 'summary', summary, 'areas', areas),
                {}
         FROM docs WHERE source = $1 AND kind = 'route' AND id = $2",
        worth(told)
    )))
    .bind(source)
    .bind(id)
    .fetch_optional(pool)
    .await
}

/// The routes the sitemaps list, with the day of the last outing on each.
fn listed(select: &str) -> String {
    format!(
        "WITH told AS (SELECT o.source, r AS id, max(o.date_start) AS last FROM docs o, unnest(o.routes) r
                       WHERE o.kind = 'outing' GROUP BY 1, 2)
         SELECT {select} FROM docs LEFT JOIN told USING (source, id) WHERE kind = 'route' AND {}",
        worth("told.id IS NOT NULL")
    )
}

/// How many routes the sitemaps list.
pub async fn route_count(pool: &PgPool) -> sqlx::Result<i64> {
    sqlx::query_scalar(built(listed("count(*)"))).fetch_one(pool).await
}

/// A page of the sitemaps' routes, as (source, id, title, last outing), always in the same order.
pub async fn routes_page(
    pool: &PgPool,
    offset: i64,
    limit: i64,
) -> sqlx::Result<Vec<(String, i64, String, Option<NaiveDate>)>> {
    let sql = listed("source, id, title, told.last") + " ORDER BY source, id OFFSET $1 LIMIT $2";
    sqlx::query_as(built(sql)).bind(offset).bind(limit).fetch_all(pool).await
}

/// How many routes each activity has in each area ('' for those that name none): what the pages listing them
/// are made from.
pub async fn hubs(pool: &PgPool) -> sqlx::Result<Vec<(String, String, i64)>> {
    sqlx::query_as(
        "SELECT act, coalesce(area, ''), count(*)
         FROM docs CROSS JOIN unnest(activities) act LEFT JOIN unnest(areas) area ON true
         WHERE kind = 'route' GROUP BY 1, 2",
    )
    .fetch_all(pool)
    .await
}

/// The routes of these activities in these areas (none: those that name no area), by title: how many there are,
/// and the cards of one page.
pub async fn hub_routes(
    pool: &PgPool,
    activities: &[&str],
    areas: &[String],
    offset: i64,
    limit: i64,
) -> sqlx::Result<(i64, Value)> {
    // `&&` alone would find nothing for the empty list.
    let within = if areas.is_empty() { "areas = $2" } else { "areas && $2" };
    let of = format!("kind = 'route' AND activities && $1 AND {within}");
    sqlx::query_as(built(format!(
        "SELECT (SELECT count(*) FROM docs WHERE {of}),
                (SELECT coalesce(json_agg({CARD} ORDER BY title, source, id), '[]'::json)
                 FROM (SELECT * FROM docs WHERE {of} ORDER BY title, source, id OFFSET $3 LIMIT $4) docs)"
    )))
    .bind(activities)
    .bind(areas)
    .bind(offset)
    .bind(limit)
    .fetch_one(pool)
    .await
}

/// The routes nearest a point with one of these activities or more, but the one asked for: the nearest first.
pub async fn routes_near(
    pool: &PgPool,
    (source, id): (&str, i64),
    (lon, lat): (f64, f64),
    activities: &[&str],
    limit: i64,
) -> sqlx::Result<Value> {
    sqlx::query_scalar(built(format!(
        // The index gives the lines that pass nearest; of these, a week's traverse starting far away comes last.
        "WITH passing AS (SELECT * FROM docs WHERE kind = 'route' AND activities && $3 AND (source, id) <> ($4, $5)
                          ORDER BY bbox <-> point($1, $2) LIMIT $6 * 3)
         SELECT coalesce(json_agg({CARD} ORDER BY point(lon, lat) <-> point($1, $2)), '[]'::json)
         FROM (SELECT * FROM passing ORDER BY point(lon, lat) <-> point($1, $2) LIMIT $6) docs"
    )))
    .bind(lon)
    .bind(lat)
    .bind(activities)
    .bind(source)
    .bind(id)
    .bind(limit)
    .fetch_one(pool)
    .await
}

/// The card photo of these Camptocamp documents, as (id, photo, looked up). Ids not stored are left out.
pub async fn photos(
    pool: &PgPool,
    kind: Kind,
    ids: &[i64],
) -> sqlx::Result<Vec<(i64, Option<String>, bool)>> {
    sqlx::query_as(
        "SELECT id, photo, photo_checked_at IS NOT NULL FROM docs WHERE source = 'c2c' AND kind = $1 AND id = ANY($2)",
    )
    .bind(kind.as_str())
    .bind(ids)
    .fetch_all(pool)
    .await
}

/// A document's own line, when it is stored, and a card saying whose it is.
pub async fn line(pool: &PgPool, source: &str, kind: Kind, id: i64) -> sqlx::Result<Option<(Value, Value)>> {
    sqlx::query_as(
        "SELECT line, jsonb_build_object('kind', kind, 'id', id, 'title', title, 'author', author,
                    'date', date_start, 'license', license, 'url', url)
         FROM docs WHERE source = $1 AND kind = $2 AND id = $3 AND line IS NOT NULL",
    )
    .bind(source)
    .bind(kind.as_str())
    .bind(id)
    .fetch_optional(pool)
    .await
}

/// The line we already hold for a document that has none of its own, and a card saying whose it is: a
/// route's best outing track (`docs.line_from`, see `link_tracks`), an outing's route (when it was on one
/// route only), else that route's best outing track.
pub async fn borrowed_line(
    pool: &PgPool,
    source: &str,
    kind: Kind,
    id: i64,
) -> sqlx::Result<Option<(Value, Value)>> {
    sqlx::query_as(
        "WITH d AS (SELECT kind, line_from, CASE WHEN cardinality(routes) = 1 THEN routes[1] END AS route
                    FROM docs WHERE source = $1 AND kind = $2 AND id = $3),
              want (kind, id, step) AS (
                    SELECT 'outing', line_from, 1 FROM d WHERE kind = 'route'
          UNION ALL SELECT 'route', route, 1 FROM d WHERE kind = 'outing'
          UNION ALL SELECT 'outing', r.line_from, 2 FROM d JOIN docs r ON r.source = $1 AND r.kind = 'route' AND r.id = d.route
                    WHERE d.kind = 'outing')
         SELECT t.line, jsonb_build_object('kind', t.kind, 'id', t.id, 'title', t.title, 'author', t.author,
                    'date', t.date_start, 'license', t.license, 'url', t.url)
         FROM want JOIN docs t ON t.source = $1 AND t.kind = want.kind AND t.id = want.id
         WHERE t.line IS NOT NULL AND t.id <> $3 ORDER BY want.step LIMIT 1",
    )
    .bind(source)
    .bind(kind.as_str())
    .bind(id)
    .fetch_optional(pool)
    .await
}

/// A route without a line keeps this outing's track as its own (`line_from`), so the map draws it too.
pub async fn keep_line_from(pool: &PgPool, source: &str, route: i64, outing: i64) -> sqlx::Result<()> {
    sqlx::query(
        "UPDATE docs SET line_from = $3 WHERE source = $1 AND kind = 'route' AND id = $2 AND line IS NULL",
    )
    .bind(source)
    .bind(route)
    .bind(outing)
    .execute(pool)
    .await?;
    Ok(())
}

/// Up to five other itineraries (any source, same activity) whose line's extent covers this document's
/// point, the tightest first, as cards. None when there is none.
pub async fn lines_around(pool: &PgPool, source: &str, kind: Kind, id: i64) -> sqlx::Result<Option<Value>> {
    sqlx::query_scalar(built(format!(
        "SELECT json_agg({CARD} ORDER BY (kind = 'route') DESC, area(bbox)) FROM (
            SELECT t.* FROM docs d JOIN docs t ON t.bbox @> box(point(d.lon, d.lat), point(d.lon, d.lat))
            WHERE d.source = $1 AND d.kind = $2 AND d.id = $3 AND t.line IS NOT NULL AND t.activities && d.activities
            ORDER BY (t.kind = 'route') DESC, area(t.bbox) LIMIT 5) docs"
    )))
    .bind(source)
    .bind(kind.as_str())
    .bind(id)
    .fetch_one(pool)
    .await
}

/// A route as the planner weighs it (`plan::ways`): its card, the line drawn for it (its own, else the track
/// of its best outing, `line_from` then saying whose), whether its title names the place the trip goes to,
/// and the outings we hold on it.
pub struct Known {
    pub card: Value,
    pub line: Option<Value>,
    pub line_from: Option<Value>,
    pub named: bool,
    pub reports: i32,
    pub last_report: Option<NaiveDate>,
}

type KnownRow = (Value, Option<Value>, Option<Value>, bool, i32, Option<NaiveDate>);

/// The routes a trip may take: those whose line touches the start's box or the goal's, and those without a
/// line whose title has one of `goal_names` in it, in the wider box. The best documented first, 400 at most.
pub async fn routes_between(
    pool: &PgPool,
    reach: &Reach,
    goal_names: &[&str],
    activities: Option<Vec<String>>,
) -> sqlx::Result<Vec<Known>> {
    const HERE: &str =
        "(bbox && box(point($1, $2), point($3, $4)) OR bbox && box(point($5, $6), point($7, $8)))";
    const NAMED: &str = "EXISTS (SELECT FROM unnest($14::text[]) name
                                 WHERE lower(unaccent(title)) LIKE '%' || lower(unaccent(name)) || '%')";
    let side = |b: Option<Bbox>, i: usize| b.map(|b| b[i]);
    let rows: Vec<KnownRow> = sqlx::query_as(built(format!(
        "WITH near AS (
             SELECT source, id FROM docs WHERE kind = 'route' AND {HERE}
           UNION
             SELECT r.source, r.id FROM (SELECT source, id FROM docs
                                         WHERE kind = 'outing' AND line IS NOT NULL AND {HERE}) o
             JOIN docs r ON r.source = o.source AND r.kind = 'route' AND r.line_from = o.id
           UNION
             SELECT source, id FROM docs
             WHERE kind = 'route' AND line IS NULL AND line_from IS NULL
               AND bbox && box(point($10, $11), point($12, $13)) AND {NAMED})
         SELECT {CARD}, coalesce(line, track), CASE WHEN line IS NULL AND track IS NOT NULL THEN track_from END,
                {NAMED}, reports, last_report
         FROM (SELECT d.*, t.line AS track, o.reports, o.last_report,
                      jsonb_build_object('kind', t.kind, 'id', t.id, 'title', t.title, 'author', t.author,
                          'date', t.date_start, 'license', t.license, 'url', t.url) AS track_from
               FROM near JOIN docs d ON d.source = near.source AND d.kind = 'route' AND d.id = near.id
               LEFT JOIN docs t ON t.source = d.source AND t.kind = 'outing' AND t.id = d.line_from
               CROSS JOIN LATERAL (SELECT count(*)::int4 AS reports, max(date_start) AS last_report FROM docs
                                   WHERE source = d.source AND kind = 'outing' AND routes @> ARRAY[d.id]) o
               WHERE $9::text[] IS NULL OR d.activities && $9
               ORDER BY d.rank DESC, d.id LIMIT 400) docs"
    )))
    .bind(side(reach.start, 0))
    .bind(side(reach.start, 1))
    .bind(side(reach.start, 2))
    .bind(side(reach.start, 3))
    .bind(side(reach.goal, 0))
    .bind(side(reach.goal, 1))
    .bind(side(reach.goal, 2))
    .bind(side(reach.goal, 3))
    .bind(activities)
    .bind(side(reach.named, 0))
    .bind(side(reach.named, 1))
    .bind(side(reach.named, 2))
    .bind(side(reach.named, 3))
    .bind(goal_names.iter().map(|name| like_escaped(name)).collect::<Vec<_>>())
    .fetch_all(pool)
    .await?;
    let known = |(card, line, line_from, named, reports, last_report)| Known {
        card,
        line,
        line_from,
        named,
        reports,
        last_report,
    };
    Ok(rows.into_iter().map(known).collect())
}

/// The routes in the box `b` worth suggesting, the best documented first, 150 at most, as cards with how well
/// documented each is (`rank`, 0 to 4) and the outings we hold on it: how many (`reports`), the latest and its
/// conditions, and how many were done within a month of `month` (1 to 12; null when no month is given).
pub async fn ideas(
    pool: &PgPool,
    b: Bbox,
    activities: Option<Vec<String>>,
    month: Option<i32>,
    x: Extra,
) -> sqlx::Result<Value> {
    sqlx::query_scalar(built(format!(
        "SELECT coalesce(json_agg({CARD}::jsonb || jsonb_build_object('rank', rank, 'reports', o.reports,
                    'last_report', o.last_report, 'last_condition', o.last_condition, 'in_season', o.in_season)
                    ORDER BY rank DESC, id), '[]'::json)
         FROM (SELECT * FROM docs
               WHERE kind = 'route' AND bbox && box(point($1, $2), point($3, $4))
                 AND ($5::text[] IS NULL OR activities && $5)
                 {extra}
               ORDER BY rank DESC, id LIMIT 150) docs
         CROSS JOIN LATERAL (
             SELECT count(*)::int4 AS reports, max(date_start) AS last_report,
                    (array_agg(condition ORDER BY date_start DESC NULLS LAST))[1] AS last_condition,
                    -- December is next to January.
                    CASE WHEN $6::int IS NOT NULL THEN count(*) FILTER (
                        WHERE abs((extract(month FROM date_start)::int - $6 + 18) % 12 - 6) <= 1)::int4 END AS in_season
             FROM docs o WHERE o.source = docs.source AND o.kind = 'outing' AND o.routes @> ARRAY[docs.id]) o",
        extra = extra_sql(7)
    )))
    .bind(b[0])
    .bind(b[1])
    .bind(b[2])
    .bind(b[3])
    .bind(activities)
    .bind(month)
    .bind(x.dmin)
    .bind(x.dmax)
    .bind(x.emin)
    .bind(x.emax)
    .bind(x.asp)
    .bind(x.ski_max)
    .bind(x.hike_max)
    .bind(x.rock_max)
    .bind(x.alp_max)
    .bind(x.src)
    .bind(x.line)
    .fetch_one(pool)
    .await
}

/// Where each route (`routes`, by source and id) and place (`places`) is, how high it goes, and the latest outing
/// we hold on it: on the route, or for a place one whose extent comes within about a kilometre of it. Keyed as
/// the Saved tab names them, `{ "c2c/route/123": { lon, lat, top, last_report, last_condition } }`; the ones we
/// do not hold are left out.
pub async fn latest(
    pool: &PgPool,
    routes: (&[String], &[i64]),
    places: (&[String], &[i64]),
) -> sqlx::Result<Value> {
    sqlx::query_scalar(
        "SELECT coalesce(json_object_agg(k, json_build_object('lon', lon, 'lat', lat, 'top', top,
                    'last_report', last_report, 'last_condition', last_condition)), '{}'::json)
         FROM (SELECT d.source || '/route/' || d.id AS k, d.lon, d.lat, d.elevation_max AS top, o.*
               FROM unnest($1::text[], $2::bigint[]) w(source, id)
               JOIN docs d ON d.source = w.source AND d.kind = 'route' AND d.id = w.id
               LEFT JOIN LATERAL (
                   SELECT date_start AS last_report, condition AS last_condition FROM docs o
                   WHERE o.source = d.source AND o.kind = 'outing' AND o.routes @> ARRAY[d.id]
                   ORDER BY date_start DESC NULLS LAST LIMIT 1) o ON true
               UNION ALL
               SELECT p.source || '/place/' || p.id, p.lon, p.lat, p.elevation, o.*
               FROM unnest($3::text[], $4::bigint[]) w(source, id)
               JOIN places p ON p.source = w.source AND p.id = w.id
               LEFT JOIN LATERAL (
                   SELECT date_start AS last_report, condition AS last_condition FROM docs o
                   WHERE o.kind = 'outing'
                     AND o.bbox && box(point(p.lon - 0.013, p.lat - 0.009), point(p.lon + 0.013, p.lat + 0.009))
                   ORDER BY date_start DESC NULLS LAST LIMIT 1) o ON true) s",
    )
    .bind(routes.0)
    .bind(routes.1)
    .bind(places.0)
    .bind(places.1)
    .fetch_one(pool)
    .await
}

/// The routes of an area a trip of several days may follow: those with a line of their own that the filters
/// keep, the best documented first, each as a card with the outings we hold on it, and its line at ~30 m.
pub async fn trip_routes(
    pool: &PgPool,
    b: Bbox,
    activities: Option<Vec<String>>,
    x: Extra,
) -> sqlx::Result<Vec<(Value, Value)>> {
    sqlx::query_as(built(format!(
        "SELECT {CARD}::jsonb || jsonb_build_object('rank', rank, 'reports', (
                    SELECT count(*)::int4 FROM docs o
                    WHERE o.source = docs.source AND o.kind = 'outing' AND o.routes @> ARRAY[docs.id])),
                line_lo
         FROM (SELECT * FROM docs
               WHERE kind = 'route' AND line_lo IS NOT NULL AND bbox && box(point($1, $2), point($3, $4))
                 AND ($5::text[] IS NULL OR activities && $5)
                 {extra}
               ORDER BY rank DESC, id LIMIT 800) docs",
        extra = extra_sql(6)
    )))
    .bind(b[0])
    .bind(b[1])
    .bind(b[2])
    .bind(b[3])
    .bind(activities)
    .bind(x.dmin)
    .bind(x.dmax)
    .bind(x.emin)
    .bind(x.emax)
    .bind(x.asp)
    .bind(x.ski_max)
    .bind(x.hike_max)
    .bind(x.rock_max)
    .bind(x.alp_max)
    .bind(x.src)
    .bind(x.line)
    .fetch_all(pool)
    .await
}

/// The latest outings we hold on a route, as cards, the newest first.
pub async fn outings_on(pool: &PgPool, source: &str, route: i64, limit: i64) -> sqlx::Result<Value> {
    sqlx::query_scalar(built(format!(
        "SELECT coalesce(json_agg({CARD} ORDER BY date_start DESC NULLS LAST, id DESC), '[]'::json)
         FROM (SELECT * FROM docs WHERE source = $1 AND kind = 'outing' AND routes @> ARRAY[$2::bigint]
               ORDER BY date_start DESC NULLS LAST, id DESC LIMIT $3) docs"
    )))
    .bind(source)
    .bind(route)
    .bind(limit)
    .fetch_one(pool)
    .await
}

/// How many of the outings we hold on a route were done in each month, January first.
pub async fn outing_months(pool: &PgPool, source: &str, route: i64) -> sqlx::Result<Vec<i64>> {
    sqlx::query_scalar(
        "SELECT array_agg(coalesce(c.n, 0) ORDER BY m)
         FROM generate_series(1, 12) m
         LEFT JOIN (SELECT extract(month FROM date_start)::int AS month, count(*) AS n FROM docs
                    WHERE source = $1 AND kind = 'outing' AND routes @> ARRAY[$2::bigint] GROUP BY 1) c ON c.month = m",
    )
    .bind(source)
    .bind(route)
    .fetch_one(pool)
    .await
}

/// Trailheads of the mountain index: those with the `linked` ids, else those within ~500 m of the point.
/// The nearest to the point first, four at most.
pub async fn parking(
    pool: &PgPool,
    linked: &[i64],
    lon: Option<f64>,
    lat: Option<f64>,
) -> sqlx::Result<Value> {
    sqlx::query_scalar(built(format!(
        "WITH a AS (SELECT {PLACE} AS p, id = ANY($1) AS linked, power((lon - $2) * cos(radians($3)), 2) + power(lat - $3, 2) AS d
                    FROM places
                    WHERE source = 'c2c' AND kind = 'access'
                      AND (id = ANY($1) OR (lat BETWEEN $3 - 0.0045 AND $3 + 0.0045 AND lon BETWEEN $2 - 0.0065 AND $2 + 0.0065)))
         SELECT coalesce(json_agg(p ORDER BY d), '[]'::json)
         FROM (SELECT p, d FROM a WHERE linked OR NOT EXISTS (SELECT 1 FROM a WHERE linked) ORDER BY d LIMIT 4) near"
    )))
    .bind(linked)
    .bind(lon)
    .bind(lat)
    .fetch_one(pool)
    .await
}

/// Where to leave the car for a place: the trailheads within ~500 m of where the lines of its `routes` start,
/// each with how many `starts` there, the most used first; with none, those within ~5 km of the place
/// (`starts` 0), the nearest first. Four at most.
pub async fn parking_for(pool: &PgPool, routes: &[i64], lon: f64, lat: f64) -> sqlx::Result<Value> {
    sqlx::query_scalar(built(format!(
        "WITH line AS (SELECT coalesce(r.line, o.line) AS l FROM docs r
                       LEFT JOIN docs o ON o.source = r.source AND o.kind = 'outing' AND o.id = r.line_from
                       WHERE r.source = 'c2c' AND r.kind = 'route' AND r.id = ANY($1)),
              start AS (SELECT (c->>0)::float8 AS lon, (c->>1)::float8 AS lat
                        FROM (SELECT CASE l->>'type' WHEN 'MultiLineString' THEN l->'coordinates'->0->0
                                     ELSE l->'coordinates'->0 END AS c FROM line) s
                        WHERE c IS NOT NULL),
              used AS (SELECT a.id, count(*) AS n FROM start CROSS JOIN LATERAL (
                         SELECT id FROM places WHERE source = 'c2c' AND kind = 'access'
                           AND lat BETWEEN start.lat - 0.0045 AND start.lat + 0.0045
                           AND lon BETWEEN start.lon - 0.0065 AND start.lon + 0.0065
                         ORDER BY power((lon - start.lon) * cos(radians(start.lat)), 2) + power(lat - start.lat, 2)
                         LIMIT 1) a
                       GROUP BY a.id),
              near AS (SELECT id, 0::bigint AS n FROM places
                       WHERE source = 'c2c' AND kind = 'access' AND NOT EXISTS (SELECT 1 FROM used)
                         AND lat BETWEEN $3 - 0.045 AND $3 + 0.045 AND lon BETWEEN $2 - 0.065 AND $2 + 0.065)
         SELECT coalesce(json_agg({PLACE}::jsonb || jsonb_build_object('starts', n) ORDER BY n DESC, d), '[]'::json)
         FROM (SELECT p.*, u.n, power((p.lon - $2) * cos(radians($3)), 2) + power(p.lat - $3, 2) AS d
               FROM (SELECT * FROM used UNION ALL SELECT * FROM near) u
               JOIN places p ON p.source = 'c2c' AND p.id = u.id
               ORDER BY u.n DESC, d LIMIT 4) places"
    )))
    .bind(routes)
    .bind(lon)
    .bind(lat)
    .fetch_one(pool)
    .await
}

// ---- Hike & fly ----

/// What a flying site is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SiteUse {
    Takeoff,
    Landing,
}

/// A take-off or a landing, as a source's sheet gives it (FFVL's sites, Camptocamp's waypoints).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FlyingSite {
    pub source: &'static str,
    pub id: i64,
    #[serde(skip)]
    pub usage: SiteUse,
    pub name: String,
    pub lon: f64,
    pub lat: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elevation: Option<i32>,
    /// The winds it takes, and those it does not, as the sectors they blow from: N, NE … NW.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub wind_ok: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub wind_bad: Vec<String>,
    /// The walk up from the valley, in the sheet's words.
    #[serde(skip)]
    pub walk: Option<String>,
    /// Minutes on foot from the nearest car park.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub minutes: Option<i32>,
    /// The flying area it belongs to: take-offs and landings that fly together (FFVL's terrain structure).
    #[serde(skip)]
    pub group: Option<i64>,
    /// Anything short of open to all, in the source's words (`actif_autorisation_systematique_requise`...).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    pub url: String,
}

/// A walk up to a take-off (`hikefly` table), whole, as `sync hikefly` rebuilds it.
#[derive(Debug, PartialEq)]
pub struct HikeFly {
    pub source: &'static str,
    pub id: i64,
    pub name: String,
    /// The take-off, or the top of the walk when no take-off is on record there.
    pub lon: f64,
    pub lat: f64,
    pub line: Option<(Value, Bbox)>,
    /// The route's facts as `walked_routes` gives them, and the sheet's words for the walk (`text`).
    pub walk: Value,
    pub takeoff: Option<FlyingSite>,
    pub landing: Option<FlyingSite>,
    pub flights: i32,
    pub url: String,
    pub license: String,
}

/// A Camptocamp route someone walked before a flight: its id, title, point, own line, the track of an outing on
/// it when it has none, its facts for `hikefly.walk`, how many outings on it say paragliding, its page and licence.
pub type Walked = (i64, String, f64, f64, Option<Value>, Option<Value>, Value, i32, String, String);

/// The Camptocamp routes that outings saying paragliding were on, and those with the `linked` ids (the routes up a
/// take-off waypoint).
pub async fn walked_routes(pool: &PgPool, linked: &[i64]) -> Result<Vec<Walked>> {
    Ok(sqlx::query_as(
        "WITH flown AS (
            SELECT r, count(*)::int AS n FROM docs, unnest(routes) r
            WHERE source = 'c2c' AND kind = 'outing' AND activities @> '{paragliding}' GROUP BY r)
         SELECT d.id, d.title, d.lon, d.lat, d.line, t.line,
                jsonb_strip_nulls(jsonb_build_object('route', d.id, 'up', d.height_diff_up, 'top', d.elevation_max,
                    'grade', d.grade, 'activities', d.activities, 'areas', d.areas[1:2],
                    'track_of', CASE WHEN t.id IS NOT NULL THEN jsonb_build_object('id', t.id, 'title', t.title,
                        'author', t.author, 'date', t.date_start, 'license', t.license, 'url', t.url) END)),
                coalesce(f.n, 0), d.url, d.license
         FROM docs d
         LEFT JOIN flown f ON f.r = d.id
         LEFT JOIN docs t ON d.line IS NULL AND t.source = 'c2c' AND t.kind = 'outing' AND t.id = d.line_from
                          AND t.line IS NOT NULL
         WHERE d.source = 'c2c' AND d.kind = 'route' AND (f.r IS NOT NULL OR d.id = ANY($1))",
    )
    .bind(linked)
    .fetch_all(pool)
    .await?)
}

/// Camptocamp's paragliding take-offs and landings in the mountain index, as (id, kind, name, lon, lat, altitude,
/// page).
pub async fn flying_places(
    pool: &PgPool,
) -> Result<Vec<(i64, String, String, f64, f64, Option<i32>, String)>> {
    Ok(sqlx::query_as(
        "SELECT id, kind, name, lon, lat, elevation, url FROM places
         WHERE source = 'c2c' AND kind IN ('paragliding_takeoff', 'paragliding_landing') ORDER BY id",
    )
    .fetch_all(pool)
    .await?)
}

/// Camptocamp outings that say paragliding whose page was never read: their list record does not say which route
/// they were on.
pub async fn flights_to_read(pool: &PgPool) -> Result<Vec<i64>> {
    Ok(sqlx::query_scalar(
        "SELECT id FROM docs
         WHERE source = 'c2c' AND kind = 'outing' AND activities @> '{paragliding}' AND routes IS NULL
           AND line_checked_at IS NULL
         ORDER BY date_start DESC NULLS LAST LIMIT 100",
    )
    .fetch_all(pool)
    .await?)
}

/// Every walk, in place of the ones stored: they are rebuilt whole.
pub async fn save_hikefly(pool: &PgPool, walks: &[HikeFly]) -> Result<()> {
    let mut tx = pool.begin().await?;
    sqlx::query("DELETE FROM hikefly").execute(&mut *tx).await?;
    for w in walks {
        let [west, south, east, north] = w.line.as_ref().map_or([w.lon, w.lat, w.lon, w.lat], |(_, b)| *b);
        sqlx::query(
            "INSERT INTO hikefly (source, id, name, lon, lat, bbox, line, walk, takeoff, landing, flights, url, license)
             VALUES ($1, $2, $3, $4, $5, box(point($6, $7), point($8, $9)), $10, $11, $12, $13, $14, $15, $16)",
        )
        .bind(w.source)
        .bind(w.id)
        .bind(&w.name)
        .bind(w.lon)
        .bind(w.lat)
        .bind(west)
        .bind(south)
        .bind(east)
        .bind(north)
        .bind(w.line.as_ref().map(|(g, _)| g))
        .bind(&w.walk)
        .bind(w.takeoff.as_ref().map(sqlx::types::Json))
        .bind(w.landing.as_ref().map(sqlx::types::Json))
        .bind(w.flights)
        .bind(&w.url)
        .bind(&w.license)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// What a walk's card and its line on the map need.
const WALK: &str = "jsonb_build_object('source', source, 'id', id, 'name', name, 'lon', lon, 'lat', lat,
    'up', walk->'up', 'top', walk->'top', 'grade', walk->'grade', 'areas', walk->'areas', 'flights', flights,
    'takeoff', takeoff->>'name', 'takeoff_alt', takeoff->'elevation', 'landing_alt', landing->'elevation',
    'has_line', line IS NOT NULL, 'sheet', walk ? 'text')";

/// The walks in the box `b` ([w, s, e, n]) as GeoJSON: the line of each, or its take-off when it has none. The
/// most flown first.
pub async fn hikefly_map(pool: &PgPool, b: Bbox) -> sqlx::Result<Value> {
    sqlx::query_scalar(built(format!(
        "SELECT json_build_object('type', 'FeatureCollection', 'features', coalesce(json_agg(json_build_object(
            'type', 'Feature', 'id', n,
            'geometry', coalesce(line, jsonb_build_object('type', 'Point', 'coordinates', jsonb_build_array(lon, lat))),
            'properties', {WALK}) ORDER BY n), '[]'::json))
         FROM (SELECT *, row_number() OVER (ORDER BY flights DESC, takeoff IS NOT NULL DESC, line IS NOT NULL DESC, id) AS n
               FROM hikefly WHERE bbox && box(point($1, $2), point($3, $4)) ORDER BY n LIMIT 500) w"
    )))
    .bind(b[0])
    .bind(b[1])
    .bind(b[2])
    .bind(b[3])
    .fetch_one(pool)
    .await
}

/// One walk, whole, with the latest outings that say paragliding on its route or around its take-off (1.5 km),
/// as cards: the trip reports.
pub async fn hikefly(pool: &PgPool, source: &str, id: i64) -> sqlx::Result<Option<Value>> {
    sqlx::query_scalar(built(format!(
        "SELECT {WALK} || jsonb_build_object('line', w.line, 'walk', w.walk, 'takeoff', w.takeoff,
                'landing', w.landing, 'url', w.url, 'license', w.license,
                'reports', (SELECT coalesce(json_agg({CARD} ORDER BY date_start DESC NULLS LAST, id DESC), '[]'::json)
                    FROM (SELECT * FROM docs
                          WHERE source = 'c2c' AND kind = 'outing' AND activities @> '{{paragliding}}'
                            AND (routes @> ARRAY[(w.walk->>'route')::bigint]
                                 OR (lat BETWEEN w.lat - 0.0135 AND w.lat + 0.0135
                                     AND abs(lon - w.lon) * cos(radians(w.lat)) < 0.0135))
                          ORDER BY date_start DESC NULLS LAST, id DESC LIMIT 12) docs))
         FROM hikefly w WHERE w.source = $1 AND w.id = $2"
    )))
    .bind(source)
    .bind(id)
    .fetch_optional(pool)
    .await
}

pub async fn ping(pool: &PgPool) -> sqlx::Result<()> {
    sqlx::query("SELECT 1").execute(pool).await.map(drop)
}

// ---- The admin page ----
// Each reads, none writes. The API keeps their answer a minute.

/// Per source and kind (`kinds`): how many documents, how many have a line (their own or an outing's), how many
/// lines are still to fetch, how many have a photo, how many were stored in the last day and week, and the
/// newest outing. Per day and source (`stored`): the documents last stored in the last 14 days.
///
/// The one read of the whole table (`updated_at` has no index), done once: grouped by day as well, then added
/// up. It may take past a visitor's 10 s while a sync writes beside it, so it has 25, inside the API's 30.
pub async fn admin_docs(pool: &PgPool) -> sqlx::Result<Value> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET LOCAL statement_timeout = '25s'").execute(&mut *tx).await?;
    let docs = sqlx::query_scalar(
        "WITH g AS (
            SELECT source, kind, updated_at::date AS day, count(*) AS docs, count(line) AS lines,
                   count(line_from) AS borrowed, count(photo) AS photos,
                   count(*) FILTER (WHERE line_available AND line_checked_at IS NULL) AS lines_todo,
                   count(*) FILTER (WHERE updated_at > now() - interval '1 day') AS last_day,
                   count(*) FILTER (WHERE updated_at > now() - interval '7 days') AS last_week,
                   max(updated_at) AS stored, max(date_start) FILTER (WHERE date_start <= current_date) AS newest
            FROM docs GROUP BY 1, 2, 3)
         SELECT json_build_object(
            'kinds', (SELECT coalesce(json_agg(k ORDER BY source, kind), '[]'::json) FROM (
                SELECT source, kind, sum(docs)::bigint AS docs, sum(lines)::bigint AS lines,
                       sum(borrowed)::bigint AS borrowed, sum(lines_todo)::bigint AS lines_todo,
                       sum(photos)::bigint AS photos, sum(last_day)::bigint AS day, sum(last_week)::bigint AS week,
                       max(stored) AS stored, max(newest) AS newest
                FROM g GROUP BY 1, 2) k),
            'stored', (SELECT coalesce(json_agg(s ORDER BY day, source), '[]'::json) FROM (
                SELECT day, source, sum(docs)::bigint AS n FROM g WHERE day >= current_date - 13 GROUP BY 1, 2) s))",
    )
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(docs)
}

/// What is new, read through indexes: the outings of the last 30 days per day and source (`days`, by the day
/// people were out), the latest of them (`outings`), and the newest itineraries of each source by their number
/// there (`routes`), as cards.
pub async fn admin_latest(pool: &PgPool) -> sqlx::Result<Value> {
    sqlx::query_scalar(built(format!(
        "SELECT json_build_object(
            'days', (SELECT coalesce(json_agg(o ORDER BY day, source), '[]'::json) FROM (
                SELECT date_start AS day, source, count(*) AS n FROM docs
                WHERE kind = 'outing' AND date_start > current_date - 30 AND date_start <= current_date
                GROUP BY 1, 2) o),
            'outings', (SELECT coalesce(json_agg(l), '[]'::json) FROM (
                SELECT updated_at AS stored, {CARD} AS card FROM docs
                WHERE kind = 'outing' AND date_start <= current_date
                ORDER BY date_start DESC, updated_at DESC LIMIT 12) l),
            'routes', (SELECT coalesce(json_agg(l ORDER BY l.card->>'source', (l.card->>'id')::bigint DESC), '[]'::json) FROM (
                (SELECT updated_at AS stored, {CARD} AS card FROM docs
                 WHERE source = 'c2c' AND kind = 'route' ORDER BY id DESC LIMIT 6)
                UNION ALL
                (SELECT updated_at AS stored, {CARD} AS card FROM docs
                 WHERE source = 'skitour' AND kind = 'route' ORDER BY id DESC LIMIT 6)) l))"
    )))
    .fetch_one(pool)
    .await
}

/// Per source and kind of place: how many, how many crags had their page read, how many are another
/// source's twin, and when one was last stored.
pub async fn admin_places(pool: &PgPool) -> sqlx::Result<Value> {
    sqlx::query_scalar(
        "SELECT coalesce(json_agg(p ORDER BY source, places DESC), '[]'::json) FROM (
            SELECT source, kind, count(*) AS places, count(crag_read_at) AS read, count(twin) AS twins,
                   max(updated_at) AS stored
            FROM places GROUP BY source, kind) p",
    )
    .fetch_one(pool)
    .await
}

/// The database itself and what is kept beside the documents: Postgres, its tables, the last migration, the
/// sync's state and last runs (`run.<job>`, written by `main::sync`), the sync running now if one holds the
/// lock, and how many messages and roadmap cards there are. The messages themselves stay out.
pub async fn admin_database(pool: &PgPool) -> sqlx::Result<Value> {
    sqlx::query_scalar(built(format!(
        "SELECT json_build_object(
            'version', current_setting('server_version'),
            'bytes', pg_database_size(current_database()),
            'started', pg_postmaster_start_time(),
            'connections', (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()),
            'migration', (SELECT json_build_object('version', version, 'description', description, 'at', installed_on)
                          FROM _sqlx_migrations ORDER BY version DESC LIMIT 1),
            'tables', (SELECT coalesce(json_agg(json_build_object(
                            'name', relname, 'rows', n_live_tup, 'bytes', pg_total_relation_size(relid))
                            ORDER BY pg_total_relation_size(relid) DESC), '[]'::json)
                       FROM pg_stat_user_tables WHERE schemaname = 'public'),
            'runs', (SELECT coalesce(json_agg(value::jsonb || jsonb_build_object('job', substr(key, 5), 'finished', updated_at)
                                              ORDER BY key), '[]'::json)
                     FROM sync_state WHERE key LIKE 'run.%'),
            'state', (SELECT coalesce(json_agg(json_build_object('key', key, 'value', left(value, 160), 'at', updated_at)
                                               ORDER BY key), '[]'::json)
                      FROM sync_state WHERE key NOT LIKE 'run.%'),
            'running', (SELECT json_build_object('since', a.backend_start, 'state', a.state,
                                                 'query', left(a.query, 240), 'query_since', a.query_start)
                        FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
                        -- pg_locks lists every database of the cluster, and a branch's copy runs its own syncs.
                        WHERE l.locktype = 'advisory' AND l.granted AND a.datname = current_database()
                          AND l.classid = 0 AND l.objid = {SYNC_LOCK} AND l.objsubid = 1
                        LIMIT 1),
            'feedback', (SELECT json_build_object(
                             'total', count(*), 'inbox', count(*) FILTER (WHERE card IS NULL AND NOT set_aside),
                             'week', count(*) FILTER (WHERE at > now() - interval '7 days'), 'last', max(at))
                         FROM feedback),
            'cards', (SELECT coalesce(json_object_agg(lane, n), '{{}}'::json)
                      FROM (SELECT lane, count(*) AS n FROM cards GROUP BY lane) c))"
    )))
    .fetch_one(pool)
    .await
}

// ---- What people send ----

/// A message from the Feedback sheet, checked by the API.
pub struct Feedback {
    pub message: String,
    pub email: Option<String>,
    pub page: Option<String>,
    pub agent: Option<String>,
}

/// Keeps a message from the Feedback sheet; false once a hundred came in the last hour, so a script cannot
/// fill the table.
pub async fn add_feedback(pool: &PgPool, f: &Feedback) -> sqlx::Result<bool> {
    let added = sqlx::query(
        "INSERT INTO feedback (message, email, page, agent)
         SELECT $1, $2, $3, $4
         WHERE (SELECT count(*) FROM feedback WHERE at > now() - interval '1 hour') < 100",
    )
    .bind(&f.message)
    .bind(&f.email)
    .bind(&f.page)
    .bind(&f.agent)
    .execute(pool)
    .await?;
    Ok(added.rows_affected() == 1)
}

// ---- The public roadmap ----

/// A lane of the roadmap, from an idea to shipped.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lane {
    Idea,
    Planned,
    Doing,
    Done,
}

impl Lane {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Idea => "idea",
            Self::Planned => "planned",
            Self::Doing => "doing",
            Self::Done => "done",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        [Self::Idea, Self::Planned, Self::Doing, Self::Done].into_iter().find(|l| l.as_str() == name)
    }
}

/// A card as the owner writes it; `position` orders it within its lane.
pub struct Card {
    pub lane: Lane,
    pub title: String,
    pub body: String,
    pub position: f64,
}

/// Every card, each with how many messages were filed on it (what the board shows as "asked").
pub async fn board(pool: &PgPool) -> sqlx::Result<Value> {
    sqlx::query_scalar(
        "SELECT coalesce(json_agg(json_build_object(
                    'id', id, 'lane', lane, 'title', title, 'body', body, 'position', position, 'moved', moved_at,
                    'asked', (SELECT count(*) FROM feedback WHERE card = cards.id))
                ORDER BY position, id), '[]'::json)
         FROM cards",
    )
    .fetch_one(pool)
    .await
}

/// The messages not filed yet, newest first: the owner's inbox.
pub async fn inbox(pool: &PgPool) -> sqlx::Result<Value> {
    sqlx::query_scalar(
        "SELECT coalesce(json_agg(json_build_object(
                    'id', id, 'at', at, 'message', message, 'email', email, 'page', page, 'agent', agent)
                ORDER BY at DESC), '[]'::json)
         FROM (SELECT * FROM feedback WHERE card IS NULL AND NOT set_aside ORDER BY at DESC LIMIT 200) f",
    )
    .fetch_one(pool)
    .await
}

/// Adds a card and files the message `from` on it, if given. Gives the card's id.
pub async fn add_card(pool: &PgPool, c: &Card, from: Option<i64>) -> sqlx::Result<i64> {
    sqlx::query_scalar(
        "WITH c AS (INSERT INTO cards (lane, title, body, position) VALUES ($1, $2, $3, $4) RETURNING id),
              f AS (UPDATE feedback SET card = (SELECT id FROM c) WHERE id = $5)
         SELECT id FROM c",
    )
    .bind(c.lane.as_str())
    .bind(&c.title)
    .bind(&c.body)
    .bind(c.position)
    .bind(from)
    .fetch_one(pool)
    .await
}

/// Rewrites a card; false when there is none. `moved_at` changes only with the lane.
pub async fn save_card(pool: &PgPool, id: i64, c: &Card) -> sqlx::Result<bool> {
    let saved = sqlx::query(
        "UPDATE cards SET moved_at = CASE WHEN lane = $2 THEN moved_at ELSE now() END,
                          lane = $2, title = $3, body = $4, position = $5
         WHERE id = $1",
    )
    .bind(id)
    .bind(c.lane.as_str())
    .bind(&c.title)
    .bind(&c.body)
    .bind(c.position)
    .execute(pool)
    .await?;
    Ok(saved.rows_affected() == 1)
}

pub async fn delete_card(pool: &PgPool, id: i64) -> sqlx::Result<bool> {
    let deleted = sqlx::query("DELETE FROM cards WHERE id = $1").bind(id).execute(pool).await?;
    Ok(deleted.rows_affected() == 1)
}

/// Files a message on a card, or sets it aside when `card` is None; false when there is no such message.
pub async fn file_feedback(pool: &PgPool, id: i64, card: Option<i64>) -> sqlx::Result<bool> {
    let filed = sqlx::query("UPDATE feedback SET card = $2, set_aside = $2 IS NULL WHERE id = $1")
        .bind(id)
        .bind(card)
        .execute(pool)
        .await?;
    Ok(filed.rows_affected() == 1)
}

/// Forgets what people wrote more than twelve months ago, as /about/ tells them it does. A message filed on
/// a card keeps its row, emptied, so the card still counts it; the others go. Returns how many were forgotten.
pub async fn forget_old_feedback(db: &mut PgConnection) -> Result<u64> {
    let emptied = sqlx::query(
        "UPDATE feedback SET message = '', email = NULL, page = NULL, agent = NULL
         WHERE at < now() - interval '12 months' AND card IS NOT NULL AND message <> ''",
    )
    .execute(&mut *db)
    .await?;
    let gone = sqlx::query("DELETE FROM feedback WHERE at < now() - interval '12 months' AND card IS NULL")
        .execute(&mut *db)
        .await?;
    // A line proposed keeps its credit, not the address it was sent from; a contribution too.
    let lines = sqlx::query(
        "UPDATE proposed_lines SET email = NULL WHERE at < now() - interval '12 months' AND email IS NOT NULL",
    )
    .execute(&mut *db)
    .await?;
    let sent = sqlx::query(
        "UPDATE contributions SET email = NULL WHERE at < now() - interval '12 months' AND email IS NOT NULL",
    )
    .execute(&mut *db)
    .await?;
    Ok(emptied.rows_affected() + gone.rows_affected() + lines.rows_affected() + sent.rows_affected())
}

// ---- Lines proposed for routes without one ----

/// A line someone sends for a route, as the API checked it.
pub struct Proposal {
    pub source: String,
    pub route: i64,
    pub line: Value,
    pub line_lo: Option<Value>,
    pub bbox: Bbox,
    pub drawn: bool,
    pub author: Option<String>,
    pub email: Option<String>,
    pub link: Option<String>,
    pub note: Option<String>,
    pub license: &'static str,
}

/// The route a line is proposed for: where it stands, and whether it has a line of its own.
pub async fn proposed_for(pool: &PgPool, source: &str, id: i64) -> sqlx::Result<Option<(f64, f64, bool)>> {
    sqlx::query_as(
        "SELECT lon, lat, line IS NOT NULL FROM docs WHERE source = $1 AND kind = 'route' AND id = $2",
    )
    .bind(source)
    .bind(id)
    .fetch_optional(pool)
    .await
}

/// Keeps a proposed line for the owner to read; false once fifty came in the last hour, so a script cannot fill
/// the table.
pub async fn add_proposal(pool: &PgPool, p: &Proposal) -> sqlx::Result<bool> {
    let added = sqlx::query(
        "INSERT INTO proposed_lines (source, route, line, line_lo, bbox, drawn, author, email, link, note, license)
         SELECT $1, $2, $3, $4, box(point($5, $6), point($7, $8)), $9, $10, $11, $12, $13, $14
         WHERE (SELECT count(*) FROM proposed_lines WHERE at > now() - interval '1 hour') < 50",
    )
    .bind(&p.source)
    .bind(p.route)
    .bind(&p.line)
    .bind(&p.line_lo)
    .bind(p.bbox[0])
    .bind(p.bbox[1])
    .bind(p.bbox[2])
    .bind(p.bbox[3])
    .bind(p.drawn)
    .bind(&p.author)
    .bind(&p.email)
    .bind(&p.link)
    .bind(&p.note)
    .bind(p.license)
    .execute(pool)
    .await?;
    Ok(added.rows_affected() == 1)
}

/// The lines waiting for the owner, oldest first, each with its route's title and activity, and whether the
/// route has drawn a line of its own since.
pub async fn proposals(pool: &PgPool) -> sqlx::Result<Value> {
    sqlx::query_scalar(
        "SELECT coalesce(json_agg(json_build_object(
                    'id', p.id, 'at', p.at, 'source', p.source, 'route', p.route, 'title', d.title,
                    'activity', d.activities[1], 'line', p.line, 'drawn', p.drawn, 'author', p.author, 'email', p.email,
                    'link', p.link, 'note', p.note, 'license', p.license, 'has_line', d.line IS NOT NULL)
                ORDER BY p.at), '[]'::json)
         FROM (SELECT * FROM proposed_lines WHERE state = 'new' ORDER BY at LIMIT 50) p
         LEFT JOIN docs d ON d.source = p.source AND d.kind = 'route' AND d.id = p.route",
    )
    .fetch_one(pool)
    .await
}

/// Accepts a line waiting for the owner, which becomes its route's line unless the route has one by now, or
/// refuses it. False when no such line waits.
pub async fn judge_proposal(pool: &PgPool, id: i64, accept: bool) -> sqlx::Result<bool> {
    let judged: i64 = sqlx::query_scalar(
        "WITH p AS (UPDATE proposed_lines SET state = CASE WHEN $2 THEN 'accepted' ELSE 'refused' END
                    WHERE id = $1 AND state = 'new' RETURNING *),
              d AS (UPDATE docs SET line = p.line, line_lo = p.line_lo, bbox = p.bbox, line_by = p.id FROM p
                    WHERE $2 AND docs.source = p.source AND docs.kind = 'route' AND docs.id = p.route
                      AND docs.line IS NULL)
         SELECT count(*) FROM p",
    )
    .bind(id)
    .bind(accept)
    .fetch_one(pool)
    .await?;
    Ok(judged == 1)
}

// ---- Routes and outings people send ----

/// The source of the documents people sent here and the owner published.
pub const OWN_SOURCE: &str = "rimaye";

/// A route or an outing someone sends, as the API checked it.
pub struct Contribution {
    pub kind: Kind,
    pub title: String,
    pub activity: String,
    pub day: Option<NaiveDate>,
    pub summary: Option<String>,
    pub condition: Option<String>,
    pub grade: Option<String>,
    pub ratings: Value,
    pub top: Point,
    pub line: Value,
    pub line_lo: Option<Value>,
    pub bbox: Bbox,
    pub elevation_max: Option<i32>,
    pub height_diff_up: Option<i32>,
    pub author: Option<String>,
    pub email: Option<String>,
    pub license: &'static str,
}

/// Keeps a contribution for the owner to read and gives its id; None once fifty came in the last hour, so a script
/// cannot fill the table.
pub async fn add_contribution(pool: &PgPool, c: &Contribution) -> sqlx::Result<Option<i64>> {
    sqlx::query_scalar(
        "INSERT INTO contributions (kind, title, activity, day, summary, condition, grade, ratings, lon, lat, line,
             line_lo, bbox, elevation_max, height_diff_up, author, email, license)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, box(point($13, $14), point($15, $16)), $17, $18,
                $19, $20, $21
         WHERE (SELECT count(*) FROM contributions WHERE at > now() - interval '1 hour') < 50
         RETURNING id",
    )
    .bind(c.kind.as_str())
    .bind(&c.title)
    .bind(&c.activity)
    .bind(c.day)
    .bind(&c.summary)
    .bind(&c.condition)
    .bind(&c.grade)
    .bind(&c.ratings)
    .bind(c.top.0)
    .bind(c.top.1)
    .bind(&c.line)
    .bind(&c.line_lo)
    .bind(c.bbox[0])
    .bind(c.bbox[1])
    .bind(c.bbox[2])
    .bind(c.bbox[3])
    .bind(c.elevation_max)
    .bind(c.height_diff_up)
    .bind(&c.author)
    .bind(&c.email)
    .bind(c.license)
    .fetch_optional(pool)
    .await
}

/// new, accepted or refused; None when there is no such contribution.
pub async fn contribution_state(pool: &PgPool, id: i64) -> sqlx::Result<Option<String>> {
    sqlx::query_scalar("SELECT state FROM contributions WHERE id = $1").bind(id).fetch_optional(pool).await
}

/// What waits for the owner, oldest first, then the last twenty published, to take one down.
pub async fn contributions(pool: &PgPool) -> sqlx::Result<Value> {
    sqlx::query_scalar(
        "SELECT coalesce(json_agg(json_build_object(
                    'id', id, 'at', at, 'kind', kind, 'title', title, 'activity', activity, 'day', day,
                    'text', summary, 'condition', condition, 'grade', grade, 'line', line, 'top', elevation_max,
                    'up', height_diff_up, 'author', author, 'email', email, 'state', state)
                ORDER BY state DESC, CASE state WHEN 'new' THEN id ELSE -id END), '[]'::json)
         FROM (SELECT * FROM contributions WHERE state = 'new'
               UNION ALL (SELECT * FROM contributions WHERE state = 'accepted' ORDER BY id DESC LIMIT 20)) c",
    )
    .fetch_one(pool)
    .await
}

/// Publishes a contribution waiting for the owner: a document of our own source, in the massif of the nearest
/// Camptocamp route. False when no such contribution waits.
pub async fn publish_contribution(pool: &PgPool, id: i64) -> sqlx::Result<bool> {
    let done = sqlx::query(
        "WITH c AS (UPDATE contributions SET state = 'accepted' WHERE id = $1 AND state = 'new' RETURNING *),
              a AS (SELECT coalesce((SELECT d.areas FROM docs d
                        WHERE d.source = 'c2c' AND d.kind = 'route' AND cardinality(d.areas) > 0
                          AND d.bbox && box(point(c.lon - 0.05, c.lat - 0.05), point(c.lon + 0.05, c.lat + 0.05))
                        ORDER BY (d.lon - c.lon) ^ 2 + (d.lat - c.lat) ^ 2 LIMIT 1), '{}') AS areas FROM c)
         INSERT INTO docs (source, kind, id, title, lang, summary, activities, areas, lon, lat, bbox, line_available,
             line, line_lo, line_checked_at, elevation_max, height_diff_up, grade, ratings, date_start, condition,
             quality, rank, author, license, url, search)
         SELECT $2, c.kind, c.id, c.title, 'fr', c.summary, ARRAY[c.activity], a.areas, c.lon, c.lat, c.bbox, true,
             c.line, c.line_lo, now(), c.elevation_max, c.height_diff_up, c.grade, c.ratings, c.day, c.condition,
             'fine', $3, c.author, c.license, $4 || c.kind || '/' || c.id,
             lower(unaccent(c.title || ' ' || array_to_string(a.areas, ' ')))
         FROM c, a",
    )
    .bind(id)
    .bind(OWN_SOURCE)
    .bind(quality_rank(Some("fine")))
    .bind(format!("{}/?doc={OWN_SOURCE}/", crate::page::SITE))
    .execute(pool)
    .await?;
    Ok(done.rows_affected() == 1)
}

/// Refuses a contribution that waits, or takes down one already published. False when there is neither.
pub async fn refuse_contribution(pool: &PgPool, id: i64) -> sqlx::Result<bool> {
    let refused: i64 = sqlx::query_scalar(
        "WITH c AS (UPDATE contributions SET state = 'refused' WHERE id = $1 AND state <> 'refused' RETURNING id),
              d AS (DELETE FROM docs USING c WHERE docs.source = $2 AND docs.id = c.id)
         SELECT count(*) FROM c",
    )
    .bind(id)
    .bind(OWN_SOURCE)
    .fetch_one(pool)
    .await?;
    Ok(refused == 1)
}

// ---- What the language model answered ----

/// An answer kept under `key`, while it is still good.
pub async fn model_answer(pool: &PgPool, key: &str) -> sqlx::Result<Option<Value>> {
    sqlx::query_scalar("SELECT answer FROM model_answers WHERE key = $1 AND good_until > now()")
        .bind(key)
        .fetch_optional(pool)
        .await
}

/// Keeps an answer for `hours`, in place of the one kept before, and drops the answers no longer good.
pub async fn keep_model_answer(pool: &PgPool, key: &str, answer: &Value, hours: i32) -> sqlx::Result<()> {
    sqlx::query(
        "WITH gone AS (DELETE FROM model_answers WHERE good_until < now())
         INSERT INTO model_answers (key, answer, good_until) VALUES ($1, $2, now() + make_interval(hours => $3))
         ON CONFLICT (key) DO UPDATE
         SET answer = EXCLUDED.answer, made_at = now(), good_until = EXCLUDED.good_until",
    )
    .bind(key)
    .bind(answer)
    .bind(hours)
    .execute(pool)
    .await?;
    Ok(())
}

/// What the model's calls cost since midnight and since the first of the month (UTC), in millionths of a dollar.
pub async fn model_spent(pool: &PgPool) -> sqlx::Result<(i64, i64)> {
    sqlx::query_as(
        "SELECT coalesce(sum(micros) FILTER (
                    WHERE at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'), 0)::bigint,
                coalesce(sum(micros), 0)::bigint
         FROM model_calls WHERE at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'",
    )
    .fetch_one(pool)
    .await
}

/// One call to the model, with the tokens it read and wrote and what they cost.
pub async fn add_model_call(
    pool: &PgPool,
    feature: &str,
    model: &str,
    (input, output): (i64, i64),
    micros: i64,
    code: i64,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO model_calls (feature, model, input_tokens, output_tokens, micros, code)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(feature)
    .bind(model)
    .bind(input)
    .bind(output)
    .bind(micros)
    .bind(code)
    .execute(pool)
    .await?;
    Ok(())
}

/// A new access code for `who`, given once: only its hash is kept. 80 bits from the database's strong random
/// source, as four groups of five hex digits.
pub async fn add_access_code(pool: &PgPool, who: &str) -> sqlx::Result<String> {
    let code: String = sqlx::query_scalar(
        "SELECT upper(left(encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex'), 20))",
    )
    .fetch_one(pool)
    .await?;
    sqlx::query("INSERT INTO access_codes (hash, who) VALUES (sha256(convert_to($1, 'UTF8')), $2)")
        .bind(&code)
        .bind(who)
        .execute(pool)
        .await?;
    Ok(code)
}

/// The access code `code` (as `api::code_key` writes it) is, while it is not taken back; it is marked used.
pub async fn use_access_code(pool: &PgPool, code: &str) -> sqlx::Result<Option<i64>> {
    sqlx::query_scalar(
        "UPDATE access_codes SET used_at = now()
         WHERE hash = sha256(convert_to($1, 'UTF8')) AND revoked_at IS NULL RETURNING id",
    )
    .bind(code)
    .fetch_optional(pool)
    .await
}

/// Every access code, the newest first: for whom, when it was made, last used and taken back, and what the
/// model cost under it this month (UTC).
pub async fn access_codes(pool: &PgPool) -> sqlx::Result<Value> {
    sqlx::query_scalar(
        "SELECT coalesce(json_agg(json_build_object('id', c.id, 'who', c.who, 'made_at', c.made_at,
                    'used_at', c.used_at, 'revoked_at', c.revoked_at, 'month_micros', coalesce(m.micros, 0))
                ORDER BY c.id DESC), '[]'::json)
         FROM access_codes c LEFT JOIN (
             SELECT code, sum(micros)::bigint AS micros FROM model_calls
             WHERE at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' GROUP BY code) m
           ON m.code = c.id",
    )
    .fetch_one(pool)
    .await
}

/// Takes an access code back: false when there is none such still given.
pub async fn revoke_access_code(pool: &PgPool, id: i64) -> sqlx::Result<bool> {
    let r = sqlx::query("UPDATE access_codes SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(r.rows_affected() == 1)
}

/// The model's calls of the last 30 days, per day and feature: how many, and what they cost.
pub async fn admin_model(pool: &PgPool) -> sqlx::Result<Value> {
    sqlx::query_scalar(
        "SELECT coalesce(json_agg(d ORDER BY day DESC, feature), '[]'::json) FROM (
            SELECT (at AT TIME ZONE 'UTC')::date AS day, feature, count(*) AS calls, sum(micros)::bigint AS micros
            FROM model_calls WHERE at > now() - interval '30 days' GROUP BY 1, 2) d",
    )
    .fetch_one(pool)
    .await
}

/// The latest outings we hold on a route as the confidence reading is told them: when, the conditions its
/// author rated, the snow. No text: an outing's words are its author's (CC BY-NC-ND).
pub async fn outings_rated(pool: &PgPool, source: &str, route: i64, limit: i64) -> sqlx::Result<Value> {
    sqlx::query_scalar(
        "SELECT coalesce(json_agg(json_build_object('date', date_start, 'condition', condition,
                    'snow_quality', ratings->>'snow_quality', 'snow_quantity', ratings->>'snow_quantity')
                ORDER BY date_start DESC NULLS LAST, id DESC), '[]'::json)
         FROM (SELECT * FROM docs WHERE source = $1 AND kind = 'outing' AND routes @> ARRAY[$2::bigint]
               ORDER BY date_start DESC NULLS LAST, id DESC LIMIT $3) docs",
    )
    .bind(source)
    .bind(route)
    .bind(limit)
    .fetch_one(pool)
    .await
}

/// An avalanche a warning service recorded (`avalanches` table), at the point it started from.
#[derive(Debug, Clone, PartialEq)]
pub struct Avalanche {
    pub id: String,
    pub day: NaiveDate,
    pub lon: f64,
    pub lat: f64,
    /// How far the point may be off, in metres, when the source says.
    pub within_m: Option<i32>,
    pub elevation: Option<i32>,
    /// N, NE ... NW.
    pub aspect: Option<String>,
    pub place: Option<String>,
    /// People caught, None when not known.
    pub caught: Option<i32>,
    pub dead: Option<i32>,
    pub url: String,
}

/// A source's avalanches, in place of the ones stored: each source is read whole.
pub async fn save_avalanches(pool: &PgPool, source: &str, list: &[Avalanche]) -> Result<()> {
    let mut tx = pool.begin().await?;
    sqlx::query("DELETE FROM avalanches WHERE source = $1").bind(source).execute(&mut *tx).await?;
    for a in list {
        sqlx::query(
            "INSERT INTO avalanches (source, id, day, lon, lat, within_m, elevation, aspect, place, caught, dead, url)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT DO NOTHING",
        )
        .bind(source)
        .bind(&a.id)
        .bind(a.day)
        .bind(a.lon)
        .bind(a.lat)
        .bind(a.within_m)
        .bind(a.elevation)
        .bind(&a.aspect)
        .bind(&a.place)
        .bind(a.caught)
        .bind(a.dead)
        .bind(&a.url)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// The avalanches in the box `b` ([w, s, e, n]) as GeoJSON points, the latest first.
pub async fn avalanches(pool: &PgPool, b: Bbox) -> sqlx::Result<Value> {
    sqlx::query_scalar(
        "SELECT json_build_object('type', 'FeatureCollection', 'features', coalesce(json_agg(json_build_object(
            'type', 'Feature',
            'geometry', json_build_object('type', 'Point', 'coordinates', json_build_array(lon, lat)),
            'properties', json_build_object('source', source, 'day', day, 'within', within_m,
                'elevation', elevation, 'aspect', aspect, 'place', place, 'caught', caught, 'dead', dead, 'url', url))
            ORDER BY day DESC), '[]'::json))
         FROM (SELECT * FROM avalanches WHERE lon BETWEEN $1 AND $3 AND lat BETWEEN $2 AND $4
               ORDER BY day DESC LIMIT 6000) a",
    )
    .bind(b[0])
    .bind(b[1])
    .bind(b[2])
    .bind(b[3])
    .fetch_one(pool)
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extra_sql_numbers_its_parameters() {
        let sql = extra_sql(10);
        assert!(sql.contains("$10::int") && sql.contains("$20::bool") && !sql.contains("$21"));
        assert!(sql.contains("'6a','6a+'") && sql.contains("'D','D+'"));
    }

    #[test]
    fn a_searched_word_has_no_wildcards() {
        assert_eq!(like_escaped(r"40%_pente\nord"), r"40\%\_pente\\nord");
        assert_eq!(like_escaped("Vélan"), "Vélan");
    }

    /// The crags of a box, every filter set at once, and one crag's page, still prepare and answer.
    #[tokio::test]
    #[ignore = "needs the local database"]
    async fn crags_answer_with_every_filter_and_a_crag_page_with_its_facts() {
        let pool = local().await;
        let f = CragFilter {
            rock_max: Some("6a".into()),
            emin: Some(200),
            emax: Some(2500),
            faces: Some(vec!["S".into()]),
            styles: Some(vec!["single".into()]),
            month: Some("jul".into()),
            walk: Some(30),
            topo: true,
            kids: true,
            rain: true,
        };
        let all = crags(&pool, [5.5, 45.0, 7.0, 46.5], CragFilter::default()).await.unwrap();
        let some = crags(&pool, [5.5, 45.0, 7.0, 46.5], f).await.unwrap();
        let n = |v: &Value| v["features"].as_array().unwrap().len();
        assert!(n(&all) > n(&some), "the filters keep fewer crags than none");
        let id = all["features"][0]["properties"]["id"].as_i64().unwrap();
        let source = all["features"][0]["properties"]["source"].as_str().unwrap().to_string();
        let p = place(&pool, &source, id).await.unwrap().unwrap();
        let near = crags_near(&pool, &source, id, p["lon"].as_f64().unwrap(), p["lat"].as_f64().unwrap())
            .await
            .unwrap();
        let near = near.as_array().unwrap();
        assert!(near.iter().all(|c| c["metres"].as_f64().unwrap() < 15000.0 && c["id"] != id), "{near:?}");
    }

    /// The local database, or a branch's copy of it (`DATABASE_URL`, as the server reads it).
    async fn local() -> PgPool {
        let url = std::env::var("DATABASE_URL").unwrap_or_else(|_| "postgres://localhost/versant".into());
        PgPool::connect(&url).await.unwrap()
    }

    /// A line accepted on the board is the route's until its source draws one; a source with none keeps it.
    #[tokio::test]
    #[ignore = "needs the local database, migrated"]
    async fn an_accepted_line_stays_until_the_source_draws_its_own() {
        let pool = local().await;
        let clean = || async {
            sqlx::query("DELETE FROM docs WHERE source = 'nowhere proposed'").execute(&pool).await.unwrap();
            sqlx::query("DELETE FROM proposed_lines WHERE source = 'nowhere proposed'")
                .execute(&pool)
                .await
                .unwrap();
        };
        clean().await;
        let line = |x: f64| serde_json::json!({ "type": "LineString", "coordinates": [[x, 45.0], [x + 0.01, 45.01]] });
        let mut route = Doc {
            source: "nowhere proposed",
            kind: Kind::Route,
            id: 7,
            version: 0,
            title: "x".into(),
            lang: None,
            summary: None,
            activities: vec![],
            areas: vec![],
            lon: 6.0,
            lat: 45.0,
            bbox: [6.0, 45.0, 6.0, 45.0],
            line_available: false,
            line: Line::Fetched(None),
            line_lo: None,
            elevation_max: None,
            height_diff_up: None,
            grade: None,
            ratings: serde_json::json!({}),
            orientations: vec![],
            date_start: None,
            condition: None,
            quality: None,
            author: None,
            license: "x".into(),
            url: "x".into(),
            routes: None,
            photo: None,
        };
        upsert(&pool, &route).await.unwrap();
        let p = Proposal {
            source: "nowhere proposed".into(),
            route: 7,
            line: line(6.0),
            line_lo: None,
            bbox: [6.0, 45.0, 6.01, 45.01],
            drawn: true,
            author: Some("Lise".into()),
            email: None,
            link: None,
            note: None,
            license: "CC-BY-SA-4.0",
        };
        assert!(add_proposal(&pool, &p).await.unwrap());
        let waiting = proposals(&pool).await.unwrap();
        let id =
            waiting.as_array().unwrap().iter().find(|w| w["source"] == "nowhere proposed").unwrap()["id"]
                .as_i64();
        assert!(judge_proposal(&pool, id.unwrap(), true).await.unwrap());
        assert!(!judge_proposal(&pool, id.unwrap(), false).await.unwrap(), "judged once");
        let shown = || async { doc(&pool, "nowhere proposed", Kind::Route, 7).await.unwrap().unwrap().0 };
        assert_eq!(
            (shown().await["line"].clone(), shown().await["line_by"]["author"].clone()),
            (line(6.0), "Lise".into())
        );
        upsert(&pool, &route).await.unwrap();
        set_line(&pool, "nowhere proposed", Kind::Route, 7, None, None).await.unwrap();
        assert_eq!(shown().await["line"], line(6.0), "a source with no line keeps the one proposed");
        route.line = Line::Fetched(Some(line(7.0)));
        upsert(&pool, &route).await.unwrap();
        assert_eq!(
            (shown().await["line"].clone(), shown().await["line_by"].clone()),
            (line(7.0), Value::Null)
        );
        clean().await;
    }

    /// In a transaction that is never committed, with a source of its own.
    #[tokio::test]
    #[ignore = "needs the local database"]
    async fn documents_no_longer_listed_go_unless_too_many_seem_to() {
        let mut tx = local().await.begin().await.unwrap();
        let ids: Vec<i64> = (1..=40).collect();
        sqlx::query(
            "INSERT INTO docs (source, kind, id, title, lon, lat, bbox, license, url, search)
             SELECT 'no such source', 'outing', id, 'x', 0, 0, box(point(0, 0), point(0, 0)), 'x', 'x', 'x'
             FROM unnest($1::bigint[]) AS id",
        )
        .bind(&ids)
        .execute(&mut *tx)
        .await
        .unwrap();
        assert!(drop_unlisted(&mut tx, "no such source", Kind::Outing, &ids[..30]).await.is_err());
        assert_eq!(drop_unlisted(&mut tx, "no such source", Kind::Outing, &ids[..39]).await.unwrap(), 1);
        let left: i64 = sqlx::query_scalar("SELECT count(*) FROM docs WHERE source = 'no such source'")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        assert_eq!(left, 39);
    }

    /// In a transaction that is never committed: the local database keeps nothing of it.
    #[tokio::test]
    #[ignore = "needs the local database"]
    async fn feedback_older_than_a_year_is_forgotten_and_its_card_still_counts_it() {
        let mut tx = local().await.begin().await.unwrap();
        let card: i64 = sqlx::query_scalar(
            "INSERT INTO cards (lane, position, title) VALUES ('idea', 0, 'x') RETURNING id",
        )
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        let ids: Vec<i64> = sqlx::query_scalar(
            "INSERT INTO feedback (at, message, email, card) VALUES
                 (now() - interval '13 months', 'old, on no card', 'a@b.ch', NULL),
                 (now() - interval '13 months', 'old, on a card', 'a@b.ch', $1),
                 (now() - interval '11 months', 'recent', 'a@b.ch', NULL)
             RETURNING id",
        )
        .bind(card)
        .fetch_all(&mut *tx)
        .await
        .unwrap();
        assert!(forget_old_feedback(&mut tx).await.unwrap() >= 2);
        let left: Vec<(String, Option<String>, Option<i64>)> =
            sqlx::query_as("SELECT message, email, card FROM feedback WHERE id = ANY($1) ORDER BY id")
                .bind(&ids)
                .fetch_all(&mut *tx)
                .await
                .unwrap();
        assert_eq!(
            left,
            vec![(String::new(), None, Some(card)), ("recent".into(), Some("a@b.ch".into()), None)]
        );
    }

    /// Both search statements, with words and without, still prepare and answer.
    #[tokio::test]
    #[ignore = "needs the local database"]
    async fn search_finds_by_words_or_by_box() {
        let pool = local().await;
        let wanted = || Wanted {
            activities: None,
            kinds: vec![Kind::Route, Kind::Outing],
            since: None,
            extra: Extra {
                dmin: None,
                dmax: None,
                emin: None,
                emax: None,
                asp: None,
                ski_max: None,
                hike_max: None,
                rock_max: None,
                alp_max: None,
                src: None,
                line: None,
            },
        };
        let chamonix = Some([6.8, 45.85, 7.0, 45.95]);
        let named = search(&pool, "aiguille  du tour", None, Sort::Best, 5, wanted()).await.unwrap();
        assert!(named[0]["title"].as_str().unwrap().to_lowercase().contains("tour"), "{named}");
        let near = search(&pool, "", chamonix, Sort::Date, 5, wanted()).await.unwrap();
        assert_eq!(near.as_array().unwrap().len(), 5);
        let none = search(&pool, "%_%", chamonix, Sort::Random, 5, wanted()).await.unwrap();
        assert_eq!(none, serde_json::json!([]));
    }

    /// The ideas of a box, with a month and without, still prepare and answer within the grade asked.
    #[tokio::test]
    #[ignore = "needs the local database"]
    async fn ideas_keep_the_grade_asked_and_count_the_outings() {
        let pool = local().await;
        let extra = || Extra {
            dmin: None,
            dmax: None,
            emin: None,
            emax: None,
            asp: None,
            ski_max: None,
            hike_max: None,
            rock_max: Some("5c".into()),
            alp_max: None,
            src: None,
            line: None,
        };
        let aravis = [6.3, 45.7, 6.7, 46.0];
        let rock = || Some(vec!["rock_climbing".to_string()]);
        let july = ideas(&pool, aravis, rock(), Some(7), extra()).await.unwrap();
        let routes = july.as_array().unwrap();
        assert!(!routes.is_empty(), "no ideas in July: {july}");
        assert!(routes.iter().all(|r| r["in_season"].as_i64().unwrap() <= r["reports"].as_i64().unwrap()));
        let any_time = ideas(&pool, aravis, rock(), None, extra()).await.unwrap();
        assert!(any_time[0]["in_season"].is_null(), "{}", any_time[0]);
    }

    /// What the sync jobs ask still prepares and binds. Nothing is written: every statement that writes is
    /// given an id that does not exist.
    #[tokio::test]
    #[ignore = "needs the local database"]
    async fn sync_statements_run() {
        let pool = local().await;
        assert!(!exists(&pool, "skitour", Kind::Route, -1).await.unwrap());
        c2c_lines_to_fetch(&pool, &["skitouring"]).await.unwrap();
        c2c_heard_of_longest_ago(&pool).await.unwrap();
        skitour_lines_to_fetch(&pool).await.unwrap();
        set_line(&pool, "skitour", Kind::Route, -1, Some((serde_json::json!({}), [0.0; 4])), None)
            .await
            .unwrap();
        set_line(&pool, "skitour", Kind::Route, -1, None, None).await.unwrap();
        mark_line_gone(&pool, "skitour", Kind::Route, -1).await.unwrap();
        keep_line_from(&pool, "skitour", -1, -1).await.unwrap();
        assert_eq!(match_crags(&pool, "no such source").await.unwrap(), 0);
        assert_eq!(drop_places_but(&pool, "no such source", &[]).await.unwrap(), 0);
        assert_eq!(
            crag_review(&pool, "no such source", "no such key").await.unwrap()["crags"],
            serde_json::json!([])
        );
        crags_to_read(&pool, "no such source").await.unwrap();
        set_crag(&pool, "no such source", -1, &Crag::default()).await.unwrap();
        seasons_to_read(&pool, "no such source").await.unwrap();
        set_season(&pool, "no such source", -1, &[[615, 915]], Some(true)).await.unwrap();
        set_season(&pool, "no such source", -1, &[], None).await.unwrap();
    }

    /// A hut's page, the map's huts and the nearest ones carry when the hut is kept, its own or its Skitour twin's.
    #[tokio::test]
    #[ignore = "needs the local database"]
    async fn places_to_sleep_say_when_they_are_kept() {
        let pool = local().await;
        let near = stays_near(&pool, 6.73, 45.79, 5).await.unwrap();
        let first = &near.as_array().unwrap()[0];
        assert!(first.get("season").is_some() && first.get("winter_room").is_some(), "{first}");
        let map = stays(&pool, [6.6, 45.7, 6.9, 45.9]).await.unwrap();
        assert!(map["features"][0]["properties"].get("season").is_some(), "{map}");
        let hut = place(&pool, "c2c", 104_111).await.unwrap().unwrap(); // Refuge des Conscrits
        assert!(hut.get("season").is_some(), "{hut}");
    }

    /// The admin page's statements answer in the shape the page reads, and a sync holding the lock shows as running.
    #[tokio::test]
    #[ignore = "needs the local database"]
    async fn the_admin_page_reads_every_table() {
        let pool = local().await;
        let docs = admin_docs(&pool).await.unwrap();
        let kinds = docs["kinds"].as_array().unwrap();
        let c2c_routes = kinds.iter().find(|d| d["source"] == "c2c" && d["kind"] == "route");
        assert!(c2c_routes.is_some_and(|d| d["docs"].as_i64() > Some(0)), "{docs}");
        assert!(docs["stored"].is_array(), "{docs}");
        let latest = admin_latest(&pool).await.unwrap();
        assert!(latest["days"].is_array(), "{latest}");
        assert!(latest["outings"][0]["card"]["date"].is_string(), "{latest}");
        let routes = latest["routes"].as_array().unwrap();
        assert!(routes.iter().all(|r| r["card"]["kind"] == "route"), "{latest}");
        assert_eq!(routes.first().map(|r| &r["card"]["source"]), Some(&Value::from("c2c")), "{latest}");
        let places = admin_places(&pool).await.unwrap();
        assert!(!places.as_array().unwrap().is_empty(), "the local database has places");
        let db = admin_database(&pool).await.unwrap();
        assert!(db["tables"].as_array().unwrap().iter().any(|t| t["name"] == "docs"), "{db}");
        assert!(db["migration"]["version"].is_i64(), "{db}");
        // Another sync may hold the lock already: then there is nothing to take, and it shows anyway.
        let lock = sync_lock(&pool).await.unwrap();
        assert!(admin_database(&pool).await.unwrap()["running"]["since"].is_string());
        drop(lock);
    }

    /// What hike & fly reads still prepares and answers, and a walk's page has its trip reports once
    /// `sync hikefly` has filled the table.
    #[tokio::test]
    #[ignore = "needs the local database"]
    async fn hike_and_fly_statements_run() {
        let pool = local().await;
        flights_to_read(&pool).await.unwrap();
        flying_places(&pool).await.unwrap();
        walked_routes(&pool, &[-1]).await.unwrap();
        let walks = hikefly_map(&pool, [5.5, 45.0, 7.5, 46.5]).await.unwrap();
        if let Some(p) = walks["features"].as_array().and_then(|f| f.first()).map(|f| &f["properties"]) {
            let w = hikefly(&pool, p["source"].as_str().unwrap(), p["id"].as_i64().unwrap()).await.unwrap();
            assert!(w.unwrap()["reports"].is_array());
        }
        assert!(hikefly(&pool, "c2c", -1).await.unwrap().is_none());
    }

    /// A summit's page lists Skitour's topos up it, found by the name before their comma, not by where they start.
    #[tokio::test]
    #[ignore = "needs the local database"]
    async fn skitour_topos_are_found_by_their_summit_name() {
        let pool = local().await;
        // Tête Pelouse in the Aravis; another Tête Pelouse stands 20 km away, above Sixt.
        let topos = skitour_topos(&pool, "Tête Pelouse", 6.50944, 45.90917).await.unwrap();
        let topos = topos.as_array().unwrap();
        assert!(!topos.is_empty(), "Skitour has topos up Tête Pelouse");
        for t in topos {
            assert_eq!(t["source"], "skitour");
            assert!(t["title"].as_str().unwrap().starts_with("Tête Pelouse"), "{t}");
            assert!(!t["title"].as_str().unwrap().contains("Sixt"), "{t}");
        }
    }

    /// Skitour's topo list names no summit: a topo's top comes from what its outings name.
    #[tokio::test]
    #[ignore = "needs the local database"]
    async fn skitour_topos_take_the_summit_their_outings_name() {
        let pool = PgPool::connect("postgres://localhost/versant").await.unwrap();
        let mut tx = pool.begin().await.unwrap(); // rolled back when dropped: the test writes nothing
        sqlx::query(
            "UPDATE docs SET elevation_max = NULL WHERE source = 'skitour' AND kind = 'route' AND id = 2",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        skitour_tops_from_outings(&mut *tx).await.unwrap();
        let top: Option<i32> = sqlx::query_scalar(
            "SELECT elevation_max FROM docs WHERE source = 'skitour' AND kind = 'route' AND id = 2",
        )
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        // Col de la Balmette, Versant Est: 62 outings name 2667 m, two name another summit.
        assert_eq!(top, Some(2667));
    }

    /// The pack the iPhone app keeps for an area: every route carries what its offline answers read.
    #[tokio::test]
    #[ignore = "needs the local database"]
    async fn an_area_lists_its_routes_with_their_lines() {
        let pool = local().await;
        let routes = area_routes(&pool, [6.85, 45.85, 6.95, 45.95]).await.unwrap();
        let routes = routes.as_array().unwrap();
        assert!(!routes.is_empty(), "the Chamonix valley has routes");
        for r in routes {
            assert_eq!(r["card"]["kind"], "route");
            assert_eq!(r["box"].as_array().unwrap().len(), 4);
            assert_eq!(r["line"].is_null(), !r["card"]["has_line"].as_bool().unwrap());
        }
    }

    /// An avalanche saved is on the map of its box with what a tap shows, and goes when its source no longer
    /// lists it. Writes under a source of its own, and takes it away again.
    #[tokio::test]
    #[ignore = "needs the local database, migrated"]
    async fn avalanches_are_saved_per_source_and_read_by_box() {
        let pool = local().await;
        let a = Avalanche {
            id: "x".into(),
            day: NaiveDate::from_ymd_opt(2001, 2, 3).unwrap(),
            lon: -170.5,
            lat: -80.5,
            within_m: Some(100),
            elevation: Some(2450),
            aspect: Some("NE".into()),
            place: Some("Nowhere".into()),
            caught: Some(2),
            dead: Some(1),
            url: "https://example.org".into(),
        };
        save_avalanches(&pool, "test", std::slice::from_ref(&a)).await.unwrap();
        let map = avalanches(&pool, [-171.0, -81.0, -170.0, -80.0]).await.unwrap();
        save_avalanches(&pool, "test", &[]).await.unwrap();
        let p = &map["features"][0]["properties"];
        assert_eq!(map["features"][0]["geometry"]["coordinates"], serde_json::json!([-170.5, -80.5]));
        assert_eq!(
            (&p["day"], &p["aspect"], &p["caught"], &p["dead"]),
            (&"2001-02-03".into(), &"NE".into(), &2.into(), &1.into())
        );
        let empty = avalanches(&pool, [-171.0, -81.0, -170.0, -80.0]).await.unwrap();
        assert_eq!(empty["features"], serde_json::json!([]));
    }
}
