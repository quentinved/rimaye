// The Terrain card: a filter (FATMAP's custom layer), one colour where slope, aspect and elevation all match, or one
// of the readings of readings.ts over all the ground. The terrain worker draws both, as filter:// and read:// tiles
// (terrain.ts).
import type { Map as MapLibreMap, RasterTileSource } from 'maplibre-gl';
import { $, $$, closest, dualRange, escapeHtml } from './ui.ts';
import type { Range } from './ui.ts';
import { heightOf, heightUnit } from './units.ts';
import { ASPECTS, FILTER_RGB, formatRange, formatSlopeRange } from './geo.ts';
import { toggleChips } from './controls.ts';
import { dangerZones, middle } from './avalanche.ts';
import type { Bulletin, Zone } from './avalanche.ts';
import { dangerAt } from './safety.ts';
import { READINGS } from './readings.ts';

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
  const setAspects = toggleChips($('#tf-asp'), (asp) => {
    tfAspects = asp;
    applyTerrainFilter();
  });
  function applyTerrainFilter(): void {
    const [smin, smax] = tfSlope.get();
    const [emin, emax] = tfEle.get();
    $('#tf-slope-value').textContent = formatSlopeRange(smin ?? 0, smax);
    $('#tf-ele-value').textContent = formatRange(emin, emax, ` ${heightUnit()}`, (v) =>
      Math.round(heightOf(v)).toLocaleString('fr-FR'),
    );
    const url = filterTiles([smin, smax], [emin, emax], tfAspects);
    clearTimeout(tfTimer);
    tfTimer = setTimeout(() => map.getSource<RasterTileSource>('terrain-filter')?.setTiles([url]), 250);
  }
  applyTerrainFilter();
  $('#tf-legend').innerHTML = `<span><i style="background:rgb(${FILTER_RGB})"></i>Terrain correspondant</span>`;

  // Which of them the card shows: the filter, or a reading by its place in READINGS.
  let reading = -1;
  const lead = $('#tf-lead');
  const filterLead = lead.textContent;
  const kinds = $('#tf-kinds');
  kinds.innerHTML = ['Filtre', ...READINGS.map((r) => r.name)]
    .map((name, i) => `<button type="button" class="pill" data-reading="${i - 1}">${name}</button>`)
    .join('');
  function drawLayers(): void {
    const r = READINGS[reading];
    for (const [id, on] of [
      ['terrain-filter', terrainOn && !r],
      ['terrain-reading', terrainOn && !!r],
    ] as const)
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    $('#tf-filter').hidden = !!r;
    lead.textContent = r?.lead ?? filterLead;
    for (const b of $$('[data-reading]', kinds))
      b.setAttribute('aria-pressed', String(Number(b.dataset.reading) === reading));
    $('#tf-reading').hidden = !r;
    $('#tf-reading').innerHTML = (r?.classes ?? [])
      .map((c) => `<span><i style="background:rgb(${c.rgb})"></i>${escapeHtml(c.label)}</span>`)
      .join('');
  }
  kinds.addEventListener('click', (e) => {
    const picked = closest(e, '[data-reading]')?.dataset.reading;
    if (picked === undefined) return;
    reading = Number(picked);
    if (reading >= 0) map.getSource<RasterTileSource>('terrain-reading')?.setTiles([`read://{z}/{x}/{y}/${reading}`]);
    drawLayers();
    if (reading < 0) void readBulletin();
  });

  // The bulletin of the massif in the middle of the map, one button per zone it warns about: a tap sets the
  // filter to that ground. Undefined: not read yet, or the bulletins did not answer.
  const box = $('#tf-bulletin');
  let zones: Zone[] = [];
  let shown: Bulletin | null | undefined;
  let asked = 0;
  async function readBulletin(): Promise<void> {
    const seq = ++asked;
    const at = map.unproject(middle(map));
    const danger = await dangerAt(at.lng, at.lat).catch(() => undefined);
    if (seq !== asked || !terrainOn || reading >= 0) return;
    const b = danger === undefined ? undefined : (danger?.bulletin ?? null);
    if (b !== undefined && b === shown) return; // the same massif: leave the buttons under the finger
    shown = b;
    zones = b ? dangerZones(b) : [];
    const note = (text: string): string => `<p class="av-note">${text}</p>`;
    box.innerHTML =
      b === undefined
        ? note('Les bulletins d’avalanche n’ont pas répondu\u00a0: déplace la carte pour redemander.')
        : !b || !danger
          ? note('Pas de bulletin d’avalanche pour le milieu de la carte aujourd’hui.')
          : !zones.length
            ? note(`Le bulletin du jour pour ${escapeHtml(danger.region)} ne cite ni orientation ni altitude.`)
            : `<span>Là où le bulletin du jour pour ${escapeHtml(danger.region)} situe le danger</span>
              <div class="tf-zones">${zones.map((z, i) => `<button type="button" class="pill" data-zone="${i}">${escapeHtml(z.label)}</button>`).join('')}</div>
              ${note('Un appui règle l’orientation et l’altitude telles qu’écrites, à partir de 30°\u00a0: le bulletin ne donne pas d’angle.')}`;
  }
  box.addEventListener('click', (e) => {
    const zone = zones[Number(closest(e, '[data-zone]')?.dataset.zone)];
    if (!zone) return;
    // Slab avalanches start at 30°: the bulletin's aspects and altitudes, on ground that steep or steeper.
    tfSlope.set(30, null);
    tfEle.set(...zone.ele);
    tfAspects = zone.aspects;
    setAspects(zone.aspects);
    applyTerrainFilter();
  });
  // A new place's region tiles can arrive long after the move ends: read again once they are in.
  for (const event of ['moveend', 'idle'] as const)
    map.on(event, () => terrainOn && reading < 0 && void readBulletin());

  function setTerrainFilter(on: boolean): void {
    terrainOn = on;
    drawLayers();
    $('#terrain-card').hidden = !on;
    if (on && reading < 0) void readBulletin();
    onToggle();
  }

  return {
    get on() {
      return terrainOn;
    },
    toggle: () => setTerrainFilter(!terrainOn),
  };
}
