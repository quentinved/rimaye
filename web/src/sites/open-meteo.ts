// Open-Meteo (api.open-meteo.com): weather models, asked from the browser, no key. CC BY 4.0, free for
// non-commercial use (no ads or subscriptions) under 10,000 calls a day, 5,000 an hour and 600 a minute: credit
// "Weather data by Open-Meteo.com", linked, wherever its numbers show. Météo-France's models stay under Météo-France's
// own Licence Ouverte.
import { getJson } from './http.ts';

const FORECAST = 'https://api.open-meteo.com/v1/forecast';

/** A weather model, by Open-Meteo's `models` id; `by` made it, `mesh` is its finest cell over the Alps. */
export interface Model {
  id: string;
  name: string;
  by: string;
  mesh: string;
}
// The seamless ids run the regional model while it lasts (about two days) and its global parent after, so
// every model fills the same days. Not every model gives every level: MeteoSwiss has no wind aloft, ECMWF
// none at 800 hPa, Météo-France no freezing level. A missing value comes back null.
export const MODELS: readonly [Model, ...Model[]] = [
  { id: 'best_match', name: 'Auto', by: 'le plus fin pour le lieu', mesh: '1 à 2 km' },
  { id: 'meteofrance_seamless', name: 'AROME', by: 'Météo-France', mesh: '1,5 km' },
  { id: 'icon_seamless', name: 'ICON-D2', by: 'DWD', mesh: '2 km' },
  { id: 'meteoswiss_icon_seamless', name: 'ICON-CH', by: 'MétéoSuisse', mesh: '1 km' },
  { id: 'ecmwf_ifs025', name: 'IFS', by: 'ECMWF', mesh: '25 km' },
  { id: 'ukmo_seamless', name: 'UKMO', by: 'Met Office', mesh: '10 km' },
  { id: 'gfs_seamless', name: 'GFS', by: 'NOAA', mesh: '13 à 25 km' },
];

/** One list per variable asked, an entry per hour; `time` holds the hours' local names. */
export type Series = Record<string, unknown[]>;
/** An hourly forecast for one point. Every hour is named with `utc_offset_seconds`, the offset in force when
 *  asked, even past a change of summer time; `timezone` is the point's own zone ("Europe/Paris"). */
export interface Forecast {
  utc_offset_seconds: number;
  timezone: string;
  hourly: Series;
}

/**
 * A forecast, in the time zone of the point asked. `params` are Open-Meteo's own: latitude and longitude (one
 * value, or a list for several points: the answer is then a list), elevation, hourly and daily (the variables,
 * comma-separated), past_days, forecast_days, models (ids from MODELS, comma-separated: several name each list
 * with the model, see `modelSeries`). The caller names the variables, so it knows the answer's shape.
 */
export function openMeteoForecast<T>(
  params: Record<string, string | number | undefined>,
  timeoutMs?: number,
): Promise<T> {
  const query = Object.entries(params)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  return getJson<T>(
    `${FORECAST}?${query}&timezone=auto`,
    timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : undefined,
  );
}

/** One model's lists out of an answer that asked for several: Open-Meteo then names every variable with the
 *  model's id after it (`wind_speed_10m_icon_seamless`). */
export function modelSeries(h: Series, model: string): Series {
  const end = `_${model}`;
  return Object.fromEntries(
    Object.entries(h).flatMap(([k, v]) =>
      k === 'time' ? [[k, v]] : k.endsWith(end) ? [[k.slice(0, -end.length), v]] : [],
    ),
  );
}
