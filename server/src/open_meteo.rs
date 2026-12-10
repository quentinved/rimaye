//! Open-Meteo (api.open-meteo.com): the forecast at an itinerary's top, for its confidence reading. No key.
//! CC BY 4.0, free for non-commercial use under 10,000 calls a day: "Weather data by Open-Meteo.com" is
//! credited beside the reading. One call per reading, and a reading is kept six hours. The browser asks
//! Open-Meteo itself for what it draws (`web/src/sites/open-meteo.ts`).
use anyhow::Result;
use serde_json::{Value, json};
use std::sync::LazyLock;
use std::time::Duration;

const FORECAST: &str = "https://api.open-meteo.com/v1/forecast";
const DAILY: &str = "weather_code,temperature_2m_max,temperature_2m_min,wind_speed_10m_max,wind_gusts_10m_max,\
wind_direction_10m_dominant,snowfall_sum,rain_sum,precipitation_probability_max,sunshine_duration";
/// Days before today in the answer: the snow and the wind that built what lies there now.
const PAST: usize = 3;

static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .user_agent(concat!("versant/", env!("CARGO_PKG_VERSION"), " (free mountain map)"))
        .timeout(Duration::from_secs(10))
        .build()
        .expect("http client")
});

/// The three days before today, today and the two after, at a point; `top` is its altitude in metres, else
/// the ground's own in the model.
pub async fn forecast(lat: f64, lon: f64, top: Option<i64>) -> Result<Vec<Value>> {
    let top = top.filter(|m| (1..9000).contains(m));
    let elevation = top.map(|m| format!("&elevation={}", (m + 50) / 100 * 100)).unwrap_or_default();
    let url = format!(
        "{FORECAST}?latitude={lat:.2}&longitude={lon:.2}&daily={DAILY}&hourly=freezing_level_height\
         &past_days={PAST}&forecast_days=3&timezone=auto{elevation}"
    );
    let answer: Value = HTTP.get(url).send().await?.error_for_status()?.json().await?;
    Ok(days(&answer))
}

/// WMO weather codes, in the words the web's brief uses.
fn sky(code: i64) -> &'static str {
    match code {
        95.. => "thunderstorms",
        85.. => "snow showers",
        80.. => "showers",
        71.. => "snow",
        51.. => "rain",
        45.. => "fog",
        3.. => "overcast",
        1.. => "some cloud",
        _ => "clear",
    }
}

/// Open-Meteo's answer as one object per day, each number named with its unit. `zero_c_m` is the lowest and
/// highest the freezing level goes that day; a value the model does not give is null.
fn days(answer: &Value) -> Vec<Value> {
    let daily = &answer["daily"];
    let list = |k: &str| daily[k].as_array().map_or(&[][..], Vec::as_slice);
    let zero = answer.pointer("/hourly/freezing_level_height").and_then(Value::as_array);
    let zero = zero.map_or(&[][..], Vec::as_slice);
    let dates = list("time").iter().enumerate();
    dates
        .map(|(i, date)| {
            let at = |k: &str| list(k).get(i).cloned().unwrap_or(Value::Null);
            let hours = zero.iter().skip(i * 24).take(24).filter_map(Value::as_f64);
            let range = hours.fold(None, |r: Option<(f64, f64)>, v| {
                Some(r.map_or((v, v), |(lo, hi)| (lo.min(v), hi.max(v))))
            });
            json!({
                "date": date,
                "past": i < PAST,
                "sky": at("weather_code").as_i64().map(sky),
                "t_min_c": at("temperature_2m_min"),
                "t_max_c": at("temperature_2m_max"),
                "wind_kmh": at("wind_speed_10m_max"),
                "gusts_kmh": at("wind_gusts_10m_max"),
                "wind_from_deg": at("wind_direction_10m_dominant"),
                "snow_cm": at("snowfall_sum"),
                "rain_mm": at("rain_sum"),
                "rain_or_snow_chance_pct": at("precipitation_probability_max"),
                "sun_hours": at("sunshine_duration").as_f64().map(|s| (s / 360.0).round() / 10.0),
                "zero_c_m": range.map(|(lo, hi)| [lo.round(), hi.round()]),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_day_carries_its_numbers_and_the_range_of_the_freezing_level() {
        let mut zero = vec![json!(1800.0); 24];
        zero.extend((0..24).map(|h| if h == 3 { Value::Null } else { json!(2000.0 + f64::from(h) * 10.0) }));
        let answer = json!({
            "daily": {
                "time": ["2026-12-09", "2026-12-10"],
                "weather_code": [73, 1],
                "temperature_2m_min": [-9.5, -6.0],
                "temperature_2m_max": [-3.0, 1.5],
                "wind_speed_10m_max": [40.0, 12.0],
                "wind_gusts_10m_max": [85.0, 30.0],
                "wind_direction_10m_dominant": [290, 20],
                "snowfall_sum": [22.4, 0.0],
                "rain_sum": [0.0, 0.0],
                "precipitation_probability_max": [null, 10],
                "sunshine_duration": [0.0, 25200.0],
            },
            "hourly": { "freezing_level_height": zero },
        });
        let days = days(&answer);
        assert_eq!(days.len(), 2);
        assert_eq!(days[0]["sky"], "snow");
        assert_eq!(days[0]["snow_cm"], 22.4);
        assert_eq!(days[0]["gusts_kmh"], 85.0);
        assert_eq!(days[0]["rain_or_snow_chance_pct"], Value::Null);
        assert_eq!(days[0]["zero_c_m"], json!([1800.0, 1800.0]));
        assert_eq!(days[1]["sky"], "some cloud");
        assert_eq!(days[1]["sun_hours"], 7.0);
        assert_eq!(days[1]["zero_c_m"], json!([2000.0, 2230.0]));
    }

    #[test]
    fn an_answer_without_days_gives_none() {
        assert_eq!(days(&json!({ "error": true })), Vec::<Value>::new());
    }
}
