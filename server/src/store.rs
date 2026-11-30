//! Postgres, and the only file that writes SQL: the `docs` table (one row per route or outing, whatever the
//! source) and the `places` table, written by the sync jobs and read by the API.
use crate::geo::Bbox;
use crate::plan::Reach;
use anyhow::Result;
use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::Value;
use sqlx::{AssertSqlSafe, PgConnection, PgPool};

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

/// A crag's routes as its own page counts and grades them. Grades are on the `ROCK` scale.
#[derive(Debug, Default, PartialEq)]
pub struct Crag {
    pub routes: Option<i32>,
    pub grade_min: Option<String>,
    pub grade_max: Option<String>,
    pub grade_median: Option<String>,
}

/// Camptocamp crags whose page was never read, then those read over a month ago.
pub async fn crags_to_read(pool: &PgPool) -> Result<Vec<i64>> {
    Ok(sqlx::query_scalar(
        "SELECT id FROM places
         WHERE source = 'c2c' AND kind = 'climbing_outdoor'
           AND (crag_read_at IS NULL OR crag_read_at < now() - interval '30 days')
         ORDER BY crag_read_at NULLS FIRST, rank DESC
         LIMIT 100",
    )
    .fetch_all(pool)
    .await?)
}

pub async fn set_crag(pool: &PgPool, id: i64, c: &Crag) -> Result<()> {
    sqlx::query(
        "UPDATE places SET crag_routes = $2, grade_min = $3, grade_max = $4, grade_median = $5, crag_read_at = now()
         WHERE source = 'c2c' AND id = $1",
    )
    .bind(id)
    .bind(c.routes)
    .bind(&c.grade_min)
    .bind(&c.grade_max)
    .bind(&c.grade_median)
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
            -- A list record (no line) keeps the stored line and its extent until the detail is fetched again.
            bbox = CASE WHEN $18 OR docs.line IS NULL THEN EXCLUDED.bbox ELSE docs.bbox END,
            line_available = EXCLUDED.line_available,
            line = CASE WHEN $18 THEN EXCLUDED.line ELSE docs.line END,
            line_lo = CASE WHEN $18 THEN EXCLUDED.line_lo ELSE docs.line_lo END,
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

/// The lock that keeps the sync jobs one at a time, held for as long as the connection given back lives.
/// None when another sync holds it. The connection leaves the pool: back in it, it would keep the lock.
pub async fn sync_lock(pool: &PgPool) -> Result<Option<PgConnection>> {
    let mut conn = pool.acquire().await?;
    let locked: bool =
        sqlx::query_scalar("SELECT pg_try_advisory_lock(72420001)").fetch_one(&mut *conn).await?;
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
        "UPDATE docs SET line = $4, line_lo = $5, line_checked_at = now(),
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
    'photo', photo)";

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
                                         'skitour', count(*) FILTER (WHERE source = 'skitour')))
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
            'id', CASE source WHEN 'c2c' THEN id ELSE id + CASE kind WHEN 'route' THEN 2000000000 ELSE 3000000000 END END,
            'geometry', CASE WHEN $8 AND geom IS NOT NULL THEN geom
                             ELSE json_build_object('type', 'Point', 'coordinates', json_build_array(lon, lat))::jsonb END,
            'properties', json_build_object('source', source, 'kind', kind, 'id', id, 'title', title,
                'activity', activities[1], 'grade', grade, 'date', date_start, 'condition', condition,
                'rank', rank, 'line', geom IS NOT NULL, 'own', line IS NOT NULL, 'up', height_diff_up, 'top', elevation_max,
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
    // One condition per word, bound from $22 on: the trigram index answers `LIKE` one pattern at a time.
    let (score, matching) = if words.is_empty() {
        (
            "rank + CASE WHEN kind = 'outing' THEN 0 ELSE 1 END",
            "bbox && box(point($4, $5), point($6, $7))".into(),
        )
    } else {
        // Whole words and the exact phrase beat fragments ('tour' in 'Tournier').
        let score = "strict_word_similarity(q.text, search) * 4 + similarity(search, q.text) * 2
                     + CASE WHEN strpos(search, q.text) > 0 THEN 1.5 ELSE 0 END + rank * 0.15
                     + CASE WHEN kind = 'route' THEN 1 ELSE 0 END";
        let each = (22..22 + words.len()).map(|n| format!("search LIKE '%' || lower(unaccent(${n})) || '%'"));
        (score, each.collect::<Vec<_>>().join(" AND "))
    };
    let kinds = w.kind_names();
    let x = w.extra;
    let mut query = sqlx::query_scalar::<_, Value>(built(format!(
        "WITH q AS (SELECT lower(unaccent($1)) AS text)
         SELECT coalesce(json_agg({CARD} ORDER BY {order}), '[]'::json) FROM (
           -- A weighted draw: a document comes first with a chance proportional to rank + 1.
           SELECT docs.*, power(random(), 1.0 / (rank + 1)) AS draw,
                  {score}
                  + CASE WHEN $2::float8 IS NULL THEN 0
                         ELSE 1.5 / (1 + sqrt(power((lon - $2) * cos(radians($3)), 2) + power(lat - $3, 2)) * 111 / 25) END
                  + CASE WHEN kind = 'outing' AND date_start > now() - interval '30 days' THEN 0.5 ELSE 0 END AS score
           FROM docs, q
           WHERE {matching}
             AND ($8::text[] IS NULL OR activities && $8)
             AND kind = ANY($9)
             AND ($10::date IS NULL OR kind = 'route' OR date_start >= $10)
             {extra}
           ORDER BY {order}
           LIMIT {limit}) docs",
        extra = extra_sql(11)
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
/// is the twin of.
pub async fn place(pool: &PgPool, source: &str, id: i64) -> sqlx::Result<Option<Value>> {
    sqlx::query_scalar(built(format!(
        "SELECT {PLACE}::jsonb || jsonb_build_object('warden', warden, 'stay', coalesce(stay,
            (SELECT t.stay FROM places t WHERE places.source = 'c2c' AND t.source = 'skitour' AND t.twin = places.id
             LIMIT 1)))
         FROM places WHERE source = $1 AND id = $2"
    )))
    .bind(source)
    .bind(id)
    .fetch_optional(pool)
    .await
}

/// Places where one can spend the night.
const STAYS: &str = "('hut', 'gite', 'shelter', 'bivouac', 'camp_site', 'base_camp')";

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

/// The places to sleep in the box `b` ([w, s, e, n]) as GeoJSON, the best documented first, a Skitour refuge
/// left out when its Camptocamp twin is there.
pub async fn stays(pool: &PgPool, b: Bbox) -> sqlx::Result<Value> {
    // Skitour ids are offset, as in /api/map: both sources count from 1.
    sqlx::query_scalar(built(format!(
        "SELECT json_build_object('type', 'FeatureCollection', 'features', coalesce(json_agg(json_build_object(
            'type', 'Feature',
            'id', CASE source WHEN 'skitour' THEN 2000000000 + id ELSE id END,
            'geometry', json_build_object('type', 'Point', 'coordinates', json_build_array(lon, lat)),
            'properties', {PLACE}::jsonb || jsonb_build_object('warden', warden, 'rank', rank))
         ), '[]'::json))
         FROM (SELECT * FROM places
               WHERE kind IN {STAYS} AND twin IS NULL AND lon BETWEEN $1 AND $3 AND lat BETWEEN $2 AND $4
               ORDER BY rank DESC, routes DESC LIMIT 3000) places"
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
            'line', coalesce(line, track), 'own', line IS NOT NULL, 'line_from', from_card)), '[]'::json)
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
        "SELECT coalesce(json_agg({PLACE}::jsonb || jsonb_build_object('warden', warden) ORDER BY d), '[]'::json) FROM (
           SELECT *, power((lon - $1) * cos(radians($2)), 2) + power(lat - $2, 2) AS d FROM places
           WHERE kind IN {STAYS} AND twin IS NULL ORDER BY d LIMIT {limit}) p"
    )))
    .bind(lon)
    .bind(lat)
    .fetch_one(pool)
    .await
}

/// The crags in the box `b` ([w, s, e, n]) as GeoJSON, with what the map's crag marker shows: `n` routes, their
/// `grades` ("4c–8a") and the median `grade`. With `rock_max`, only crags that have a route that easy, so a
/// crag whose grades are unknown is left out, as a route without a grade is. The best documented first.
pub async fn crags(pool: &PgPool, b: Bbox, rock_max: Option<String>) -> sqlx::Result<Value> {
    let rock = format!("ARRAY['{}']", ROCK.join("','"));
    // Feature ids above those of /api/map (documents, Skitour's offset by 2e9 and 3e9, crags.ts's by 4e9).
    sqlx::query_scalar(built(format!(
        "SELECT json_build_object('type', 'FeatureCollection', 'features', coalesce(json_agg(json_build_object(
            'type', 'Feature',
            'id', 5000000000 + id,
            'geometry', json_build_object('type', 'Point', 'coordinates', json_build_array(lon, lat)),
            'properties', json_build_object('source', source, 'kind', 'crag', 'id', id, 'title', name,
                'activity', 'rock_climbing', 'grade', coalesce(grade_median, grade_max), 'rank', rank,
                'n', coalesce(crag_routes, 0),
                'grades', CASE WHEN grade_min = grade_max THEN grade_min ELSE concat_ws('–', grade_min, grade_max) END)
         )), '[]'::json))
         FROM (SELECT * FROM places
               WHERE kind = 'climbing_outdoor' AND lon BETWEEN $1 AND $3 AND lat BETWEEN $2 AND $4
                 AND ($5::text IS NULL OR array_position({rock}, grade_min) <= array_position({rock}, $5))
               ORDER BY rank DESC, crag_routes DESC NULLS LAST LIMIT 3000) places"
    )))
    .bind(b[0])
    .bind(b[1])
    .bind(b[2])
    .bind(b[3])
    .bind(rock_max)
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
        "SELECT {CARD}::jsonb || jsonb_build_object('line', line, 'ratings', ratings, 'summary', summary),
                line_available AND line_checked_at IS NULL
         FROM docs WHERE source = $1 AND kind = $2 AND id = $3"
    )))
    .bind(source)
    .bind(kind.as_str())
    .bind(id)
    .fetch_optional(pool)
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

pub async fn ping(pool: &PgPool) -> sqlx::Result<()> {
    sqlx::query("SELECT 1").execute(pool).await.map(drop)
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

    /// Both search statements, with words and without, still prepare and answer.
    #[tokio::test]
    #[ignore = "needs the local database"]
    async fn search_finds_by_words_or_by_box() {
        let pool = PgPool::connect("postgres://localhost/versant").await.unwrap();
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

    /// What the sync jobs ask still prepares and binds. Nothing is written: every statement that writes is
    /// given an id that does not exist.
    #[tokio::test]
    #[ignore = "needs the local database"]
    async fn sync_statements_run() {
        let pool = PgPool::connect("postgres://localhost/versant").await.unwrap();
        assert!(!exists(&pool, "skitour", Kind::Route, -1).await.unwrap());
        c2c_lines_to_fetch(&pool, &["skitouring"]).await.unwrap();
        skitour_lines_to_fetch(&pool).await.unwrap();
        set_line(&pool, "skitour", Kind::Route, -1, Some((serde_json::json!({}), [0.0; 4])), None)
            .await
            .unwrap();
        set_line(&pool, "skitour", Kind::Route, -1, None, None).await.unwrap();
        mark_line_gone(&pool, "skitour", Kind::Route, -1).await.unwrap();
        keep_line_from(&pool, "skitour", -1, -1).await.unwrap();
    }

    /// A summit's page lists Skitour's topos up it, found by the name before their comma, not by where they start.
    #[tokio::test]
    #[ignore = "needs the local database"]
    async fn skitour_topos_are_found_by_their_summit_name() {
        let pool = PgPool::connect("postgres://localhost/versant").await.unwrap();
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
        let pool = PgPool::connect("postgres://localhost/versant").await.unwrap();
        let routes = area_routes(&pool, [6.85, 45.85, 6.95, 45.95]).await.unwrap();
        let routes = routes.as_array().unwrap();
        assert!(!routes.is_empty(), "the Chamonix valley has routes");
        for r in routes {
            assert_eq!(r["card"]["kind"], "route");
            assert_eq!(r["box"].as_array().unwrap().len(), 4);
            assert_eq!(r["line"].is_null(), !r["card"]["has_line"].as_bool().unwrap());
        }
    }
}
