// Biodiv'sports (LPO): the places where wildlife is sensitive to people passing, each with its months, the
// sports it concerns and the word of the body that looks after it. Read from its public service, France only.
import { getJson } from './http.ts';

type Ring = number[][];
export type AreaShape =
  | { type: 'Polygon'; coordinates: Ring[] }
  | { type: 'MultiPolygon'; coordinates: Ring[][] }
  | { type: 'Point' | 'LineString' | 'MultiPoint' | 'MultiLineString' | 'GeometryCollection' };

export interface SensitiveArea {
  id: number;
  name: string;
  /** January to December: true in the months the area is sensitive. */
  period: boolean[];
  /** 1 on the ground, 2 on a wall, 3 in the air. */
  practices: number[];
  /** What the body in charge asks of people passing, as plain text. */
  description: string;
  info_url: string | null;
  /** The species it is for; none for a reserve or another area under a regulation. */
  species_id: number | null;
  /** The regulation's rules, by name: "Ne pas sortir des sentiers", "Ski de randonnée interdit". */
  rules: string[];
  geometry: AreaShape;
}

interface Answer {
  features: {
    id: number;
    geometry: AreaShape;
    properties: {
      name: string;
      period: boolean[];
      practices: number[];
      description: string | null;
      info_url: string | null;
      species_id: number | null;
      rules: { name: string }[];
    };
  }[];
}

const API = 'https://biodiv-sports.fr/api/v2/sensitivearea/';
const FIELDS = 'id,name,period,practices,info_url,description,species_id,rules,geometry';

const plain = (html: string | null): string =>
  (new DOMParser().parseFromString(html ?? '', 'text/html').body.textContent ?? '').replace(/\s+/g, ' ').trim();

/** The sensitive areas that touch a box: west, south, east, north. */
export async function sensitiveAreas(
  box: readonly number[],
  signal: AbortSignal = AbortSignal.timeout(12000),
): Promise<SensitiveArea[]> {
  const q = new URLSearchParams({
    format: 'geojson',
    language: 'fr',
    page_size: '300',
    in_bbox: box.map((v) => v.toFixed(4)).join(','),
    fields: FIELDS,
  });
  const answer = await getJson<Answer>(`${API}?${q}`, { signal });
  return answer.features.map((f) => ({
    id: f.id,
    geometry: f.geometry,
    name: f.properties.name,
    period: f.properties.period,
    practices: f.properties.practices,
    description: plain(f.properties.description),
    info_url: /^https?:\/\//.test(f.properties.info_url ?? '') ? f.properties.info_url : null,
    species_id: f.properties.species_id,
    rules: f.properties.rules.map((r) => r.name),
  }));
}
