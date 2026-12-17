// What the person says of themselves, kept on this device: how hard a day they are at ease with on each kind of
// ground, and the itineraries they have done. From the two, a route's page says whether it is within their reach,
// and the logbook names the next step up. A reading of grades: it knows neither the day's conditions nor the party.
import { DIFFICULTY, SCALES, difficulty } from './difficulty.ts';
import { family, level } from './safety.ts';
import type { Family, SafetyDoc } from './safety.ts';
import { $, ICON, activityColor, activityLabel, closest, escapeHtml, fmtDate, fmtM, toast } from './ui.ts';
import { readStored, writeStored } from './ui.ts';

/** The hardest step of DIFFICULTY someone is at ease with on a ground: 1 easy to 4 very hard, 0 never done. */
export type Mine = 0 | 1 | 2 | 3 | 4;
export type Levels = Partial<Record<Family, Mine>>;

/** An itinerary someone did, as their logbook keeps it. */
export interface Done {
  source: string;
  kind: string;
  id: number;
  title: string;
  activity: string;
  family: Family;
  /** Its difficulty then, an index into DIFFICULTY (0: not graded). */
  step: number;
  grade?: string;
  /** Its ascent, in metres. */
  up?: number;
  /** The day it was done, YYYY-MM-DD. */
  day: string;
}

export interface Fit {
  tone: 'ok' | 'stretch' | 'over' | 'unknown';
  label: string;
  why: string;
}

const stepName = (step: number): string => DIFFICULTY[step]?.label.toLowerCase() ?? '';

/** Whether an itinerary is within reach of someone at `mine` on its ground. `step` is its difficulty (0: not
 *  graded), `rank` who the safety section says it is for (0 beginner terrain, 1 some experience, 2 experienced
 *  parties, null not known), `up` its ascent and `most` the biggest ascent of their logbook. */
export function fit(mine: Mine, step: number, rank: number | null, up = 0, most = 0): Fit {
  if (!step)
    return {
      tone: 'unknown',
      label: 'Non coté',
      why: 'Rien ne cote cet itinéraire\u00a0: lis sa description avant de le comparer à ce que tu as fait.',
    };
  let f: Fit;
  if (mine === 0)
    f =
      step > 1
        ? {
            tone: 'over',
            label: 'Trop dur pour commencer',
            why: `Coté ${stepName(step)}\u00a0: commence par des itinéraires faciles.`,
          }
        : rank === 0
          ? { tone: 'ok', label: 'Bien pour commencer', why: 'Coté facile, sur un terrain de débutant.' }
          : {
              tone: 'stretch',
              label: 'Pour commencer, accompagné',
              why: 'Coté facile, mais ce terrain demande de l’expérience\u00a0: pars avec quelqu’un qui l’a, un club ou un guide.',
            };
  else if (step <= mine)
    f = { tone: 'ok', label: 'Dans tes cordes', why: `Coté ${stepName(step)}, comme ce que tu fais déjà.` };
  else if (step === mine + 1)
    f = {
      tone: 'stretch',
      label: 'Un cran au-dessus',
      why: `Coté ${stepName(step)}, plus dur que ce que tu fais d’habitude\u00a0: par bonnes conditions, avec quelqu’un qui connaît ce niveau.`,
    };
  else
    f = {
      tone: 'over',
      label: 'Bien au-dessus de ton niveau',
      why: `Coté ${stepName(step)}, et tu dis être à l’aise en ${stepName(mine)}.`,
    };
  // A third more than the biggest day written down is a different day, whatever the grade.
  if (most > 0 && up > most * 1.3) {
    if (f.tone === 'ok') f = { ...f, tone: 'stretch', label: 'Plus long que tes journées' };
    f.why += ` ${fmtM(up)} de dénivelé, contre ${fmtM(most)} pour ta plus grosse journée notée.`;
  }
  return f;
}

/** The level on a ground: the one stated, else the hardest step of the logbook there, else not known. */
export function mineOn(levels: Levels, done: readonly Done[], fam: Family): Mine | undefined {
  const said = levels[fam];
  if (said !== undefined) return said;
  const top = Math.max(0, ...done.filter((d) => d.family === fam).map((d) => d.step));
  return top ? (Math.min(top, 4) as Mine) : undefined;
}

/** The biggest ascent written in the logbook on a ground, 0 when none. */
export const mostUp = (done: readonly Done[], fam: Family): number =>
  Math.max(0, ...done.filter((d) => d.family === fam).map((d) => d.up ?? 0));

/** The step above the hardest one done `times` times or more on a ground (harder ones count for it), with how
 *  many: what the logbook proposes next. Null with too little done, or nothing above. */
export function nextStep(
  done: readonly Done[],
  fam: Family,
  times = 3,
): { from: number; to: number; count: number } | null {
  const steps = done.filter((d) => d.family === fam && d.step > 0).map((d) => d.step);
  for (let from = 4; from >= 1; from--) {
    const count = steps.filter((s) => s >= from).length;
    if (count >= times) return from === 4 ? null : { from, to: from + 1, count };
  }
  return null;
}

/** The logbook as a spreadsheet reads it: one line per itinerary, the latest first, with its link. */
export function toCsv(done: readonly Done[], origin: string): string {
  const cell = (v: string | number | undefined): string => `"${String(v ?? '').replaceAll('"', '""')}"`;
  const rows = [...done]
    .sort((a, b) => b.day.localeCompare(a.day))
    .map((d) =>
      [d.day, activityLabel(d.activity), d.title, d.grade, d.up, `${origin}/?doc=${d.source}/${d.kind}/${d.id}`]
        .map(cell)
        .join(';'),
    );
  return ['Date;Activité;Itinéraire;Cotation;Dénivelé (m);Lien', ...rows].join('\r\n');
}

const LEVELS = 'versant.levels';
const DONE = 'versant.done';
const FAMILIES: Record<Family, string> = {
  snow: 'sur la neige',
  hike: 'en randonnée',
  mtb: 'à VTT',
  alpine: 'en alpinisme',
  rock: 'en escalade',
  ice: 'en cascade de glace',
  ferrata: 'en via ferrata',
  other: '',
};

/** The levels stated on this device. */
export const levels = (): Levels => readStored<Levels>(LEVELS, {});
/** The logbook of this device, whatever else was left under its key set aside. */
export const logbook = (): Done[] =>
  readStored<unknown[]>(DONE, []).filter(
    (d): d is Done =>
      typeof d === 'object' &&
      d !== null &&
      typeof (d as Done).source === 'string' &&
      Number.isFinite((d as Done).id) &&
      typeof (d as Done).title === 'string' &&
      typeof (d as Done).day === 'string',
  );

const ref = (d: Pick<Done, 'source' | 'kind' | 'id'>): string => `${d.source}/${d.kind}/${d.id}`;
type FitDoc = SafetyDoc & { grade?: string | null };

// The page's own row: the verdict when a level is known, else the question, asked where the answer is used.
function fitHtml(fam: Family, step: number, rank: number | null, up: number, activity: string): string {
  const mine = mineOn(levels(), logbook(), fam);
  if (mine === undefined) {
    const grades = SCALES.find((s) => s.acts.includes(activity))?.steps;
    const pills = [
      `<button type="button" data-my-level="0">Je débute</button>`,
      ...DIFFICULTY.slice(1).map(
        (d, i) =>
          `<button type="button" data-my-level="${i + 1}"${grades ? ` title="${escapeHtml(grades[i])}"` : ''}>${d.label}</button>`,
      ),
    ].join('');
    return `<span class="fit-ask">Ton niveau ${FAMILIES[fam]}\u00a0?</span><span class="seg small" role="group" aria-label="Ton niveau ${FAMILIES[fam]}">${pills}</span>`;
  }
  const f = fit(mine, step, rank, up, mostUp(logbook(), fam));
  return `<span class="fit-verdict" data-tone="${f.tone}">${escapeHtml(f.label)}</span><button type="button" class="link" data-my-level="">changer</button><small>${escapeHtml(f.why)} Une lecture des cotations, pas de la journée.</small>`;
}

/** The "Pour toi" row of an itinerary's facts: whether it is within the person's reach, or the question. */
export function fitRow(doc: FitDoc): string {
  const fam = family(doc);
  const activity = doc.activities?.[0] ?? '';
  if (fam === 'other') return '';
  const step = difficulty(activity, doc.grade);
  const rank = level(doc).rank;
  const up = doc.height_diff_up ?? 0;
  return `<div class="fit" data-fit="${fam}" data-step="${step}" data-rank="${rank ?? ''}" data-up="${up}" data-activity="${escapeHtml(activity)}"><dt>Pour toi</dt><dd>${fitHtml(fam, step, rank, up, activity)}</dd></div>`;
}

const doneLabel = (on: boolean): string => `${ICON.check}<span>${on ? 'Fait' : 'Je l’ai fait'}</span>`;

/** The button that writes an itinerary in the logbook, pressed when it is there. */
export function doneButton(doc: FitDoc & { source: string; kind: string; id: number }): string {
  const activity = doc.activities?.[0] ?? '';
  const on = logbook().some((d) => ref(d) === ref(doc));
  const kept: Omit<Done, 'day'> = {
    source: doc.source,
    kind: doc.kind,
    id: doc.id,
    title: doc.title ?? '',
    activity,
    family: family(doc),
    step: difficulty(activity, doc.grade),
    ...(doc.grade && { grade: doc.grade }),
    ...(doc.height_diff_up && { up: doc.height_diff_up }),
  };
  return `<button type="button" class="pill done-btn" data-done="${escapeHtml(JSON.stringify(kept))}" aria-pressed="${on}">${doneLabel(on)}</button>`;
}

/** The level rows and Done buttons wherever they are, and the logbook in the Saved tab. `open` shows a page. */
export function createMe({ open }: { open: (page: Pick<Done, 'source' | 'kind' | 'id'>) => void }): void {
  const today = (): string => new Date().toLocaleDateString('sv');

  function render(): void {
    for (const row of document.querySelectorAll<HTMLElement>('[data-fit]')) {
      const { fit: fam = 'other', step, rank, up, activity = '' } = row.dataset;
      const dd = row.querySelector('dd');
      if (dd) dd.innerHTML = fitHtml(fam as Family, Number(step), rank ? Number(rank) : null, Number(up), activity);
    }
    const done = logbook().sort((a, b) => b.day.localeCompare(a.day));
    for (const b of document.querySelectorAll<HTMLElement>('[data-done]')) {
      const on = done.some((d) => ref(d) === ref(JSON.parse(b.dataset.done ?? '{}') as Done));
      b.setAttribute('aria-pressed', String(on));
      b.innerHTML = doneLabel(on);
    }
    const said = levels();
    const next = (Object.keys(FAMILIES) as Family[]).flatMap((fam) => {
      const n = nextStep(done, fam);
      const mine = said[fam];
      // Not above what they already say they do.
      if (!n || (mine !== undefined && mine >= n.to)) return [];
      return [
        `<p class="note">${n.count} itinéraires ${stepName(n.from)}s ou plus ${FAMILIES[fam]}\u00a0: la marche suivante est <b>${stepName(n.to)}</b>. Ouvre un itinéraire de ce niveau pour lire ce qu’il demande de plus, et vas-y la première fois avec quelqu’un qui le connaît.</p>`,
      ];
    });
    const total = done.reduce((sum, d) => sum + (d.up ?? 0), 0);
    $('#logbook').innerHTML = done.length
      ? `<p class="project-totals">${done.length} itinéraire${done.length > 1 ? 's' : ''}${total ? ` · ${fmtM(total)} de dénivelé` : ''}</p>
        ${next.join('')}
        <ul class="list">${done
          .map(
            (d) => `<li class="card-row">
          <button type="button" class="card" data-done-open="${escapeHtml(ref(d))}">
            <span class="card-bar" style="background:${activityColor(d.activity)}"></span>
            <span class="card-body"><b>${escapeHtml(d.title)}</b><small>${escapeHtml([fmtDate(d.day, { year: 'always' }), activityLabel(d.activity), d.grade, d.up && fmtM(d.up)].filter(Boolean).join(' · '))}</small></span>
          </button>
          <input type="date" class="done-day" value="${escapeHtml(d.day)}" max="${today()}" data-done-day="${escapeHtml(ref(d))}" aria-label="Le jour où tu as fait ${escapeHtml(d.title)}">
        </li>`,
          )
          .join('')}</ul>
        <div class="button-row"><button type="button" class="pill" data-done-csv>Exporter la liste (CSV)</button></div>`
      : '<p class="empty">Appuie sur «\u00a0Je l’ai fait\u00a0» sur la fiche d’un itinéraire\u00a0: ton carnet de courses se remplit ici, et chaque fiche te dit alors si elle est dans tes cordes. Tout reste sur cet appareil.</p>';
  }

  document.addEventListener('click', (e) => {
    const asked = closest(e, '[data-my-level]');
    const button = closest(e, '[data-done]');
    const opened = closest(e, '[data-done-open]')?.dataset.doneOpen;
    if (asked) {
      const fam = asked.closest<HTMLElement>('[data-fit]')?.dataset.fit as Family | undefined;
      if (!fam) return;
      const said = levels();
      // "changer" forgets the answer, so the question shows again.
      if (asked.dataset.myLevel === '') delete said[fam];
      else said[fam] = Number(asked.dataset.myLevel) as Mine;
      writeStored(LEVELS, said);
      render();
    } else if (button) {
      const kept = JSON.parse(button.dataset.done ?? '{}') as Omit<Done, 'day'>;
      const list = logbook();
      const on = list.some((d) => ref(d) === ref(kept));
      const next = on ? list.filter((d) => ref(d) !== ref(kept)) : [{ ...kept, day: today() }, ...list];
      if (!writeStored(DONE, next))
        return toast('Impossible de l’écrire\u00a0: le stockage du navigateur est plein ou bloqué.');
      if (!on) toast('Noté dans ton carnet, à la date d’aujourd’hui. Tu peux la changer dans l’onglet Enregistrés.');
      render();
    } else if (opened) {
      const d = logbook().find((x) => ref(x) === opened);
      if (d) open(d);
    } else if (closest(e, '[data-done-csv]')) {
      const a = document.createElement('a');
      // The byte order mark tells a spreadsheet the accents are UTF-8.
      a.href = URL.createObjectURL(new Blob(['\ufeff', toCsv(logbook(), location.origin)], { type: 'text/csv' }));
      a.download = 'carnet-de-courses.csv';
      a.click();
      URL.revokeObjectURL(a.href);
    }
  });
  document.addEventListener('change', (e) => {
    const input = e.target instanceof HTMLInputElement ? e.target : null;
    const which = input?.dataset.doneDay;
    if (!input || !which || !input.value) return;
    writeStored(
      DONE,
      logbook().map((d) => (ref(d) === which ? { ...d, day: input.value } : d)),
    );
    render();
  });
  render();
}
