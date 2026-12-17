//! Geometry helpers: Web Mercator <-> WGS84, line simplification, GeoJSON.
use serde_json::{Value, json};
use std::f64::consts::PI;

/// (x, y) in Web Mercator, or (lon, lat) in degrees.
pub type Point = (f64, f64);
/// An extent as [w, s, e, n].
pub type Bbox = [f64; 4];

const R: f64 = 6_378_137.0;
pub const WORLD_3857: Bbox = [-20_037_508.34, -20_037_508.34, 20_037_508.34, 20_037_508.34];

/// Line detail kept for close-up views, and for the overview (zoomed-out) map.
pub const DETAIL_M: f64 = 5.0;
pub const OVERVIEW_M: f64 = 30.0;

pub fn from_lonlat(lon: f64, lat: f64) -> Point {
    (lon.to_radians() * R, (PI / 4.0 + lat.to_radians() / 2.0).tan().ln() * R)
}

pub fn to_lonlat(x: f64, y: f64) -> Point {
    ((x / R).to_degrees(), (2.0 * (y / R).exp().atan() - PI / 2.0).to_degrees())
}

/// Parts of a GeoJSON Point/LineString/MultiLineString string, as (x, y) (extra z/m values dropped).
pub fn parse_parts(geojson: &str) -> Option<Vec<Vec<Point>>> {
    parts(&serde_json::from_str(geojson).ok()?)
}

/// The same, of a geometry already read.
pub fn parts(v: &Value) -> Option<Vec<Vec<Point>>> {
    let pt = |p: &Value| Some((p.get(0)?.as_f64()?, p.get(1)?.as_f64()?));
    let line = |l: &Value| l.as_array().map(|a| a.iter().filter_map(pt).collect::<Vec<_>>());
    let coords = v.get("coordinates")?;
    match v.get("type")?.as_str()? {
        "Point" => Some(vec![vec![pt(coords)?]]),
        "LineString" => Some(vec![line(coords)?]),
        "MultiLineString" => Some(coords.as_array()?.iter().filter_map(line).collect()),
        _ => None,
    }
}

/// Where a Camptocamp document is, in degrees: the first point of its Web Mercator geometry.
pub fn first_lonlat(geojson: &str) -> Option<Point> {
    let (x, y) = *parse_parts(geojson)?.first()?.first()?;
    Some(to_lonlat(x, y))
}

/// Douglas-Peucker, iterative (GPS tracks can have tens of thousands of points). A tolerance of 0 keeps every point.
pub fn simplify(points: &[Point], tolerance: f64) -> Vec<Point> {
    if points.len() < 3 || tolerance <= 0.0 {
        return points.to_vec();
    }
    let mut keep = vec![false; points.len()];
    keep[0] = true;
    keep[points.len() - 1] = true;
    let mut stack = vec![(0usize, points.len() - 1)];
    while let Some((a, b)) = stack.pop() {
        let (ax, ay) = points[a];
        let (bx, by) = points[b];
        let (dx, dy) = (bx - ax, by - ay);
        let len2 = dx * dx + dy * dy;
        let mut best = (0.0, 0usize);
        for (i, &(px, py)) in (a + 1..).zip(&points[a + 1..b]) {
            let d = if len2 == 0.0 {
                (px - ax).hypot(py - ay)
            } else {
                let t = (((px - ax) * dx + (py - ay) * dy) / len2).clamp(0.0, 1.0);
                (px - ax - t * dx).hypot(py - ay - t * dy)
            };
            if d > best.0 {
                best = (d, i);
            }
        }
        if best.0 > tolerance {
            keep[best.1] = true;
            stack.push((a, best.1));
            stack.push((best.1, b));
        }
    }
    points.iter().zip(keep).filter(|(_, k)| *k).map(|(p, _)| *p).collect()
}

/// Whether a Web Mercator line given with a document is drawn for it, `at` being the document's own point. Two
/// points are a placeholder (a straight stroke, not a way up), and a line that passes farther from the document
/// than both 2 km and its own length was drawn for somewhere else.
pub fn drawn_here(parts: &[Vec<Point>], at: Point) -> bool {
    if parts.iter().filter(|p| p.len() > 1).map(Vec::len).sum::<usize>() < 3 {
        return false;
    }
    let dist = |a: Point, b: Point| (a.0 - b.0).hypot(a.1 - b.1);
    let to_segment = |a: Point, b: Point| {
        let (dx, dy) = (b.0 - a.0, b.1 - a.1);
        let len2 = dx * dx + dy * dy;
        let t =
            if len2 == 0.0 { 0.0 } else { (((at.0 - a.0) * dx + (at.1 - a.1) * dy) / len2).clamp(0.0, 1.0) };
        dist(at, (a.0 + t * dx, a.1 + t * dy))
    };
    let segments = || parts.iter().flat_map(|p| p.windows(2));
    let length: f64 = segments().map(|w| dist(w[0], w[1])).sum();
    let near = segments().map(|w| to_segment(w[0], w[1])).fold(f64::INFINITY, f64::min);
    // Mercator stretches lengths by 1/cos(lat): the 2 km in the same units.
    near <= length.max(2000.0 / to_lonlat(at.0, at.1).1.to_radians().cos())
}

/// A Web Mercator line from Camptocamp as a light WGS84 GeoJSON line: simplified to `tolerance` metres on
/// the ground, coordinates rounded to ~1 m. Returns the geometry and its [w, s, e, n] extent.
pub fn mercator_line_to_geojson(parts: &[Vec<Point>], tolerance: f64) -> Option<(Value, Bbox)> {
    let mut ext = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
    let mut out = Vec::new();
    for part in parts.iter().filter(|p| p.len() > 1) {
        let lat0 = to_lonlat(part[0].0, part[0].1).1;
        // Mercator stretches distances by 1/cos(lat).
        let simplified = simplify(part, tolerance / lat0.to_radians().cos());
        out.push(lonlat_part(simplified.iter().map(|&(x, y)| to_lonlat(x, y)), &mut ext));
    }
    finish(&out, ext)
}

/// Same for lines already in WGS84 (Skitour GPX).
pub fn lonlat_line_to_geojson(parts: &[Vec<Point>], tolerance: f64) -> Option<(Value, Bbox)> {
    let mut ext = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
    let mut out = Vec::new();
    for part in parts.iter().filter(|p| p.len() > 1) {
        let k = part[0].1.to_radians().cos();
        // Simplify in a local metric frame so the tolerance is in metres.
        let metric: Vec<_> = part.iter().map(|&(lon, lat)| (lon * 111_320.0 * k, lat * 110_574.0)).collect();
        let simplified = simplify(&metric, tolerance);
        out.push(lonlat_part(
            simplified.iter().map(|&(x, y)| (x / (111_320.0 * k), y / 110_574.0)),
            &mut ext,
        ));
    }
    finish(&out, ext)
}

/// Swiss LV95 (EPSG 2056) to (lon, lat), by swisstopo's approximate formulas: within a metre over Switzerland.
pub fn lv95_to_lonlat(e: f64, n: f64) -> Point {
    let (y, x) = ((e - 2_600_000.0) / 1e6, (n - 1_200_000.0) / 1e6);
    let lon = 2.677_909_4 + 4.728_982 * y + 0.791_484 * y * x + 0.130_6 * y * x * x - 0.043_6 * y.powi(3);
    let lat = 16.902_389_2 + 3.238_272 * x
        - 0.270_978 * y * y
        - 0.002_528 * x * x
        - 0.044_7 * y * y * x
        - 0.014 * x.powi(3);
    (lon / 0.36, lat / 0.36)
}

/// French Lambert-93 (EPSG 2154) to (lon, lat). Its GRS80 ellipsoid is WGS84's within a millimetre.
pub fn lambert93_to_lonlat(x: f64, y: f64) -> Point {
    const A: f64 = 6_378_137.0;
    let e = (2.0 / 298.257_222_101 - 1.0 / 298.257_222_101_f64.powi(2)).sqrt();
    let m = |p: f64| p.cos() / (1.0 - (e * p.sin()).powi(2)).sqrt();
    let t = |p: f64| (PI / 4.0 - p / 2.0).tan() / ((1.0 - e * p.sin()) / (1.0 + e * p.sin())).powf(e / 2.0);
    let (p1, p2, p0) = (49f64.to_radians(), 44f64.to_radians(), 46.5f64.to_radians());
    let n = (m(p1).ln() - m(p2).ln()) / (t(p1).ln() - t(p2).ln());
    let f = m(p1) / (n * t(p1).powf(n));
    let (dx, dy) = (x - 700_000.0, A * f * t(p0).powf(n) - (y - 6_600_000.0));
    let tt = (dx.hypot(dy) / (A * f)).powf(1.0 / n);
    let mut lat = PI / 2.0 - 2.0 * tt.atan();
    for _ in 0..6 {
        lat = PI / 2.0 - 2.0 * (tt * ((1.0 - e * lat.sin()) / (1.0 + e * lat.sin())).powf(e / 2.0)).atan();
    }
    ((dx.atan2(dy) / n).to_degrees() + 3.0, lat.to_degrees())
}

/// The lines of a WKB LineString or MultiLineString as [x, y, z] (z 0 when it has none): ISO WKB as in a
/// GeoPackage (Z types from 1000), or EWKB as SpatiaLite files hold it (Z flag in the top bit). Little-endian.
pub fn wkb_lines(b: &[u8]) -> Option<Vec<Vec<[f64; 3]>>> {
    let mut at = 0;
    let lines = wkb_geometry(b, &mut at)?;
    (at == b.len()).then_some(lines)
}

fn wkb_geometry(b: &[u8], at: &mut usize) -> Option<Vec<Vec<[f64; 3]>>> {
    let word = |at: &mut usize| -> Option<u32> {
        let w = u32::from_le_bytes(b.get(*at..*at + 4)?.try_into().ok()?);
        *at += 4;
        Some(w)
    };
    if *b.get(*at)? != 1 {
        return None;
    }
    *at += 1;
    let code = word(at)?;
    let (flags, iso) = (code >> 30, (code & 0x0FFF_FFFF) / 1000);
    let z = flags & 2 != 0 || matches!(iso, 1 | 3);
    let dims = 2 + usize::from(z) + usize::from(flags & 1 != 0 || matches!(iso, 2 | 3));
    let count = word(at)? as usize;
    match (code & 0x0FFF_FFFF) % 1000 {
        2 => {
            let coords = b.get(*at..*at + count * dims * 8)?;
            *at += coords.len();
            let read = |i: usize| f64::from_le_bytes(coords[i * 8..i * 8 + 8].try_into().unwrap_or_default());
            Some(vec![
                (0..count)
                    .map(|p| [read(p * dims), read(p * dims + 1), if z { read(p * dims + 2) } else { 0.0 }])
                    .collect(),
            ])
        }
        5 => (0..count).map(|_| wkb_geometry(b, at).filter(|l| l.len() == 1)?.pop()).collect(),
        _ => None,
    }
}

/// The WKB of a GeoPackage geometry, after its header: "GP", a version, flags whose bits 1-3 give the
/// envelope's size, the SRS id.
pub fn gpkg_wkb(b: &[u8]) -> Option<&[u8]> {
    let envelope = match (b.get(3)? >> 1) & 7 {
        0 => 0,
        1 => 32,
        2 | 3 => 48,
        4 => 64,
        _ => return None,
    };
    (b.get(..2)? == b"GP").then(|| b.get(8 + envelope..))?
}

fn lonlat_part(points: impl Iterator<Item = Point>, ext: &mut Bbox) -> Vec<[f64; 2]> {
    points
        .map(|(lon, lat)| {
            ext[0] = ext[0].min(lon);
            ext[1] = ext[1].min(lat);
            ext[2] = ext[2].max(lon);
            ext[3] = ext[3].max(lat);
            [round5(lon), round5(lat)]
        })
        .collect()
}

fn finish(parts: &[Vec<[f64; 2]>], ext: Bbox) -> Option<(Value, Bbox)> {
    match parts.len() {
        0 => None,
        1 => Some((json!({ "type": "LineString", "coordinates": parts[0] }), ext)),
        _ => Some((json!({ "type": "MultiLineString", "coordinates": parts }), ext)),
    }
}

fn round5(v: f64) -> f64 {
    (v * 1e5).round() / 1e5
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mercator_round_trip_mont_blanc() {
        // Mont Blanc summit in EPSG:3857.
        let (lon, lat) = to_lonlat(764_231.0, 5_753_564.0);
        assert!((lon - 6.8652).abs() < 1e-4 && (lat - 45.8326).abs() < 1e-4, "{lon} {lat}");
    }

    #[test]
    fn lonlat_round_trip() {
        let (x, y) = from_lonlat(6.8652, 45.8326);
        let (lon, lat) = to_lonlat(x, y);
        assert!((lon - 6.8652).abs() < 1e-9 && (lat - 45.8326).abs() < 1e-9);
    }

    #[test]
    fn simplify_drops_collinear_points_keeps_corners() {
        let line = [(0.0, 0.0), (1.0, 0.0), (2.0, 0.0), (2.0, 5.0)];
        assert_eq!(simplify(&line, 0.1), vec![(0.0, 0.0), (2.0, 0.0), (2.0, 5.0)]);
    }

    #[test]
    fn a_line_is_drawn_for_its_document_only_when_it_climbs_near_it() {
        let at = from_lonlat(6.9951, 45.8846); // Petites Jorasses : Voie Contamine
        let near = |dlon: f64, dlat: f64| from_lonlat(6.9951 + dlon, 45.8846 + dlat);
        let up_the_face = vec![near(-0.004, 0.0), near(-0.002, 0.0003), near(0.0, 0.0)];
        assert!(drawn_here(&[up_the_face], at));
        // What Camptocamp gives for it: a straight stroke of two points, 1.5 km off.
        let stroke = vec![near(-0.0198, 0.0099), near(-0.0126, 0.0051)];
        assert!(!drawn_here(std::slice::from_ref(&stroke), at));
        let bent_far_away = vec![near(0.1, 0.1), near(0.101, 0.1005), near(0.102, 0.1)];
        assert!(!drawn_here(&[bent_far_away], at));
        // A long traverse may pass a few km from the point that stands for it.
        let traverse: Vec<_> = (0..=20).map(|i| near(f64::from(i) * 0.01, 0.03)).collect();
        assert!(drawn_here(&[traverse], at));
        assert!(!drawn_here(&[vec![at], stroke], at));
    }

    #[test]
    fn parses_4d_gps_tracks() {
        let parts =
            parse_parts(r#"{"type":"LineString","coordinates":[[1,2,800,17e11],[3,4,810,17e11]]}"#).unwrap();
        assert_eq!(parts, vec![vec![(1.0, 2.0), (3.0, 4.0)]]);
        let (g, ext) = mercator_line_to_geojson(&parts, 5.0).unwrap();
        assert_eq!(g["type"], "LineString");
        assert!(ext[0] <= ext[2] && ext[1] <= ext[3]);
    }

    #[test]
    fn swiss_grid_lands_where_swisstopo_says() {
        // swisstopo's worked example, and Bern's old observatory, the grid's origin.
        let (lon, lat) = lv95_to_lonlat(2_700_000.0, 1_100_000.0);
        assert!((lon - 8.730_497).abs() < 1e-5 && (lat - 46.044_131).abs() < 1e-5, "{lon} {lat}");
        let (lon, lat) = lv95_to_lonlat(2_600_000.0, 1_200_000.0);
        assert!((lon - 7.438_637).abs() < 1e-5 && (lat - 46.951_081).abs() < 1e-5, "{lon} {lat}");
    }

    #[test]
    fn french_grid_lands_on_the_summit_camptocamp_gives() {
        let (lon, lat) = lambert93_to_lonlat(700_000.0, 6_600_000.0);
        assert!((lon - 3.0).abs() < 1e-12 && (lat - 46.5).abs() < 1e-12, "the grid's origin: {lon} {lat}");
        // The end of Skitourenguru's line up the Dôme de Neige des Écrins, 3 m from Camptocamp's summit.
        let (lon, lat) = lambert93_to_lonlat(964_536.23, 6_430_626.0);
        assert!((lon - 6.353_56).abs() < 1e-4 && (lat - 44.924_3).abs() < 1e-4, "{lon} {lat}");
    }

    fn wkb(code: u32, body: &[u8]) -> Vec<u8> {
        [&[1u8][..], &code.to_le_bytes(), body].concat()
    }

    fn coords(points: &[&[f64]]) -> Vec<u8> {
        let n = u32::try_from(points.len()).unwrap().to_le_bytes();
        [n.to_vec(), points.iter().flat_map(|p| p.iter().flat_map(|v| v.to_le_bytes())).collect()].concat()
    }

    #[test]
    fn reads_lines_as_geopackages_and_spatialite_write_them() {
        let line = wkb(1002, &coords(&[&[1.0, 2.0, 300.0], &[3.0, 4.0, 500.0]]));
        let multi = wkb(1005, &[&2u32.to_le_bytes()[..], &line, &line].concat());
        assert_eq!(wkb_lines(&multi).unwrap(), vec![vec![[1.0, 2.0, 300.0], [3.0, 4.0, 500.0]]; 2]);
        let ewkb_z = wkb(0x8000_0002, &coords(&[&[1.0, 2.0, 0.0], &[3.0, 4.0, 0.0]]));
        assert_eq!(wkb_lines(&ewkb_z).unwrap(), vec![vec![[1.0, 2.0, 0.0], [3.0, 4.0, 0.0]]]);
        let flat = wkb(2, &coords(&[&[1.0, 2.0], &[3.0, 4.0]]));
        assert_eq!(wkb_lines(&flat).unwrap(), vec![vec![[1.0, 2.0, 0.0], [3.0, 4.0, 0.0]]]);
        assert!(wkb_lines(&line[..line.len() - 1]).is_none(), "cut short");
        assert!(wkb_lines(&wkb(3, &[0; 4])).is_none(), "a polygon");
        let header = [b"GP".as_slice(), &[0, 0b11], &2056u32.to_le_bytes(), &[0; 32]].concat();
        assert_eq!(gpkg_wkb(&[header, line.clone()].concat()), Some(line.as_slice()));
    }
}
