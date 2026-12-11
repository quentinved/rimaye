// The showcase page's own script (/about/ and its translations): the hero goes live when it can, and the films play
// while they are in sight. Without it, with reduced motion or with data saved, the page reads the same, still, its
// films behind play buttons.
import { clockAt, thereAndBack } from './about-motion.ts';

// Filled by build.ts: the hashed live-hero script and MapLibre's folder, as absolute paths.
declare const HERO_SCRIPT: string;
declare const MAPLIBRE_DIR: string;

const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;

/** Whether the hero can be the live map: motion is welcome, data is not being saved, and the browser draws WebGL 2. */
function heroCanGoLive(): boolean {
  if (calm || saveData) return false;
  const gl = document.createElement('canvas').getContext('webgl2');
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  return gl !== null;
}

// MapLibre and the hero load after the page itself: until the map has drawn, the hero's still is what shows.
async function goLive(): Promise<void> {
  const css = Object.assign(document.createElement('link'), {
    rel: 'stylesheet',
    href: `${MAPLIBRE_DIR}maplibre-gl.css`,
  });
  document.head.append(css);
  Object.assign(window, { maplibregl: (await import(`${MAPLIBRE_DIR}maplibre-gl.mjs`)) as unknown });
  await import(HERO_SCRIPT);
}

/** The `.film` films play, muted and looped, while they are in sight, and pause once out of it. A `data-from` and
 *  `data-to` hour runs the film's clock alongside: the sun film plays its morning forward then back. */
function playFilms(): void {
  for (const figure of document.querySelectorAll<HTMLElement>('.film')) {
    const video = figure.querySelector('video');
    if (!video) continue;
    figure.classList.add('on');
    video.controls = false;
    // Fetched half a screen ahead, so it starts at once; the first screen pays for the hero alone.
    new IntersectionObserver(
      ([entry], near) => {
        if (!entry?.isIntersecting) return;
        near.disconnect();
        video.preload = 'auto';
      },
      { rootMargin: '50% 0px' },
    ).observe(figure);
    new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return video.pause();
        // A browser that will not play it (iPhone's Low Power Mode) gets the film back with its controls.
        video.play().catch(() => {
          figure.classList.remove('on');
          video.controls = true;
        });
      },
      { threshold: 0.3 },
    ).observe(figure);
    const clock = figure.querySelector('.clock');
    if (!clock) continue;
    const tick = (): void => {
      const played = video.duration ? video.currentTime / video.duration : 0;
      clock.textContent = clockAt(thereAndBack(played), figure.dataset.from ?? '00:00', figure.dataset.to ?? '00:00');
      if (!video.paused) requestAnimationFrame(tick);
    };
    video.addEventListener('play', () => requestAnimationFrame(tick));
  }
}

/** The credits and the legal notice are folded: a link to one of them opens it. */
function openFolded(): void {
  const open = (hash: string): void => {
    const target = hash.length > 1 ? document.getElementById(hash.slice(1)) : null;
    if (target instanceof HTMLDetailsElement) target.open = true;
  };
  for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')) {
    a.addEventListener('click', () => open(a.hash));
  }
  open(location.hash);
  // Opened only now, the target was not there for the browser to scroll to.
  if (location.hash.length > 1) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

// A contour line, as a map draws one across a gentle slope.
const CONTOUR = 'M1 9 C 26 9 34 3 58 4 S 96 12 124 8 S 170 2 196 5 S 214 8 219 7';

/** Titles and pictures rise in as they reach the screen, a contour line traced under each title; the national maps
 *  are dealt onto the table one by one. Once each; with reduced motion the same, as fades only (about.css). */
function comeIn(): void {
  const seen = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('in');
        seen.unobserve(entry.target);
      }
    },
    { threshold: 0.15 },
  );
  for (const title of document.querySelectorAll('.head h2')) {
    const line = `<svg class="contour" viewBox="0 0 220 14" aria-hidden="true"><path pathLength="1" d="${CONTOUR}"/></svg>`;
    title.insertAdjacentHTML('afterend', line);
  }
  for (const item of document.querySelectorAll('.head, .section figure')) {
    item.classList.add('reveal');
    seen.observe(item);
  }
  // The maps are dealt once their prints are ready: a picture decoded mid-flight makes the whole hand stutter.
  const dealt = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        dealt.unobserve(entry.target);
        const prints = [...entry.target.querySelectorAll('img')].map((img) => {
          img.loading = 'eager';
          return img.decode().catch(() => undefined);
        });
        void Promise.all(prints).then(() => seen.observe(entry.target));
      }
    },
    { rootMargin: '60% 0px' },
  );
  for (const hand of document.querySelectorAll('.hand')) {
    [...hand.children].forEach((card, n) => {
      if (card instanceof HTMLElement) card.style.setProperty('--n', String(n));
    });
    hand.classList.add('deal');
    dealt.observe(hand);
  }
}

comeIn();
openFolded();
// With data saved, or motion unwelcome, a film waits behind its play button.
if (!calm && !saveData) playFilms();

if (heroCanGoLive()) {
  const start = (): void => void goLive().catch((e: unknown) => console.error(e));
  if (document.readyState === 'complete') start();
  else addEventListener('load', start, { once: true });
}
