// Neige & météo's weather map: one field of the forecast coloured over the view, hour by hour for two days, from
// Open-Meteo on the same grid of points as the fresh snow (model-grid.ts).
import type { ImageSource, Map as MapLibreMap } from 'maplibre-gl';
import { $, $$, closest, escapeHtml } from './ui.ts';
import { flatViewBox } from './geo.ts';
import type { LngLat } from './geo.ts';
import { gridCorners, gridPicture, gridPoints, modelGrid, scaleColour, scaleGradient } from './model-grid.ts';
import type { ColourScale, Grid } from './model-grid.ts';
import { openMeteoForecast } from './sites/open-meteo.ts';
import { speedOf, speedUnit, temperatureOf, units } from './units.ts';

const HOURS = 48;
const KEPT_MS = 3600e3; // a model's run is hourly at best

export type FieldId = 'temp' | 'precip' | 'gust' | 'cloud' | 'visibility' | 'depth';
export interface Field {
  name: string;
  /** Open-Meteo's hourly variable. */
  variable: string;
  scale: ColourScale;
  /** The lowest value the smoothing between points may give. */
  floor: number;
  /** A value in the units the person chose, with or without the unit. */
  say: (value: number) => string;
  unit: () => string;
}

const whole = (v: number): string => String(Math.round(v));

export const FIELDS: Record<FieldId, Field> = {
  temp: {
    name: 'Température',
    variable: 'temperature_2m',
    // From the coldest colour down, the cold stays drawn: the scale starts below any mountain's.
    scale: [
      [-60, 88, 28, 135, 0.65],
      [-20, 88, 28, 135, 0.65],
      [-10, 37, 99, 235, 0.62],
      [0, 186, 230, 253, 0.55],
      [10, 74, 222, 128, 0.55],
      [20, 250, 204, 21, 0.6],
      [30, 220, 38, 38, 0.68],
    ],
    floor: -60,
    say: (v) => temperatureOf(v),
    unit: () => (units() === 'imperial' ? '°F' : '°C'),
  },
  precip: {
    name: 'Pluie et neige',
    variable: 'precipitation',
    scale: [
      [0.1, 186, 230, 253, 0.35],
      [0.5, 56, 189, 248, 0.6],
      [1, 37, 99, 235, 0.7],
      [3, 109, 40, 217, 0.78],
      [8, 236, 72, 153, 0.85],
    ],
    floor: 0,
    say: (v) => (v < 3 ? v.toFixed(1).replace('.', ',').replace(',0', '') : whole(v)),
    unit: () => 'mm/h',
  },
  gust: {
    name: 'Rafales',
    variable: 'wind_gusts_10m',
    scale: [
      [10, 134, 239, 172, 0.25],
      [30, 250, 204, 21, 0.55],
      [50, 249, 115, 22, 0.68],
      [70, 220, 38, 38, 0.75],
      [100, 126, 34, 206, 0.82],
    ],
    floor: 0,
    say: (v) => whole(speedOf(v)),
    unit: speedUnit,
  },
  cloud: {
    name: 'Nuages',
    variable: 'cloud_cover',
    scale: [
      [10, 255, 255, 255, 0.05],
      [50, 235, 240, 248, 0.45],
      [100, 205, 213, 225, 0.85],
    ],
    floor: 0,
    say: whole,
    unit: () => '%',
  },
  visibility: {
    name: 'Visibilité',
    variable: 'visibility',
    scale: [
      [0, 190, 18, 60, 0.75],
      [1000, 249, 115, 22, 0.65],
      [5000, 250, 204, 21, 0.45],
      [15000, 134, 239, 172, 0.2],
      [30000, 134, 239, 172, 0],
    ],
    floor: 0,
    say: (v) => whole(units() === 'imperial' ? v / 1609.344 : v / 1000),
    unit: () => (units() === 'imperial' ? 'mi' : 'km'),
  },
  depth: {
    name: 'Neige au sol',
    variable: 'snow_depth',
    scale: [
      [0.02, 224, 242, 254, 0.4],
      [0.2, 125, 211, 252, 0.6],
      [0.5, 59, 130, 246, 0.7],
      [1, 79, 70, 229, 0.76],
      [2, 147, 51, 234, 0.82],
      [4, 219, 39, 119, 0.86],
    ],
    floor: 0,
    say: (v) => whole(v * 100),
    unit: () => 'cm',
  },
};

/** An hour's values with each hole filled with the mean of the others, so a point the model skips draws no false
 *  zero; null when no point has one. */
export function filled(values: readonly (number | null | undefined)[]): number[] | null {
  const known = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (!known.length) return null;
  const mean = known.reduce((a, v) => a + v, 0) / known.length;
  return values.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : mean));
}

type Hourly = { time: number[] } & Record<string, (number | null)[]>;

export function createWeatherMap(map: MapLibreMap): { setOn(on: boolean): void } {
  const card = $('#weather-card');
  const body = $('#weather-body');
  let on = false;
  let field: FieldId = 'temp';
  let hour = 0;
  let asked = 0;
  let shown: { grid: Grid; points: (Hourly | null)[] } | null = null;

  const kept = new Map<string, { at: number; hourly: Promise<Hourly | null> }>();
  const keyOf = ([lon, lat]: LngLat): string => `${lat.toFixed(3)},${lon.toFixed(3)}`;
  // Every field at once: Open-Meteo counts up to ten variables at a point as one call.
  function read(points: readonly LngLat[]): Promise<(Hourly | null)[]> {
    const now = Date.now();
    // An hour kept across the turn of the clock would put its first value an hour late.
    const fresh = (at: number): boolean => now - at < KEPT_MS && new Date(now).getHours() === new Date(at).getHours();
    const todo = points.filter((p) => !fresh(kept.get(keyOf(p))?.at ?? 0));
    if (todo.length) {
      const answer = openMeteoForecast<{ hourly: Hourly } | { hourly: Hourly }[]>(
        {
          latitude: todo.map((p) => p[1].toFixed(3)).join(','),
          longitude: todo.map((p) => p[0].toFixed(3)).join(','),
          hourly: Object.values(FIELDS)
            .map((f) => f.variable)
            .join(','),
          forecast_hours: HOURS,
          timeformat: 'unixtime',
        },
        20000,
      ).then((a) => (Array.isArray(a) ? a : [a]));
      todo.forEach((p, i) => {
        const hourly = answer.then((all) => all[i]?.hourly ?? null);
        hourly.catch(() => kept.delete(keyOf(p)));
        kept.set(keyOf(p), { at: now, hourly });
      });
    }
    return Promise.all(points.map((p) => kept.get(keyOf(p))?.hourly.catch(() => null) ?? null));
  }

  const say = (text: string): void => {
    $('#weather-note').textContent = text;
  };
  function draw(): void {
    if (!shown) return;
    const f = FIELDS[field];
    const time = shown.points.find((p) => p)?.time[hour];
    const when = new Date((time ?? Date.now() / 1000 + hour * 3600) * 1000);
    const label = when.toLocaleString('fr-FR', { weekday: 'long', hour: '2-digit', minute: '2-digit' });
    $('#weather-when').textContent = label;
    $('#weather-sum').textContent = when.toLocaleString('fr-FR', { weekday: 'short', hour: '2-digit' });
    $('#weather-hour').setAttribute('aria-valuetext', label);
    const values = filled(shown.points.map((p) => p?.[f.variable]?.[hour]));
    const { grid } = shown;
    const layer = map.getSource<ImageSource>('weather-field');
    if (!values) {
      layer?.updateImage({ image: new ImageData(1, 1), coordinates: gridCorners(grid) });
      return say('Le modèle ne donne pas cette valeur ici.');
    }
    const colour = (v: number): ReturnType<typeof scaleColour> => scaleColour(f.scale, v);
    const { width, height, rgba } = gridPicture(values, grid.cols, grid.rows, 32, colour, f.floor);
    layer?.updateImage({ image: new ImageData(rgba, width, height), coordinates: gridCorners(grid) });
    const [low, high] = [Math.min(...values), Math.max(...values)].map(f.say);
    say(`${low === high ? low : `De ${low} à ${high}`} ${f.unit()} aux points lus.`);
  }
  async function refresh(): Promise<void> {
    const seq = ++asked;
    const c = map.getCenter();
    const { clientWidth, clientHeight } = map.getCanvas();
    const grid = modelGrid(flatViewBox(c.lng, c.lat, map.getZoom(), clientWidth, clientHeight, 1.2, 300));
    if (!grid) return say('Rapproche-toi pour voir la météo.');
    say('Lecture du modèle…');
    const points = await read(gridPoints(grid));
    if (seq !== asked || !on) return;
    if (points.every((p) => p === null)) return say('Open-Meteo n’a pas répondu : déplace la carte pour redemander.');
    shown = { grid, points };
    draw();
  }

  body.innerHTML = `<div class="reads" role="group" aria-label="Ce que la carte montre">${Object.entries(FIELDS)
    .map(([id, f]) => `<button type="button" class="pill" data-field="${id}">${escapeHtml(f.name)}</button>`)
    .join('')}</div>
    <label class="slider"><span>Heure <output id="weather-when"></output></span><input id="weather-hour" type="range" min="0" max="${HOURS - 1}" step="1" value="0"></label>
    <div id="weather-legend"></div>
    <p class="av-note" id="weather-note" role="status"></p>
    <p class="credit">Prévision du modèle <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> (CC BY 4.0) à l’altitude de points répartis sur la carte, lissée entre eux\u00a0: une lecture, pas une mesure.</p>`;
  function pick(id: FieldId): void {
    field = id;
    const f = FIELDS[id];
    for (const b of $$('[data-field]', body)) b.setAttribute('aria-pressed', String(b.dataset.field === id));
    // The cold end of the temperatures is one colour: its first step is not worth a tick.
    const steps = f.scale.filter((s) => s[0] > -60);
    $('#weather-legend').innerHTML = `<div class="snow-scale" style="background:${scaleGradient(steps)}"></div>
      <div class="snow-ticks">${steps.map((s) => `<span>${f.say(s[0])}</span>`).join('')}<span>${f.unit()}</span></div>`;
    draw();
  }
  body.addEventListener('click', (e) => {
    const id = closest(e, '[data-field]')?.dataset.field as FieldId | undefined;
    if (id) pick(id);
  });
  $('#weather-hour').addEventListener('input', (e) => {
    hour = Number((e.target as HTMLInputElement).value);
    draw();
  });
  map.on('moveend', () => {
    if (on) void refresh();
  });

  return {
    setOn(next) {
      on = next;
      card.hidden = !on;
      if (!on) return void asked++;
      pick(field);
      void refresh();
    },
  };
}
