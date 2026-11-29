// Open-Meteo (api.open-meteo.com): weather models, asked from the browser, no key. CC BY 4.0, free for
// non-commercial use under 10,000 calls a day: credit it wherever its numbers show.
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
  { id: 'best_match', name: 'Auto', by: 'finest for the place', mesh: '1 to 2 km' },
  { id: 'meteofrance_seamless', name: 'AROME', by: 'Météo-France', mesh: '1.5 km' },
  { id: 'icon_seamless', name: 'ICON-D2', by: 'DWD', mesh: '2 km' },
  { id: 'meteoswiss_icon_seamless', name: 'ICON-CH', by: 'MeteoSwiss', mesh: '1 km' },
  { id: 'ecmwf_ifs025', name: 'IFS', by: 'ECMWF', mesh: '25 km' },
  { id: 'ukmo_seamless', name: 'UKMO', by: 'Met Office', mesh: '10 km' },
  { id: 'gfs_seamless', name: 'GFS', by: 'NOAA', mesh: '13 to 25 km' },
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
 * comma-separated), past_days, forecast_days, models (one id from MODELS). The caller names the variables, so it knows the answer's shape.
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
