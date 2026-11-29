// Places to sleep, sorted the way the map colours them (huts.ts): a hut with its warden in, one open without
// a warden, a gîte, a bivouac spot or camp.

/** The night a place offers, as the map colours it. */
export type Night = 'guarded' | 'open' | 'gite' | 'camp';

/** Each night in the legend's order: its colour and its words. */
export const NIGHTS: Record<Night, { color: string; word: string }> = {
  guarded: { color: '#f08c2e', word: 'Guarded hut' },
  open: { color: '#18b4a4', word: 'Unguarded, or open all year' },
  gite: { color: '#8b7cf6', word: 'Gîte' },
  camp: { color: '#e46fa8', word: 'Bivouac or camp' },
};

/** The night a place offers, from its kind and, for a hut, who keeps it (Camptocamp's `hut_category`). A hut
 *  that does not say is taken as guarded, as most are. Null for a place that is not one to sleep in. */
export function nightOf(kind: string, warden: string | null | undefined): Night | null {
  switch (kind) {
    case 'hut':
      return !warden || warden === 'wardened' ? 'guarded' : 'open';
    case 'shelter':
      return 'open';
    case 'gite':
      return 'gite';
    case 'bivouac':
    case 'camp_site':
    case 'base_camp':
      return 'camp';
    default:
      return null;
  }
}

/** A hut in words, by who keeps it. */
export const HUT: Record<string, string | undefined> = {
  wardened: 'Guarded hut',
  always_accessible: 'Hut, open all year',
  no_warden: 'Unguarded hut',
  key_needed: 'Hut, key needed',
};
