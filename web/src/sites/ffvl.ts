// FFVL's own list of flying sites, republished daily as open data on data.gouv.fr (Licence Ouverte 2.0,
// credit FFVL), asked from the browser, no key. France only.
import { getJson } from './http.ts';

const SITES = 'https://www.data.gouv.fr/api/1/datasets/r/4375c95d-cf26-4e71-b72d-2e09be5a0e36';

/** A flying site as FFVL publishes it: only the fields the app reads. */
export interface FfvlSite {
  suid: number;
  toponym?: string | null;
  city?: string | null;
  flying_functions_text?: string | null;
  possible_usages_text?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  altitude?: number | null;
  status?: string | null;
  alert_msg?: string | null;
  wind_orientations_ok?: string | null;
  wind_orientations_nok?: string | null;
  ideal_conditions_description?: string | null;
  warnings?: string | null;
  description?: string | null;
  restrictions?: string | null;
  flying_rules_description?: string | null;
  access_description?: string | null;
  hike_and_fly_description?: string | null;
}

/** Every site, in one file. */
export const flyingSites = (): Promise<FfvlSite[]> => getJson<FfvlSite[]>(SITES);
