// The sun dial: the 3D terrain is lit from where the sun really is, at the hour it is or at one picked, so you read
// which faces are in the sun (soft snow, hot climb) and which are in shade (cold snow, cool trail).
// Each face is shaded by its angle to the sun, and each ridge casts its shadow across the valley (shadows.ts).
import { aspectLabel, mapLight, sunPosition, sunTimes } from './geo.ts';
import { compass } from './wind.ts';
import { $, ICON } from './ui.ts';
import { castShadows } from './map.ts';
import type { Map as MapLibreMap } from 'maplibre-gl';

/** The sky's colours and the veil over the map for one height of the sun. */
interface SkyLight {
  sky: string;
  horizon: string;
  fog: string;
  /** The colour laid over the map: dark at night, warm around sunrise and sunset. */
  veil: string;
  veilOpacity: number;
}

interface SunState {
  on: boolean;
  /** Minutes after local midnight. */
  minutes: number;
  /** Following the clock: no hour was picked, or "Maintenant" brought it back. */
  live: boolean;
  /** Set while the day is playing. */
  timer: ReturnType<typeof setInterval> | null;
}

export interface SunOptions {
  onToggle: (on: boolean) => void;
  /** Puts the season's sky back when the dial closes. */
  restoreSky: () => void;
}

export interface Sun {
  toggle(): void;
  readonly on: boolean;
}

const clock = (): number => {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
};
// A fly-over lights the map with its own hour of passage (flyover.ts) and says when it gives the light back.
const flying = (): boolean => document.body.classList.contains('flying');
const hhmm = (min: number): string =>
  `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(Math.round(min) % 60).padStart(2, '0')}`;
const mix = (a: readonly number[], b: readonly number[], t: number): number[] =>
  a.map((v, i) => Math.round(v + (b[i]! - v) * t));
const rgb = (c: readonly number[]): string => `rgb(${c.join(',')})`;

// Sky and light by sun height: night, alpenglow around the horizon, full day.
function light(alt: number): SkyLight {
  const day = Math.min(1, Math.max(0, (alt + 6) / 12)); // 0 at -6° (dusk), 1 at +6°
  const glow = Math.max(0, 1 - Math.abs(alt - 2) / 9); // strongest when the sun sits on the horizon
  return {
    sky: rgb(mix(mix([8, 12, 30], [106, 166, 228], day), [255, 140, 90], glow * 0.25)),
    horizon: rgb(mix(mix([20, 26, 52], [230, 239, 248], day), [255, 150, 100], glow * 0.75)),
    fog: rgb(mix(mix([14, 18, 38], [221, 231, 241], day), [255, 176, 140], glow * 0.5)),
    veil: glow > 0.05 && alt > -2 ? 'rgb(255, 120, 70)' : 'rgb(8, 12, 34)',
    veilOpacity: alt < -2 ? Math.min(0.62, 0.25 + (-alt - 2) * 0.05) : Math.max(glow * 0.14, (1 - day) * 0.3),
  };
}

export function createSun(map: MapLibreMap, { onToggle, restoreSky }: SunOptions): Sun {
  const bar = $('#sun-bar');
  const state: SunState = { on: false, minutes: clock(), live: true, timer: null };

  bar.innerHTML = `
    <button type="button" class="icon-btn" id="sun-play" aria-label="Jouer la journée">${ICON.play}</button>
    <div class="sun-main">
      <div class="sun-line"><b id="sun-time"></b><span id="sun-facts"></span></div>
      <div class="sun-track"><i id="sun-day"></i><input id="sun-slider" type="range" min="0" max="1435" step="5" aria-label="Heure de la journée"></div>
    </div>
    <button type="button" class="pill" id="sun-now">Maintenant</button>`;
  const slider = $<HTMLInputElement>('#sun-slider');
  let shadowsAt = 0;

  function apply(): void {
    const { lng, lat } = map.getCenter();
    const date = new Date();
    date.setHours(0, state.minutes, 0, 0);
    const sun = sunPosition(date, lat, lng);
    const { rise, set } = sunTimes(date, lat, lng);
    slider.value = String(state.minutes);
    $('#sun-time').textContent = hhmm(state.minutes);
    $('#sun-sum').textContent = state.live ? `${hhmm(state.minutes)} · maintenant` : hhmm(state.minutes);
    $('#sun-now').setAttribute('aria-pressed', String(state.live));
    $('#sun-facts').textContent =
      sun.altitude > 0
        ? `Soleil côté ${aspectLabel(compass(sun.azimuth))}, ${Math.round(sun.altitude)}° de haut · coucher ${set == null ? '–' : hhmm(set)}`
        : `${state.live ? 'Vue de jour' : 'Nuit'} · lever ${rise == null ? '–' : hhmm(rise)}`;
    if (rise != null && set != null) {
      $('#sun-day').style.left = `${(rise / 1440) * 100}%`;
      $('#sun-day').style.width = `${((set - rise) / 1440) * 100}%`;
    }
    const lamp = mapLight(sun, state.live);
    const l = light(lamp.altitude);
    map.setPaintProperty('sun-shade', 'hillshade-illumination-direction', lamp.azimuth);
    map.setPaintProperty('sun-shade', 'hillshade-illumination-altitude', Math.min(88, Math.max(10, lamp.altitude)));
    // A low sun rakes the relief: deeper shadows, warmer highlights.
    map.setPaintProperty(
      'sun-shade',
      'hillshade-exaggeration',
      lamp.altitude > 0 ? 0.42 + 0.2 * (1 - Math.min(1, lamp.altitude / 40)) : 0.15,
    );
    map.setPaintProperty(
      'sun-shade',
      'hillshade-highlight-color',
      lamp.altitude < 12 ? 'rgba(255, 178, 120, 0.4)' : 'rgba(255, 248, 230, 0.28)',
    );
    // While the day plays, the shadows keep up twice a second: every new hour of them is a screen of tiles to draw.
    if (!state.timer || performance.now() - shadowsAt > 500) {
      castShadows(map, lamp === sun ? sun : null);
      shadowsAt = performance.now();
    }
    map.setPaintProperty('night', 'background-color', l.veil);
    map.setPaintProperty('night', 'background-opacity', l.veilOpacity);
    map.setSky({
      'sky-color': l.sky,
      'horizon-color': l.horizon,
      'fog-color': l.fog,
      'sky-horizon-blend': 0.6,
      'horizon-fog-blend': 0.6,
      'fog-ground-blend': 0.72,
    });
  }

  function stop(): void {
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
    $('#sun-play').innerHTML = ICON.play;
  }

  function setOn(on: boolean): void {
    state.on = on;
    $('#sun-card').hidden = !on;
    stop();
    for (const id of ['sun-shade', 'night']) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    if (on) apply();
    else {
      castShadows(map, null);
      restoreSky();
    }
    onToggle(on);
  }

  slider.addEventListener('input', () => {
    stop();
    state.live = false;
    state.minutes = Number(slider.value);
    apply();
  });
  $('#sun-now').addEventListener('click', () => {
    stop();
    state.live = true;
    state.minutes = clock();
    apply();
  });
  // Live, the light moves on with the clock; the shadows ask for new tiles only every 2° of the sun (castShadows).
  setInterval(() => {
    if (!state.on || !state.live || flying()) return;
    state.minutes = clock();
    apply();
  }, 60_000);
  // Play: the whole day in about twenty seconds, from an hour before sunrise.
  $('#sun-play').addEventListener('click', () => {
    if (state.timer) {
      stop();
      return apply();
    }
    const { lng, lat } = map.getCenter();
    const { rise, set } = sunTimes(new Date(), lat, lng);
    const from = Math.max(0, (rise ?? 360) - 60);
    const to = Math.min(1435, (set ?? 1080) + 60);
    if (state.minutes < from || state.minutes >= to) state.minutes = from;
    state.live = false;
    $('#sun-play').innerHTML = ICON.pause;
    state.timer = setInterval(() => {
      state.minutes += 4;
      if (state.minutes >= to) {
        stop();
        return apply();
      }
      apply();
    }, 90);
  });
  // The sun is not in the same place in the sky 200 km away.
  map.on('moveend', () => state.on && !state.timer && !flying() && apply());
  document.addEventListener('flightstart', () => state.on && restoreSky());
  document.addEventListener('flightend', () => state.on && apply());

  return {
    toggle: () => setOn(!state.on),
    get on(): boolean {
      return state.on;
    },
  };
}
