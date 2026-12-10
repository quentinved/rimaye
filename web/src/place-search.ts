// A text box that suggests places as one types: Plan's two ends, the drive's start and the line editor's next
// point are given this way, without touching the map. The mountain index answers as one types; towns and
// addresses (a home to drive from) come from OpenStreetMap only when asked, as Nominatim's terms want.
import { findPlaces } from './sites/versant.ts';
import { searchPlace } from './sites/nominatim.ts';
import { closest, escapeHtml, fmtM, placeKind } from './ui.ts';
import { formatCoords, parseCoordinates } from './coords.ts';
import type { LngLat } from './geo.ts';
import type { NominatimPlace } from './sites/nominatim.ts';
import type { Place } from './types.ts';

/** A place to pick: where it is, its name, and what tells it from its namesakes. */
export interface Found extends Pick<Place, 'name' | 'lon' | 'lat'> {
  about: string;
}

/** A town or an address as OpenStreetMap gives it. A house has no name: its number and street stand for it. */
export function fromOsm(p: NominatimPlace): Found {
  const a = p.address ?? {};
  const street = [a.house_number, a.road].filter(Boolean).join(' ');
  const town = a.village ?? a.town ?? a.city;
  const name = p.name || street || town || p.display_name.split(', ')[0] || p.display_name;
  const about = [street, town, a.county ?? a.state, a.country].filter((part) => part && part !== name);
  return { name, lon: Number(p.lon), lat: Number(p.lat), about: about.join(' · ') };
}

/** Suggests places under `input`, in `list`, as it is typed in; `pick` gets the one clicked, or the first on
 *  Enter. `near`: where a place counts for more than a better-known namesake further away. */
export function placeSearch(
  input: HTMLInputElement,
  list: HTMLElement,
  near: () => LngLat,
  pick: (place: Found) => void,
): void {
  let found: Found[] = [];
  let foundFor = ''; // what `found` answers: Enter takes its first only while the box still says that
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asking: AbortController | undefined;
  const rows = (): string =>
    found
      .map(
        (p, i) =>
          `<button type="button" data-found="${i}"><b>${escapeHtml(p.name)}</b><small>${escapeHtml(p.about)}</small></button>`,
      )
      .join('');
  input.addEventListener('input', () => {
    clearTimeout(timer);
    asking?.abort();
    const q = input.value.trim();
    if (q.length < 2) {
      list.hidden = true;
      return;
    }
    // Coordinates in any usual form are the place itself.
    const at = parseCoordinates(q);
    if (at) {
      found = [{ name: formatCoords(at.lat, at.lon, 'deg') ?? q, lon: at.lon, lat: at.lat, about: 'Coordonnées' }];
      foundFor = q;
      list.hidden = false;
      list.innerHTML = rows();
      return;
    }
    timer = setTimeout(async () => {
      const abort = (asking = new AbortController());
      const [lon, lat] = near();
      let places: Place[] = [];
      try {
        places = await findPlaces({ q, lon: lon.toFixed(4), lat: lat.toFixed(4), bias: 12, limit: 6 }, abort.signal);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
      found = places.map((p) => ({
        name: p.name,
        lon: p.lon,
        lat: p.lat,
        about: [placeKind(p.kind), p.elevation && fmtM(p.elevation), p.areas?.[0]].filter(Boolean).join(' · '),
      }));
      foundFor = q;
      list.hidden = false;
      list.innerHTML = `${found.length ? rows() : '<p class="empty">Aucun sommet, refuge ou village de ce nom.</p>'}
        <button type="button" data-osm><b>Villes et adresses</b><small>Chercher «\u00a0${escapeHtml(q)}\u00a0» sur OpenStreetMap</small></button>`;
    }, 180);
  });
  async function towns(q: string): Promise<void> {
    clearTimeout(timer);
    asking?.abort();
    foundFor = '';
    list.hidden = false;
    list.innerHTML = '<p class="empty">Recherche sur OpenStreetMap…</p>';
    const places = await searchPlace(q).catch(() => null);
    if (input.value.trim() !== q) return; // typed on meanwhile: the index answers that
    found = (places ?? []).map(fromOsm);
    foundFor = q;
    list.innerHTML = found.length
      ? rows()
      : `<p class="empty">${places ? 'OpenStreetMap ne connaît aucune ville ni adresse de ce nom.' : 'OpenStreetMap n’a pas répondu.'} Clique plutôt sur la carte.</p>`;
  }
  function take(place: Found | undefined): void {
    if (!place) return;
    input.value = '';
    list.hidden = true;
    pick(place);
  }
  list.addEventListener('click', (e) => {
    if (closest(e, '[data-osm]')) void towns(input.value.trim());
    else take(found[Number(closest(e, '[data-found]')?.dataset.found)]);
  });
  input.addEventListener('keydown', (e) => {
    const q = input.value.trim();
    // Nothing in the mountain index: Enter looks for a town or an address instead.
    if (e.key === 'Enter' && foundFor === q) {
      if (found[0]) take(found[0]);
      else void towns(q);
    }
    if (e.key === 'Escape') list.hidden = true;
  });
}
