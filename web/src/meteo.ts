// The weather around the map's centre, at its highest and its lowest ground within 3 km: the summit and the valley.
// The same forecast as a place's page (safety.ts `forecast`), at each one's height, five days ahead.
import type { Map as MapLibreMap, Marker } from 'maplibre-gl';
import { $, closest, escapeHtml, fmtM } from './ui.ts';
import { forecast } from './safety.ts';
import type { Day, Hour, Weather } from './safety.ts';
import { terrainAt } from './terrain.ts';
import { aspectLabel, haversine } from './geo.ts';
import type { LngLat } from './geo.ts';
import { compass } from './wind.ts';
import { speedOf, speedUnit, temperatureOf } from './units.ts';

/** A point of the ground and its height (m, NaN where the terrain did not answer). */
export interface Ground {
  at: LngLat;
  e: number;
}

/** Points about every `step` metres within `km` of a centre: the ground the summit and the valley are picked from. */
export function around([lng, lat]: LngLat, km = 3, step = 250): LngLat[] {
  const n = Math.floor((km * 1000) / step);
  const dLat = step / 111320;
  const dLng = dLat / Math.cos((lat * Math.PI) / 180);
  const out: LngLat[] = [];
  for (let j = -n; j <= n; j++)
    for (let i = -n; i <= n; i++) if (i * i + j * j <= n * n) out.push([lng + i * dLng, lat + j * dLat]);
  return out;
}

/** The highest and the lowest of the ground read; null when none of it was. */
export function summitAndValley(ground: readonly Ground[]): { summit: Ground; valley: Ground } | null {
  const known = ground.filter((g) => Number.isFinite(g.e));
  if (!known.length) return null;
  return {
    summit: known.reduce((a, b) => (b.e > a.e ? b : a)),
    valley: known.reduce((a, b) => (b.e < a.e ? b : a)),
  };
}

type Tab = 'summit' | 'valley';
const NAME: Record<Tab, string> = { summit: 'Sommet', valley: 'Vallée' };

export interface Meteo {
  setOn(on: boolean): void;
}

export function createMeteo(map: MapLibreMap): Meteo {
  const card = $('#meteo-card');
  const body = $('#meteo-body');
  let on = false;
  let tab: Tab = 'summit';
  let read: { summit: Ground; valley: Ground } | null = null;
  let weather: Partial<Record<Tab, Weather | null>> = {};
  let from: LngLat | null = null; // the centre last read
  let asked = 0;
  let pin: Marker | null = null;

  const deg = (c: number): string => `${temperatureOf(c)}°`;
  const kmh = (v: number): string => `${speedOf(v)}`;
  const upper = (s: string): string => s.replace(/^./, (c) => c.toUpperCase());
  const wind = (h: Pick<Hour, 'wind' | 'gust' | 'dir'>): string =>
    `Vent ${aspectLabel(compass(h.dir))} ${kmh(h.wind)}, rafales ${kmh(h.gust)} ${speedUnit()}`;
  const zero = (m: number | null): string =>
    m !== null && Number.isFinite(m) ? `0\u00a0°C à ${fmtM(Math.round(m / 50) * 50)}` : '';
  const fall = (snow: number, rain: number): string =>
    snow >= 0.5 ? `${Math.round(snow)}\u00a0cm` : rain >= 0.5 ? `${Math.round(rain)}\u00a0mm` : '';

  // The next 24 hours, three at a time: the first hour's sky and temperature, the strongest wind, what fell.
  function nextHours(hours: readonly Hour[]): string {
    const cells = [];
    for (let i = 0; i + 3 <= Math.min(24, hours.length); i += 3) {
      const three = hours.slice(i, i + 3);
      const h = three[0]!;
      const sum = (k: 'snow' | 'rain'): number => three.reduce((a, x) => a + x[k], 0);
      cells.push(`<div><small>${new Date(h.at).getHours()}\u00a0h</small><b>${deg(h.temp)}</b>
        <span title="${escapeHtml(upper(h.sky))}">${kmh(Math.max(...three.map((x) => x.gust)))}</span>
        <span class="meteo-fall">${fall(sum('snow'), sum('rain'))}</span></div>`);
    }
    return cells.join('');
  }

  const day = (d: Day): string => `<tr>
    <th>${escapeHtml(upper(d.name))}<small>${escapeHtml(d.sky)}</small></th>
    <td>${deg(d.tmin)} / ${deg(d.tmax)}</td>
    <td>${d.wind === undefined ? '' : `${kmh(d.wind)}, `}raf. ${kmh(d.gust)}</td>
    <td>${fall(d.snow, d.rain) || '–'}</td>
    <td>${zero(d.zero).replace('0\u00a0°C à ', '') || '–'}</td>
    <td>${d.sun === undefined ? '' : `${Math.round(d.sun)}\u00a0h`}</td>
  </tr>`;

  function render(): void {
    const w = weather[tab];
    const g = read?.[tab];
    const now = w?.hours?.[0];
    $('#meteo-sum').textContent = g && now ? `${NAME[tab]} ${fmtM(Math.round(g.e))} · ${deg(now.temp)}` : '';
    if (!read) return;
    const tabs = (['summit', 'valley'] as const)
      .map(
        (t) =>
          `<button type="button" data-meteo-tab="${t}" aria-pressed="${t === tab}">${NAME[t]} · ${fmtM(Math.round(read![t].e))}</button>`,
      )
      .join('');
    body.innerHTML = `<div class="seg small meteo-tabs" role="group" aria-label="Où">${tabs}</div>
      ${
        !w || !now
          ? `<p class="av-note">${w === undefined ? 'Lecture de la prévision…' : 'La prévision n’a pas répondu : déplace la carte pour redemander.'}</p>`
          : `<div class="meteo-now"><b>${deg(now.temp)}</b><span>${escapeHtml(upper(now.sky))}<br>${wind(now)}${now.zero === null ? '' : `<br>${zero(now.zero)}`}</span></div>
      <p class="pick-label">Les 24 prochaines heures <small>température, rafales (${speedUnit()}), neige ou pluie</small></p>
      <div class="meteo-hours">${nextHours(w.hours ?? [])}</div>
      <p class="pick-label">5 jours <small>vent et rafales (${speedUnit()}), neige ou pluie, 0\u00a0°C, soleil</small></p>
      <table class="meteo-days">${w.days.map(day).join('')}</table>`
      }
      <p class="credit">${tab === 'summit' ? 'Le point le plus haut' : 'Le point le plus bas'} à moins de 3\u00a0km du centre de la carte (marqué). Prévision du modèle <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> (CC BY 4.0) à cette altitude, pas une mesure. En montagne, le temps tourne plus vite qu’un modèle\u00a0: lis le bulletin local.</p>`;
    pin ??= new maplibregl.Marker({
      element: Object.assign(document.createElement('div'), { className: 'meteo-pin' }),
    });
    pin.setLngLat(read[tab].at).addTo(map);
  }

  async function refresh(): Promise<void> {
    const seq = ++asked;
    const c = map.getCenter();
    from = [c.lng, c.lat];
    const points = around(from);
    const ground = summitAndValley((await terrainAt(points, 12)).map((t, i) => ({ at: points[i]!, e: t.e })));
    if (seq !== asked || !on) return;
    if (!ground) {
      body.innerHTML = '<p class="av-note">Le relief n’a pas répondu ici.</p>';
      return;
    }
    read = ground;
    weather = {};
    render();
    const ask = (g: Ground): Promise<Weather | null> => forecast(g.at[1], g.at[0], g.e, 5).catch(() => null);
    const [summit, valley] = await Promise.all([ask(ground.summit), ask(ground.valley)]);
    if (seq !== asked || !on) return;
    weather = { summit, valley };
    render();
  }

  body.addEventListener('click', (e) => {
    const t = closest(e, '[data-meteo-tab]')?.dataset.meteoTab as Tab | undefined;
    if (!t || t === tab) return;
    tab = t;
    render();
  });
  // A move of more than a kilometre is another summit and another valley.
  map.on('moveend', () => {
    const c = map.getCenter();
    if (on && (!from || haversine(from, [c.lng, c.lat]) > 1000)) void refresh();
  });

  return {
    setOn(next) {
      on = next;
      card.hidden = !on;
      if (on) {
        body.innerHTML = '<p class="av-note">Lecture du relief autour du centre de la carte…</p>';
        void refresh();
      } else {
        asked++;
        from = null;
        read = null;
        pin?.remove();
      }
    },
  };
}
