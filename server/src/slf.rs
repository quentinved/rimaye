//! The SLF's avalanche accidents (WSL Institute for Snow and Avalanche Research SLF, Davos): every avalanche in
//! Switzerland since the winter of 1970/71 that caught at least one person, at the point it started from, with
//! the people caught and killed. One CSV on EnviDat, "Avalanche accidents in Switzerland since 1970/71"
//! (doi:10.16904/envidat.411), to which each hydrological year is added once it is over.
//! Terms (read 2026-12-18): CC BY 4.0. The SLF's data service asks for "a clearly visible reference to the data
//! source (WSL Institute for Snow and Avalanche Research SLF)", in a digital product a link to www.slf.ch, and
//! that its services are not used in a way that could overload them: the file is read once a month.
//! Kept: the date, the start and how far it may be off, its altitude and aspect, the municipality, the people
//! caught and killed. Left out: the danger level forecast that day, the slope's angle, the activity.
use crate::opendata;
use crate::store::{self, Avalanche};
use anyhow::{Result, anyhow, bail};
use chrono::NaiveDate;
use sqlx::PgPool;
use tracing::info;

pub const SOURCE: &str = "slf";
// shortcut: the second version of the file, by its address; read the dataset's list of files (EnviDat's CKAN
// `package_show`) if the SLF publishes a third beside it.
const FILE: &str = "https://www.envidat.ch/dataset/aa035efb-630a-4b7f-a406-f7a579a74de9/resource/944beac1-11d1-4c84-9bd9-683d12a3c581/download/version2_avalanche_accidents_all_switzerland_since_1970.csv";
/// The dataset's page: an accident has none of its own.
const PAGE: &str = "https://www.doi.org/10.16904/envidat.411";
/// When the file was last read: it grows once a year.
const DONE: &str = "slf.done";
const ASPECTS: [&str; 8] = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
/// The columns read, in the order `accident` takes them.
const COLUMNS: [&str; 10] = [
    "avalanche.id",
    "date",
    "start.zone.coordinates.latitude",
    "start.zone.coordinates.longitude",
    "coordinates.quality",
    "start.zone.elevation",
    "start.zone.slope.aspect",
    "municipality",
    "number.caught",
    "number.dead",
];

/// One line of the file split into its fields, the quotes undone.
fn fields(line: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if quoted && chars.peek() == Some(&'"') => {
                chars.next();
                out.last_mut().expect("a field").push('"');
            }
            '"' => quoted = !quoted,
            ',' if !quoted => out.push(String::new()),
            _ => out.last_mut().expect("a field").push(c),
        }
    }
    out
}

/// A row of the file. One in ten comes whole inside quotes, its own quotes doubled: one field, split again.
fn row(line: &str) -> Vec<String> {
    match &fields(line)[..] {
        [one] if one.contains(',') => fields(one),
        all => all.to_vec(),
    }
}

/// One accident, from a row's fields at the columns `at` names; None without a date or a start in the Alps.
fn accident(r: &[String], at: &[usize]) -> Option<Avalanche> {
    let get = |i: usize| Some(r.get(*at.get(i)?)?.trim()).filter(|s| !s.is_empty());
    let int = |i: usize| get(i)?.parse::<i32>().ok();
    let (lat, lon) = (get(2)?.parse::<f64>().ok()?, get(3)?.parse::<f64>().ok()?);
    if !(45.0..48.5).contains(&lat) || !(5.0..11.5).contains(&lon) {
        return None;
    }
    Some(Avalanche {
        id: get(0)?.into(),
        day: NaiveDate::parse_from_str(get(1)?, "%Y-%m-%d").ok()?,
        lon,
        lat,
        within_m: int(4),
        elevation: int(5).filter(|m| (100..5000).contains(m)),
        aspect: get(6).filter(|a| ASPECTS.contains(a)).map(Into::into),
        place: get(7).map(Into::into),
        caught: int(8),
        dead: int(9),
        url: PAGE.into(),
    })
}

/// The accidents in the file. Its first lines name it and its update; then come the header and the rows.
fn parse(csv: &str) -> Result<Vec<Avalanche>> {
    let mut lines = csv.lines().skip_while(|l| !l.contains("avalanche.id"));
    let head = row(lines.next().ok_or_else(|| anyhow!("no header in the SLF's file"))?);
    let at = COLUMNS
        .iter()
        .map(|c| head.iter().position(|h| h == c).ok_or_else(|| anyhow!("the SLF's file has no {c} column")))
        .collect::<Result<Vec<_>>>()?;
    Ok(lines.filter_map(|l| accident(&row(l), &at)).collect())
}

/// The SLF's accidents, unless read in the last 30 days (`always` reads them anyway). Returns how many are kept,
/// None when not due.
pub async fn sync(pool: &PgPool, always: bool) -> Result<Option<usize>> {
    if !always && store::ran_within(pool, DONE, 30).await? {
        return Ok(None);
    }
    let csv = opendata::client()?.get(FILE).send().await?.error_for_status()?.text().await?;
    let list = parse(&csv)?;
    // 4,698 accidents up to the winter of 2023/24: far fewer is a broken file, not a lighter history.
    if list.len() < 4000 {
        bail!("the SLF's file holds {} accidents", list.len());
    }
    store::save_avalanches(pool, SOURCE, &list).await?;
    store::set_state(pool, DONE, &chrono::Utc::now().to_rfc3339()).await?;
    info!(kept = list.len(), "SLF avalanche accidents");
    Ok(Some(list.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The head of the real file, and rows as it writes them.
    const FILE: &str = "WSL Institute for Snow and Avalanche Research SLF\r
Avalanche accidents in Switzerland since 1970-1971\r
Update: 2025-02-10 08:56 (UTC)\r
\"avalanche.id,date,date.quality,hydrological.year,canton,municipality,\"\"start.zone.coordinates.latitude\"\",\"\"start.zone.coordinates.longitude\"\",coordinates.quality,start.zone.elevation,start.zone.slope.aspect,start.zone.inclination,\"\"forecasted.dangerlevel.rating1\"\",\"\"forecasted.dangerlevel.rating1.subdivision\"\",\"\"forecasted.dangerlevel.rating2\"\",\"\"forecasted.dangerlevel.rating2.subdivision\"\",\"\"forecasted.most.dangerous.aspect.and.elevation\"\",number.dead,number.caught,number.fully.buried,activity\"\r
eaf26ea4-cd4d-49df-8d45-d85c49e74cf0,2006-02-21,0,2005/06,VS,Orsières,45.93097607,7.11499766,0,2060,N,35_40,3,,,,true,1,1,1,offpiste\r
\"ce05dcd8-6f01-45cb-82ee-990f7637530a,2024-06-27,0,2023/24,VS,\"\"St. Niklaus\"\",46.12193704,7.84862752,,3736,NE,,,,,,,0,2,0,\"\r
afbfcea9-91d4-441d-ba46-c51304b608ed,1970-10-05,0,1970/71,BE,Guttannen,,,,,,,,,,,,0,3,0,transportation.corridor\r
";

    #[test]
    fn an_accident_is_read_with_its_start_and_its_people() {
        let list = parse(FILE).unwrap();
        assert_eq!(
            list[0],
            Avalanche {
                id: "eaf26ea4-cd4d-49df-8d45-d85c49e74cf0".into(),
                day: NaiveDate::from_ymd_opt(2006, 2, 21).unwrap(),
                lon: 7.114_997_66,
                lat: 45.930_976_07,
                within_m: Some(0),
                elevation: Some(2060),
                aspect: Some("N".into()),
                place: Some("Orsières".into()),
                caught: Some(1),
                dead: Some(1),
                url: PAGE.into(),
            }
        );
    }

    #[test]
    fn a_row_written_whole_inside_quotes_is_read_like_the_others() {
        let list = parse(FILE).unwrap();
        let a = &list[1];
        assert_eq!(
            (a.place.as_deref(), a.aspect.as_deref(), a.elevation),
            (Some("St. Niklaus"), Some("NE"), Some(3736))
        );
        assert_eq!((a.caught, a.dead, a.within_m), (Some(2), Some(0), None));
    }

    #[test]
    fn an_accident_without_a_start_is_left_out() {
        assert_eq!(parse(FILE).unwrap().len(), 2);
    }

    #[test]
    fn a_file_without_its_columns_is_refused() {
        assert!(parse("avalanche.id,date\r\nx,2001-01-01\r\n").is_err());
        assert!(parse("").is_err());
    }
}
