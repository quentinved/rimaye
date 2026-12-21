// The tools on the map: the dock's buttons, the Layers popover and the Lines menu. From them the map draws its base,
// relief shading, slope, trails and itinerary lines.
import type { Map as MapLibreMap, RasterTileSource } from 'maplibre-gl';
import { $, $$, ICON, closest } from './ui.ts';
import { SLOPE_CLASSES, formatSlopeRange } from './geo.ts';
import { LIFT_LAYERS, OFFICIAL_MAPS, OVERLAYS, paintTopo, setVisible, SHADE, SKY, TOPO_LAYERS } from './map.ts';
import { filming } from './story.ts';
import { ESRI } from './sites/aerial.ts';
import { createSun } from './sun.ts';
import type { Sun } from './sun.ts';
import { createPhotos } from './photos.ts';
import type { Photos } from './photos.ts';
import { createWinterImagery } from './winter.ts';
import type { WinterImagery } from './winter.ts';
import { createTerrainFilter } from './terrain-filter.ts';
import { climbingOnly } from './activities.ts';
import type { Chip } from './activities.ts';
import { checked, input, popover, valueOf } from './controls.ts';
import { keepOffline } from './sites/phone.ts';
import type { Season } from './types.ts';

/** The base map: aerial photos, the winter satellite imagery, the topographic map, or each country's own map. */
export type Base = 'satellite' | 'winter' | 'topo' | 'official';
// The two bases that are maps, not photos: no relief shading drawn over them.
const onPaper = (base: Base | null): boolean => base === 'topo' || base === 'official';

/** A layer a dock button turns on and off. */
interface Tool {
  readonly on: boolean;
  toggle(): void;
}

export interface DockOptions {
  /** The app's prefs: the dock reads the season and the activities ticked, and keeps the base map chosen. */
  prefs: { readonly season: Season; readonly sports: readonly string[] | null; base: Base | null };
  save: () => void;
  /** The activities ticked in Lines, as one chip: the tools it uses and the lines it draws. */
  chip: () => Chip;
  /** True while drawing a line. */
  planning: () => boolean;
  /** True in a view that draws no itineraries (Ideas, paragliding): there a tap on the map is the view's, and a
   *  marker that cannot answer it is not drawn. */
  noLines: () => boolean;
  /** A tool was switched on: what it shows needs the map in sight. */
  toolOn: () => void;
  /** Opens Préparer on a line of the person's own, drawn point by point on the map. */
  draw: () => void;
  huts: Tool;
  /** `bySlope`: the danger drawn on each slope takes the slope shading's place. */
  avalanche: Tool & { readonly bySlope: boolean; followSeason(): void };
  /** Paragliding: the wind, the take-offs and the stations on the map, where to fly in the panel. */
  fly: Tool;
  /** Neige & météo: fresh snow, snow cover, stations, the 0 °C line and the weather around the centre. */
  snow: Tool;
}

export interface Dock {
  /** The tools that draw on the style (sun, photos, winter imagery), once it is in. */
  start(): void;
  /** The photos taken in view, once started. */
  readonly photos: Photos | null;
  /** Every button's pressed state, the tools the activities ticked leave out, and the slope shading. */
  sync(): void;
  /** The base map, trails, lines and sky of the season in prefs. */
  followSeason(): void;
  /** The itinerary lines, trails and pistes, for the activities ticked and the view. */
  drawLines(): void;
  /** The slope shading alone, without the avalanche danger. */
  setSlope(on: boolean): void;
  /** Closes the Layers popover or the Lines menu; false when neither was open. */
  close(): boolean;
}

// The three ways the Relief tool reads the mountain, each a button of its card.
const RELIEF = ['sun', 'avalanche', 'terrain'];

// Nothing ticked is the bare mountain, to read a face; climbing alone shows its dots and names from further out.
const LINE_LAYERS = [
  'catalog-casing',
  'catalog-routes',
  'catalog-outings',
  'catalog-points',
  'catalog-crags',
  'catalog-crag-icons',
  'overview-clusters',
  'overview-count',
  'overview-points',
];

export function createDock(
  map: MapLibreMap,
  { prefs, save, chip, planning, noLines, toolOn, draw, huts, avalanche, fly, snow }: DockOptions,
): Dock {
  let winter: WinterImagery | null = null;
  let sun: Sun | null = null;
  let photos: Photos | null = null;
  const terrain = createTerrainFilter(map, { onToggle: () => syncDock() });
  const climbing = (): boolean => climbingOnly(chip().acts);

  // The dock: the tools people reach for, on the map itself. On a small screen a row of bare icons says nothing:
  // the tools fold into one button (style.css); open, they are a grid of named tools that folds again once one
  // is picked.
  const dock = $('.tool-dock');
  // Inside the iPhone app, the area in sight can be kept on the phone; a browser has nowhere to keep it.
  $('[data-tool="offline"]', dock).hidden = !keepOffline;
  const fold = document.createElement('button');
  fold.type = 'button';
  fold.className = 'dock-fold';
  let slopeOn = false; // the shading alone, without the winter avalanche danger
  let trailsOn = false;
  // The Relief card stays open from its button to its button, whichever of its three parts are on meanwhile.
  let reliefOpen = false;
  function syncDock(): void {
    $('[data-tool="terrain"]').setAttribute('aria-pressed', String(terrain.on));
    $('[data-tool="lines"]').setAttribute('aria-pressed', String(linesOn()));
    $('[data-tool="sun"]').setAttribute('aria-pressed', String(!!sun?.on));
    $('[data-tool="avalanche"]').setAttribute('aria-pressed', String(avalanche.on || slopeOn));
    $('[data-tool="photos"]').setAttribute('aria-pressed', String(!!photos?.on));
    $('[data-tool="huts"]').setAttribute('aria-pressed', String(huts.on));
    $('[data-tool="fly"]').setAttribute('aria-pressed', String(fly.on));
    $('[data-tool="snow"]').setAttribute('aria-pressed', String(snow.on));
    // The sun is on from the start, with a card of its own: it does not open Relief.
    reliefOpen ||= $$('.relief-parts [aria-pressed="true"]:not([data-tool="sun"])').length > 0;
    $('[data-tool="relief"]').setAttribute('aria-pressed', String(reliefOpen));
    $('#relief-card').hidden = !reliefOpen;
    // One activity ticked: only what it uses. A tool still on stays until it is turned off. Paragliding and
    // drawing are no activity of Lines, and every activity reads the weather: they stay whatever is ticked there.
    const uses = chip().uses;
    for (const b of $$(
      '[data-tool]:not([data-tool="offline"], [data-tool="fly"], [data-tool="snow"], [data-tool="draw"])',
    )) {
      const tool = b.dataset.tool ?? '';
      const used = tool === 'relief' ? RELIEF.some((t) => uses?.includes(t)) : uses?.includes(tool);
      b.hidden = !!uses && !used && b.getAttribute('aria-pressed') !== 'true';
    }
    // A phone folds the tools into one button: it says how many are on. Lines keeps its own button there.
    fold.dataset.on = String($$('[data-tool][aria-pressed="true"]:not([data-tool="lines"])', dock).length);
  }
  function useTool(e: MouseEvent): void {
    const b = closest(e, '[data-tool]');
    const tool = b?.dataset.tool;
    if (!b || !tool) return;
    if (tool === 'offline') return keepOffline?.();
    if (tool === 'draw') {
      draw();
      return toolOn(); // after Préparer opened: on a phone the sheet folds, and the map is free for the taps
    }
    if (tool !== 'lines' && b.getAttribute('aria-pressed') !== 'true') toolOn();
    if (tool === 'relief') return setRelief(!reliefOpen);
    if (tool === 'sun') return sun?.toggle();
    // Slope: with the day's avalanche danger in winter; the shading alone in summer, or when it was on already.
    if (tool === 'avalanche')
      return avalanche.on || (prefs.season === 'winter' && !slopeOn) ? avalanche.toggle() : setSlope(!slopeOn);
    if (tool === 'photos') return photos?.toggle();
    if (tool === 'huts') return huts.toggle();
    if (tool === 'fly') return fly.toggle();
    if (tool === 'snow') return snow.toggle();
    if (tool === 'terrain') return terrain.toggle();
    if (tool === 'lines') toggleLinesMenu();
  }
  $('.tool-dock').addEventListener('click', useTool);
  $('#relief-card').addEventListener('click', useTool);
  // Relief off: its parts go with it, but the sun, which has its own card.
  function setRelief(open: boolean): void {
    if (!open) {
      if (avalanche.on) avalanche.toggle();
      if (terrain.on) terrain.toggle();
      slopeOn = false;
      syncSlope();
    }
    reliefOpen = open;
    syncDock();
  }

  function setFold(open: boolean): void {
    dock.classList.toggle('folded', !open);
    fold.setAttribute('aria-expanded', String(open));
    fold.innerHTML = open ? `${ICON.close}<b>Fermer</b>` : `${ICON.filter}<b>Outils</b>`;
    // Folded, the button leads the row; open, it closes the grid from its last cell.
    if (open) dock.append(fold);
    else dock.prepend(fold);
  }
  setFold(false);
  fold.addEventListener('click', () => setFold(dock.classList.contains('folded')));
  // A tool picked: a moment to see it switch on, then the grid folds.
  dock.addEventListener('click', (e) => {
    if (closest(e, '[data-tool]') && !dock.classList.contains('folded')) setTimeout(() => setFold(false), 350);
  });
  // On a touch screen a tap beside an open menu closes it and does no more: the click that follows is stopped
  // before the map or the button under the finger hears it.
  let beside = false;
  addEventListener('pointerdown', () => (beside = false), true);
  addEventListener(
    'click',
    (e) => {
      if (!beside) return;
      beside = false;
      e.stopPropagation();
      e.preventDefault();
    },
    true,
  );
  const tappedBeside = (e: PointerEvent): void => {
    beside = e.pointerType === 'touch';
  };
  document.addEventListener('pointerdown', (e) => {
    if (dock.classList.contains('folded') || closest(e, '.tool-dock')) return;
    setFold(false);
    tappedBeside(e);
  });

  const toggleLinesMenu = popover($('#lines-menu'), $('[data-tool="lines"]'));
  document.addEventListener('pointerdown', (e) => {
    if ($('#lines-menu').hidden || closest(e, '#lines-menu, [data-tool="lines"], [data-lines]')) return;
    toggleLinesMenu(false);
    tappedBeside(e);
  });
  // The lists' activity buttons (Explore, paragliding) are the map's: they open the same Lines menu.
  document.addEventListener('click', (e) => {
    const b = closest(e, '[data-lines]');
    if (b) toggleLinesMenu(undefined, b);
  });
  $('#trails').addEventListener('change', (e) => {
    trailsOn = checked(e);
    applyTrails();
  });

  let climbView = false;
  const linesOn = (): boolean => prefs.sports?.length !== 0 && !noLines();
  function applyLines(): void {
    const on = linesOn();
    $('#lines-card').hidden = !on; // no lines, no legend of their colours
    setVisible(map, LINE_LAYERS, on);
    setVisible(map, ['catalog-names'], on && climbing());
    // Before the style is in, the layers are not: followSeason() comes back here once it is.
    if (climbing() === climbView || !map.getLayer('catalog-points')) return;
    climbView = climbing();
    photos?.setTopo(climbView);
    for (const id of ['catalog-points', 'catalog-crags', 'catalog-crag-icons'])
      map.setLayerZoomRange(id, climbView ? 10 : 12, 24);
  }

  let shown: Base = 'satellite';
  // Only the national maps in view are on, so the credits name the countries on screen, not all of them.
  function applyOfficial(): void {
    const view = map.getBounds();
    for (const id of OFFICIAL_MAPS) {
      const box = map.getSource<RasterTileSource>(id)?.bounds;
      setVisible(map, [id], shown === 'official' && (!box || view.intersects(box)));
    }
  }
  map.on('moveend', applyOfficial);

  function setBase(base: Base, { remember = true }: { remember?: boolean } = {}): void {
    shown = base;
    if (remember) {
      prefs.base = base;
      save();
    }
    setVisible(map, ['satellite-base', 'satellite', 'swissimage', 'basemap-at', 'ign-ortho'], !onPaper(base));
    // Our topo is the paper of both: the national maps of the Official base lie over it where they draw.
    setVisible(map, TOPO_LAYERS, onPaper(base));
    paintTopo(map, prefs.season, onPaper(base));
    setVisible(map, ['ign-plan'], base === 'official');
    setVisible(map, ['swiss-map'], base === 'official' && prefs.season === 'summer');
    setVisible(map, ['swiss-map-winter'], base === 'official' && prefs.season === 'winter');
    applyOfficial();
    const shade = SHADE[base === 'winter' ? 'winter' : 'photo'];
    for (const name of Object.keys(shade) as (keyof typeof shade)[])
      map.setPaintProperty('hillshade', name, shade[name]);
    applyShade();
    winter?.setEnabled(base === 'winter');
    $$('[data-base]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.base === base)));
  }
  $$('[data-base]').forEach((b) => b.addEventListener('click', () => setBase(b.dataset.base as Base)));
  // Esri's picture needs the key, which lives in one place; the other thumbnails are plain addresses in the page.
  $<HTMLImageElement>('[data-base="satellite"] img').src = ESRI.tiles
    .replace('{z}', '12')
    .replace('{y}', '1459')
    .replace('{x}', '2126');

  // Relief shading on every photo base: flat aerial photos hide gullies and ribs, shading brings them out.
  // The sun dial brings its own light.
  function applyShade(): void {
    setVisible(map, ['hillshade'], !onPaper(prefs.base) && !sun?.on);
    setVisible(map, ['wall'], !onPaper(prefs.base));
    // Off unless asked for: drawn shading on top of the photo reads as fake rock.
    setVisible(map, ['rock'], input('#rock').checked && !onPaper(prefs.base));
  }

  function applyTrails(): void {
    const w = prefs.season === 'winter';
    setVisible(map, ['pistes', 'ign-winter-trails', 'swiss-ski-routes'], trailsOn && w);
    setVisible(map, ['hiking'], trailsOn && !w && chip().id !== 'mtb');
    setVisible(map, ['mtb'], trailsOn && !w && chip().id === 'mtb');
    // While planning, the paths a line can follow are on the map, so the line is seen to follow them.
    setVisible(map, ['osm-paths-casing', 'osm-paths'], (trailsOn && !w) || planning());
  }

  // Slope shading has two owners: the shading alone, and the winter avalanche tool, whose region tint fades into it
  // as you zoom in. Under Avalanche the legend waits for zoom 10, where the slope layer starts to draw.
  function setSlope(on: boolean): void {
    slopeOn = on;
    syncSlope();
    syncDock();
  }
  function syncSlope(): void {
    const shading = avalanche.on && !avalanche.bySlope;
    setVisible(map, ['slope'], (slopeOn || shading) && !filming());
    $('#slope-card').hidden = !slopeOn && !(shading && map.getZoom() >= 10);
  }
  map.on('zoomend', syncSlope);
  $('#slope-legend').innerHTML =
    SLOPE_CLASSES.map(
      (c) =>
        `<span><i style="background:rgb(${c.rgb})"></i>${formatSlopeRange(c.min, c.max === 90 ? null : c.max)}</span>`,
    ).join('') +
    '<small>Mesurée sur les relevés laser dans les Alpes (une grille de 30 m, plus grossière, ailleurs), dans les couleurs de la carte des pentes de l’IGN.</small>';

  $('#rock').addEventListener('change', applyShade);
  $('#services').addEventListener('change', (e) => setVisible(map, ['services'], checked(e)));
  for (const box of $$<HTMLInputElement>('[data-overlay]'))
    box.addEventListener('change', () => setVisible(map, OVERLAYS[box.dataset.overlay ?? ''] ?? [], box.checked));
  $('#relief').addEventListener('input', (e) => {
    const v = Number(valueOf(e));
    $('#relief-value').textContent = v === 0 ? 'À plat' : v === 1 ? 'Hauteurs réelles' : `${v.toFixed(2)}×`;
  });
  // On release only: MapLibre builds the terrain again on each call, and through 0 it fetches every tile again.
  $('#relief').addEventListener('change', (e) => {
    const v = Number(valueOf(e));
    map.setTerrain(v === 0 ? null : { source: 'dem', exaggeration: v });
    if (v === 0) map.easeTo({ pitch: 0, duration: 600 });
  });

  const toggleLayers = popover($('#layers'), $('#layers-button'));
  $('.maplibregl-ctrl-top-right').prepend($('#layers-ctrl')); // with the zoom buttons, on top of them
  $('#layers-button').addEventListener('click', () => toggleLayers());
  document.addEventListener('pointerdown', (e) => {
    if ($('#layers').hidden || closest(e, '#layers, #layers-button')) return;
    toggleLayers(false);
    tappedBeside(e);
  });
  // On a phone the two menus are sheets from the foot of the screen (style.css): each has a button that closes it.
  $('.map-tools').addEventListener('click', (e) => {
    if (!closest(e, '.popover [data-close]')) return;
    toggleLayers(false);
    toggleLinesMenu(false);
  });

  return {
    start() {
      winter = createWinterImagery(map);
      photos = createPhotos(map, { onToggle: syncDock });
      sun = createSun(map, {
        onToggle: () => {
          syncDock();
          applyShade();
        },
        restoreSky: () => map.setSky(SKY[prefs.season]),
      });
      sun.toggle();
    },
    get photos() {
      return photos;
    },
    sync() {
      syncDock();
      syncSlope();
    },
    followSeason() {
      const season = prefs.season;
      // Summer has no bulletins to read: the Slope button's avalanche half hands over to the shading alone.
      if (season === 'summer' && avalanche.on) {
        avalanche.toggle();
        setSlope(true);
      }
      avalanche.followSeason();
      $('#relief-slope-note').textContent =
        season === 'winter' ? 'L’angle et le risque d’avalanche' : 'L’angle du terrain';
      setBase(prefs.base ?? (season === 'winter' ? 'winter' : 'satellite'), { remember: false });
      $('#trails-label').textContent = season === 'winter' ? 'Pistes et remontées' : 'Sentiers';
      setVisible(map, LIFT_LAYERS, season === 'winter');
      applyTrails();
      applyLines();
      if (!sun?.on) map.setSky(SKY[season]);
    },
    drawLines() {
      applyTrails();
      applyLines();
      syncDock();
    },
    setSlope,
    close() {
      if (!dock.classList.contains('folded')) setFold(false);
      else if (!$('#layers').hidden) toggleLayers(false);
      else if (!$('#lines-menu').hidden) toggleLinesMenu(false);
      else return false;
      return true;
    },
  };
}
