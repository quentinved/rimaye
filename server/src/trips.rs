//! Which itineraries pass by which places to sleep, and where along each: what a trip of several days is made
//! of. Values in, values out.
use crate::geo::Point;
use crate::plan::{Path, metres};

/// How near a line must pass a place to sleep to lead there: the hut's point and the drawn line are each off by
/// the width of a terrace or a zigzag.
const TOUCH_M: f64 = 250.0;
const M_PER_DEG: f64 = 111_195.0;

/// A place to sleep on a line: the line's index and the place's, how far along the line, in metres, it is
/// passed, and how long the line is.
#[derive(Debug, PartialEq)]
pub struct Touch {
    pub route: usize,
    pub stay: usize,
    pub along: f64,
    pub length: f64,
}

/// Every place to sleep in `stays` that a line of `lines` (each its parts, in degrees) passes by.
pub fn touches(lines: &[Vec<Vec<Point>>], stays: &[Point]) -> Vec<Touch> {
    let mut out = Vec::new();
    for (route, parts) in lines.iter().enumerate() {
        let Some(&origin) = parts.iter().flatten().next() else { continue };
        let Some(path) = Path::new(parts, origin) else { continue };
        let near = around(parts);
        for (stay, &at) in stays.iter().enumerate() {
            if !near(at) {
                continue;
            }
            if let Some(hit) = path.first_pass(metres(origin, at), TOUCH_M) {
                out.push(Touch { route, stay, along: hit.along, length: path.length });
            }
        }
    }
    out
}

/// Whether a point is within `TOUCH_M` of the box around a line: those outside need no closer look.
fn around(parts: &[Vec<Point>]) -> impl Fn(Point) -> bool {
    let all = || parts.iter().flatten();
    let (w, e) = all().fold((f64::MAX, f64::MIN), |(w, e), p| (w.min(p.0), e.max(p.0)));
    let (s, n) = all().fold((f64::MAX, f64::MIN), |(s, n), p| (s.min(p.1), n.max(p.1)));
    let dy = TOUCH_M / M_PER_DEG;
    let dx = dy / n.abs().max(s.abs()).to_radians().cos().max(0.1);
    move |(lon, lat)| lon >= w - dx && lon <= e + dx && lat >= s - dy && lat <= n + dy
}

#[cfg(test)]
mod tests {
    use super::*;

    // About 11 km due north.
    fn north() -> Vec<Vec<Point>> {
        vec![(0..=20).map(|i| (6.0, 45.0 + f64::from(i) * 0.005)).collect()]
    }

    #[test]
    fn a_hut_beside_the_line_is_passed_where_it_stands() {
        let found = touches(&[north()], &[(6.001, 45.05)]);
        let [t] = &found[..] else { panic!("{found:?}") };
        assert_eq!((t.route, t.stay), (0, 0));
        assert!((t.along - 5_530.0).abs() < 60.0, "{t:?}");
        assert!((t.length - 11_060.0).abs() < 100.0, "{t:?}");
    }

    #[test]
    fn a_hut_far_off_the_line_is_not_on_it() {
        assert_eq!(touches(&[north()], &[(6.01, 45.05), (6.0, 45.2)]), []);
    }

    #[test]
    fn a_line_up_and_back_down_reaches_the_hut_on_the_way_up() {
        // Up 5.5 km, then back down 118 m to the east, which runs nearer the hut.
        let up = (0..=10).map(|i| (6.0, 45.0 + f64::from(i) * 0.005));
        let down = (0..=10).rev().map(|i| (6.0015, 45.0 + f64::from(i) * 0.005));
        let found = touches(&[vec![up.chain(down).collect()]], &[(6.0013, 45.02)]);
        let [t] = &found[..] else { panic!("{found:?}") };
        assert!((t.along - 2_212.0).abs() < 60.0, "{t:?}");
    }

    #[test]
    fn a_hut_where_the_line_begins_is_passed_at_its_start() {
        let found = touches(&[north(), vec![]], &[(6.0005, 44.9995)]);
        let [t] = &found[..] else { panic!("{found:?}") };
        assert!(t.along < 1.0, "{t:?}");
    }
}
