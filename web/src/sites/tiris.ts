// tiris, Land Tirol's geodata, through its open data hub on ArcGIS Online: the wildlife rest areas the Tyrolean
// hunting law sets (Wildruheflächen) and the forest and wildlife protection zones agreed with ski tourers by the
// "Bergwelt Tirol – Miteinander erleben" programme (Wald- und Wildschutzzonen). Open government data, CC BY 4.0
// (tirol.gv.at/data/nutzungsbedingungen): credit "Land Tirol – data.tirol.gv.at". No key.
import { arcgisFeatures } from './http.ts';
import type { Bounds } from './aerial.ts';

export const TYROL: Bounds = [10.09, 46.65, 12.97, 47.75];
const HUB = 'https://services3.arcgis.com/hG7UfxX49PQ8XkXh/arcgis/rest/services';

/** A rest area: no entry off the open roads, paths, ski routes and pistes, at most from 16 November to 15 May. */
export interface TyrolRestArea {
  BEZEICHNUNG: string;
}

/** A protection zone, asked of ski tourers from 1 December to 15 April. */
export interface TyrolProtectionZone {
  /** What it protects: SGBiAu (black grouse, capercaillie), SGGaSt (chamois, ibex), SGRot (red deer), SGOsw (the
   *  forest that shields the valley). */
  OBJEKT: string;
  /** The project's three letters, then the place: "Deb_Luggeralm". */
  ORTSBEZEICHNUNG: string;
  /** The project's page on bergwelt-miteinander.at. */
  LINK: string | null;
}

export const tyrolRestAreas = (box: Bounds, signal?: AbortSignal) =>
  arcgisFeatures<TyrolRestArea>(`${HUB}/Wildruheflaechen_Tirol/FeatureServer/0`, box, 'BEZEICHNUNG', signal);

export const tyrolProtectionZones = (box: Bounds, signal?: AbortSignal) =>
  arcgisFeatures<TyrolProtectionZone>(
    `${HUB}/Wald_und_Wildschutzzonen/FeatureServer/0`,
    box,
    'OBJEKT,ORTSBEZEICHNUNG,LINK',
    signal,
  );
