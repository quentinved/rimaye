// MapLibre GL JS is loaded by the page itself (index.html, from web/assets) and handed over as a global;
// its types come from the npm package of the same version.
import type * as MapLibre from 'maplibre-gl';

declare global {
  const maplibregl: typeof MapLibre;

  interface Window {
    /** The app's main objects, for the browser console and for scripts that drive the page. */
    versant: Readonly<Record<string, unknown>>;
  }
}
