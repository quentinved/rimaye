// The page other sites show in a frame (/embed/?doc=c2c/route/42): one itinerary's line on the 3D map, what it is,
// whose it is, and the way to its page. The only page the server lets others frame (server/src/api.rs).
import type { GeoJSONSource } from 'maplibre-gl';
import { creditBy } from './credit.ts';
import { embedded, embedBase } from './embed.ts';
import { createMap, paintTopo, setVisible, TOPO_LAYERS } from './map.ts';
import { api } from './sites/versant.ts';
import { trackParts } from './track.ts';
import { $, activityLabel, escapeHtml, fmtM, loadUnits } from './ui.ts';
import type { DocDetail } from './types.ts';

loadUnits();
const facts = $('#facts');
const params = new URLSearchParams(location.search);

async function show(): Promise<void> {
  const ref = embedded(params.get('doc'));
  if (!ref) throw new Error('le lien de cette carte est incomplet');
  const doc = await api<DocDetail>(`/api/embed/${ref.source}/${ref.id}`);
  const parts = trackParts(doc.line);
  const page = `${location.origin}/?doc=${ref.source}/route/${ref.id}`;
  const title = doc.title;
  document.title = `${title} · Rimaye`;
  const said = [
    doc.activities[0] && activityLabel(doc.activities[0]),
    doc.grade,
    doc.height_diff_up && `↑ ${fmtM(doc.height_diff_up)}`,
    doc.elevation_max && `point haut ${fmtM(doc.elevation_max)}`,
  ].filter((t): t is string => !!t);
  const by = doc.line_by?.author ? `Ligne\u00a0: ${escapeHtml(doc.line_by.author)} · ` : '';
  facts.innerHTML = `<div><b>${escapeHtml(title)}</b><small>${escapeHtml(said.join(' · '))}</small>
    <small>${by}${creditBy(doc)} · <a href="${escapeHtml(doc.url)}" target="_blank" rel="noopener">${escapeHtml(doc.license.replace(/-/g, ' '))}</a></small></div>
    <a class="open" href="${escapeHtml(page)}" target="_blank" rel="noopener">Ouvrir sur Rimaye</a>`;

  const map = createMap('map', { center: [doc.lon, doc.lat], zoom: 12, bearing: 0 }, { embed: true });
  // MapLibre opens its credits over a small map until the first drag: folded, they wait in their (i) button.
  document.querySelector('.maplibregl-ctrl-attrib')?.classList.add('maplibregl-compact');
  const bounds = new maplibregl.LngLatBounds();
  for (const p of parts.flat()) bounds.extend(p);
  map.on('load', () => {
    if (embedBase(params.get('base')) === 'topo') {
      setVisible(map, ['satellite-base', 'satellite', 'swissimage', 'basemap-at', 'ign-ortho', 'hillshade'], false);
      setVisible(map, TOPO_LAYERS, true);
      paintTopo(map, 'summer', true);
    }
    map.getSource<GeoJSONSource>('selected')?.setData({
      type: 'Feature',
      properties: {},
      geometry: { type: 'MultiLineString', coordinates: parts },
    });
    map.fitBounds(bounds, { padding: 40, pitch: 55, maxZoom: 14.5, animate: false });
  });
}

show().catch((e: unknown) => {
  const why = e instanceof Error ? e.message : String(e);
  facts.innerHTML = `<div><b>Cette carte ne s’affiche pas</b><small>${escapeHtml(why)}</small></div>
    <a class="open" href="/" target="_blank" rel="noopener">Ouvrir Rimaye</a>`;
});
