//! The ways between two points among the itineraries we hold: which lines lead from one to the other, which
//! are one line told by two sites, and which comes first. Values in, values out.
use crate::geo::{self, Bbox, Point};
use crate::store::Known;
use chrono::NaiveDate;
use serde_json::Value;

/// How far from the start a line may begin, and how far from the goal a line named after it may stop: a
/// start is given loosely (a village, somewhere along the road), a ski line often ends under the summit.
const START_REACH_M: f64 = 700.0;
const GOAL_REACH_M: f64 = 400.0;
/// A line that only passes (it begins elsewhere, or is named after another summit) has to pass over the point.
const PASS_M: f64 = 150.0;
/// A pass this near an end of the line is where the line begins.
const END_M: f64 = 500.0;
/// The stretch next to the goal is what tells two lines on one mountain apart: the car park may differ,
/// the face may not.
const FACE_M: f64 = 1500.0;
/// A place this near the goal is the goal under another name: the cross, the take-off of a summit.
const SAME_SPOT_M: f64 = 200.0;
/// Two sites tell the same line when each runs this close to the other but for one sampled point in ten: two
/// tracks of one face spread this much, two faces part for longer.
const SAME_WITHIN_M: f64 = 150.0;
const MAY_PART: usize = 10;
const SAMPLE_M: f64 = 50.0;
/// A route with no line, named after the goal, is listed when it is this near.
const NAMED_WITHIN_M: f64 = 8000.0;
/// How many lines of each kind are compared with one another, and how many ways of each are given back:
/// with one end only, the list is the whole answer.
const COMPARED: usize = 40;
const JOINING: usize = 8;
const AROUND: usize = 5;
const ALONE: usize = 14;

const ASPECTS: [&str; 8] = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const M_PER_DEG_LAT: f64 = 110_574.0;
const M_PER_DEG_LON: f64 = 111_320.0;

/// One way to go: the documents telling it (indexes into the routes given, the one whose line is drawn
/// first), whether that one is named after the goal, how far it passes from each end when it is meant to
/// reach it, where it starts and where it arrives, and the outings we hold on it.
#[derive(Debug)]
pub struct Way {
    pub docs: Vec<usize>,
    pub named: bool,
    pub from_gap: Option<f64>,
    pub to_gap: Option<f64>,
    pub starts_at: Option<Point>,
    pub ends_at: Point,
    pub reports: i32,
    pub last_report: Option<NaiveDate>,
}

/// The ways found, the first of each list first: those joining the start to the goal, those reaching the goal
/// from somewhere else, and those leaving the start for somewhere else.
#[derive(Debug, Default)]
pub struct Ways {
    pub joins: Vec<Way>,
    pub to_goal: Vec<Way>,
    pub from_start: Vec<Way>,
}

/// What the store is asked for: the boxes a line must touch to begin at `from` or to reach `to`, and the
/// one in which a route without a line may still be named after `to`.
pub struct Reach {
    pub start: Option<Bbox>,
    pub goal: Option<Bbox>,
    pub named: Option<Bbox>,
}

pub fn reach(from: Option<Point>, to: Option<Point>) -> Reach {
    let around = |(lon, lat): Point, m: f64| {
        let (dx, dy) = (m / (M_PER_DEG_LON * lat.to_radians().cos()), m / M_PER_DEG_LAT);
        [lon - dx, lat - dy, lon + dx, lat + dy]
    };
    Reach {
        start: from.map(|p| around(p, START_REACH_M)),
        goal: to.map(|p| around(p, GOAL_REACH_M)),
        named: to.map(|p| around(p, NAMED_WITHIN_M)),
    }
}

/// Whether a place of the mountain index stands where the trip goes: a line may be named after it.
pub fn at_goal(place: Point, goal: Point) -> bool {
    let (x, y) = metres(goal, place);
    x.hypot(y) <= SAME_SPOT_M
}

/// Degrees to metres east and north of `origin`, and back: flat enough over the length of a day out.
pub fn metres(origin: Point, (lon, lat): Point) -> Point {
    ((lon - origin.0) * M_PER_DEG_LON * origin.1.to_radians().cos(), (lat - origin.1) * M_PER_DEG_LAT)
}

fn degrees(origin: Point, (x, y): Point) -> Point {
    (origin.0 + x / (M_PER_DEG_LON * origin.1.to_radians().cos()), origin.1 + y / M_PER_DEG_LAT)
}

struct Segment {
    a: Point,
    b: Point,
    /// Metres along the line where it begins.
    start: f64,
    length: f64,
}

impl Segment {
    /// Where this segment passes nearest `p`.
    fn hit(&self, p: Point) -> Hit {
        let (dx, dy) = (self.b.0 - self.a.0, self.b.1 - self.a.1);
        let t = if self.length == 0.0 {
            0.0
        } else {
            (((p.0 - self.a.0) * dx + (p.1 - self.a.1) * dy) / (self.length * self.length)).clamp(0.0, 1.0)
        };
        let at = (self.a.0 + t * dx, self.a.1 + t * dy);
        Hit { gap: (p.0 - at.0).hypot(p.1 - at.1), along: self.start + t * self.length, at }
    }
}

/// Where a line passes nearest a point.
#[derive(Clone, Copy)]
pub struct Hit {
    pub gap: f64,
    pub along: f64,
    at: Point,
}

/// A line in metres, its parts end to end: `along` runs over what is drawn, not over the jumps between parts.
pub struct Path {
    segments: Vec<Segment>,
    pub length: f64,
}

impl Path {
    pub fn new(parts: &[Vec<Point>], origin: Point) -> Option<Self> {
        let mut segments = Vec::new();
        let mut length = 0.0;
        for part in parts {
            for pair in part.windows(2) {
                let (a, b) = (metres(origin, pair[0]), metres(origin, pair[1]));
                let step = (b.0 - a.0).hypot(b.1 - a.1);
                segments.push(Segment { a, b, start: length, length: step });
                length += step;
            }
        }
        (!segments.is_empty()).then_some(Self { segments, length })
    }

    /// The nearest pass to `p` on the stretch of the line between `lo` and `hi` metres along.
    pub fn nearest(&self, p: Point, lo: f64, hi: f64) -> Option<Hit> {
        let on = |s: &&Segment| s.start <= hi && s.start + s.length >= lo;
        self.segments.iter().filter(on).map(|s| s.hit(p)).min_by(|a, b| a.gap.total_cmp(&b.gap))
    }

    /// Where the line first comes within `within` of `p`, at its nearest on that pass: a line drawn up and back
    /// down passes a hut twice, and the way up comes first.
    pub fn first_pass(&self, p: Point, within: f64) -> Option<Hit> {
        let mut best: Option<Hit> = None;
        for s in &self.segments {
            let hit = s.hit(p);
            if hit.gap <= within {
                if best.is_none_or(|b| hit.gap < b.gap) {
                    best = Some(hit);
                }
            } else if best.is_some() {
                break;
            }
        }
        best
    }

    /// A point every `SAMPLE_M` between `lo` and `hi` metres along.
    fn samples(&self, lo: f64, hi: f64) -> Vec<Point> {
        let mut out = Vec::new();
        let mut next = lo;
        for s in &self.segments {
            while next <= hi && next <= s.start + s.length {
                let t = if s.length == 0.0 { 0.0 } else { (next - s.start) / s.length };
                out.push((s.a.0 + t * (s.b.0 - s.a.0), s.a.1 + t * (s.b.1 - s.a.1)));
                next += SAMPLE_M;
            }
        }
        out
    }

    /// How far these points run from the line on average, when they follow it: all `within` metres but for
    /// one in `MAY_PART`. Two different lines part early, so the count stops at the first point too many.
    fn apart(&self, points: &[Point], within: f64) -> Option<f64> {
        let (mut missed, mut sum) = (0, 0.0);
        for &p in points {
            let gap = self.nearest(p, 0.0, self.length)?.gap;
            sum += gap;
            if gap > within {
                missed += 1;
                if missed * MAY_PART > points.len() {
                    return None;
                }
            }
        }
        #[expect(clippy::cast_precision_loss, reason = "a stretch has a few hundred samples")]
        (!points.is_empty()).then(|| sum / points.len() as f64)
    }

    /// The stretch that tells this line from the others reaching `goal` metres along. Only ski lines are
    /// told by two sites, and a ski line is its way down: Camptocamp draws the loop, up one side and down
    /// the face, where Skitour often draws the face alone. So what follows the goal when the line goes on,
    /// else what leads to it.
    fn face(&self, goal: f64) -> (f64, f64) {
        if self.length - goal >= END_M {
            (goal, (goal + FACE_M).min(self.length))
        } else {
            ((goal - FACE_M).max(0.0), goal)
        }
    }

    /// Where the line is farthest from `p`: the top of a day that leaves from there.
    fn farthest(&self, p: Point) -> Option<Hit> {
        let far =
            |s: &Segment| Hit { gap: (s.b.0 - p.0).hypot(s.b.1 - p.1), along: s.start + s.length, at: s.b };
        self.segments.iter().map(far).max_by(|a, b| a.gap.total_cmp(&b.gap))
    }

    /// The end of the line a walk to `along` starts from: the far one.
    fn far_end(&self, along: f64) -> Point {
        let end = |s: Option<&Segment>, last: bool| s.map_or((0.0, 0.0), |s| if last { s.b } else { s.a });
        if along >= self.length / 2.0 {
            end(self.segments.first(), false)
        } else {
            end(self.segments.last(), true)
        }
    }
}

enum Leads {
    Joining,
    ToGoal,
    FromStart,
}

/// A line that serves the trip, before it is told apart from the others.
struct Found<'a> {
    doc: usize,
    card: &'a Value,
    way: Way,
    path: Option<Path>,
    /// What it is compared on: its face of the goal it is named after or of its own top, else the whole line.
    trail: Vec<Point>,
    named: bool,
    /// It reaches the goal and begins at the start.
    joins: bool,
    /// What it loses: the gaps to the ends it is meant to reach, each as a share of the reach allowed (the
    /// start's twice: where the car is left is not negotiable), one more for a line named after somewhere
    /// else, two more for a route with no line.
    off: f64,
    drawn: bool,
}

/// What puts one way before another: people being there lately, how many wrote about it, both sites
/// telling it, a line drawn for it (not one person's track), and how well it fits the two points.
/// No grade in it: how hard a day should be is the person's call.
fn weight(
    off: f64,
    sites: usize,
    reports: i32,
    last_report: Option<NaiveDate>,
    drawn: bool,
    today: NaiveDate,
) -> f64 {
    let fresh = match last_report.map(|day| (today - day).num_days()) {
        Some(..=14) => 1.5,
        Some(..=45) => 0.8,
        Some(..=365) => 0.2,
        _ => 0.0,
    };
    f64::from(reports.max(0)).ln_1p() * 0.6
        + fresh
        + f64::from(u8::from(sites > 1))
        + f64::from(u8::from(drawn)) * 0.3
        - off
}

/// How one route serves the trip, if it does. With one end only, it serves when it passes there. Every line
/// is measured in metres from `origin`.
fn found(
    doc: usize,
    k: &Known,
    from: Option<Point>,
    to: Option<Point>,
    origin: Point,
) -> Option<(Leads, Found<'_>)> {
    let way = |from_gap, to_gap, starts_at: Option<Point>, ends_at| Way {
        docs: vec![doc],
        named: k.named,
        from_gap,
        to_gap,
        starts_at: starts_at.map(|p| degrees(origin, p)),
        ends_at,
        reports: k.reports,
        last_report: k.last_report,
    };
    let path = k.line.as_ref().and_then(geo::parts).and_then(|parts| Path::new(&parts, origin));
    let Some(path) = path else {
        // No line to measure: its name says where it goes, nothing says where it starts.
        let way = way(None, None, None, to.filter(|_| k.named)?);
        let lost = Found {
            doc,
            card: &k.card,
            way,
            path: None,
            trail: Vec::new(),
            named: true,
            joins: false,
            off: 2.0,
            drawn: false,
        };
        return Some((Leads::ToGoal, lost));
    };
    let goal = to.and_then(|p| path.nearest(metres(origin, p), 0.0, path.length));
    // A track there and back passes the car park twice: the way up is the pass before the goal, unless the
    // line is clearly drawn from the top down.
    let leave = from.map(|p| metres(origin, p)).and_then(|start| {
        let turn = goal.map_or(path.length, |g| g.along);
        let before = path.nearest(start, 0.0, turn)?;
        let after = path.nearest(start, turn, path.length)?;
        Some(if before.gap <= after.gap + PASS_M { before } else { after })
    });
    let goal = goal.filter(|g| g.gap <= if k.named { GOAL_REACH_M } else { PASS_M });
    let begins = |l: &Hit| l.along <= END_M || l.along >= path.length - END_M;
    let leave = leave.filter(|l| l.gap <= if begins(l) { START_REACH_M } else { PASS_M });
    let passing = f64::from(u8::from(!k.named));
    // A line on its way somewhere else is that whole way, not its steps around here.
    let whole = (0.0, path.length);
    let compared = |goal: &Hit| if k.named { path.face(goal.along) } else { whole };
    let (leads, way, (lo, hi), off) = match (leave, goal) {
        (Some(leave), Some(goal)) => {
            let off = 2.0 * leave.gap / START_REACH_M + goal.gap / GOAL_REACH_M + passing;
            let way = way(Some(leave.gap), Some(goal.gap), Some(leave.at), degrees(origin, goal.at));
            (Leads::Joining, way, compared(&goal), off)
        }
        (None, Some(goal)) => {
            let way = way(None, Some(goal.gap), Some(path.far_end(goal.along)), degrees(origin, goal.at));
            (Leads::ToGoal, way, compared(&goal), goal.gap / GOAL_REACH_M + passing)
        }
        (Some(leave), None) => {
            let top = path.farthest(leave.at)?;
            let way = way(Some(leave.gap), None, Some(leave.at), degrees(origin, top.at));
            (Leads::FromStart, way, path.face(top.along), 2.0 * leave.gap / START_REACH_M)
        }
        (None, None) => return None,
    };
    let trail = path.samples(lo, hi);
    let drawn = k.line_from.is_none();
    let joins = matches!(leads, Leads::Joining);
    Some((
        leads,
        Found { doc, card: &k.card, way, path: Some(path), trail, named: k.named, joins, off, drawn },
    ))
}

/// A ski grade as steps of the toponeige scale, as Skitour ("3.2") and Camptocamp ("3.2 · AD") write it.
fn ski_steps(card: &Value) -> Option<i64> {
    let (major, minor) = card["grade"].as_str()?.split_whitespace().next()?.split_once('.')?;
    Some(major.parse::<i64>().ok()? * 3 + minor.parse::<i64>().ok()?)
}

/// How far apart the lines of two sites may run and still be one line, from what each site says of it.
/// Nothing when they say otherwise: ski grades more than a step apart, ascents more than 15 % apart. Twice
/// the usual when they say the same (one grade, ascents within 5 %, the same aspect or the next one round
/// the compass): a line drawn by hand on a map strays that much from a GPS track.
fn may_stray(a: &Value, b: &Value) -> Option<f64> {
    let both = |x: Option<i64>, y: Option<i64>| x.zip(y);
    let grades = both(ski_steps(a), ski_steps(b));
    let ascents = both(a["height_diff_up"].as_i64(), b["height_diff_up"].as_i64());
    let aspects = |card: &Value| -> Vec<usize> {
        let told = card["orientations"].as_array().into_iter().flatten();
        told.filter_map(|aspect| ASPECTS.iter().position(|name| aspect == name)).collect()
    };
    let beside = |x: &usize, y: &usize| matches!(x.abs_diff(*y), 0 | 1 | 7);
    if a["source"] == b["source"]
        || grades.is_some_and(|(x, y)| (x - y).abs() > 1)
        || ascents.is_some_and(|(x, y)| (x - y).abs() * 20 > x.max(y) * 3)
    {
        return None;
    }
    let same = grades.is_some_and(|(x, y)| x == y)
        && ascents.is_some_and(|(x, y)| (x - y).abs() * 20 <= x.max(y))
        && aspects(a).iter().any(|x| aspects(b).iter().any(|y| beside(x, y)));
    Some(if same { 2.0 * SAME_WITHIN_M } else { SAME_WITHIN_M })
}

/// Lines of two sites that are one line become one way; within a site, two routes are two ways, as the site
/// itself tells them apart. The best ways first, each with whether it joins the two ends: one site may draw
/// a line from the car park where the other draws it from higher up, so a way joins them when one of its
/// lines does, and that line is the one drawn.
fn told_once(mut lines: Vec<Found>, today: NaiveDate) -> Vec<(bool, Way)> {
    let alone = |f: &Found| weight(f.off, 1, f.way.reports, f.way.last_report, f.drawn, today);
    lines.sort_by(|a, b| alone(b).total_cmp(&alone(a)));
    lines.truncate(COMPARED);
    let mut groups: Vec<Vec<Found>> = Vec::new();
    for line in lines {
        // Against each way's first line, and only a way its site has not told yet.
        let apart = |group: &Vec<Found>| {
            let lead = &group[0];
            let stray = |least: f64, member: &Found| Some(least.min(may_stray(member.card, line.card)?));
            let within = group.iter().try_fold(f64::INFINITY, stray).filter(|_| lead.named == line.named)?;
            let (theirs, ours) = (lead.path.as_ref()?, line.path.as_ref()?);
            Some(theirs.apart(&line.trail, within)? + ours.apart(&lead.trail, within)?)
        };
        let nearest = groups
            .iter()
            .enumerate()
            .filter_map(|(i, group)| Some((i, apart(group)?)))
            .min_by(|a, b| a.1.total_cmp(&b.1));
        match nearest {
            Some((i, _)) => groups[i].push(line),
            None => groups.push(vec![line]),
        }
    }
    let mut ways: Vec<(f64, bool, Way)> = groups
        .into_iter()
        .map(|mut group| {
            group.sort_by_key(|f| !f.joins);
            let reports = group.iter().map(|f| f.way.reports).sum();
            let last_report = group.iter().filter_map(|f| f.way.last_report).max();
            let docs = group.iter().map(|f| f.doc).collect();
            let sites = group.len();
            let lead = group.into_iter().next().expect("a group has its first line");
            let score = weight(lead.off, sites, reports, last_report, lead.drawn, today);
            (score, lead.joins, Way { docs, reports, last_report, ..lead.way })
        })
        .collect();
    ways.sort_by(|a, b| b.0.total_cmp(&a.0));
    ways.into_iter().map(|(_, joins, way)| (joins, way)).collect()
}

/// What these routes answer to a trip, each point in degrees. Both ends: the ways from one to the other, then
/// what else reaches the goal or leaves the start. The goal alone: every way up it, so its starts can be
/// compared. The start alone: where the lines leaving it go.
// shortcut: one line must make the whole trip; chain two (valley to hut, hut to summit) when people ask for it.
pub fn ways(known: &[Known], from: Option<Point>, to: Option<Point>, today: NaiveDate) -> Ways {
    let Some(origin) = to.or(from) else { return Ways::default() };
    let (mut reaching, mut leaving) = (Vec::new(), Vec::new());
    for (doc, k) in known.iter().enumerate() {
        match found(doc, k, from, to, origin) {
            Some((Leads::FromStart, f)) => leaving.push(f),
            Some((Leads::Joining | Leads::ToGoal, f)) => reaching.push(f),
            None => {}
        }
    }
    let around = if from.is_some() && to.is_some() { AROUND } else { ALONE };
    let (joins, to_goal): (Vec<_>, Vec<_>) =
        told_once(reaching, today).into_iter().partition(|(joins, _)| *joins);
    let first =
        |ways: Vec<(bool, Way)>, keep: usize| ways.into_iter().take(keep).map(|(_, way)| way).collect();
    Ways {
        joins: first(joins, JOINING),
        to_goal: first(to_goal, around),
        from_start: first(told_once(leaving, today), around),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const TODAY: NaiveDate = NaiveDate::from_ymd_opt(2026, 1, 20).unwrap();
    /// A car park and a summit 3 km north of it.
    const PARK: Point = (6.0, 45.0);
    const TOP: Point = (6.0, 45.027);
    const BOTH: (Option<Point>, Option<Point>) = (Some(PARK), Some(TOP));

    fn line(points: &[Point]) -> Value {
        json!({ "type": "LineString", "coordinates": points.iter().map(|p| [p.0, p.1]).collect::<Vec<_>>() })
    }

    /// A route named after the summit, with this line.
    fn route(source: &str, line: Option<Value>) -> Known {
        Known {
            card: json!({ "source": source, "lon": TOP.0, "lat": TOP.1 }),
            line,
            line_from: None,
            named: true,
            reports: 0,
            last_report: None,
        }
    }

    fn graded(source: &str, grade: &str, up: i64, line: Value) -> Known {
        let mut k = route(source, Some(line));
        k.card["grade"] = grade.into();
        k.card["height_diff_up"] = up.into();
        k
    }

    /// The way up, by a bend `east` degrees to the side at mid-height.
    fn up(east: f64) -> Value {
        line(&[PARK, (PARK.0 + east, 45.009), (PARK.0 + east, 45.018), TOP])
    }

    fn found(known: &[Known], (from, to): (Option<Point>, Option<Point>)) -> Ways {
        ways(known, from, to, TODAY)
    }

    #[test]
    fn a_line_from_the_start_to_the_goal_joins_them() {
        let found = found(&[route("c2c", Some(up(0.0)))], BOTH);
        let [way] = &found.joins[..] else { panic!("{found:?}") };
        assert!(way.from_gap.unwrap() < 1.0 && way.to_gap.unwrap() < 1.0);
        assert!(found.to_goal.is_empty() && found.from_start.is_empty());
    }

    #[test]
    fn a_line_drawn_from_the_top_down_joins_them_too() {
        let down = line(&[TOP, (6.0, 45.01), PARK]);
        assert_eq!(found(&[route("c2c", Some(down))], BOTH).joins.len(), 1);
    }

    #[test]
    fn a_track_there_and_back_is_taken_on_its_way_up() {
        // Up the west side, down the east one, to a road 80 m from where it left.
        let back = (6.001, 45.0);
        let track = line(&[PARK, (5.99, 45.013), TOP, (6.01, 45.013), back]);
        let found = found(&[route("c2c", Some(track))], (Some(back), Some(TOP)));
        // The end of the track is nearer, yet the way kept starts where the track did.
        let way = &found.joins[0];
        assert!(way.from_gap.unwrap() > 50.0, "{way:?}");
        assert!((way.starts_at.unwrap().0 - PARK.0).abs() < 1e-9);
    }

    #[test]
    fn a_line_to_the_goal_from_another_valley_is_another_start() {
        let north = (6.0, 45.06);
        let found = found(&[route("c2c", Some(line(&[north, (6.0, 45.04), TOP])))], BOTH);
        let [way] = &found.to_goal[..] else { panic!("{found:?}") };
        let starts = way.starts_at.unwrap();
        assert!((starts.1 - north.1).abs() < 1e-6 && way.from_gap.is_none());
        assert!(found.joins.is_empty());
    }

    #[test]
    fn a_line_leaving_the_start_for_another_summit_is_offered_from_the_start() {
        let other = (6.05, 45.02);
        let elsewhere = Known { named: false, ..route("c2c", Some(line(&[PARK, (6.03, 45.01), other]))) };
        let found = found(&[elsewhere], BOTH);
        let [way] = &found.from_start[..] else { panic!("{found:?}") };
        assert!((way.ends_at.0 - other.0).abs() < 1e-9 && (way.ends_at.1 - other.1).abs() < 1e-9);
    }

    #[test]
    fn a_line_passing_neither_end_is_left_out() {
        let found = found(&[route("c2c", Some(line(&[(6.1, 45.0), (6.1, 45.03)])))], BOTH);
        assert!(found.joins.is_empty() && found.to_goal.is_empty() && found.from_start.is_empty());
    }

    #[test]
    fn a_line_named_after_another_summit_has_to_pass_over_the_goal() {
        // It stops 300 m short of the summit: its ski depot, when it is the summit's own line.
        let short = || Some(line(&[PARK, (6.0, 45.0243)]));
        assert_eq!(found(&[route("skitour", short())], BOTH).joins.len(), 1);
        let neighbour = Known { named: false, ..route("skitour", short()) };
        assert!(found(&[neighbour], BOTH).joins.is_empty());
    }

    #[test]
    fn a_line_only_passing_by_the_start_has_to_pass_over_it() {
        // A traverse from the south that passes 400 m east of the car park on its way to the summit.
        let traverse = || Some(line(&[(6.005, 44.97), (6.005, 45.0), TOP]));
        let found_there = found(&[route("c2c", traverse())], BOTH);
        assert!(found_there.joins.is_empty() && found_there.to_goal.len() == 1, "{found_there:?}");
        // Beginning 400 m from the car park is beginning there.
        assert_eq!(found(&[route("c2c", Some(line(&[(6.005, 45.0), TOP])))], BOTH).joins.len(), 1);
    }

    #[test]
    fn one_line_told_by_both_sites_is_one_way() {
        // The second track drifts 40 m east of the first.
        let known = [route("c2c", Some(up(0.0))), route("skitour", Some(up(0.0005)))];
        let found = found(&known, BOTH);
        let [way] = &found.joins[..] else { panic!("{found:?}") };
        assert_eq!(way.docs.len(), 2);
    }

    #[test]
    fn two_lines_of_two_sites_that_part_are_two_ways() {
        // 600 m apart at mid-height.
        let known = [route("c2c", Some(up(0.0))), route("skitour", Some(up(0.0076)))];
        assert_eq!(found(&known, BOTH).joins.len(), 2);
    }

    #[test]
    fn two_routes_of_one_site_stay_two_ways() {
        let known = [route("c2c", Some(up(0.0))), route("c2c", Some(up(0.0)))];
        assert_eq!(found(&known, BOTH).joins.len(), 2);
    }

    #[test]
    fn one_face_climbed_from_two_car_parks_is_one_line_up_the_mountain() {
        // The same last two kilometres, from two valleys.
        let high = (6.0, 45.009);
        let west = route("c2c", Some(line(&[(5.97, 45.0), high, TOP])));
        let east = route("skitour", Some(line(&[(6.03, 45.0), high, TOP])));
        let found = found(&[west, east], (None, Some(TOP)));
        let [way] = &found.to_goal[..] else { panic!("{found:?}") };
        assert_eq!(way.docs.len(), 2);
    }

    #[test]
    fn a_ski_line_is_told_by_its_way_down() {
        let (west, east) = ((5.99, 45.013), (6.01, 45.013));
        let face_alone = || route("skitour", Some(line(&[(6.012, 45.005), east, TOP])));
        // Up the west side and down the east face, where the other site draws the east face alone.
        let found_one =
            found(&[route("c2c", Some(line(&[PARK, west, TOP, east, PARK]))), face_alone()], BOTH);
        assert!(found_one.joins.iter().chain(&found_one.to_goal).any(|w| w.docs.len() == 2), "{found_one:?}");
        // Up the east face and down the west side: the way up is shared, the line is another.
        let found_two =
            found(&[route("c2c", Some(line(&[PARK, east, TOP, west, PARK]))), face_alone()], BOTH);
        assert!(found_two.joins.iter().chain(&found_two.to_goal).all(|w| w.docs.len() == 1), "{found_two:?}");
    }

    #[test]
    fn a_line_drawn_by_hand_may_stray_when_both_sites_say_the_same_of_it() {
        // 240 m apart at mid-height.
        let told = |source, aspect: &str| {
            let mut k = graded(source, "3.3", 1300, up(if source == "c2c" { 0.0 } else { 0.003 }));
            k.card["orientations"] = json!([aspect]);
            k
        };
        assert_eq!(found(&[told("c2c", "N"), told("skitour", "N")], BOTH).joins.len(), 1);
        assert_eq!(found(&[told("c2c", "N"), told("skitour", "E")], BOTH).joins.len(), 2);
    }

    #[test]
    fn a_line_two_grades_harder_or_much_longer_is_another_line() {
        let easy = || graded("c2c", "2.2 · PD", 1300, up(0.0));
        let same = found(&[easy(), graded("skitour", "2.3", 1250, up(0.0))], BOTH);
        assert_eq!(same.joins.len(), 1);
        let harder = found(&[easy(), graded("skitour", "3.1", 1300, up(0.0))], BOTH);
        assert_eq!(harder.joins.len(), 2);
        let longer = found(&[easy(), graded("skitour", "2.2", 2000, up(0.0))], BOTH);
        assert_eq!(longer.joins.len(), 2);
    }

    #[test]
    fn a_line_joins_the_way_it_follows_closest() {
        let known =
            [route("c2c", Some(up(0.0))), route("c2c", Some(up(0.0015))), route("skitour", Some(up(0.0013)))];
        let found = found(&known, BOTH);
        let pair = found.joins.iter().find(|w| w.docs.len() == 2).unwrap();
        assert_eq!(found.joins.len(), 2);
        assert!(pair.docs.contains(&1) && pair.docs.contains(&2), "{pair:?}");
    }

    #[test]
    fn the_way_people_were_on_last_week_comes_first() {
        let quiet = route("c2c", Some(up(0.0)));
        let busy = Known {
            reports: 12,
            last_report: NaiveDate::from_ymd_opt(2026, 1, 16),
            ..route("c2c", Some(up(0.0076)))
        };
        let found = found(&[quiet, busy], BOTH);
        assert_eq!(found.joins[0].docs, [1]);
        assert_eq!(found.joins[0].reports, 12);
    }

    #[test]
    fn a_way_both_sites_tell_counts_the_outings_of_both() {
        let c2c = Known {
            reports: 3,
            last_report: NaiveDate::from_ymd_opt(2025, 3, 2),
            ..route("c2c", Some(up(0.0)))
        };
        let skitour = Known {
            reports: 4,
            last_report: NaiveDate::from_ymd_opt(2026, 1, 10),
            ..route("skitour", Some(up(0.0002)))
        };
        let found = found(&[c2c, skitour], BOTH);
        assert_eq!(found.joins[0].reports, 7);
        assert_eq!(found.joins[0].last_report, NaiveDate::from_ymd_opt(2026, 1, 10));
    }

    #[test]
    fn a_route_without_a_line_is_listed_by_its_name_after_the_drawn_ones() {
        let known = [
            route("skitour", None),
            Known { named: false, ..route("skitour", None) },
            route("c2c", Some(line(&[(6.0, 45.06), TOP]))),
        ];
        let found = found(&known, BOTH);
        let listed: Vec<&[usize]> = found.to_goal.iter().map(|w| &w.docs[..]).collect();
        assert_eq!(listed, [&[2][..], &[0][..]]);
        assert!(found.to_goal[1].starts_at.is_none());
    }

    #[test]
    fn a_mountain_alone_gets_every_way_up_it_with_where_each_starts() {
        let north = (6.0, 45.06);
        let known = [route("c2c", Some(up(0.0))), route("c2c", Some(line(&[north, (6.0, 45.04), TOP])))];
        let found = found(&known, (None, Some(TOP)));
        let starts: Vec<f64> = found.to_goal.iter().map(|w| w.starts_at.unwrap().1).collect();
        assert_eq!(found.to_goal.len(), 2, "{found:?}");
        assert!(starts.iter().any(|lat| (lat - PARK.1).abs() < 1e-6));
        assert!(starts.iter().any(|lat| (lat - north.1).abs() < 1e-6));
        assert!(found.joins.is_empty() && found.from_start.is_empty());
    }

    #[test]
    fn a_start_alone_gets_where_its_lines_go() {
        // One site draws the loop, the other the face it comes down: one way, to the top of the loop.
        let (west, east) = ((5.99, 45.013), (6.01, 45.013));
        let known = [
            route("c2c", Some(line(&[PARK, west, TOP, east, PARK]))),
            route("skitour", Some(line(&[PARK, east, TOP]))),
        ];
        let found = found(&known, (Some(PARK), None));
        let [way] = &found.from_start[..] else { panic!("{found:?}") };
        assert_eq!(way.docs.len(), 2);
        assert!((way.ends_at.1 - TOP.1).abs() < 1e-9 && way.to_gap.is_none());
    }

    #[test]
    fn no_end_no_way() {
        let found = found(&[route("c2c", Some(up(0.0)))], (None, None));
        assert!(found.joins.is_empty() && found.to_goal.is_empty() && found.from_start.is_empty());
    }

    #[test]
    fn a_place_is_the_goal_only_at_its_spot() {
        assert!(at_goal((6.0, 45.001), (6.0, 45.0)));
        assert!(!at_goal((6.0, 45.003), (6.0, 45.0)));
    }

    #[test]
    fn the_store_is_asked_wider_at_the_start_than_at_the_goal() {
        let Reach { start: Some(start), goal: Some(goal), named: Some(named) } = reach(Some(PARK), Some(TOP))
        else {
            panic!()
        };
        assert!(start[3] - start[1] > goal[3] - goal[1] && named[3] - named[1] > start[3] - start[1]);
        assert!((start[3] - PARK.1 - 700.0 / M_PER_DEG_LAT).abs() < 1e-9);
        assert!(reach(None, Some(TOP)).start.is_none());
    }
}
