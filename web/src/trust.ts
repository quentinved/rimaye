// The confidence reading of an itinerary: a score from 0 to 100 for today and the days after, and the best of
// them, written by a language model on our server (`server/src/trust.rs`) from the avalanche bulletin, the
// forecast at the top and the latest outings. A reading aid: the card names what it was read from and says a
// model can be wrong.
import { closest, escapeHtml } from './ui.ts';
import { api, hasAccess } from './sites/versant.ts';
import { brief, dangerAt, family } from './safety.ts';
import { coachButtons } from './assistant.ts';
import type { SafetyDoc } from './safety.ts';

/** One reading, as /api/doc/…/trust answers. */
export interface Reading {
  /** Today and the days after, in order. */
  days: { date: string; score: number }[];
  /** The day with the highest score, and the model's sentence on why when it named that day. Missing from a
   *  reading kept from before the best day was asked (a reading is kept six hours). */
  best?: { date: string; text: string | null };
  /** How much the model had to read from. */
  certainty: 'low' | 'medium' | 'good';
  summary: string;
  factors: { topic: string; effect: 'for' | 'against' | 'neutral'; text: string }[];
  unknowns: string[];
  /** The service whose bulletin it had, the outings of the last 30 days, whether the forecast came, and by name
   *  each value of the forecast and fact of the itinerary it had. */
  read_from: { bulletin: string | null; outings: number; forecast: boolean; measured?: string[] };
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
/** Under this score no day is called the best: the card says none is favorable. */
const BEST_FROM = 40;

/** What the card calls each value a reading had, in the order it lists them; a value not named here is left out. */
const MEASURED: [string, string][] = [
  ['snow_cm', 'Neige fraîche'],
  ['zero_c_m', 'Isotherme 0 °C'],
  ['wind_kmh', 'Vent'],
  ['gusts_kmh', 'Rafales'],
  ['wind_3000m_kmh', 'Vent à 3000 m'],
  ['t_min_c', 'Températures'],
  ['t_max_c', 'Températures'],
  ['feels_min_c', 'Froid ressenti'],
  ['rain_mm', 'Pluie'],
  ['wet_hours', 'Durée des précipitations'],
  ['rain_or_snow_chance_pct', 'Probabilité de précipitation'],
  ['sun_hours', 'Ensoleillement'],
  ['visibility_min_km', 'Visibilité'],
  ['storm_energy_max_jkg', 'Risque d’orage'],
  ['sky', 'Ciel'],
  ['elevation_max', 'Altitude'],
  ['height_diff_up', 'Dénivelé'],
  ['orientations', 'Orientations'],
  ['ratings', 'Cotations'],
  ['grade', 'Cotations'],
];

const dayName = (iso: string, k: number): string =>
  k === 0
    ? 'Aujourd’hui'
    : k === 1
      ? 'Demain'
      : new Date(`${iso}T12:00:00`)
          .toLocaleDateString('fr-FR', { weekday: 'long' })
          .replace(/^./, (c) => c.toUpperCase());

/** What a reading was read from, as chips: the bulletin, the forecast, the outings, then each value it had. */
export function readFrom(r: Reading): string {
  const from = r.read_from;
  const had = new Set(from.measured ?? []);
  const chips = [
    from.bulletin ? `Bulletin d’avalanche ${escapeHtml(from.bulletin)}` : '',
    from.forecast
      ? 'Prévision <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> au sommet'
      : '',
    from.outings ? `${from.outings} sortie${from.outings > 1 ? 's' : ''} du dernier mois` : '',
    ...new Set(MEASURED.filter(([k]) => had.has(k)).map(([, label]) => label)),
  ].filter(Boolean);
  if (!chips.length) chips.push('La fiche de l’itinéraire seulement');
  return `<ul class="trust-read">${chips.map((c) => `<li>${c}</li>`).join('')}</ul>`;
}

/** The line under the days: the best one and why, or that none is favorable. Empty for a reading kept from before
 *  the best day was asked. */
export function bestLine(r: Reading): string {
  const k = r.days.findIndex((d) => d.date === r.best?.date);
  const day = r.days[k];
  if (!r.best || !day) return '';
  const lead =
    day.score >= BEST_FROM ? `Meilleur jour : ${dayName(day.date, k).toLowerCase()}.` : 'Aucun jour favorable.';
  return `<p class="trust-best"><b>${lead}</b>${r.best.text ? ` ${escapeHtml(r.best.text)}` : ''}</p>`;
}

export function readingHtml(r: Reading): string {
  const at = new Date(r.made_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const days = r.days.map((d, k) => {
    const band = scoreBand(d.score);
    const score = Math.round(d.score);
    const best = d.date === r.best?.date && d.score >= BEST_FROM ? ' data-best' : '';
    return `<li data-tone="${band.tone}"${best} style="--s:${score}%"><span>${dayName(d.date, k)}</span><i></i><b>${score}</b><em>${band.label}</em></li>`;
  });
  const factors = r.factors.map(
    (f) =>
      `<li data-effect="${escapeHtml(f.effect)}"><b>${escapeHtml(TOPICS[f.topic] ?? f.topic)}</b><span>${escapeHtml(f.text)}</span></li>`,
  );
  const why =
    factors.length || r.unknowns.length
      ? `<details class="trust-why"><summary>Pourquoi ces scores</summary>
      ${factors.length ? `<ul class="trust-factors">${factors.join('')}</ul>` : ''}
      ${r.unknowns.length ? `<p class="trust-unknowns"><b>Ce qu’elle ignore</b> ${r.unknowns.map(escapeHtml).join(' ')}</p>` : ''}
    </details>`
      : '';
  // The bulletins say today and tomorrow only: the days after are read from the forecast alone.
  const far =
    r.read_from.bulletin && r.days.length > 2
      ? ' Au-delà de demain, pas de bulletin d’avalanche : la prévision seule.'
      : '';
  return `<h3>Indice de confiance <small>lu par une IA à ${at}</small></h3>
    <ol class="trust-days">${days.join('')}</ol>
    ${bestLine(r)}
    <p class="trust-summary">${escapeHtml(r.summary)}</p>
    <p class="trust-read-title">Lu à partir de</p>${readFrom(r)}
    ${why}
    <p class="footnote">Sur 100, pour un groupe au niveau de la cotation ; fiabilité ${CERTAINTY[r.certainty]}.${far} Une IA peut se tromper : elle ne voit ni la neige sous tes pieds ni ton groupe. C’est une aide à la lecture, pas un feu vert : tu décides sur place, et renoncer est toujours permis.</p>`;
}

const ASK = `<h3>Indice de confiance</h3>
  <p class="trust-summary">Le bulletin d’avalanche, la météo au sommet et les dernières sorties, lus par une IA jour par jour pour trouver le meilleur.</p>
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
  // Only where this browser may ask the model: anyone else would get a refusal on every page.
  hasAccess()
    .then((ai) => (ai ? read(false) : undefined))
    .catch(() => {});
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
