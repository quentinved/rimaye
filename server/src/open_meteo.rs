//! Open-Meteo (api.open-meteo.com): the forecast at an itinerary's top, for its confidence reading. No key.
//! CC BY 4.0, free for non-commercial use under 10,000 calls a day: "Weather data by Open-Meteo.com" is
//! credited beside the reading. One call per reading, and a reading is kept six hours; a call asking more than ten
//! values counts for more than one. The browser asks Open-Meteo itself for what it draws (`web/src/sites/open-meteo.ts`).
use anyhow::Result;
use serde_json::{Value, json};
use std::ops::Range;
use std::sync::LazyLock;
use std::time::Duration;

const FORECAST: &str = "https://api.open-meteo.com/v1/forecast";
const DAILY: &str = "weather_code,temperature_2m_max,temperature_2m_min,wind_speed_10m_max,wind_gusts_10m_max,\
wind_direction_10m_dominant,snowfall_sum,rain_sum,precipitation_hours,precipitation_probability_max,\
sunshine_duration,apparent_temperature_min";
/// Asked by the hour, and summed up per day: 700 hPa is the free air near 3000 m, where the wind on a ridge or a
/// high summit is, which the wind at 10 m above the model's smoothed ground misses.
const HOURLY: &str = "freezing_level_height,visibility,cape,wind_speed_700hPa";
/// Days before today in the answer: the snow and the wind that built what lies there now.
const PAST: usize = 3;
/// The hours one is out, in local time: a day's visibility, storms and high wind are read over these.
const DAYTIME: Range<usize> = 6..19;

static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .user_agent(concat!("versant/", env!("CARGO_PKG_VERSION"), " (free mountain map)"))
        .timeout(Duration::from_secs(10))
        .build()
        .expect("http client")
});

/// The three days before today, then `ahead` days from today, at a point; `top` is its altitude in metres, else the
/// ground's own in the model.
pub async fn forecast(lat: f64, lon: f64, top: Option<i64>, ahead: usize) -> Result<Vec<Value>> {
    let top = top.filter(|m| (1..9000).contains(m));
    let elevation = top.map(|m| format!("&elevation={}", (m + 50) / 100 * 100)).unwrap_or_default();
    let url = format!(
        "{FORECAST}?latitude={lat:.2}&longitude={lon:.2}&daily={DAILY}&hourly={HOURLY}\
         &past_days={PAST}&forecast_days={ahead}&timezone=auto{elevation}"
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
/// highest the freezing level goes that day; the visibility, the storm energy (CAPE) and the wind near 3000 m are
/// the worst of the daytime hours. A value the model does not give is null.
fn days(answer: &Value) -> Vec<Value> {
    let list = |k: &str| answer["daily"][k].as_array().map_or(&[][..], Vec::as_slice);
    let hourly = |k: &str| answer["hourly"][k].as_array().map_or(&[][..], Vec::as_slice);
    // The lowest and highest an hourly value goes on day `i` between two local hours.
    let span = |k: &str, i: usize, hours: Range<usize>| {
        let values = hourly(k).iter().skip(i * 24 + hours.start).take(hours.len()).filter_map(Value::as_f64);
        values
            .fold(None, |r: Option<(f64, f64)>, v| Some(r.map_or((v, v), |(lo, hi)| (lo.min(v), hi.max(v)))))
    };
    let dates = list("time").iter().enumerate();
    dates
        .map(|(i, date)| {
            let at = |k: &str| list(k).get(i).cloned().unwrap_or(Value::Null);
            json!({
                "date": date,
                "past": i < PAST,
                "sky": at("weather_code").as_i64().map(sky),
                "t_min_c": at("temperature_2m_min"),
                "t_max_c": at("temperature_2m_max"),
                "feels_min_c": at("apparent_temperature_min"),
                "wind_kmh": at("wind_speed_10m_max"),
                "gusts_kmh": at("wind_gusts_10m_max"),
                "wind_3000m_kmh": span("wind_speed_700hPa", i, DAYTIME).map(|(_, hi)| hi.round()),
                "wind_from_deg": at("wind_direction_10m_dominant"),
                "snow_cm": at("snowfall_sum"),
                "rain_mm": at("rain_sum"),
                "wet_hours": at("precipitation_hours"),
                "rain_or_snow_chance_pct": at("precipitation_probability_max"),
                "sun_hours": at("sunshine_duration").as_f64().map(|s| (s / 360.0).round() / 10.0),
                "zero_c_m": span("freezing_level_height", i, 0..24).map(|(lo, hi)| [lo.round(), hi.round()]),
                "visibility_min_km": span("visibility", i, DAYTIME).map(|(lo, _)| (lo / 100.0).round() / 10.0),
                "storm_energy_max_jkg": span("cape", i, DAYTIME).map(|(_, hi)| hi.round()),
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
        // A night of fog and high wind, then a foggy noon: only the hours one is out count.
        let by_hour = |day: [f64; 24], night: f64, noon: f64| -> Vec<Value> {
            let mut hours = day.to_vec();
            hours[2] = night;
            hours[12] = noon;
            hours.into_iter().map(Value::from).collect()
        };
        let mut seen = by_hour([24000.0; 24], 50.0, 350.0);
        seen.extend(vec![Value::Null; 24]);
        let mut cape = vec![json!(0.0); 24];
        cape.extend(by_hour([40.0; 24], 2000.0, 812.4));
        let mut high_wind = by_hour([30.0; 24], 150.0, 94.6);
        high_wind.extend(by_hour([10.0; 24], 10.0, 12.0));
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
                "precipitation_hours": [9.0, 0.0],
                "precipitation_probability_max": [null, 10],
                "sunshine_duration": [0.0, 25200.0],
                "apparent_temperature_min": [-19.2, -9.0],
            },
            "hourly": {
                "freezing_level_height": zero,
                "visibility": seen,
                "cape": cape,
                "wind_speed_700hPa": high_wind,
            },
        });
        let days = days(&answer);
        assert_eq!(days.len(), 2);
        assert_eq!(days[0]["sky"], "snow");
        assert_eq!(days[0]["snow_cm"], 22.4);
        assert_eq!(days[0]["gusts_kmh"], 85.0);
        assert_eq!(days[0]["rain_or_snow_chance_pct"], Value::Null);
        assert_eq!(days[0]["zero_c_m"], json!([1800.0, 1800.0]));
        assert_eq!(days[0]["wet_hours"], 9.0);
        assert_eq!(days[0]["feels_min_c"], -19.2);
        assert_eq!(days[0]["visibility_min_km"], 0.4, "the foggy noon, not the night");
        assert_eq!(days[0]["wind_3000m_kmh"], 95.0, "the windy noon, not the night");
        assert_eq!(days[0]["storm_energy_max_jkg"], 0.0);
        assert_eq!(days[1]["visibility_min_km"], Value::Null);
        assert_eq!(days[1]["storm_energy_max_jkg"], 812.0, "the afternoon, not the night");
        assert_eq!(days[1]["sky"], "some cloud");
        assert_eq!(days[1]["sun_hours"], 7.0);
        assert_eq!(days[1]["zero_c_m"], json!([2000.0, 2230.0]));
    }

    #[test]
    fn an_answer_without_days_gives_none() {
        assert_eq!(days(&json!({ "error": true })), Vec::<Value>::new());
    }
}
