// MapLibre GL JS is loaded by the page itself (index.html) and handed over as a global; build.ts copies it
// from the npm package these types come from, so the two are always the same version.
import type * as MapLibre from 'maplibre-gl';

declare global {
  const maplibregl: typeof MapLibre;

  interface Window {
    /** The app's main objects, for the browser console and for scripts that drive the page. */
    versant: Readonly<Record<string, unknown>>;
  }
}
