// The terrain filter (FATMAP's custom layer): one colour where slope, aspect and elevation all match. The terrain
// worker draws it as filter:// tiles (terrain.ts).
import type { Map as MapLibreMap, RasterTileSource } from 'maplibre-gl';
import { $, dualRange } from './ui.ts';
import type { Range } from './ui.ts';
import { ASPECTS, FILTER_RGB, formatRange, formatSlopeRange } from './geo.ts';
import { toggleChips } from './controls.ts';

export interface TerrainFilterTool {
  readonly on: boolean;
  toggle(): void;
}

/** The filter:// tiles for a slope range in degrees, an altitude range in metres and the aspects ticked. An open
 *  end is no limit there, and no aspect ticked is all of them. */
export function filterTiles([smin, smax]: Range, [emin, emax]: Range, ticked: readonly string[]): string {
  const aspects: readonly string[] = ASPECTS;
  const mask = ticked.reduce((m, a) => m | (1 << aspects.indexOf(a)), 0) || 255;
  return `filter://{z}/{x}/{y}/${smin ?? 0}/${smax ?? 90}/${mask}/${emin ?? -500}/${emax ?? 9000}`;
}

export function createTerrainFilter(map: MapLibreMap, { onToggle }: { onToggle: () => void }): TerrainFilterTool {
  let terrainOn = false;
  let tfAspects: string[] = [];
  let tfTimer: ReturnType<typeof setTimeout> | undefined;
  const tfSlope = dualRange($('#tf-slope'), applyTerrainFilter);
  const tfEle = dualRange($('#tf-ele'), applyTerrainFilter);
  toggleChips($('#tf-asp'), (asp) => {
    tfAspects = asp;
    applyTerrainFilter();
  });
  function applyTerrainFilter(): void {
    const [smin, smax] = tfSlope.get();
    const [emin, emax] = tfEle.get();
    $('#tf-slope-value').textContent = formatSlopeRange(smin ?? 0, smax);
    $('#tf-ele-value').textContent = formatRange(emin, emax, ' m');
    const url = filterTiles([smin, smax], [emin, emax], tfAspects);
    clearTimeout(tfTimer);
    tfTimer = setTimeout(() => map.getSource<RasterTileSource>('terrain-filter')?.setTiles([url]), 250);
  }
  applyTerrainFilter();
  $('#tf-legend').innerHTML = `<span><i style="background:rgb(${FILTER_RGB})"></i>Ground that matches</span>`;

  function setTerrainFilter(on: boolean): void {
    terrainOn = on;
    if (map.getLayer('terrain-filter')) map.setLayoutProperty('terrain-filter', 'visibility', on ? 'visible' : 'none');
    $('#terrain-card').hidden = !on;
    onToggle();
  }

  return {
    get on() {
      return terrainOn;
    },
    toggle: () => setTerrainFilter(!terrainOn),
  };
}
