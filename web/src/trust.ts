// The confidence reading of an itinerary: a score from 0 to 100 for today and the two days after, written by a
// language model on our server (`server/src/trust.rs`) from the avalanche bulletin, the forecast at the top and
// the latest outings. A reading aid: the card names what it was read from and says a model can be wrong.
import { closest, escapeHtml } from './ui.ts';
import { api } from './sites/versant.ts';
import { brief, dangerAt, family } from './safety.ts';
import { coachButtons } from './assistant.ts';
import type { SafetyDoc } from './safety.ts';

/** One reading, as /api/doc/…/trust answers. */
export interface Reading {
  /** Today and the two days after, in order. */
  days: { date: string; score: number }[];
  /** How much the model had to read from. */
  certainty: 'low' | 'medium' | 'good';
  summary: string;
  factors: { topic: string; effect: 'for' | 'against' | 'neutral'; text: string }[];
  unknowns: string[];
  /** The service whose bulletin it had, the outings of the last 30 days, and whether the forecast came. */
  read_from: { bulletin: string | null; outings: number; forecast: boolean };
  made_at: string;
}

/** An itinerary of the catalogue: what the brief reads, and where its reading is asked. */
export type TrustDoc = SafetyDoc & { source: string; kind: string; id: number };

/** A score in words and in the colour of its band: green from 60, amber from 40, red under. */
export function scoreBand(score: number): { label: string; tone: 'good' | 'mixed' | 'bad' } {
  if (score >= 80) return { label: 'Favorable', tone: 'good' };
  if (score >= 60) return { label: 'Plutôt favorable', tone: 'good' };
  if (score >= 40) return { label: 'Mitigé', tone: 'mixed' };
  if (score >= 20) return { label: 'Défavorable', tone: 'bad' };
  return { label: 'Très défavorable', tone: 'bad' };
}

const TOPICS: Record<string, string> = {
  avalanche: 'Avalanche',
  snow: 'Neige',
  weather: 'Météo',
  wind: 'Vent',
  outings: 'Sorties',
  route: 'Itinéraire',
  season: 'Saison',
};
const CERTAINTY = { low: 'faible', medium: 'moyenne', good: 'bonne' } as const;

const dayName = (iso: string, k: number): string =>
  k === 0
    ? 'Aujourd’hui'
    : k === 1
      ? 'Demain'
      : new Date(`${iso}T12:00:00`)
          .toLocaleDateString('fr-FR', { weekday: 'long' })
          .replace(/^./, (c) => c.toUpperCase());

/** What a reading was read from, as the end of "Lu à partir …". */
export function readFrom(from: Reading['read_from']): string {
  const parts = [
    from.bulletin ? `du bulletin d’avalanche de ${escapeHtml(from.bulletin)}` : '',
    from.forecast
      ? 'de la prévision <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> au sommet'
      : '',
    from.outings ? `de ${from.outings} sortie${from.outings > 1 ? 's' : ''} du dernier mois` : '',
  ].filter(Boolean);
  if (!parts.length) return 'de la fiche de l’itinéraire seulement';
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} et ${parts.at(-1)}`;
}

export function readingHtml(r: Reading): string {
  const at = new Date(r.made_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const days = r.days.map((d, k) => {
    const band = scoreBand(d.score);
    return `<li data-tone="${band.tone}"><span>${dayName(d.date, k)}</span><b>${Math.round(d.score)}</b><em>${band.label}</em></li>`;
  });
  const factors = r.factors.map(
    (f) =>
      `<li data-effect="${escapeHtml(f.effect)}"><b>${escapeHtml(TOPICS[f.topic] ?? f.topic)}</b><span>${escapeHtml(f.text)}</span></li>`,
  );
  return `<h3>Indice de confiance <small>lu par une IA à ${at}</small></h3>
    <ol class="trust-days">${days.join('')}</ol>
    <p class="trust-summary">${escapeHtml(r.summary)}</p>
    ${factors.length ? `<ul class="trust-factors">${factors.join('')}</ul>` : ''}
    ${r.unknowns.length ? `<p class="trust-unknowns"><b>Ce qu’elle ignore</b> ${r.unknowns.map(escapeHtml).join(' ')}</p>` : ''}
    <p class="footnote">Sur 100, pour un groupe au niveau de la cotation. Lu à partir ${readFrom(r.read_from)} ; fiabilité ${CERTAINTY[r.certainty]}. Une IA peut se tromper : elle ne voit ni la neige sous tes pieds ni ton groupe. C’est une aide à la lecture, pas un feu vert : tu décides sur place, et renoncer est toujours permis.</p>`;
}

const ASK = `<h3>Indice de confiance</h3>
  <p class="trust-summary">Le bulletin d’avalanche, la météo au sommet et les dernières sorties, lus par une IA pour aujourd’hui et les deux jours suivants.</p>
  <div class="button-row"><button type="button" class="pill primary" data-trust="ask">Lire les conditions</button></div>`;

// The assistant, about this itinerary: it opens on a briefing, or asks the questions a guide would.
const coach = (doc: TrustDoc): string =>
  `<p class="trust-summary coach-lead">L’assistant prépare la sortie avec toi, ou te pose les questions d’un guide avant de partir.</p>${coachButtons(doc, family(doc))}`;

const shown = new WeakMap<HTMLElement, number>();
/** Fills `el` with the itinerary's reading when one is kept, else with the button that asks for one. The
 *  card stays away when the server has no model. */
export function showTrust(el: HTMLElement | null, doc: TrustDoc): void {
  if (!el) return;
  const seq = (shown.get(el) ?? 0) + 1; // a newer call for this element wins
  shown.set(el, seq);
  el.hidden = true;
  el.innerHTML = '';
  const fresh = (): boolean => shown.get(el) === seq && el.isConnected;
  // The warning region whose bulletin the model reads, as the brief finds it. Asked only with a reading: by
  // then the map shows the itinerary, which the lookup needs.
  const region = async (): Promise<string | undefined> => {
    const { lon, lat } = doc;
    if (!brief(doc).bulletin || typeof lon !== 'number' || typeof lat !== 'number') return undefined;
    return (await dangerAt(lon, lat).catch(() => null))?.id;
  };
  const read = async (ask: boolean): Promise<void> => {
    const path = `/api/doc/${doc.source}/${doc.kind}/${doc.id}/trust`;
    const asked = ask ? { region: await region(), ask } : {};
    // The model takes 10 to 40 s to read an itinerary.
    const r = await api<Reading | null>(path, asked, AbortSignal.timeout(65000));
    if (!fresh()) return;
    el.hidden = false;
    el.innerHTML = (r ? readingHtml(r) : ASK) + (doc.kind === 'route' ? coach(doc) : '');
  };
  read(false).catch(() => {});
  el.onclick = (e): void => {
    const button = closest<HTMLButtonElement>(e, '[data-trust="ask"]');
    if (!button || button.disabled) return;
    button.disabled = true;
    button.textContent = 'Lecture en cours…';
    read(true).catch(() => {
      if (!fresh()) return;
      button.disabled = false;
      button.textContent = 'Pas de lecture pour l’instant : réessayer';
    });
  };
}
