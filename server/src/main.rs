//! versant: serves the web app and its itinerary API, and syncs Camptocamp / Skitour / ClimbingAway / swisstopo /
//! Skitourenguru / the French parks / SwitzerlandMobility / OpenStreetMap's routes / OpenSkiMap's resorts into
//! Postgres.
//!
//!   versant serve                 web app + API on VERSANT_ADDR (default 127.0.0.1:8787)
//!   versant sync c2c-list         full import of routes and outings (first run, ~1 h)
//!   versant sync c2c-waypoints    the mountain index: summits, passes, huts, lakes (~10 min)
//!   versant sync c2c-lines        fetch missing lines for N minutes
//!   versant sync c2c-crags        each crag's route count and grades, from its own page (~40 min the first time)
//!   versant sync climbingaway     ClimbingAway's crags: new ones on the map, the others filling Camptocamp's gaps
//!   versant sync seasons          when each hut is kept, from its page (~20 min the first time, then monthly)
//!   versant sync hikefly          hike & fly: walks up to a take-off, from Camptocamp's outings and FFVL's sites
//!   versant sync swisstopo        the SAC's ski and snowshoe routes, from swisstopo's open data
//!   versant sync skitourenguru    France's ski routes, from Skitourenguru and the Petzl Foundation
//!   versant sync geotrek          the French parks' own hikes, from their open Geotrek catalogues
//!   versant sync schweizmobil     SwitzerlandMobility's signed hiking, mountain bike and snowshoe routes
//!   versant sync osm              OpenStreetMap's signed routes: via ferrata, walks, mountain bike, ski, snowshoes
//!   versant sync avalanches       the avalanches the warning services recorded: the SLF's accidents, Tyrol and Carinthia
//!   versant sync openskimap       the world's ski resorts: runs, lifts, heights, from OpenSkiMap's export
//!   versant sync cron             what the hourly timer runs: changes, lines for a while, crags, seasons, hike & fly, Skitour
mod answers;
mod anthropic;
mod api;
mod assistant;
mod avalanche;
mod brouter;
mod c2c;
mod climbingaway;
mod ffvl;
mod foto_webcam;
mod geo;
mod geotrek;
mod hikefly;
mod meteotrentino;
mod open_meteo;
mod opendata;
mod openskimap;
mod osm;
mod osm_routes;
mod page;
mod plan;
mod schweizmobil;
mod season;
mod skitour;
mod slf;
mod snow_stations;
mod south_tyrol;
mod store;
mod tirol;
mod trips;
mod trust;
mod visitors;
mod vogis;
mod webcams;
mod windy;
mod wish;

use anyhow::{Result, bail};
use clap::{Parser, Subcommand, ValueEnum};
use serde_json::{Value, json};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{Connection, PgConnection, PgPool};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::{Duration, Instant};
use store::Kind;
use tracing::{error, info};
use tracing_subscriber::EnvFilter;

#[derive(Parser)]
#[command(version, about)]
struct Cli {
    #[arg(long, env = "DATABASE_URL", default_value = "postgres://localhost/versant")]
    database_url: String,
    /// The key Skitour gives on a profile page. Without it the Skitour sync is left out.
    #[arg(long, env = "SKITOUR_KEY", hide_env_values = true, global = true)]
    skitour_key: Option<String>,
    /// Camptocamp's API. The functional tests give the address of a fake one.
    #[arg(long, env = "VERSANT_C2C_API", default_value = c2c::API, global = true)]
    c2c_api: String,
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Serve the web app and the API.
    Serve {
        #[arg(long, env = "VERSANT_ADDR", default_value = "127.0.0.1:8787")]
        addr: SocketAddr,
        #[arg(long, env = "VERSANT_WEB", default_value = "../deploy/dist/web")]
        web: PathBuf,
        /// What the owner types on the roadmap page to manage it (`openssl rand -hex 32`). Without it the
        /// roadmap can be read but not changed.
        #[arg(long, env = "VERSANT_OWNER_TOKEN", hide_env_values = true)]
        owner_token: Option<String>,
        /// The key of Anthropic's API (platform.claude.com), the language model. Without it an itinerary has
        /// no confidence reading, the search reads no sentence its own patterns miss, and there is no assistant.
        #[arg(long, env = "ANTHROPIC_API_KEY", hide_env_values = true)]
        anthropic_key: Option<String>,
        /// Anthropic's API. The functional tests give the address of a fake one.
        #[arg(long, env = "VERSANT_ANTHROPIC_API", default_value = anthropic::API)]
        anthropic_api: String,
        /// The key of Windy's Webcams API (api.windy.com/keys, free plan). Without it the Photos tool shows
        /// foto-webcam.eu's cameras and OpenStreetMap's webcam links, none of Windy's.
        #[arg(long, env = "WINDY_WEBCAMS_KEY", hide_env_values = true)]
        windy_key: Option<String>,
    },
    /// Import or refresh itineraries.
    Sync {
        #[command(subcommand)]
        job: Job,
    },
}

#[derive(Subcommand)]
enum Job {
    /// Every Camptocamp route and outing with a location (list data, no lines).
    C2cList {
        #[arg(long, value_enum, default_value_t = ListKind::All)]
        kind: ListKind,
    },
    /// The mountain index: every Camptocamp waypoint (summits, passes, huts, lakes...), ~10 minutes.
    C2cWaypoints,
    /// Missing Camptocamp lines, best documents first.
    C2cLines {
        #[arg(long, default_value_t = 30)]
        minutes: u64,
    },
    /// The count and grades of each crag's routes, from its own page: unread crags first, then monthly.
    C2cCrags {
        #[arg(long, default_value_t = 60)]
        minutes: u64,
    },
    /// Camptocamp documents changed since the last run.
    C2cChanges,
    /// ClimbingAway's crags (the list weekly), each paired with the Camptocamp crag it is, then their pages'
    /// counts and grades for `minutes`.
    Climbingaway {
        #[arg(long, default_value_t = 90)]
        minutes: u64,
    },
    /// When each hut is kept: Camptocamp's huts and gîtes from their pages, then Skitour's refuges from the notes
    /// stored with them. Those never read first, then each once a month.
    Seasons {
        #[arg(long, default_value_t = 30)]
        minutes: u64,
    },
    /// Hike & fly: the pages of paragliding outings for `minutes`, then every walk up to a take-off rebuilt from
    /// Camptocamp's routes and take-offs and FFVL's sites (the hourly job does it once a week).
    Hikefly {
        #[arg(long, default_value_t = 20)]
        minutes: u64,
    },
    /// Skitour refuges (weekly), topos, outings and GPX lines (needs SKITOUR_KEY).
    Skitour,
    /// The SAC's ski and snowshoe routes from swisstopo's open data (the hourly job: monthly).
    Swisstopo,
    /// France's ski routes from Skitourenguru and the Petzl Foundation (the hourly job: weekly).
    Skitourenguru,
    /// The French parks' own hikes from their open Geotrek catalogues (the hourly job: weekly). `--only`: one
    /// publisher, by its name there (ecrins, alpes-haute-provence, chemins-des-parcs, cevennes).
    Geotrek {
        #[arg(long)]
        only: Option<String>,
    },
    /// SwitzerlandMobility's signed hiking, mountain bike and snowshoe routes, from the Federal Roads Office's
    /// open data (the hourly job: monthly).
    Schweizmobil,
    /// OpenStreetMap's signed routes (the hourly job: a few minutes of the tiles not read this week). `--only`:
    /// one family (via-ferrata, via-ferrata-ways, ski, snowshoe, mtb, hike). `--due`: only the tiles not read
    /// this week.
    Osm {
        #[arg(long)]
        only: Option<String>,
        #[arg(long)]
        due: bool,
    },
    /// The avalanches the warning services recorded: the SLF's accidents since 1970 (the hourly job: monthly),
    /// Tyrol's and Carinthia's from avalanche.report (the hourly job: daily).
    Avalanches,
    /// The world's ski resorts from OpenSkiMap's export: runs by difficulty, lifts, heights (the hourly job:
    /// weekly).
    Openskimap,
    /// Hourly job: changes, then lines for `lines_minutes`, crags for a few minutes, then Skitour when a key is set.
    Cron {
        #[arg(long, default_value_t = 40)]
        lines_minutes: u64,
    },
}

impl Job {
    /// The job as it is typed after `versant sync`, which names its run on the admin page.
    const fn name(&self) -> &'static str {
        match self {
            Self::C2cList { .. } => "c2c-list",
            Self::C2cWaypoints => "c2c-waypoints",
            Self::C2cLines { .. } => "c2c-lines",
            Self::C2cCrags { .. } => "c2c-crags",
            Self::C2cChanges => "c2c-changes",
            Self::Climbingaway { .. } => "climbingaway",
            Self::Seasons { .. } => "seasons",
            Self::Hikefly { .. } => "hikefly",
            Self::Skitour => "skitour",
            Self::Swisstopo => "swisstopo",
            Self::Skitourenguru => "skitourenguru",
            Self::Geotrek { .. } => "geotrek",
            Self::Schweizmobil => "schweizmobil",
            Self::Osm { .. } => "osm",
            Self::Avalanches => "avalanches",
            Self::Openskimap => "openskimap",
            Self::Cron { .. } => "cron",
        }
    }
}

/// Enough for ~750 crag pages an hour: the first fill takes a few runs, a month's refresh one.
const CRON_CRAG_MINUTES: u64 = 5;
/// ~450 hut pages an hour: the 2,700 huts and gîtes read in six runs, then again a month later.
const CRON_SEASON_MINUTES: u64 = 3;
/// OpenStreetMap's routes are about two hours of answers a week: a first fill takes a day of runs.
const CRON_OSM_MINUTES: u64 = 5;

#[derive(Clone, Copy, ValueEnum)]
enum ListKind {
    Route,
    Outing,
    All,
}

impl ListKind {
    fn kinds(self) -> &'static [Kind] {
        match self {
            Self::Route => &[Kind::Route],
            Self::Outing => &[Kind::Outing],
            Self::All => &[Kind::Route, Kind::Outing],
        }
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into());
    tracing_subscriber::fmt().with_env_filter(filter).init();
    let cli = Cli::parse();
    let db: PgConnectOptions = cli.database_url.parse()?;
    let mut conn = PgConnection::connect_with(&db).await?;
    sqlx::migrate!("./migrations").run(&mut conn).await?;
    conn.close().await?;
    let c2c = c2c::Client::new(&cli.c2c_api)?;
    match cli.cmd {
        Cmd::Serve { addr, web, owner_token, anthropic_key, anthropic_api, windy_key } => {
            // A visitor's query stops at 10 s, past the page's own patience. A search by words, which a common one
            // makes slow, has its own connections.
            let db = db.options([("statement_timeout", "10s")]);
            let visitors = |connections: u32| {
                PgPoolOptions::new()
                    .max_connections(connections)
                    .acquire_timeout(Duration::from_secs(15))
                    .connect_with(db.clone())
            };
            let (pool, words) = tokio::try_join!(visitors(8), visitors(3))?;
            let key = anthropic_key.filter(|k| !k.is_empty());
            let model = key.map(|k| anthropic::Client::new(&anthropic_api, k)).transpose()?;
            let windy = windy_key.filter(|k| !k.is_empty());
            if windy.is_none() {
                info!("WINDY_WEBCAMS_KEY is not set: Windy's webcams are left out");
            }
            api::serve((pool, words), addr, &web, owner_token, c2c, model, windy).await
        }
        // A sync job's query runs as long as it needs.
        Cmd::Sync { job } => {
            let pool = PgPoolOptions::new().max_connections(8).connect_with(db).await?;
            sync(&pool, &c2c, job, cli.skitour_key.filter(|k| !k.is_empty())).await
        }
    }
}

async fn sync(pool: &PgPool, c: &c2c::Client, job: Job, skitour_key: Option<String>) -> Result<()> {
    // One sync at a time: the timer may fire while a long import is still running.
    let Some(_lock) = store::sync_lock(pool).await? else {
        info!("another sync is running, skipping");
        return Ok(());
    };
    let name = job.name();
    let started = chrono::Utc::now();
    let mut steps = Vec::new();
    let done = run_job(pool, c, job, skitour_key, &mut steps).await;
    // What the admin page shows of the job: when it ended (the row's updated_at), each step's time, why it failed.
    let run =
        json!({ "started": started, "steps": steps, "error": done.as_ref().err().map(|e| format!("{e:#}")) });
    if let Err(e) = store::set_state(pool, &format!("run.{name}"), &run.to_string()).await {
        error!(error = %e, "the run could not be recorded");
    }
    done
}

async fn run_job(
    pool: &PgPool,
    c: &c2c::Client,
    job: Job,
    skitour_key: Option<String>,
    steps: &mut Vec<Value>,
) -> Result<()> {
    let mut failed = None;
    match job {
        Job::C2cList { kind } => {
            for &kind in kind.kinds() {
                let n = c2c::sync_list(pool, c, kind).await?;
                info!(kind = kind.as_str(), saved = n, "list import done");
            }
        }
        Job::C2cWaypoints => run_waypoints(pool, c).await?,
        Job::C2cLines { minutes } => run_lines(pool, c, minutes).await?,
        Job::C2cCrags { minutes } => run_crags(pool, c, minutes).await?,
        Job::C2cChanges => run_changes(pool, c).await?,
        Job::Climbingaway { minutes } => run_climbingaway(pool, minutes).await?,
        Job::Seasons { minutes } => run_seasons(pool, c, minutes).await?,
        Job::Hikefly { minutes } => run_hikefly(pool, c, minutes, true).await?,
        Job::Skitour => {
            let Some(key) = skitour_key else {
                bail!("SKITOUR_KEY is not set (get one from your skitour.fr profile page)");
            };
            run_skitour(pool, key).await?;
        }
        Job::Swisstopo => {
            opendata::sync_swisstopo(pool, true).await?;
        }
        Job::Skitourenguru => {
            opendata::sync_skitourenguru(pool, true).await?;
        }
        Job::Geotrek { only } => {
            geotrek::sync(pool, true, only.as_deref()).await?;
        }
        Job::Schweizmobil => {
            schweizmobil::sync(pool, true).await?;
        }
        Job::Osm { only, due } => {
            osm_routes::sync(pool, !due, only.as_deref(), None).await?;
        }
        Job::Avalanches => {
            slf::sync(pool, true).await?;
            avalanche::sync_recorded(pool, true).await?;
        }
        Job::Openskimap => {
            openskimap::sync(pool, true).await?;
        }
        Job::Cron { lines_minutes } => {
            // Each step runs whatever the one before did: Camptocamp down must not hold back Skitour.
            let mut since = Instant::now();
            let mut step = |name: &str, done: Result<()>| {
                let error = done.as_ref().err().map(|e| format!("{e:#}"));
                steps.push(json!({ "step": name, "seconds": since.elapsed().as_secs(), "error": error }));
                since = Instant::now();
                if let Err(e) = done {
                    error!(step = name, error = %e, "sync step failed");
                    failed.get_or_insert(e.context(format!("the {name} step failed")));
                }
            };
            step("changes", run_changes(pool, c).await);
            if c2c::waypoints_are_stale(pool).await? {
                step("waypoints", run_waypoints(pool, c).await);
            }
            step("lines", run_lines(pool, c, lines_minutes).await);
            step("recheck", run_recheck(pool, c).await);
            step("crags", run_crags(pool, c, CRON_CRAG_MINUTES).await);
            step("climbingaway", run_climbingaway(pool, CRON_CRAG_MINUTES).await);
            step("seasons", run_seasons(pool, c, CRON_SEASON_MINUTES).await);
            step("hikefly", run_hikefly(pool, c, CRON_CRAG_MINUTES, false).await);
            if let Some(key) = skitour_key {
                step("skitour", run_skitour(pool, key).await);
            }
            step("swisstopo", opendata::sync_swisstopo(pool, false).await.map(drop));
            step("skitourenguru", opendata::sync_skitourenguru(pool, false).await.map(drop));
            step("geotrek", geotrek::sync(pool, false, None).await.map(drop));
            step("schweizmobil", schweizmobil::sync(pool, false).await.map(drop));
            step("osm", osm_routes::sync(pool, false, None, Some(CRON_OSM_MINUTES)).await.map(drop));
            step("slf", slf::sync(pool, false).await.map(drop));
            step("avalanche-report", avalanche::sync_recorded(pool, false).await.map(drop));
            step("openskimap", openskimap::sync(pool, false).await.map(drop));
            step("feedback", run_feedback(pool).await);
        }
    }
    let n = store::link_tracks(pool).await?;
    info!(routes = n, "routes without a line given an outing's track");
    let n = store::skitour_tops_from_outings(pool).await?;
    info!(topos = n, "Skitour topos given the summit their outings name");
    failed.map_or(Ok(()), Err)
}

async fn run_waypoints(pool: &PgPool, c: &c2c::Client) -> Result<()> {
    let n = c2c::sync_waypoints(pool, c).await?;
    info!(saved = n, "mountain index done");
    Ok(())
}

async fn run_lines(pool: &PgPool, c: &c2c::Client, minutes: u64) -> Result<()> {
    let n = c2c::sync_lines(pool, c, Duration::from_secs(minutes * 60)).await?;
    info!(fetched = n, "lines done");
    Ok(())
}

async fn run_recheck(pool: &PgPool, c: &c2c::Client) -> Result<()> {
    let (asked, gone) = c2c::recheck(pool, c, Duration::from_mins(5)).await?;
    info!(asked, gone, "documents asked again");
    Ok(())
}

async fn run_crags(pool: &PgPool, c: &c2c::Client, minutes: u64) -> Result<()> {
    let n = c2c::sync_crags(pool, c, Duration::from_secs(minutes * 60)).await?;
    info!(read = n, "crags done");
    Ok(())
}

async fn run_climbingaway(pool: &PgPool, minutes: u64) -> Result<()> {
    let n = climbingaway::sync(pool, Duration::from_secs(minutes * 60)).await?;
    info!(read = n, "climbingaway done");
    Ok(())
}

async fn run_feedback(pool: &PgPool) -> Result<()> {
    let forgotten = store::forget_old_feedback(&mut *pool.acquire().await?).await?;
    info!(forgotten, "feedback older than a year forgotten");
    Ok(())
}

async fn run_seasons(pool: &PgPool, c: &c2c::Client, minutes: u64) -> Result<()> {
    let huts = c2c::sync_seasons(pool, c, Duration::from_secs(minutes * 60)).await?;
    let refuges = skitour::sync_seasons(pool).await?;
    info!(huts, refuges, "seasons done");
    Ok(())
}

async fn run_hikefly(pool: &PgPool, c: &c2c::Client, minutes: u64, now: bool) -> Result<()> {
    if let Some(n) = hikefly::sync(pool, c, Duration::from_secs(minutes * 60), now).await? {
        info!(walks = n, "hike & fly rebuilt");
    }
    Ok(())
}

async fn run_changes(pool: &PgPool, c: &c2c::Client) -> Result<()> {
    let n = c2c::sync_changes(pool, c).await?;
    info!(refreshed = n, "changes done");
    Ok(())
}

async fn run_skitour(pool: &PgPool, key: String) -> Result<()> {
    let n = skitour::sync(pool, key).await?;
    info!(saved = n, "skitour done");
    Ok(())
}
