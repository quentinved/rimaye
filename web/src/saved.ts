// Pages kept on this device from their Save button: itineraries, outings and places, listed in the Saved tab.
import { $, ICON, activityColor, activityLabel, closest, escapeHtml, readStored, toast, writeStored } from './ui.ts';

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

export interface Saved {
  render(): void;
}

/** The Save buttons wherever they are, and the saved pages in the Saved tab. `open` shows a saved page. */
export function createSaved({ open }: { open: (page: SavedPage) => void }): Saved {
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
    $('#saved-pages').innerHTML = list.length
      ? list
          .map((p) => {
            const what = [p.activity && activityLabel(p.activity), KIND[p.kind]].filter(Boolean).join(' · ');
            return `<li class="card-row">
          <button type="button" class="card" data-saved-open="${escapeHtml(ref(p))}">
            <span class="card-bar" style="background:${p.kind === 'place' ? 'var(--accent)' : activityColor(p.activity)}"></span>
            <span class="card-body"><b>${escapeHtml(p.title)}</b><small>${escapeHtml(what)}</small></span>
          </button>
          <button type="button" class="icon-btn" data-saved-remove="${escapeHtml(ref(p))}" aria-label="Retirer ${escapeHtml(p.title)} de tes pages enregistrées">${ICON.trash}</button>
        </li>`;
          })
          .join('')
      : '<li class="empty">Appuie sur Enregistrer sur un itinéraire, une sortie ou un sommet pour le garder ici. Tout reste sur cet appareil.</li>';
  }

  document.addEventListener('click', (e) => {
    const button = closest(e, '[data-save]');
    const opened = closest(e, '[data-saved-open]')?.dataset.savedOpen;
    const removed = closest(e, '[data-saved-remove]')?.dataset.savedRemove;
    const list = read();
    if (button) {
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
