// Pages kept on this device from their Save button: itineraries, outings and places, listed in the Saved tab.
import { $, ICON, activityColor, activityLabel, closest, escapeHtml, readStored, toast, writeStored } from './ui.ts';
import { api } from './sites/versant.ts';
import { forecastsAt, levelsAt } from './safety.ts';
import { bestDay, daySignals, daysFrom, defaultWhen, outlookLine, whenDates } from './outlook.ts';
import type { Ground, Signals, When } from './outlook.ts';

/** A page someone saved. `kind` is 'route' or 'outing' for a document, 'place' for a place of the index. */
export interface SavedPage {
  source: string;
  kind: string;
  id: number;
  title: string;
  /** When it was saved, in ms since 1970. */
  saved: number;
  activity?: string;
}
type PageRef = Pick<SavedPage, 'source' | 'kind' | 'id'>;

const STORE = 'versant.saved';
const ref = (p: PageRef): string => `${p.source}/${p.kind}/${p.id}`;
const same = (a: PageRef, b: PageRef): boolean => ref(a) === ref(b);

export const isSaved = (list: readonly SavedPage[], page: PageRef): boolean => list.some((p) => same(p, page));
/** The list with `page` first, once. */
export const withPage = (list: readonly SavedPage[], page: SavedPage): SavedPage[] => [
  page,
  ...list.filter((p) => !same(p, page)),
];
export const withoutPage = (list: readonly SavedPage[], page: PageRef): SavedPage[] =>
  list.filter((p) => !same(p, page));
export const toggled = (list: readonly SavedPage[], page: SavedPage): SavedPage[] =>
  isSaved(list, page) ? withoutPage(list, page) : withPage(list, page);

// Whatever another version of the app, or a hand, left there: only entries that can still open a page.
const read = (): SavedPage[] =>
  readStored<unknown[]>(STORE, []).filter(
    (p): p is SavedPage =>
      typeof p === 'object' &&
      p !== null &&
      typeof (p as SavedPage).source === 'string' &&
      typeof (p as SavedPage).kind === 'string' &&
      Number.isFinite((p as SavedPage).id) &&
      typeof (p as SavedPage).title === 'string',
  );

/** The pages saved on this device, the last saved first. */
export const savedPages = (): SavedPage[] => read();

const label = (saved: boolean): string => `${ICON.saved}<span>${saved ? 'Enregistré' : 'Enregistrer'}</span>`;

/** The Save button of a page, pressed when it is already saved. createSaved handles its clicks. */
export function saveButton(page: Omit<SavedPage, 'saved'>): string {
  const on = isSaved(read(), page);
  return `<button type="button" class="pill save-btn" data-save="${escapeHtml(ref(page))}" data-title="${escapeHtml(page.title)}"${page.activity ? ` data-activity="${escapeHtml(page.activity)}"` : ''} aria-pressed="${on}">${label(on)}</button>`;
}

const KIND: Record<string, string | undefined> = { route: 'Itinéraire', outing: 'Sortie', place: 'Lieu' };

/** Where a saved route or place is, its top, and the latest outing on it, as /api/latest gives them. */
interface Latest {
  lon: number;
  lat: number;
  top: number | null;
  last_report: string | null;
  last_condition: string | null;
}

const GROUND: Record<string, Ground | undefined> = {
  skitouring: 'snow',
  snowshoeing: 'snow',
  mountain_climbing: 'snow',
  snow_ice_mixed: 'snow',
  ice_climbing: 'snow',
  rock_climbing: 'rock',
  via_ferrata: 'rock',
};

/** The pages in the order shown: as saved, or the best looking day first, those with nothing known last. */
export function sortedPages(
  list: readonly SavedPage[],
  scores: ReadonlyMap<string, number>,
  best: boolean,
): SavedPage[] {
  if (!best) return [...list];
  const score = (p: SavedPage): number => scores.get(ref(p)) ?? -Infinity;
  return [...list].sort((a, b) => score(b) - score(a));
}

export interface Saved {
  render(): void;
}

/** The Save buttons wherever they are, and the saved pages in the Saved tab. `open` shows a saved page. */
export function createSaved({ open }: { open: (page: SavedPage) => void }): Saved {
  let when: When = defaultWhen(new Date());
  let best = false;
  // What was last looked up, for which pages and day, and what it found.
  let asked = '';
  const outlooks = new Map<string, Signals>();
  const scores = new Map<string, number>();

  /** The forecast, danger and latest outing of the saved routes and places, in three calls for them all. */
  async function lookUp(list: readonly SavedPage[]): Promise<void> {
    // shortcut: the server compares 60 pages at a time, so a longer list compares its first 60; ask in batches
    // if people keep more.
    const pages = list.filter((p) => p.kind === 'route' || p.kind === 'place').slice(0, 60);
    const key = `${when}|${pages.map(ref).join(',')}`;
    // Only while the Saved tab is on screen, and once for the same pages and day.
    if (!pages.length || key === asked || document.body.dataset.view !== 'saved') return;
    asked = key;
    const now = new Date();
    const today = whenDates('today', now)[0] ?? '';
    const dates = whenDates(when, now);
    try {
      const at = await api<Record<string, Latest | undefined>>('/api/latest', { pages: pages.map(ref).join(',') });
      const known = pages.flatMap((p) => {
        const l = at[ref(p)];
        return l ? [{ p, l }] : [];
      });
      const [weather, levels] = await Promise.all([
        forecastsAt(known.map(({ l }) => ({ lat: l.lat, lon: l.lon, alt: l.top }))),
        levelsAt(known.map(({ l }) => [l.lon, l.lat])).catch(() => []),
      ]);
      if (asked !== key) return;
      outlooks.clear();
      scores.clear();
      known.forEach(({ p, l }, i) => {
        const outing = l.last_report
          ? { ago: daysFrom(l.last_report, today), condition: l.last_condition, near: p.kind === 'place' }
          : null;
        const days = daySignals(weather[i] ?? null, dates, today).map((d): Signals => ({
          ...d,
          danger: levels[i] ?? null,
          outing,
        }));
        const ground = GROUND[p.activity ?? ''] ?? 'other';
        const b = bestDay(days, ground);
        const s = days[b.at];
        if (!s) return;
        outlooks.set(ref(p), s);
        scores.set(ref(p), b.score);
      });
    } catch {
      asked = ''; // the next visit tries again
      return;
    }
    render();
  }
  function show(list: SavedPage[]): void {
    for (const b of document.querySelectorAll<HTMLElement>('[data-save]')) {
      const on = list.some((p) => ref(p) === b.dataset.save);
      b.setAttribute('aria-pressed', String(on));
      b.innerHTML = label(on);
    }
    render();
  }

  function render(): void {
    const list = read();
    const comparable = list.some((p) => p.kind === 'route' || p.kind === 'place');
    $('#saved-when').hidden = !comparable;
    $('#saved-credit').hidden = !comparable || !outlooks.size;
    for (const b of document.querySelectorAll<HTMLElement>('[data-saved-when]'))
      b.setAttribute('aria-pressed', String(b.dataset.savedWhen === when));
    document.querySelector('[data-saved-best]')?.setAttribute('aria-pressed', String(best));
    $('#saved-pages').innerHTML = list.length
      ? sortedPages(list, scores, best)
          .map((p) => {
            const what = [p.activity && activityLabel(p.activity), KIND[p.kind]].filter(Boolean).join(' · ');
            const o = outlooks.get(ref(p));
            const line = o ? outlookLine(o) : '';
            return `<li class="card-row">
          <button type="button" class="card" data-saved-open="${escapeHtml(ref(p))}">
            <span class="card-bar" style="background:${p.kind === 'place' ? 'var(--accent)' : activityColor(p.activity)}"></span>
            <span class="card-body"><b>${escapeHtml(p.title)}</b><small>${escapeHtml(what)}</small>${line ? `<small class="saved-outlook">${escapeHtml(line)}</small>` : ''}</span>
          </button>
          <button type="button" class="icon-btn" data-saved-remove="${escapeHtml(ref(p))}" aria-label="Retirer ${escapeHtml(p.title)} de tes pages enregistrées">${ICON.trash}</button>
        </li>`;
          })
          .join('')
      : '<li class="empty">Appuie sur Enregistrer sur un itinéraire, une sortie ou un sommet pour le garder ici. Tout reste sur cet appareil.</li>';
    void lookUp(list);
  }

  document.addEventListener('click', (e) => {
    const button = closest(e, '[data-save]');
    const opened = closest(e, '[data-saved-open]')?.dataset.savedOpen;
    const removed = closest(e, '[data-saved-remove]')?.dataset.savedRemove;
    const day = closest(e, '[data-saved-when]')?.dataset.savedWhen as When | undefined;
    const list = read();
    if (day) {
      when = day;
      render();
    } else if (closest(e, '[data-saved-best]')) {
      best = !best;
      render();
    } else if (button) {
      const [source = '', kind = '', id] = (button.dataset.save ?? '').split('/');
      const page = {
        source,
        kind,
        id: Number(id),
        title: button.dataset.title ?? '',
        saved: Date.now(),
        ...(button.dataset.activity && { activity: button.dataset.activity }),
      };
      const next = toggled(list, page);
      if (!writeStored(STORE, next))
        return toast('Impossible d’enregistrer\u00a0: le stockage du navigateur est plein ou bloqué.');
      if (next.length > list.length)
        toast(`Enregistré. Tu retrouveras «\u00a0${page.title}\u00a0» dans l’onglet Enregistrés.`);
      show(next);
    } else if (opened) {
      const page = list.find((p) => ref(p) === opened);
      if (page) open(page);
    } else if (removed) {
      const page = list.find((p) => ref(p) === removed);
      if (page && writeStored(STORE, withoutPage(list, page))) show(withoutPage(list, page));
    }
  });

  return { render };
}
