/** The review sheet (`?review=climbingaway`): what the ClimbingAway sync made of each crag of its list. */
import type { Places } from './places.ts';
import { api } from './sites/versant.ts';
import { $, closeOnBackdrop, closest, escapeHtml, fmtDate, ICON, setUrlParams } from './ui.ts';

/** A crag of ClimbingAway's list as the sync left it (`crag_review` in store.rs). */
export interface ReviewCrag {
  id: number;
  name: string;
  area: string | null;
  url: string;
  /** Whether its page was read: the count and grades are then what it says. */
  read: boolean;
  routes: number | null;
  grade_min: string | null;
  grade_max: string | null;
  /** The Camptocamp crag it is, which stands for both on the map. */
  twin: {
    id: number;
    name: string;
    metres: number;
    /** How alike the two names read, from 0 to 1. */
    alike: number;
    routes: number | null;
    grade_min: string | null;
    grade_max: string | null;
    /** Whether its count or grades fill that crag's gaps now. */
    fills: boolean;
  } | null;
}

/** An entry of the list the sync did not keep, and why ("no place", "same spot as Garth"). */
export interface LeftOut {
  id: number | null;
  name: string | null;
  why: string;
}

export interface Review {
  index: { listed: number; left_out: LeftOut[] } | null;
  indexed_at: string | null;
  crags: ReviewCrag[];
}

/** What became of a crag: a crag of its own on the map, the twin filling a Camptocamp crag's gaps, or merged into
 *  one that has all it says. */
export type Fate = 'new' | 'filled' | 'merged';
/** A tab of the sheet: a fate, the new crags whose page is still to read, or the entries left out. */
export type Tab = Fate | 'unread' | 'left';

export const fate = (c: ReviewCrag): Fate => (!c.twin ? 'new' : c.twin.fills ? 'filled' : 'merged');

const unread = (c: ReviewCrag): boolean => !c.twin && !c.read;

/** How many crags each tab holds. */
export function tally(review: Review): Record<Tab, number> {
  const n: Record<Tab, number> = { new: 0, filled: 0, merged: 0, unread: 0, left: review.index?.left_out.length ?? 0 };
  for (const c of review.crags) {
    n[fate(c)] += 1;
    if (unread(c)) n.unread += 1;
  }
  return n;
}

const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The crags of a tab whose name, country or Camptocamp twin holds what was typed, accents aside. */
export function pick(crags: readonly ReviewCrag[], tab: Exclude<Tab, 'left'>, typed: string): ReviewCrag[] {
  const q = fold(typed.trim());
  return crags.filter(
    (c) =>
      (tab === 'unread' ? unread(c) : fate(c) === tab) &&
      (!q || fold(`${c.name} ${c.area ?? ''} ${c.twin?.name ?? ''}`).includes(q)),
  );
}

const TABS: [Tab, string][] = [
  ['new', 'New on the map'],
  ['filled', 'Filled a Camptocamp crag'],
  ['merged', 'Merged into a Camptocamp crag'],
  ['unread', 'Page not read yet'],
  ['left', 'Left out'],
];
// A few hundred rows draw at once; the search narrows the rest.
const SHOWN = 300;

const grades = (lo: string | null, hi: string | null): string =>
  lo && hi && lo !== hi ? `${lo}–${hi}` : (lo ?? hi ?? '');

export function createReview(places: Places): void {
  if (new URLSearchParams(location.search).get('review') !== 'climbingaway') return;
  setUrlParams({ review: null }); // once: a reload does not open it again

  const dialog = document.createElement('dialog');
  dialog.className = 'board review glass';
  dialog.setAttribute('aria-labelledby', 'review-title');
  dialog.innerHTML = `<header>
      <h2 id="review-title">ClimbingAway import</h2>
      <input type="search" class="review-search" placeholder="Crag, country or Camptocamp crag" aria-label="Find a crag">
      <button type="button" class="icon-btn" data-close aria-label="Close">${ICON.close}</button>
    </header>
    <div class="seg small review-tabs" role="group" aria-label="Show"></div>
    <div class="board-body"><p class="empty">Loading the import…</p></div>
    <footer class="board-foot"></footer>`;
  document.body.append(dialog);
  closeOnBackdrop(dialog);
  dialog.addEventListener('keydown', (e) => e.stopPropagation()); // Esc closes the sheet, typing stays in it
  const body = $('.board-body', dialog);
  const search = $<HTMLInputElement>('.review-search', dialog);
  let review: Review | null = null;
  let tab: Tab = 'new';

  function row(c: ReviewCrag): string {
    const own =
      escapeHtml(grades(c.grade_min, c.grade_max)) ||
      `<small>${c.read ? 'none on its page' : 'page not read yet'}</small>`;
    const t = c.twin;
    const twin = t
      ? `<button type="button" class="link" data-open="c2c/${t.id}">${escapeHtml(t.name)}</button>
         <small>${t.metres.toLocaleString('fr-FR')} m away · names ${Math.round(t.alike * 100)}% alike${t.fills ? ' · fills its gaps' : ''}</small>
         <small>Camptocamp: ${t.routes ?? 'no'} routes${grades(t.grade_min, t.grade_max) ? `, ${escapeHtml(grades(t.grade_min, t.grade_max))}` : ', no grades'}</small>`
      : '';
    return `<tr>
      <td><button type="button" class="link" data-open="climbingaway/${c.id}">${escapeHtml(c.name)}</button></td>
      <td>${escapeHtml(c.area ?? '')}</td>
      <td class="num">${c.routes ?? ''}</td>
      <td>${own}</td>
      <td class="review-twin">${twin}</td>
      <td><a href="${escapeHtml(c.url)}" target="_blank" rel="noopener">ClimbingAway</a></td>
    </tr>`;
  }

  function leftOut(list: readonly LeftOut[]): string {
    const q = fold(search.value.trim());
    const rows = list.filter((l) => !q || fold(l.name ?? '').includes(q));
    if (!rows.length) return '<p class="empty">Nothing left out.</p>';
    return `<table class="review-table"><thead><tr><th>Entry</th><th>Why</th></tr></thead><tbody>${rows
      .map((l) => `<tr><td>${escapeHtml(l.name || `#${l.id ?? '?'}`)}</td><td>${escapeHtml(l.why)}</td></tr>`)
      .join('')}</tbody></table>`;
  }

  function draw(): void {
    if (!review) return;
    const n = tally(review);
    $('.review-tabs', dialog).innerHTML = TABS.map(
      ([id, label]) =>
        `<button type="button" data-tab="${id}" aria-pressed="${id === tab}">${label} <b>${n[id].toLocaleString('fr-FR')}</b></button>`,
    ).join('');
    if (tab === 'left') body.innerHTML = leftOut(review.index?.left_out ?? []);
    else {
      const list = pick(review.crags, tab, search.value);
      body.innerHTML = list.length
        ? `<table class="review-table"><thead><tr><th>Crag</th><th>Country</th><th class="num">Routes</th><th>Grades</th><th>Camptocamp crag it is</th><th></th></tr></thead>
           <tbody>${list.slice(0, SHOWN).map(row).join('')}</tbody></table>
           ${list.length > SHOWN ? `<p class="empty">${SHOWN} of ${list.length.toLocaleString('fr-FR')} shown: type a name to find the others.</p>` : ''}`
        : '<p class="empty">No crag here.</p>';
    }
    const listed = review.index?.listed;
    $('.board-foot', dialog).innerHTML = listed
      ? `<span>ClimbingAway listed ${listed.toLocaleString('fr-FR')} crags, read ${escapeHtml(fmtDate(review.indexed_at?.slice(0, 10), { year: 'always' }))}.</span>
         <span>Same crag as Camptocamp's: within 300 m, within 1 km under a name 30% alike, or within 5 km under one 70% alike. It fills Camptocamp's gaps from 50% alike.</span>`
      : '<span>The list has not been read yet: run <code>versant sync climbingaway</code>.</span>';
  }

  dialog.addEventListener('click', (e) => {
    if (closest(e, '[data-close]')) return dialog.close();
    const chosen = TABS.find(([id]) => id === closest(e, '[data-tab]')?.dataset.tab);
    if (chosen) {
      tab = chosen[0];
      return draw();
    }
    const [source, id] = (closest(e, '[data-open]')?.dataset.open ?? '').split('/');
    if (source && id) {
      dialog.close();
      void places.open({ source, id: Number(id) });
    }
  });
  search.addEventListener('input', draw);

  dialog.showModal();
  api<Review>('/api/review/climbingaway')
    .then((r) => {
      review = r;
      draw();
    })
    .catch(() => {
      body.innerHTML = '<p class="empty">The import could not be read. Try again in a moment.</p>';
    });
}
