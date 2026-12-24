// The Beta sheet: the public roadmap, What's new, and which versions of the web app, the server and the
// iPhone app are running. Opened by anything marked `data-board` (the Beta badge), or ?roadmap / ?whats-new.
// With the owner's token (sign in at ?roadmap=owner) the cards can be written, moved and dragged, and the
// messages from the Feedback sheet filed on them.
import changelog from '../../CHANGELOG.md';
import {
  $,
  $$,
  CONDITIONS,
  ICON,
  activityLabel,
  closeOnBackdrop,
  closest,
  escapeHtml,
  fmtDate,
  fmtM,
  readStored,
  renderMarkdown,
  setUrlParams,
  toast,
  writeStored,
} from './ui.ts';
import { LANES, placeAt, releases } from './roadmap.ts';
import type { Card, ContributedItem, InboxItem, Lane, ProposedLineItem } from './roadmap.ts';
import { disciplineOf, lineParts } from './geo.ts';
import { linkText } from './route.ts';
import { api, owner } from './sites/versant.ts';
import type { DocGeometry } from './types.ts';

const RELEASES = releases(changelog);
/** This build's version: the newest entry of CHANGELOG.md. */
const VERSION = RELEASES[0]?.version ?? 'dev';
const SEEN = 'versant.seen-version';
// Put in by the build (build.ts): the commit this page was built from, so a page says whether it is the one deployed.
declare const COMMIT: { sha: string; date: string; edited: boolean } | null | undefined;
const built = typeof COMMIT === 'object' && COMMIT ? COMMIT : null;
// Where versions before the sign-in cookie kept the token, open to any script on the page.
const TOKEN = 'versant.owner';
const SESSION = '/api/board/session';

type Tab = 'roadmap' | 'new';
/** A card being written: an existing one (`id`), a new one, or one made from a message (`from`). */
interface Draft {
  id?: number;
  lane: Lane;
  title: string;
  body: string;
  from?: number;
}

let dialog: HTMLDialogElement;
let tab: Tab = 'roadmap';
let cards: Card[] = [];
let inbox: InboxItem[] = [];
let lines: ProposedLineItem[] = [];
let sent: ContributedItem[] = [];
let problem = '';
let server = '…';
let signedIn = false;
/** A token kept by an older version, being traded for the cookie: the session is asked once it is done. */
let moved: Promise<unknown> = Promise.resolve();
let draft: Draft | null = null;
let dragged = 0;
const signIn = new URLSearchParams(location.search).get('roadmap') === 'owner';

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const day = (iso: string): string => fmtDate(iso.slice(0, 10));
const laneOf = (v: string | undefined): Lane | undefined => LANES.find((l) => l.id === v)?.id;
const fields = (c: Card): Omit<Card, 'id' | 'moved' | 'asked'> => ({
  lane: c.lane,
  title: c.title,
  body: c.body,
  position: c.position,
});

/** The position at the end of `lane`, the card being moved left out. */
function slot(lane: Lane, moving?: number): number {
  const taken = cards.filter((c) => c.lane === lane && c.id !== moving).map((c) => c.position);
  return placeAt(taken, taken.length);
}

// The header stays as it is, so a tab pressed keeps the focus: only what is under it is drawn again.
function render(): void {
  for (const b of $$('[data-board-tab]', dialog)) b.setAttribute('aria-pressed', String(b.dataset.boardTab === tab));
  $('[data-board-tab="new"]', dialog).toggleAttribute('data-news', readStored(SEEN, '') !== VERSION);
  $('.board-body', dialog).innerHTML = tab === 'roadmap' ? roadmap() : whatsNew();
  $('.board-foot', dialog).innerHTML = versions() + ownerFoot();
}

function roadmap(): string {
  if (problem) return `<p class="hint">${escapeHtml(problem)}</p>`;
  return `<div class="lanes">${signedIn ? inboxLane() : ''}${LANES.map(lane).join('')}</div>`;
}

function lane(l: (typeof LANES)[number]): string {
  const here = cards.filter((c) => c.lane === l.id);
  const adding = draft?.id === undefined && draft?.lane === l.id ? draft : null;
  const add = signedIn
    ? `<button type="button" class="link" data-board-new="${l.id}">+ Ajouter une fiche</button>`
    : '';
  return `<section class="lane" data-lane="${l.id}" aria-label="${l.title}">
      <h3>${l.title} <small>${here.length}</small></h3>
      <p class="lane-hint">${l.hint}</p>
      ${here.map(card).join('') || (adding ? '' : '<p class="lane-hint">Rien ici pour l’instant.</p>')}
      ${adding ? editor(adding) : add}
    </section>`;
}

function card(c: Card): string {
  if (draft && draft.id === c.id) return editor(draft);
  const asked = c.asked ? `Demandé par ${c.asked} ${c.asked === 1 ? 'personne' : 'personnes'}` : '';
  const meta = [asked, c.lane === 'done' ? `Livré le ${day(c.moved)}` : ''].filter(Boolean).join(' · ');
  const tools = `<div class="card-tools">
      <select data-board-move="${c.id}" aria-label="Déplacer vers">${LANES.map(
        (l) => `<option value="${l.id}"${l.id === c.lane ? ' selected' : ''}>${l.title}</option>`,
      ).join('')}</select>
      <button type="button" class="link" data-board-edit="${c.id}">Modifier</button>
    </div>`;
  return `<article class="board-card" data-board-card="${c.id}"${signedIn ? ' draggable="true"' : ''}>
      <b>${escapeHtml(c.title)}</b>
      ${c.body ? `<p>${escapeHtml(c.body)}</p>` : ''}
      ${meta ? `<small>${meta}</small>` : ''}
      ${signedIn ? tools : ''}
    </article>`;
}

function editor(d: Draft): string {
  return `<form class="board-card card-editor" data-board-editor>
      <input name="title" required maxlength="120" value="${escapeHtml(d.title)}" aria-label="Titre" placeholder="Le titre, tel que tout le monde le lira">
      <textarea name="body" maxlength="2000" rows="3" aria-label="Texte" placeholder="Une ligne sur ce que c’est">${escapeHtml(d.body)}</textarea>
      <div class="button-row">
        ${d.id === undefined ? '' : '<button type="button" class="pill" data-board-delete>Supprimer</button>'}
        <button type="button" class="pill" data-board-cancel>Annuler</button>
        <button class="pill primary">Enregistrer</button>
      </div>
    </form>`;
}

function inboxLane(): string {
  return `<section class="lane inbox" aria-label="Boîte de réception">
      <h3>Boîte de réception <small>${inbox.length}</small></h3>
      <p class="lane-hint">Toi seul vois ceci. Fais une fiche d’un message, ajoute-le à une fiche, ou mets-le de côté.</p>
      ${inbox.map(message).join('') || '<p class="lane-hint">Aucun nouveau message.</p>'}
      ${lines.length ? `<h3>Lignes proposées <small>${lines.length}</small></h3>${lines.map(proposed).join('')}` : ''}
      ${sent.length ? `<h3>Sorties et topos <small>${sent.filter((c) => c.state === 'new').length}</small></h3>${sent.map(contributed).join('')}` : ''}
    </section>`;
}

/** Someone's line in Plan, on the map with its profile, as a shared one opens. */
function planLink(line: DocGeometry, activity: string | null, title: string | null): string {
  const text = linkText(lineParts(line));
  if (!text) return '';
  const href = `?plan=${disciplineOf(activity) ?? 'hike'}.${text}&name=${encodeURIComponent(title ?? '')}`;
  return `<a class="link" href="${href}" target="_blank" rel="noopener">Voir la ligne</a>`;
}

// What someone sent, in full: it is published as it is, or not at all.
function contributed(c: ContributedItem): string {
  const facts = [
    c.kind === 'route' ? 'Topo' : 'Sortie',
    activityLabel(c.activity),
    c.day && fmtDate(c.day),
    c.grade,
    c.up && `↑ ${fmtM(c.up)}`,
    c.top && `▲ ${fmtM(c.top)}`,
    c.condition && `conditions ${CONDITIONS[c.condition]?.label.toLowerCase() ?? c.condition}`,
  ].filter(Boolean);
  const who = `${day(c.at)} · ${c.author ? escapeHtml(c.author) : 'sans nom'}${c.email ? ` · <a href="mailto:${escapeHtml(c.email)}">${escapeHtml(c.email)}</a>` : ''}`;
  const page = `?doc=${encodeURIComponent(`rimaye/${c.kind}/${c.id}`)}`;
  return `<article class="board-card">
      <b>${escapeHtml(c.title)}</b>
      <small>${escapeHtml(facts.join(' · '))}</small>
      ${c.text ? `<p class="board-text">${escapeHtml(c.text)}</p>` : ''}
      <small>${who}</small>
      <div class="card-tools">
        ${
          c.state === 'new'
            ? `${planLink(c.line, c.activity, c.title)}
        <button type="button" class="link" data-board-publish="${c.id}">Publier</button>
        <button type="button" class="link" data-board-unpublish="${c.id}">Refuser</button>`
            : `<a class="link" href="${page}" target="_blank" rel="noopener">En ligne</a>
        <button type="button" class="link" data-board-unpublish="${c.id}">Retirer</button>`
        }
      </div>
    </article>`;
}

// A line opens in Plan from its link, as a shared one does: on the map, with its profile, before it is accepted.
function proposed(l: ProposedLineItem): string {
  const route = `?doc=${encodeURIComponent(`${l.source}/route/${l.route}`)}`;
  const who = [
    l.author ? escapeHtml(l.author) : 'sans nom',
    l.drawn ? 'tracée sur la carte' : 'depuis un GPX',
    l.email && `<a href="mailto:${escapeHtml(l.email)}">${escapeHtml(l.email)}</a>`,
    l.link && `<a href="${escapeHtml(l.link)}" target="_blank" rel="noopener">là où elle a été montrée</a>`,
  ].filter(Boolean);
  return `<article class="board-card">
      <b><a href="${route}" target="_blank" rel="noopener">${escapeHtml(l.title ?? 'Itinéraire disparu')}</a></b>
      ${l.note ? `<p>${escapeHtml(l.note)}</p>` : ''}
      <small>${day(l.at)} · ${who.join(' · ')}${l.has_line ? ' · l’itinéraire a sa ligne depuis' : ''}</small>
      <div class="card-tools">
        ${planLink(l.line, l.activity, l.title)}
        <button type="button" class="link" data-board-accept="${l.id}">Accepter</button>
        <button type="button" class="link" data-board-refuse="${l.id}">Refuser</button>
      </div>
    </article>`;
}

function message(m: InboxItem): string {
  // Whoever wrote chose the page address: a link only when it is a web address.
  const page =
    m.page && /^https?:\/\//.test(m.page)
      ? ` · <a href="${escapeHtml(m.page)}" target="_blank" rel="noopener">page</a>`
      : '';
  const email = m.email ? ` · <a href="mailto:${escapeHtml(m.email)}">${escapeHtml(m.email)}</a>` : '';
  const targets = cards.map((c) => `<option value="${c.id}">${escapeHtml(c.title)}</option>`).join('');
  return `<article class="board-card">
      <p>${escapeHtml(m.message)}</p>
      <small>${day(m.at)}${email}${page}</small>
      ${m.agent ? `<small class="agent">${escapeHtml(m.agent)}</small>` : ''}
      <div class="card-tools">
        <button type="button" class="link" data-board-make="${m.id}">En faire une fiche</button>
        <select data-board-file="${m.id}" aria-label="Ajouter à une fiche"><option value="">Ajouter à…</option>${targets}</select>
        <button type="button" class="link" data-board-aside="${m.id}">Mettre de côté</button>
      </div>
    </article>`;
}

function whatsNew(): string {
  return RELEASES.map(
    (r) => `<section class="release">
        <h3>${escapeHtml(r.version)} <small>${r.date ? fmtDate(r.date, { year: 'always' }) : ''}</small></h3>
        ${r.groups
          .map(
            (g) =>
              `<h4>${escapeHtml(g.title)}</h4><ul>${g.items.map((i) => `<li>${renderMarkdown(i)}</li>`).join('')}</ul>`,
          )
          .join('')}
      </section>`,
  ).join('');
}

function versions(): string {
  // The iPhone app names itself in its web view's user agent (MapScreen.swift).
  const phone = /VersantApp\/(\S+) \(([^)]+)\)/.exec(navigator.userAgent);
  const web = built
    ? `Web ${VERSION} (${built.sha} du ${fmtDate(built.date, { year: 'always' })}${built.edited ? ', modifié en local' : ''})`
    : `Web ${VERSION}`;
  return [web, `Serveur ${server}`, phone ? `App iPhone ${phone[1]} (${phone[2]})` : '']
    .filter(Boolean)
    .map((v) => `<span>${escapeHtml(v)}</span>`)
    .join('');
}

function ownerFoot(): string {
  if (signedIn) return '<button type="button" class="link" data-board-out>Propriétaire\u00a0: se déconnecter</button>';
  if (!signIn) return '';
  return `<form class="owner-in" data-board-signin>
      <input type="password" name="token" required autocomplete="current-password" aria-label="Jeton du propriétaire" placeholder="Jeton du propriétaire">
      <button class="pill">Se connecter</button>
    </form>`;
}

async function load(): Promise<void> {
  try {
    cards = await api<Card[]>('/api/board');
    problem = '';
  } catch (e) {
    problem = `La feuille de route ne peut pas être lue depuis cette adresse\u00a0: ${errorText(e)}.`;
  }
  await moved;
  signedIn = await api<{ owner: boolean }>(SESSION).then(
    (s) => s.owner,
    () => false,
  );
  inbox = signedIn
    ? await owner<InboxItem[]>('GET', '/api/board/inbox').catch((e: unknown) => {
        toast(`Propriétaire\u00a0: ${errorText(e)}`);
        return [];
      })
    : [];
  lines = signedIn ? await owner<ProposedLineItem[]>('GET', '/api/board/lines').catch(() => []) : [];
  sent = signedIn ? await owner<ContributedItem[]>('GET', '/api/board/contributions').catch(() => []) : [];
  render();
}

/** An owner call, then the board read again; on failure nothing changes and what was typed stays. */
function change(call: Promise<unknown>): void {
  call.then(
    () => {
      draft = null;
      return load();
    },
    (e: unknown) => toast(`Pas enregistré\u00a0: ${errorText(e)}`),
  );
}

function seen(): void {
  writeStored(SEEN, VERSION);
  for (const b of $$('[data-board]')) delete b.dataset.news;
}

function open(t: Tab): void {
  tab = t;
  if (t === 'new') seen();
  render();
  if (!dialog.open) dialog.showModal();
  void load();
  api<{ version: string }>('/api/version')
    .then(
      (v) => (server = v.version),
      () => (server = 'non connecté'),
    )
    .then(() => {
      // Only the footer: an editor open above keeps its focus.
      $('.board-foot', dialog).innerHTML = versions() + ownerFoot();
    });
}

function edit(d: Draft): void {
  draft = d;
  render();
  dialog.querySelector<HTMLInputElement>('[data-board-editor] input')?.focus();
}

function onClick(e: MouseEvent): void {
  if (closest(e, '[data-close]')) return dialog.close();
  const b = closest<HTMLButtonElement>(e, 'button');
  const d = b?.dataset;
  if (!b || !d) return;
  if (d.boardTab) {
    tab = d.boardTab === 'new' ? 'new' : 'roadmap';
    if (tab === 'new') seen();
    render();
  } else if (d.boardNew) {
    const lane = laneOf(d.boardNew);
    if (lane) edit({ lane, title: '', body: '' });
  } else if (d.boardEdit) {
    const c = cards.find((x) => x.id === Number(d.boardEdit));
    if (c) edit({ id: c.id, lane: c.lane, title: c.title, body: c.body });
  } else if (d.boardMake) {
    const m = inbox.find((x) => x.id === Number(d.boardMake));
    if (m) edit({ lane: 'idea', title: m.message.slice(0, 120), body: '', from: m.id });
  } else if (d.boardAside) {
    change(owner('PATCH', `/api/board/inbox/${d.boardAside}`, { card: null }));
  } else if (d.boardAccept || d.boardRefuse) {
    change(owner('PATCH', `/api/board/lines/${d.boardAccept ?? d.boardRefuse}`, { accept: !!d.boardAccept }));
  } else if (d.boardPublish || d.boardUnpublish) {
    const id = d.boardPublish ?? d.boardUnpublish;
    change(owner('PATCH', `/api/board/contributions/${id}`, { accept: !!d.boardPublish }));
  } else if (d.boardCancel !== undefined) {
    draft = null;
    render();
  } else if (d.boardDelete !== undefined && draft?.id !== undefined) {
    // Two clicks: its messages go back to the inbox, but the card's own words are gone.
    if (d.armed === undefined) {
      d.armed = '';
      b.textContent = 'Supprimer pour de bon\u202f?';
    } else change(owner('DELETE', `/api/board/cards/${draft.id}`));
  } else if (d.boardOut !== undefined) {
    owner('DELETE', SESSION).then(
      () => {
        signedIn = false;
        inbox = [];
        lines = [];
        sent = [];
        render();
      },
      (err: unknown) => toast(`Pas déconnecté\u00a0: ${errorText(err)}`),
    );
  }
}

function onChange(e: Event): void {
  const s = e.target;
  if (!(s instanceof HTMLSelectElement)) return;
  const { boardMove, boardFile } = s.dataset;
  const c = cards.find((x) => x.id === Number(boardMove));
  const lane = laneOf(s.value);
  if (c && lane) change(owner('PUT', `/api/board/cards/${c.id}`, { ...fields(c), lane, position: slot(lane, c.id) }));
  else if (boardFile && s.value) change(owner('PATCH', `/api/board/inbox/${boardFile}`, { card: Number(s.value) }));
}

function onSubmit(e: SubmitEvent): void {
  e.preventDefault();
  const form = e.target;
  if (!(form instanceof HTMLFormElement)) return;
  const data = new FormData(form);
  if (form.dataset.boardSignin !== undefined) {
    owner('POST', SESSION, { token: String(data.get('token') ?? '').trim() }).then(load, (err: unknown) =>
      toast(`Pas connecté\u00a0: ${errorText(err)}`),
    );
  } else if (draft) {
    const d = draft;
    const written = { lane: d.lane, title: String(data.get('title') ?? ''), body: String(data.get('body') ?? '') };
    const kept = cards.find((c) => c.id === d.id);
    if (kept) change(owner('PUT', `/api/board/cards/${kept.id}`, { ...written, position: kept.position }));
    else change(owner('POST', '/api/board/cards', { ...written, position: slot(d.lane), from: d.from }));
  }
}

// Dropped on a card, the dragged one goes before it; on the free space of a lane, at its end.
function onDrop(e: DragEvent): void {
  const lane = laneOf(closest(e, '[data-lane]')?.dataset.lane);
  const c = cards.find((x) => x.id === dragged);
  dragged = 0;
  if (!lane || !c) return;
  e.preventDefault();
  const over = Number(closest(e, '[data-board-card]')?.dataset.boardCard);
  const rest = cards.filter((x) => x.lane === lane && x.id !== c.id);
  const index = rest.findIndex((x) => x.id === over);
  const position = placeAt(
    rest.map((x) => x.position),
    index < 0 ? rest.length : index,
  );
  change(owner('PUT', `/api/board/cards/${c.id}`, { ...fields(c), lane, position }));
}

export function createBoard(): void {
  dialog = document.createElement('dialog');
  dialog.className = 'board glass';
  dialog.setAttribute('aria-labelledby', 'board-title');
  dialog.innerHTML = `<header>
      <h2 id="board-title">Rimaye <span class="board-beta">Bêta</span></h2>
      <div class="seg small" role="group" aria-label="Afficher">
        <button type="button" data-board-tab="roadmap">Feuille de route</button>
        <button type="button" data-board-tab="new">Nouveautés</button>
      </div>
      <button type="button" class="pill primary" data-feedback>Donne ton avis</button>
      <button type="button" class="icon-btn" data-close aria-label="Fermer">${ICON.close}</button>
    </header>
    <div class="board-body"></div>
    <footer class="board-foot"></footer>`;
  document.body.append(dialog);
  closeOnBackdrop(dialog);
  dialog.addEventListener('keydown', (e) => e.stopPropagation()); // Esc closes the sheet, typing stays in it
  dialog.addEventListener('click', onClick);
  dialog.addEventListener('change', onChange);
  dialog.addEventListener('submit', onSubmit);
  // What is typed in an editor survives the sheet being drawn again (a load, a closed and reopened sheet).
  dialog.addEventListener('input', () => {
    const form = dialog.querySelector<HTMLFormElement>('[data-board-editor]');
    if (!draft || !form) return;
    const data = new FormData(form);
    draft.title = String(data.get('title') ?? '');
    draft.body = String(data.get('body') ?? '');
  });
  dialog.addEventListener('dragstart', (e) => {
    const c = closest(e, '[data-board-card]')?.dataset.boardCard;
    dragged = Number(c ?? 0);
    e.dataTransfer?.setData('text/plain', c ?? ''); // Firefox starts no drag without data
  });
  dialog.addEventListener('dragover', (e) => {
    if (dragged && closest(e, '[data-lane]')) e.preventDefault();
  });
  dialog.addEventListener('drop', onDrop);
  document.addEventListener('click', (e) => {
    const b = closest(e, '[data-board]');
    if (b) open(b.dataset.board === 'new' ? 'new' : 'roadmap');
  });

  // A token kept by an older version moves to the cookie; it leaves storage first, even if the page closes.
  const kept = readStored(TOKEN, '');
  if (kept) {
    writeStored(TOKEN, null);
    moved = owner('POST', SESSION, { token: kept }).catch(() => undefined);
  }

  // A first visit has nothing new to read; after that, a newer version marks the badge until it is read.
  const seenVersion = readStored(SEEN, '');
  if (!seenVersion) writeStored(SEEN, VERSION);
  else if (seenVersion !== VERSION) for (const b of $$('[data-board]')) b.dataset.news = '';
  for (const b of $$('.footnote [data-board="new"]')) b.textContent = `Nouveautés (v${VERSION})`;
  const asked = new URLSearchParams(location.search);
  if (asked.has('whats-new') || asked.has('roadmap')) {
    open(asked.has('whats-new') ? 'new' : 'roadmap');
    setUrlParams({ 'whats-new': null, roadmap: null }); // once: a reload or a shared link does not open it again
  }
}
