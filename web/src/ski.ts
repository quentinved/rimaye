// Ski the line: the fly-over, moved by the scroll, from the top of a ski line to its foot, with what the terrain model
// says under each point (altitude, slope, the way it faces, the height left to ski) and the profile coloured by slope.
import { aspectLabel, slopeClass } from './geo.ts';
import type { LngLat, ProfileSample } from './geo.ts';
import { flyAlong } from './flyover.ts';
import { analyse } from './profile.ts';
import { $, ICON, escapeHtml, fmtM } from './ui.ts';
import type { Map as MapLibreMap } from 'maplibre-gl';

const W = 240;
const H = 64;

/** The profile as runs of one colour each: grey under 30°, then the slope map's classes. */
function profilePaths(samples: readonly ProfileSample[], total: number): string {
  const es = samples.map((s) => s.e);
  const lo = Math.min(...es);
  const span = Math.max(1, Math.max(...es) - lo);
  const point = (s: ProfileSample): string =>
    `${((s.d / total) * W).toFixed(1)},${(H - 3 - ((s.e - lo) / span) * (H - 8)).toFixed(1)}`;
  const colour = (s: ProfileSample): string => {
    const c = slopeClass(s.slope);
    return c ? `rgb(${c.rgb.join(',')})` : 'rgba(255,255,255,0.75)';
  };
  const runs: { colour: string; points: string[] }[] = [];
  samples.forEach((s, i) => {
    const c = colour(s);
    const run = runs.at(-1);
    if (run?.colour === c) run.points.push(point(s));
    else runs.push({ colour: c, points: [...(i ? [point(samples[i - 1]!)] : []), point(s)] });
  });
  return runs.map((r) => `<polyline points="${r.points.join(' ')}" stroke="${r.colour}"/>`).join('');
}

/** Starts skiing the line down; the function it returns stops it. */
export function skiTheLine(
  map: MapLibreMap,
  parts: readonly (readonly LngLat[])[],
  { title, onEnd }: { title: string; onEnd: () => void },
): () => void {
  let stopFlight: (() => void) | null = null;
  let ended = false;
  const hud = document.createElement('div');
  hud.className = 'ski-hud';
  hud.setAttribute('role', 'dialog');
  hud.setAttribute('aria-label', `Descendre ${title}`);
  hud.innerHTML = `<header><span class="ski-tag">${ICON.ski}<span>Descendre la ligne</span></span><b>${escapeHtml(title)}</b>
      <button type="button" class="ski-exit">Quitter <kbd>esc</kbd></button></header>
    <p class="ski-hint">Fais défiler, ou glisse vers le haut, pour descendre</p>
    <footer><dl>
      <div><dt>Altitude</dt><dd data-k="e">…</dd></div><div><dt>Pente</dt><dd data-k="slope">…</dd></div>
      <div><dt>Face</dt><dd data-k="aspect">…</dd></div><div><dt>Reste à descendre</dt><dd data-k="drop">…</dd></div>
    </dl><svg class="ski-profile" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"></svg>
    <p class="ski-note">Chaque chiffre est lu sur le modèle de terrain le long de la ligne tracée. Ce ne sont pas les
      conditions du jour\u00a0: ni la neige, ni la vitesse, ni toi.</p></footer>`;
  document.body.append(hud);
  const put = (k: string, text: string): void => {
    const el = $(`[data-k="${k}"]`, hud);
    if (el.textContent !== text) el.textContent = text;
  };

  const end = (): void => {
    if (ended) return;
    ended = true;
    hud.remove();
    onEnd();
  };
  const stop = (): void => (stopFlight ? stopFlight() : end());
  $('.ski-exit', hud).addEventListener('click', stop);

  (async () => {
    // One part, so the fly-over's distances and the samples' are the same.
    const coords = parts.flat();
    const read = await analyse([coords], 'skitour');
    if (ended) return;
    const first = read?.samples[0];
    const last = read?.samples.at(-1);
    if (!read || !first || !last || read.samples.length < 2) return end();
    // A ski line is skied from its top, whichever way it was drawn.
    const total = read.stats.distance;
    const down = first.e >= last.e;
    const line = down ? coords : [...coords].reverse();
    const samples = down ? read.samples : read.samples.map((s) => ({ ...s, d: total - s.d })).reverse();
    const foot = Math.min(first.e, last.e);
    const svg = $<SVGSVGElement>('.ski-profile', hud);
    svg.innerHTML = `${profilePaths(samples, total)}<line class="ski-at" x1="0" x2="0" y1="0" y2="${H}"/>`;
    const at = $<SVGLineElement>('.ski-at', svg);
    let i = 0;
    let moved = false;
    stopFlight = flyAlong(map, line, {
      scrub: true,
      activity: 'skitour',
      title,
      onEnd: end,
      onPlace: (d) => {
        while (i < samples.length - 1 && samples[i + 1]!.d <= d) i++;
        while (i > 0 && samples[i]!.d > d) i--;
        const s = samples[i]!;
        put('e', fmtM(s.e));
        put('slope', `${Math.round(s.slope)}°`);
        put('aspect', s.aspect ? aspectLabel(s.aspect) : '–');
        put('drop', fmtM(Math.max(0, s.e - foot)));
        const x = ((d / total) * W).toFixed(1);
        at.setAttribute('x1', x);
        at.setAttribute('x2', x);
        if (!moved && d > 5) {
          moved = true;
          hud.classList.add('moved');
        }
      },
    });
  })().catch(end);
  return stop;
}
