//! Meteotrentino, the Autonomous Province of Trento's weather service: the snow fields its observers read each
//! morning, from its open data (dati.meteotrentino.it, "Dati recenti dei campi neve" and "Anagrafica campi neve" on
//! dati.trentino.it, no key): CC BY 4.0, credit "Meteotrentino". Read with the day before, for the change over a day.
use crate::snow_stations::{Station, depth};
use anyhow::Result;
use chrono::{Days, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Utc};
use chrono_tz::Europe::Rome;
use serde_json::Value;
use std::collections::HashMap;

// Plain http: its https offers only CBC cipher suites, which rustls refuses. The same open data, read-only.
const API: &str = "http://dati.meteotrentino.it/service.asmx";
pub const SOURCE: &str = "trentino";

pub async fn stations(http: &reqwest::Client) -> Result<Vec<Station>> {
    let get =
        |url: String| async move { http.get(url).send().await?.error_for_status()?.json::<Value>().await };
    let day = |d: NaiveDate| {
        use chrono::Datelike;
        get(format!(
            "{API}/rilieviNeveDiUnGiornoJson?anno={}&mese={}&giorno={}",
            d.year(),
            d.month(),
            d.day()
        ))
    };
    let today = Utc::now().with_timezone(&Rome).date_naive();
    let (fields, now, before) =
        tokio::try_join!(get(format!("{API}/listaCampiNeveJson")), day(today), day(today - Days::new(1)))?;
    Ok(parse(&fields, &now, &before))
}

/// Each field's latest reading, today's or else yesterday's, and the change from yesterday's when both were read.
pub fn parse(fields: &Value, today: &Value, yesterday: &Value) -> Vec<Station> {
    let readings = |day: &Value| -> HashMap<String, (NaiveDateTime, f64)> {
        day["osservazioni"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|o| Some((o["codice_campo"].as_str()?.to_string(), reading(o)?)))
            .collect()
    };
    let (now, before) = (readings(today), readings(yesterday));
    let field = |f: &Value| {
        let code = f["codice"].as_str()?;
        let (&(at, depth), change) = match (now.get(code), before.get(code)) {
            (Some(n), Some(b)) => (n, Some(n.1 - b.1)),
            (Some(n), None) => (n, None),
            (None, Some(b)) => (b, None),
            (None, None) => return None,
        };
        Some(Station {
            source: SOURCE,
            name: title(f["nome"].as_str()?),
            lon: f["lon"].as_f64()?,
            lat: f["lat"].as_f64()?,
            #[expect(clippy::cast_possible_truncation, reason = "an altitude in metres")]
            ele: f["quota"].as_f64().map(|e| e.round() as i32),
            depth,
            change,
            at: Rome.from_local_datetime(&at).earliest()?.with_timezone(&Utc),
        })
    };
    fields["listacampineve"].as_array().into_iter().flatten().filter_map(field).collect()
}

/// When an observer read the field (the day, and the hour as 745 for 7:45) and the depth read, cm; "///" when not.
fn reading(o: &Value) -> Option<(NaiveDateTime, f64)> {
    let day = NaiveDateTime::parse_from_str(o["DataRilievo"].as_str()?, "%Y-%m-%dT%H:%M:%S").ok()?.date();
    let hhmm = u32::try_from(o["Ora"].as_u64()?).ok()?;
    let at = day.and_time(NaiveTime::from_hms_opt(hhmm / 100, hhmm % 100, 0)?);
    Some((at, o["HSnum"].as_str()?.trim().parse().ok().and_then(depth)?))
}

/// "MADONNA DI CAMPIGLIO - PANCUGOLO" as "Madonna Di Campiglio - Pancugolo": the list writes names in capitals.
fn title(name: &str) -> String {
    let mut up = true;
    name.chars()
        .map(|c| {
            let out = if up { c.to_uppercase().next() } else { c.to_lowercase().next() }.unwrap_or(c);
            up = !c.is_alphabetic();
            out
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn obs(code: &str, day: &str, hs: &str) -> Value {
        json!({"codice_campo": code, "DataRilievo": format!("{day}T00:00:00"), "Ora": 745, "HSnum": hs})
    }

    #[test]
    fn a_field_read_today_and_yesterday_gives_the_change_between_the_two() {
        let fields = json!({"listacampineve": [
            {"codice": "23MC", "nome": "MADONNA DI CAMPIGLIO - PANCUGOLO", "quota": 2015, "lat": 46.227, "lon": 10.801},
            {"codice": "11AN", "nome": "ANDALO", "quota": 1047, "lat": 46.171, "lon": 11.001},
            {"codice": "43BU", "nome": "BUFFAURE", "quota": 2060, "lat": 46.430, "lon": 11.723},
        ]});
        let today =
            json!({"osservazioni": [obs("23MC", "2026-12-18", "45 "), obs("11AN", "2026-12-18", "///")]});
        let yesterday =
            json!({"osservazioni": [obs("23MC", "2026-12-17", "32 "), obs("11AN", "2026-12-17", "0  ")]});
        let got = parse(&fields, &today, &yesterday);
        assert_eq!(got.len(), 2, "a field read neither day is left out");
        let c = &got[0];
        assert_eq!(
            (c.name.as_str(), c.ele, c.depth, c.change),
            ("Madonna Di Campiglio - Pancugolo", Some(2015), 45.0, Some(13.0))
        );
        assert_eq!(c.at.to_rfc3339(), "2026-12-18T06:45:00+00:00");
        let a = &got[1];
        assert_eq!((a.depth, a.change), (0.0, None), "not read today: yesterday's reading, without a change");
    }
}
