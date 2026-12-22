// Builds web/ (HTML, CSS, TypeScript in web/src) into deploy/dist/web, the folder the server serves, here and
// in production: the app as one minified script and one stylesheet whose names carry a content hash, so
// /assets/* is cached for a year and a new build never mixes with an old one.
//   node build.ts           one build, on top of what is there
//   node build.ts --clean   one build from an empty folder: what to publish (what `npm run build` runs)
//   node build.ts --watch   rebuild whenever a file under web/ changes (what `npm run dev` runs)
// It does not check types: esbuild only strips them. `npm run typecheck` does.
import { build } from 'esbuild';
import type { BuildOptions } from 'esbuild';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync, watch, writeFileSync } from 'node:fs';
import { basename, dirname, sep } from 'node:path';

const src = 'web';
const out = 'deploy/dist/web';
const WORKER_REF = "'./terrain-worker.ts'";
const APP_REF = 'src="src/app.ts"';
const ADMIN_REF = 'src="../src/admin-page.ts"';
const EMBED_REF = 'src="../src/embed-page.ts"';
const ABOUT_REF = 'src="/src/about-page.ts"';
// The showcase page and its translations.
const ABOUT_PAGES = ['about/index.html', 'about/fr/index.html'];
const HASHED = /-[A-Z0-9]{8}\.(js|css)(\.map)?$/;
// MapLibre comes from npm, the same package that gives its types. Its folder carries the version, so a new
// MapLibre is never served from a browser's year-long cache of the old one.
const MAPLIBRE_REF = 'assets/maplibre-gl/';
const maplibre = `assets/maplibre-gl-${(JSON.parse(readFileSync('node_modules/maplibre-gl/package.json', 'utf8')) as { version: string }).version}/`;

// The ArcGIS key for Esri's satellite photo (sites/aerial.ts): from the environment (Whisper, in the deploy) or a
// local .env, never from git. Without it the photo outside France, Switzerland and Austria stays blank.
if (existsSync('.env')) process.loadEnvFile('.env');
const arcgisKey = process.env.ARCGIS_KEY ?? '';
if (!arcgisKey) console.warn('ARCGIS_KEY is not set: Esri’s satellite photo will stay blank.');

const options: BuildOptions = {
  define: { ARCGIS_KEY: JSON.stringify(arcgisKey) },
  bundle: true,
  minify: true,
  sourcemap: true,
  format: 'esm',
  outdir: `${out}/assets`,
  metafile: true,
  logLevel: 'warning',
  loader: { '.md': 'text' }, // CHANGELOG.md, for What's new
};
/** Builds one entry and gives the name of the file it wrote (with its hash). */
const emit = async (extra: BuildOptions): Promise<string> => {
  const { metafile } = await build({ ...options, ...extra, define: { ...options.define, ...extra.define } });
  const file = Object.keys(metafile?.outputs ?? {}).find((f) => !f.endsWith('.map'));
  if (!file) throw new Error('esbuild wrote no file');
  return basename(file);
};

/** The commit a build was made from, its day, and whether the page's sources were changed since: the Beta sheet
 * shows it, so a page says whether it is the one deployed. Empty without git. */
function commit(): { sha: string; date: string; edited: boolean } | null {
  const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8' }).trim();
  try {
    const [sha = '', date = ''] = git('log', '-1', '--format=%h %cs').split(' ');
    return {
      sha,
      date,
      edited: git('status', '--porcelain', '--untracked-files=no', '--', src, 'CHANGELOG.md') !== '',
    };
  } catch {
    return null;
  }
}

/** One build; gives the names of the app, worker and stylesheet files. */
async function run(): Promise<string[]> {
  // Nothing is deleted first, so a page reloaded during a build never finds a file missing.
  // Not the sources, and not the temporary files editors and tools leave while they save.
  cpSync(src, out, {
    recursive: true,
    filter: (f) => !f.startsWith(`${src}${sep}src`) && !/\.tmp\b/.test(basename(f)),
  });
  for (const f of ['dist/maplibre-gl.mjs', 'dist/maplibre-gl-worker.mjs', 'dist/maplibre-gl.css', 'LICENSE.txt']) {
    cpSync(`node_modules/maplibre-gl/${f}`, `${out}/${maplibre}${basename(f)}`);
  }

  const worker = await emit({ entryPoints: [`${src}/src/terrain-worker.ts`], entryNames: '[name]-[hash]' });
  // esbuild leaves `new URL('./terrain-worker.ts', import.meta.url)` alone: point it at the built worker.
  const plugins: BuildOptions['plugins'] = [
    {
      name: 'hashed-worker',
      setup(b) {
        b.onLoad({ filter: /[\\/]terrain\.ts$/ }, ({ path }) => {
          const code = readFileSync(path, 'utf8');
          assert(code.includes(WORKER_REF), `${path} no longer starts its worker with ${WORKER_REF}`);
          return { contents: code.replace(WORKER_REF, `'./${worker}'`), loader: 'ts' };
        });
      },
    },
  ];
  const app = await emit({
    entryPoints: [`${src}/src/app.ts`],
    entryNames: '[name]-[hash]',
    plugins,
    define: { COMMIT: JSON.stringify(commit()) },
  });

  // Every local stylesheet the page links, in the page's order, becomes one file where the first one was.
  let html = readFileSync(`${src}/index.html`, 'utf8');
  assert(html.includes(MAPLIBRE_REF), `web/index.html no longer loads MapLibre from ${MAPLIBRE_REF}`);
  html = html.replaceAll(MAPLIBRE_REF, maplibre);
  const sheets = [...html.matchAll(/^ *<link rel="stylesheet" href="(?!https?:)([^"]+)">\n/gm)];
  assert(sheets.length, 'web/index.html links no local stylesheet');
  const css = await emit({
    stdin: { contents: sheets.map(([, href]) => `@import "./${href}";`).join('\n'), resolveDir: src, loader: 'css' },
    entryNames: 'style-[hash]',
  });
  sheets.forEach(([tag], i) => {
    html = html.replace(tag, i ? '' : `  <link rel="stylesheet" href="assets/${css}">\n`);
  });

  assert(html.includes(APP_REF), `web/index.html no longer contains: ${APP_REF}`);
  html = html.replace(APP_REF, `src="assets/${app}"`);
  writeFileSync(`${out}/index.html`, html);

  // Cloudflare Pages reads this; the Rust server sets the same header itself (cache_assets in server/src/api.rs).
  writeFileSync(`${out}/_headers`, '/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n');

  // The admin page (/admin/) has its own script; its stylesheet is served as it is, revalidated like every page.
  const admin = await emit({ entryPoints: [`${src}/src/admin-page.ts`], entryNames: '[name]-[hash]' });
  const adminHtml = readFileSync(`${src}/admin/index.html`, 'utf8');
  assert(adminHtml.includes(ADMIN_REF), `web/admin/index.html no longer contains: ${ADMIN_REF}`);
  writeFileSync(`${out}/admin/index.html`, adminHtml.replace(ADMIN_REF, `src="../assets/${admin}"`));

  // The page other sites frame (/embed/): the map alone, so its script starts the hashed worker too.
  const embed = await emit({ entryPoints: [`${src}/src/embed-page.ts`], entryNames: '[name]-[hash]', plugins });
  const embedHtml = readFileSync(`${src}/embed/index.html`, 'utf8');
  assert(embedHtml.includes(EMBED_REF), `web/embed/index.html no longer contains: ${EMBED_REF}`);
  writeFileSync(
    `${out}/embed/index.html`,
    embedHtml.replace(EMBED_REF, `src="../assets/${embed}"`).replaceAll(MAPLIBRE_REF, maplibre),
  );

  // The showcase page: a small script for its motion and its waiting list.
  const about = await emit({ entryPoints: [`${src}/src/about-page.ts`], entryNames: '[name]-[hash]' });
  const aboutPages = ABOUT_PAGES.filter((page) => existsSync(`${src}/${page}`));
  for (const page of aboutPages) {
    const html = readFileSync(`${src}/${page}`, 'utf8');
    assert(html.includes(ABOUT_REF), `web/${page} no longer contains: ${ABOUT_REF}`);
    writeFileSync(`${out}/${page}`, html.replace(ABOUT_REF, `src="/assets/${about}"`));
  }

  // The service worker of the offline areas (web/src/sw.ts): at the root, so it may answer for the whole site, and
  // not hashed, since browsers look for it at the same address. A classic script, which every browser runs as a
  // service worker. It keeps the page and what it loads at start, so the page opens with no network.
  const shell = [
    '/',
    `/assets/${app}`,
    `/assets/${worker}`,
    `/assets/${css}`,
    `/${maplibre}maplibre-gl.mjs`,
    `/${maplibre}maplibre-gl-worker.mjs`,
    ...[...html.matchAll(/(?:src|href)="((?:favicon|apple-touch-icon)[^"]*)"/g)].map(([, f]) => `/${f}`),
    ...readdirSync(`${src}/img`).map((f) => `/img/${f}`),
  ];
  await build({
    entryPoints: [`${src}/src/sw.ts`],
    outfile: `${out}/sw.js`,
    bundle: true,
    minify: true,
    format: 'iife',
    logLevel: 'warning',
    define: { SHELL: JSON.stringify(shell), BUILD: JSON.stringify(app) },
  });
  for (const file of shell.slice(1))
    assert(existsSync(`${out}${file.split('?')[0]}`), `sw.js keeps a missing file: ${file}`);

  // Self-check: the pages only point at files that exist, and the app starts the worker that was built.
  for (const page of ['index.html', 'admin/index.html', 'embed/index.html', ...aboutPages]) {
    for (const [, ref] of readFileSync(`${out}/${page}`, 'utf8').matchAll(
      /(?:src|href)="(?!https?:|mailto:|data:|\/|#)([^"]+)"/g,
    )) {
      const file = ref?.split('?')[0];
      assert(existsSync(`${out}/${dirname(page)}/${file}`), `${page} points to a missing file: ${ref}`);
    }
  }
  assert(
    readFileSync(`${out}/assets/${app}`, 'utf8').includes(worker),
    'the app bundle does not start the hashed worker',
  );

  // Earlier builds' files go once they are an hour old: by then no open page or parallel build needs them.
  const current = [app, worker, css, admin, embed, about].flatMap((f) => [f, `${f}.map`]);
  for (const f of readdirSync(`${out}/assets`)) {
    const path = `${out}/assets/${f}`;
    if (HASHED.test(f) && !current.includes(f) && Date.now() - statSync(path).mtimeMs > 3600e3) rmSync(path);
  }
  return [app, worker, css, admin, embed, about];
}

const report = (files: readonly string[]): string =>
  files.map((f) => `${f} ${(statSync(`${out}/assets/${f}`).size / 1024).toFixed(1)} KB`).join(', ');

if (!process.argv.includes('--watch')) {
  if (process.argv.includes('--clean')) rmSync(out, { recursive: true, force: true });
  console.log(`${out}: ${report(await run())}`);
} else {
  // A half-saved file fails the build: say why and keep watching, the next save fixes it.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const rebuild = (): Promise<void> =>
    run().then(
      (files) => console.log(`${new Date().toLocaleTimeString()} built ${report(files)}`),
      (e: unknown) =>
        console.error(`${new Date().toLocaleTimeString()} build failed: ${e instanceof Error ? e.message : String(e)}`),
    );
  // One build at a time: two at once can finish out of order and leave the older one's page in place.
  let building = rebuild();
  await building;
  watch(src, { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => (building = building.then(rebuild)), 80);
  });
}
