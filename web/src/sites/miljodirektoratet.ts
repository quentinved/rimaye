// Miljødirektoratet, the Norwegian Environment Agency: the areas of its protected nature where going in is
// forbidden for part of the year or all of it (ferdselsforbud), from its map service. NLOD 2.0 (data.norge.no):
// credit "Miljødirektoratet". No key.
import { arcgisFeatures } from './http.ts';
import type { Bounds } from './aerial.ts';

/** Mainland Norway and Svalbard. */
export const NORWAY: Bounds = [4.0, 57.9, 34.0, 81.0];

export interface NorwegianBan {
  navn: string;
  /** "Ferdselsforbud (1.3-31.7): <exceptions, in Norwegian>, Landingsforbud (1.1-31.12)". */
  restriksjonerBeskrivelse: string | null;
  /** The area's fact sheet on naturbase.no. */
  faktaark: string | null;
}

export const norwegianBans = (box: Bounds, signal?: AbortSignal) =>
  arcgisFeatures<NorwegianBan>(
    'https://kart.miljodirektoratet.no/arcgis/rest/services/vern_restriksjonsomrader/MapServer/0',
    box,
    'navn,restriksjonerBeskrivelse,faktaark',
    signal,
  );
