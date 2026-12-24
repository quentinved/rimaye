// Whose itinerary it is, in the words each source asks for.
import { escapeHtml, fmtDate, siteName } from './ui.ts';
import type { DocDetail } from './types.ts';

type Credited = { source: string; kind: string } & Partial<Pick<DocDetail, 'author' | 'activities' | 'ratings'>>;

// The open data sources say how they want to be named.
const CREDITED: Record<string, string> = {
  swisstopo: '© swisstopo, itinéraires du CAS',
  skitourenguru: 'Itinéraire créé et tenu à jour par la Fondation Petzl, en coopération avec Skitourenguru GmbH',
  osm: '© les contributeurs d’<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
};
// Licence Ouverte asks for the licensor's name and the day its data was last updated.
const parkCredit = (doc: Credited): string =>
  `Source\u00a0: ${escapeHtml(doc.author ?? 'le parc')}${doc.ratings?.updated ? `, mise à jour le ${escapeHtml(fmtDate(doc.ratings.updated, { year: 'always' }))}` : ''}`;
// opendata.swiss asks for the author, the title and a link to the dataset: SuisseMobile's are three, one for
// each activity.
const SWISS_SETS: Record<string, [title: string, layer: string] | undefined> = {
  hiking: ['Mobilité douce - la Suisse à pied', 'wanderland'],
  mountain_biking: ['Mobilité douce - la Suisse à VTT', 'mountainbikeland'],
  snowshoeing: ['Chemins de randonnée en raquettes', 'schneeschuhwanderwege'],
};
function swissCredit(doc: Credited): string {
  const [title, layer] = SWISS_SETS[doc.activities?.[0] ?? ''] ?? [];
  const set = layer
    ? `, <a href="https://data.geo.admin.ch/browser/index.html#/collections/ch.astra.${layer}" target="_blank" rel="noopener">«\u00a0${title}\u00a0»</a>`
    : '';
  return `Source\u00a0: Office fédéral des routes OFROU, cantons et SuisseMobile${set}`;
}
/** Whose itinerary it is, as its source asks to be credited: on its page, and in a story of its fly-over, under its map on another site. */
export function creditBy(doc: Credited): string {
  const who = siteName(doc.source);
  return (
    (doc.source === 'geotrek'
      ? parkCredit(doc)
      : doc.source === 'schweizmobil'
        ? swissCredit(doc)
        : doc.source === 'rimaye'
          ? `© ${escapeHtml(doc.author ?? 'son auteur')}, <a href="https://creativecommons.org/licenses/by-sa/4.0/deed.fr" target="_blank" rel="noopener">CC BY-SA 4.0</a>`
          : CREDITED[doc.source]) ??
    (doc.kind === 'outing' && doc.author ? `© ${escapeHtml(doc.author)} sur ${who}` : `© contributeurs ${who}`)
  );
}
