// The planning assistant: a conversation with a model on our server (/api/assistant, `server/src/assistant.rs`)
// that looks in the catalogue and proposes itineraries, given as cards to open. Opened by anything marked
// `data-assistant`, which app.ts shows only when the server has a model.
import type { Map as MapLibreMap } from 'maplibre-gl';
import { $, ICON, closeOnBackdrop, closest, escapeHtml } from './ui.ts';
import { askAssistant } from './sites/versant.ts';
import { dangerAt } from './safety.ts';
import type { Said } from './sites/versant.ts';
import { levels, logbook, mineOn } from './me.ts';
import type { Family } from './safety.ts';
import type { DocCard } from './types.ts';

/** The model's words as paragraphs, the refs it writes after a name left out: the cards follow. */
export function paragraphs(text: string): string {
  return text
    .replace(/ ?\[\[[^\]]*\]\]/g, '')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

// What to ask, for whoever does not know where to start: one tap sends it.
const STARTERS = [
  'Une sortie à ski facile vers Chamonix, 1 000 m max',
  'Une course d’alpinisme pour débuter, avec un refuge',
  'Que prendre pour une course sur glacier ?',
];

const HELLO = `<p class="lead">Dis-moi ce que tu cherches : l’activité, le coin, ton niveau, le dénivelé, le jour. Je regarde dans les itinéraires de Rimaye et je t’en propose quelques-uns.</p>
  <div class="assistant-starters">${STARTERS.map((q) => `<button type="button" class="pill" data-ask>${escapeHtml(q)}</button>`).join('')}</div>`;

// What a coach button asks first, about the itinerary whose page it sits on (trust.ts draws them).
const COACH: Record<string, ((title: string) => string) | undefined> = {
  prepare: (title) => `Prépare ma sortie\u00a0: ${title}.`,
  quiz: (title) => `Interroge-moi sur ma sortie\u00a0: ${title}.`,
  debrief: (title) => `Je l’ai fait, on fait le débrief\u00a0: ${title}.`,
};

/** The coach buttons of an itinerary's page: a briefing, questions on the person's own plan, and the debrief once
 *  it is in their logbook. */
export function coachButtons(doc: { source: string; kind: string; id: number; title?: string }, fam: Family): string {
  const ref = `${doc.source}/${doc.kind}/${doc.id}`;
  const data = `data-about="${escapeHtml(ref)}" data-title="${escapeHtml(doc.title ?? '')}" data-family="${fam}"`;
  const did = logbook().some((d) => `${d.source}/${d.kind}/${d.id}` === ref);
  const button = (mode: string, label: string): string =>
    `<button type="button" class="pill" data-coach="${mode}" ${data}>${label}</button>`;
  return `<div class="button-row coach">${button('prepare', 'Prépare-moi')}${button('quiz', 'Interroge-moi')}${did ? button('debrief', 'Débrief') : ''}</div>`;
}

export function createAssistant(map: MapLibreMap, { card }: { card: (d: DocCard) => string }): void {
  const dialog = document.createElement('dialog');
  dialog.className = 'assistant feedback glass';
  dialog.setAttribute('aria-labelledby', 'assistant-title');
  dialog.innerHTML = `<header><h2 id="assistant-title">Assistant</h2><button type="button" class="icon-btn" data-close aria-label="Fermer">${ICON.close}</button></header>
    <div class="assistant-log" aria-live="polite">${HELLO}</div>
    <form>
      <label class="field"><textarea name="q" required maxlength="2000" rows="2" aria-label="Ton message" placeholder="Écris ce que tu cherches…"></textarea></label>
      <div class="button-row"><button type="button" class="pill" data-new>Nouvelle conversation</button><button class="pill primary">Envoyer</button></div>
    </form>
    <p class="footnote">Une IA qui peut se tromper : vérifie l’itinéraire, le bulletin d’avalanche et la météo avant de partir. Tes messages partent chez Anthropic, qui fait tourner l’IA : n’y mets rien de personnel.</p>`;
  document.body.append(dialog);
  const log = $('.assistant-log', dialog);
  const form = $<HTMLFormElement>('form', dialog);
  const box = $<HTMLTextAreaElement>('textarea', dialog);
  const send = $<HTMLButtonElement>('.primary', dialog);
  const said: Said[] = [];
  // The itinerary a coach button was pressed on, and the level stated on its ground: sent with every message
  // of that conversation.
  let about: { ref: string; title: string; brief: string } | undefined;
  let level: number | undefined;

  const add = (who: 'user' | 'assistant' | 'wait' | 'error', html: string): Element => {
    log.insertAdjacentHTML('beforeend', `<div class="assistant-msg" data-who="${who}">${html}</div>`);
    const el = log.lastElementChild!;
    el.scrollIntoView({ block: 'nearest' });
    return el;
  };

  dialog.addEventListener('keydown', (e) => e.stopPropagation()); // typing here must not reach the map's shortcuts
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  closeOnBackdrop(dialog);
  // A card opens its itinerary (catalog.ts listens on the document) behind the dialog: the dialog goes.
  dialog.addEventListener('click', (e) => {
    const ask = closest(e, '[data-ask]');
    if (ask && !send.disabled) {
      box.value = ask.textContent ?? '';
      form.requestSubmit();
    } else if (closest(e, '[data-close]') || closest(e, '[data-doc]')) dialog.close();
    else if (closest(e, '[data-new]') && !send.disabled) {
      said.length = 0;
      about = undefined;
      level = undefined;
      log.innerHTML = HELLO;
      box.focus();
    }
  });
  document.addEventListener('click', (e) => {
    const coach = closest(e, '[data-coach]');
    const first = COACH[coach?.dataset.coach ?? ''];
    if (coach && first && !send.disabled) {
      const { about: ref = '', title = '', family = 'other' } = coach.dataset;
      // What the page's safety section says of it, as the person reads it.
      const brief = document.querySelector<HTMLElement>('#detail-safety')?.innerText ?? '';
      about = { ref, title, brief: brief.slice(0, 2500) };
      level = mineOn(levels(), logbook(), family as Family);
      said.length = 0;
      log.innerHTML = '';
      dialog.showModal();
      box.value = first(title);
      form.requestSubmit();
      return;
    }
    if (!closest(e, '[data-assistant]')) return;
    dialog.showModal();
    box.focus();
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = box.value.trim();
    if (!q || send.disabled) return;
    log.querySelector('.assistant-starters')?.remove();
    said.push({ role: 'user', content: q });
    const mine = add('user', paragraphs(q));
    const wait = add(
      'wait',
      `<p>${about ? 'Je lis la fiche, la météo et le bulletin…' : 'Je cherche dans les itinéraires…'}</p>`,
    );
    box.value = '';
    send.disabled = true;
    const { lng, lat } = map.getCenter();
    // The warning region under the centre, when the map has it within a moment: the model then reads its bulletin.
    const region = Promise.race([
      dangerAt(lng, lat).then((d) => d?.id),
      new Promise<undefined>((done) => setTimeout(done, 3000)),
    ]).catch(() => undefined);
    // The server gives the model a minute at most.
    region
      .then((r) =>
        askAssistant(
          { messages: said, lon: lng, lat, region: r, ...(about && { about }), ...(level !== undefined && { level }) },
          AbortSignal.timeout(65000),
        ),
      )
      .then((r) => {
        said.push({ role: 'assistant', content: r.text });
        add('assistant', paragraphs(r.text) + r.docs.map(card).join(''));
      })
      .catch(() => {
        said.pop();
        mine.remove();
        box.value = q;
        add('error', '<p>Pas de réponse pour l’instant. Ton message est toujours là : réessaie dans un moment.</p>');
      })
      .finally(() => {
        wait.remove();
        send.disabled = false;
      });
  });
}
