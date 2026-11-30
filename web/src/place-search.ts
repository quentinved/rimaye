// A text box that suggests places of the mountain index as one types: Plan's two ends and the line editor's
// next point are given this way, without touching the map.
import { findPlaces } from './sites/versant.ts';
import { closest, escapeHtml, fmtM, placeKind } from './ui.ts';
import type { LngLat } from './geo.ts';
import type { Place } from './types.ts';

/** Suggests places under `input`, in `list`, as it is typed in; `pick` gets the one clicked, or the first on
 *  Enter. `near`: where a place counts for more than a better-known namesake further away. */
export function placeSearch(
  input: HTMLInputElement,
  list: HTMLElement,
  near: () => LngLat,
  pick: (place: Place) => void,
): void {
  let found: Place[] = [];
  let foundFor = ''; // what `found` answers: Enter takes its first only while the box still says that
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asking: AbortController | undefined;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    asking?.abort();
    const q = input.value.trim();
    if (q.length < 2) {
      list.hidden = true;
      return;
    }
    timer = setTimeout(async () => {
      const abort = (asking = new AbortController());
      const [lon, lat] = near();
      try {
        found = await findPlaces({ q, lon: lon.toFixed(4), lat: lat.toFixed(4), bias: 12, limit: 6 }, abort.signal);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        found = [];
      }
      foundFor = q;
      list.hidden = false;
      list.innerHTML = found.length
        ? found
            .map(
              (p, i) =>
                `<button type="button" data-found="${i}"><b>${escapeHtml(p.name)}</b><small>${[placeKind(p.kind), p.elevation && fmtM(p.elevation), p.areas?.[0]].filter(Boolean).map(escapeHtml).join(' · ')}</small></button>`,
            )
            .join('')
        : '<p class="empty">No summit, hut or village by that name. Click the map instead.</p>';
    }, 180);
  });
  function take(place: Place | undefined): void {
    if (!place) return;
    input.value = '';
    list.hidden = true;
    pick(place);
  }
  list.addEventListener('click', (e) => take(found[Number(closest(e, '[data-found]')?.dataset.found)]));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && foundFor === input.value.trim()) take(found[0]);
    if (e.key === 'Escape') list.hidden = true;
  });
}
