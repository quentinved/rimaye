//! Hike & fly: walking up to a take-off and flying down, joined from what Camptocamp and FFVL hold. A walk is a
//! Camptocamp route that outings saying paragliding were on, or one Camptocamp links to a take-off, its line cut
//! at the take-off it reaches; or a take-off whose FFVL sheet tells the walk up, when no route reaches it.
use crate::geo::{self, Point};
use crate::store::{self, FlyingSite, HikeFly, SiteUse, Walked};
use crate::{c2c, ffvl};
use anyhow::Result;
use serde_json::json;
use sqlx::PgPool;
use std::collections::HashMap;
use std::time::Duration;
use tracing::{info, warn};

/// The sync state that dates the last rebuild.
const BUILT: &str = "hikefly.built";
/// A walk that passes this close to a take-off leads to it.
const AT_TAKEOFF_M: f64 = 300.0;
/// Two sources' take-offs this close are one take-off.
const SAME_M: f64 = 150.0;
/// How far a landing may lie from a take-off no flying area pairs it with.
const LANDING_M: f64 = 8000.0;

/// Reads the pages of outings that say paragliding for at most `budget`, then, once a week unless `now`, the
/// take-offs of both sources and rebuilds every walk. Gives how many walks there are, or None when it was not
/// rebuilt.
pub async fn sync(pool: &PgPool, c: &c2c::Client, budget: Duration, now: bool) -> Result<Option<usize>> {
    let read = c2c::read_flights(pool, c, budget).await?;
    info!(read, "paragliding outings read");
    if !now && store::ran_within(pool, BUILT, 7).await? {
        return Ok(None);
    }
    let (mut takeoffs, mut landings): (Vec<_>, Vec<_>) =
        ffvl::sites().await?.into_iter().partition(|s| s.usage == SiteUse::Takeoff);
    let mut linked: HashMap<i64, i64> = HashMap::new();
    let mut ours = vec![];
    for (id, kind, name, lon, lat, elevation, url) in store::flying_places(pool).await? {
        if kind == "paragliding_landing" {
            landings.push(FlyingSite {
                source: "c2c",
                id,
                usage: SiteUse::Landing,
                name,
                lon,
                lat,
                elevation,
                wind_ok: vec![],
                wind_bad: vec![],
                walk: None,
                minutes: None,
                group: None,
                status: None,
                url,
            });
        } else if let Some((site, routes)) = c2c::takeoff(c, id).await? {
            linked.extend(routes.into_iter().map(|r| (r, id)));
            ours.push(site);
        } else {
            warn!(id, "take-off page gone");
        }
    }
    let twins = add_takeoffs(&mut takeoffs, ours);
    let linked: HashMap<i64, usize> =
        linked.into_iter().filter_map(|(route, w)| Some((route, *twins.get(&w)?))).collect();
    let routes = store::walked_routes(pool, &linked.keys().copied().collect::<Vec<_>>()).await?;
    let walks = join(&routes, &takeoffs, &landings, &linked);
    store::save_hikefly(pool, &walks).await?;
    store::set_state(pool, BUILT, &walks.len().to_string()).await?;
    Ok(Some(walks.len()))
}

/// Metres between two points a few kilometres apart at most.
fn metres(a: Point, b: Point) -> f64 {
    111_195.0 * ((a.0 - b.0) * a.1.to_radians().cos()).hypot(a.1 - b.1)
}

/// Camptocamp's take-offs added to FFVL's, one within `SAME_M` of an FFVL take-off being that one: FFVL's sheet
/// says more. Gives where each Camptocamp take-off ended up in `takeoffs`, by its id.
fn add_takeoffs(takeoffs: &mut Vec<FlyingSite>, ours: Vec<FlyingSite>) -> HashMap<i64, usize> {
    let mut at = HashMap::new();
    for site in ours {
        let twin =
            takeoffs.iter().position(|t| t.source == ffvl::SOURCE && metres(at_of(t), at_of(&site)) < SAME_M);
        at.insert(site.id, twin.unwrap_or(takeoffs.len()));
        if twin.is_none() {
            takeoffs.push(site);
        }
    }
    at
}

fn at_of(s: &FlyingSite) -> Point {
    (s.lon, s.lat)
}

/// Where a line passes nearest a point: the part, the vertex in it, and how far.
fn nearest(parts: &[Vec<Point>], p: Point) -> Option<(usize, usize, f64)> {
    let mut best: Option<(usize, usize, f64)> = None;
    for (i, part) in parts.iter().enumerate() {
        for (j, &q) in part.iter().enumerate() {
            let d = metres(p, q);
            if best.is_none_or(|(_, _, b)| d < b) {
                best = Some((i, j, d));
            }
        }
    }
    best
}

/// A line's length in metres.
pub fn length(points: &[Point]) -> f64 {
    points.windows(2).map(|w| metres(w[0], w[1])).sum()
}

/// The line up to its vertex (`part`, `at`): from its start, or from its end when it was drawn from the top down
/// (what comes before is then under a third of the line).
fn up_to(parts: &[Vec<Point>], part: usize, at: usize) -> Vec<Vec<Point>> {
    let mut before: Vec<Vec<Point>> = parts[..part].to_vec();
    before.push(parts[part][..=at].to_vec());
    let mut after: Vec<Vec<Point>> = vec![parts[part][at..].iter().rev().copied().collect()];
    after.extend(parts[part + 1..].iter().rev().map(|p| p.iter().rev().copied().collect()));
    let total: f64 = parts.iter().map(|p| length(p)).sum();
    let ahead: f64 = before.iter().map(|p| length(p)).sum();
    let walk = if ahead * 3.0 >= total { before } else { after };
    walk.into_iter().filter(|p| p.len() > 1).collect()
}

/// The vertex farthest from where the line starts: the top of a walk up and back down.
fn top(parts: &[Vec<Point>]) -> Option<(usize, usize)> {
    let start = *parts.first()?.first()?;
    let mut best = None;
    let mut far = -1.0;
    for (i, part) in parts.iter().enumerate() {
        for (j, &q) in part.iter().enumerate() {
            let d = metres(start, q);
            if d > far {
                (far, best) = (d, Some((i, j)));
            }
        }
    }
    best
}

/// Where people land from a take-off: the nearest landing of its flying area, else the nearest lower landing
/// within `LANDING_M`.
fn landing_for<'a>(t: &FlyingSite, landings: &'a [FlyingSite]) -> Option<&'a FlyingSite> {
    let d = |l: &&FlyingSite| metres(at_of(t), at_of(l));
    let by_distance = |a: &&FlyingSite, b: &&FlyingSite| d(a).total_cmp(&d(b));
    let paired = landings.iter().filter(|l| t.group.is_some() && l.group == t.group).min_by(by_distance);
    paired.or_else(|| {
        let lower = |l: &&FlyingSite| match (t.elevation, l.elevation) {
            (Some(up), Some(down)) => down < up,
            _ => true,
        };
        landings.iter().filter(|l| d(l) < LANDING_M && lower(l)).min_by(by_distance)
    })
}

/// Every walk: the routes (`store::walked_routes`), each ending at the take-off Camptocamp links it to
/// (`linked`, an index in `takeoffs`) or the one its line passes nearest within `AT_TAKEOFF_M`; then each take-off
/// whose sheet tells the walk up and that no route reaches.
pub fn join(
    routes: &[Walked],
    takeoffs: &[FlyingSite],
    landings: &[FlyingSite],
    linked: &HashMap<i64, usize>,
) -> Vec<HikeFly> {
    let mut reached = vec![false; takeoffs.len()];
    let mut walks = vec![];
    for (id, title, lon, lat, own, track, facts, flights, url, license) in routes {
        let line = own.as_ref().or(track.as_ref()).and_then(geo::parts).filter(|p| !p.is_empty());
        let mut takeoff = linked.get(id).copied();
        if takeoff.is_none()
            && let Some(parts) = &line
        {
            takeoff = takeoffs
                .iter()
                .enumerate()
                .filter_map(|(i, t)| Some((i, t.elevation, nearest(parts, at_of(t))?.2)))
                .filter(|&(_, _, d)| d < AT_TAKEOFF_M)
                // People walk up to fly: of the take-offs the line passes, the highest.
                .max_by(|a, b| a.1.cmp(&b.1).then(b.2.total_cmp(&a.2)))
                .map(|(i, _, _)| i);
        }
        let site = takeoff.and_then(|i| takeoffs.get(i));
        // An outing's track is shown as it is: its licence forbids changing it.
        let (drawn, end) = match (&line, own) {
            (Some(parts), Some(_)) => {
                let at = match site {
                    Some(t) => nearest(parts, at_of(t)).map(|(i, j, _)| (i, j)),
                    None => top(parts),
                };
                match at {
                    Some((i, j)) => (up_to(parts, i, j), Some(parts[i][j])),
                    None => (parts.clone(), None),
                }
            }
            (Some(parts), None) => (parts.clone(), top(parts).map(|(i, j)| parts[i][j])),
            (None, _) => (vec![], None),
        };
        let (lon, lat) = site.map_or(end.unwrap_or((*lon, *lat)), at_of);
        if let Some(i) = takeoff {
            reached[i] = true;
        }
        let mut walk = facts.clone();
        if let Some(text) = site.and_then(|t| t.walk.clone()) {
            walk["text"] = text.into();
        }
        walks.push(HikeFly {
            source: "c2c",
            id: *id,
            name: title.clone(),
            lon,
            lat,
            line: geo::lonlat_line_to_geojson(&drawn, geo::DETAIL_M),
            walk,
            takeoff: site.cloned(),
            landing: site.and_then(|t| landing_for(t, landings)).cloned(),
            flights: *flights,
            url: url.clone(),
            license: license.clone(),
        });
    }
    for (t, _) in takeoffs.iter().zip(reached).filter(|(t, reached)| !reached && t.walk.is_some()) {
        walks.push(HikeFly {
            source: t.source,
            id: t.id,
            name: t.name.clone(),
            lon: t.lon,
            lat: t.lat,
            line: None,
            walk: json!({ "text": t.walk }),
            takeoff: Some(t.clone()),
            landing: landing_for(t, landings).cloned(),
            flights: 0,
            url: t.url.clone(),
            license: "Licence-Ouverte-2.0".into(),
        });
    }
    walks
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn coordinates(w: &HikeFly) -> Value {
        w.line.as_ref().map_or(Value::Null, |(g, _)| g["coordinates"].clone())
    }

    fn site(source: &'static str, id: i64, usage: SiteUse, at: Point, elevation: i32) -> FlyingSite {
        FlyingSite {
            source,
            id,
            usage,
            name: format!("site {id}"),
            lon: at.0,
            lat: at.1,
            elevation: Some(elevation),
            wind_ok: vec!["S".into()],
            wind_bad: vec![],
            walk: None,
            minutes: None,
            group: None,
            status: None,
            url: format!("https://example.org/{id}"),
        }
    }

    /// A route walked up from (6.0, 45.0) to (6.0, 45.01), about 1.1 km north, with its own line.
    fn route(id: i64, coords: &[Point], own: bool) -> Walked {
        let line = json!({ "type": "LineString", "coordinates": coords.iter().map(|p| [p.0, p.1]).collect::<Vec<_>>() });
        let (own, track) = if own { (Some(line), None) } else { (None, Some(line)) };
        (
            id,
            format!("route {id}"),
            6.0,
            45.0,
            own,
            track,
            json!({ "route": id, "up": 600 }),
            2,
            "u".into(),
            "CC-BY-SA-3.0".into(),
        )
    }

    const UP_AND_ON: [Point; 4] = [(6.0, 45.0), (6.0, 45.005), (6.0, 45.01), (6.0, 45.02)];

    #[test]
    fn a_line_past_two_take_offs_ends_at_the_higher_one() {
        let low = site("c2c", 60, SiteUse::Takeoff, (6.0, 45.0051), 1200);
        let high = site("c2c", 61, SiteUse::Takeoff, (6.0002, 45.02), 1900);
        let walks = join(&[route(1, &UP_AND_ON, true)], &[low, high], &[], &HashMap::new());
        assert_eq!(walks[0].takeoff.as_ref().map(|t| t.id), Some(61));
    }

    #[test]
    fn a_walk_ends_at_the_take_off_its_line_passes_and_lands_where_its_flying_area_does() {
        let mut t = site("ffvl", 54, SiteUse::Takeoff, (6.0005, 45.01), 1500);
        t.group = Some(7);
        let mut paired = site("ffvl", 55, SiteUse::Landing, (6.05, 45.0), 600);
        paired.group = Some(7);
        let nearer = site("ffvl", 56, SiteUse::Landing, (6.001, 45.0), 900);
        let walks = join(&[route(1, &UP_AND_ON, true)], &[t], &[nearer, paired], &HashMap::new());
        assert_eq!(walks.len(), 1);
        let w = &walks[0];
        assert_eq!((w.source, w.id, w.takeoff.as_ref().map(|t| t.id)), ("c2c", 1, Some(54)));
        assert_eq!((w.lon, w.lat), (6.0005, 45.01));
        assert_eq!(coordinates(w), json!([[6.0, 45.0], [6.0, 45.01]]));
        assert_eq!(w.landing.as_ref().map(|l| l.id), Some(55));
        assert_eq!(w.walk["up"], 600);
    }

    #[test]
    fn a_line_drawn_from_the_top_down_is_turned_to_walk_up_to_the_take_off() {
        let t = site("c2c", 9, SiteUse::Takeoff, (6.0, 45.02), 1800);
        let down: Vec<Point> = UP_AND_ON.iter().rev().copied().collect();
        let walks = join(&[route(1, &down, true)], &[t], &[], &HashMap::new());
        assert_eq!(coordinates(&walks[0]), json!([[6.0, 45.0], [6.0, 45.02]]));
    }

    #[test]
    fn without_a_take_off_on_record_a_walk_ends_at_the_top_of_its_line() {
        let back: [Point; 3] = [(6.0, 45.0), (6.0, 45.01), (6.0, 45.001)];
        let far = site("ffvl", 54, SiteUse::Takeoff, (6.1, 45.01), 1500);
        let walks = join(&[route(1, &back, true)], &[far], &[], &HashMap::new());
        assert!(walks[0].takeoff.is_none());
        assert_eq!((walks[0].lon, walks[0].lat), (6.0, 45.01));
        assert_eq!(coordinates(&walks[0]), json!([[6.0, 45.0], [6.0, 45.01]]));
    }

    #[test]
    fn an_outings_track_is_kept_whole_and_a_linked_take_off_wins_over_distance() {
        let near = site("ffvl", 54, SiteUse::Takeoff, (6.0, 45.01), 1500);
        let linked = site("c2c", 9, SiteUse::Takeoff, (6.2, 45.0), 1800);
        let walks = join(&[route(1, &UP_AND_ON, false)], &[near, linked], &[], &HashMap::from([(1, 1)]));
        assert_eq!(walks[0].takeoff.as_ref().map(|t| t.id), Some(9));
        assert_eq!(
            coordinates(&walks[0]),
            json!([[6.0, 45.0], [6.0, 45.02]]),
            "the track goes on past the take-off"
        );
    }

    #[test]
    fn a_take_off_whose_sheet_tells_the_walk_is_a_walk_of_its_own_unless_a_route_reaches_it() {
        let mut reached = site("ffvl", 54, SiteUse::Takeoff, (6.0, 45.01), 1500);
        reached.walk = Some("Par le sentier.".into());
        let mut alone = site("ffvl", 60, SiteUse::Takeoff, (7.0, 45.5), 1400);
        alone.walk = Some("Une heure depuis le village.".into());
        let lower = site("ffvl", 61, SiteUse::Landing, (7.01, 45.5), 500);
        let higher = site("ffvl", 62, SiteUse::Landing, (7.0, 45.501), 1600);
        let walks = join(&[route(1, &UP_AND_ON, true)], &[reached, alone], &[higher, lower], &HashMap::new());
        assert_eq!(walks.len(), 2);
        assert_eq!(walks[0].walk["text"], "Par le sentier.");
        let w = &walks[1];
        assert_eq!((w.source, w.id, w.line.is_none()), ("ffvl", 60, true));
        assert_eq!(w.walk["text"], "Une heure depuis le village.");
        assert_eq!(w.landing.as_ref().map(|l| l.id), Some(61), "a landing above the take-off is no landing");
    }

    #[test]
    fn a_camptocamp_take_off_beside_an_ffvl_one_is_that_one() {
        let mut takeoffs = vec![site("ffvl", 54, SiteUse::Takeoff, (6.0, 45.0), 1500)];
        let twins = add_takeoffs(
            &mut takeoffs,
            vec![
                site("c2c", 9, SiteUse::Takeoff, (6.001, 45.0), 1500),
                site("c2c", 10, SiteUse::Takeoff, (6.01, 45.0), 1500),
            ],
        );
        assert_eq!(takeoffs.len(), 2);
        assert_eq!((twins[&9], twins[&10]), (0, 1));
    }
}
