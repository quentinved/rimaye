// Naturvårdsverket, the Swedish Environmental Protection Agency: its register of protected nature
// (Naturvårdsregistret), through a WMS. The map draws its access bans (tillträdesförbud, map.ts); a tap asks it
// what is there. Open data, free to use, credit asked: "Naturvårdsverket". No key.
import { getJson } from './http.ts';
import type { Bounds } from './aerial.ts';

export const SWEDEN: Bounds = [10.9, 55.3, 24.2, 69.1];
export const WMS = 'https://geodata.naturvardsverket.se/naturvardsregistret/wms?';

export interface SwedishBan {
  OBJEKTNAMN: string;
  /** The part of the area the ban covers, often a blank. */
  FORESKRIFTSOMRADENAMN: string;
  /** Whom it is for: "Fågel" (birds), "Säl" (seals)... */
  FORESKRIFTSSUBTYP: string;
  /** From and to, day/month: "15/5", "1/8". */
  FRANDATUM: string;
  TILLDATUM: string;
}

/** The access bans at a point [lng, lat]. */
export async function swedishBans([lng = 0, lat = 0]: readonly number[], signal?: AbortSignal): Promise<SwedishBan[]> {
  // WMS answers for a pixel of a picture: a square of about 100 m around the point, asked for its middle.
  const d = 0.0005;
  const q = new URLSearchParams({
    SERVICE: 'WMS',
    REQUEST: 'GetFeatureInfo',
    VERSION: '1.1.1',
    LAYERS: 'Tilltradesforbud',
    QUERY_LAYERS: 'Tilltradesforbud',
    STYLES: '',
    SRS: 'EPSG:4326',
    BBOX: [lng - d, lat - d, lng + d, lat + d].join(','),
    WIDTH: '11',
    HEIGHT: '11',
    X: '5',
    Y: '5',
    INFO_FORMAT: 'application/geo+json',
    FEATURE_COUNT: '5',
  });
  const answer = await getJson<{ features: { properties: SwedishBan }[] }>(`${WMS}${q}`, { signal });
  return answer.features.map((f) => f.properties);
}
