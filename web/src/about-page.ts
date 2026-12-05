// The showcase page's own script (/about/ and its translations): the hero goes live when it can, and the films follow
// the scroll. Without it, with reduced motion or with data saved, the page reads the same, still, its films behind
// play buttons.
import { clockAt, scrubProgress } from './about-motion.ts';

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

/** The films in a `.scrub` block play with the scroll: the block holds the film in view (about.css) while the scroll
 *  runs it from its first frame to its last. A `data-from` and `data-to` hour runs the block's clock alongside. */
function scrubFilms(): void {
  const films = [...document.querySelectorAll<HTMLElement>('.scrub')].flatMap((block) => {
    const video = block.querySelector('video');
    const figure = block.querySelector<HTMLElement>('.shot');
    if (!video || !figure) return [];
    block.classList.add('on');
    video.controls = false;
    video.loop = false;
    // Loaded half a screen ahead, so the first screen pays for the hero alone; a muted inline film played for an
    // instant is one Safari on iPhone will then seek.
    new IntersectionObserver(
      ([entry], seen) => {
        if (!entry?.isIntersecting) return;
        seen.disconnect();
        video.preload = 'auto';
        video.load(); // a film chosen with preload="none" waits for this to fetch anything
        video.play().then(
          () => video.pause(),
          // A browser that will not play it (iPhone's Low Power Mode) gets the film back as it was, with its controls.
          () => {
            block.classList.remove('on');
            video.controls = true;
            video.loop = true;
          },
        );
      },
      { rootMargin: '50% 0px' },
    ).observe(block);
    return [{ block, video, figure, clock: block.querySelector('.clock') }];
  });
  if (!films.length) return;
  let queued = false;
  const draw = (): void => {
    queued = false;
    for (const { block, video, figure, clock } of films) {
      if (!block.classList.contains('on')) continue;
      const rect = block.getBoundingClientRect();
      // From the moment the film sticks to the moment it lets go.
      const stuck = parseFloat(getComputedStyle(figure).top) || 0;
      const progress = scrubProgress(rect.top - stuck, rect.height, stuck + figure.offsetHeight);
      if (clock) clock.textContent = clockAt(progress, block.dataset.from ?? '00:00', block.dataset.to ?? '00:00');
      // One seek at a time: the next frame asks again where the scroll has gone meanwhile.
      const at = progress * (video.duration || 0);
      if (video.duration && !video.seeking && Math.abs(video.currentTime - at) > 0.02) video.currentTime = at;
    }
  };
  const ask = (): void => {
    if (!queued) requestAnimationFrame(draw);
    queued = true;
  };
  addEventListener('scroll', ask, { passive: true });
  addEventListener('resize', ask);
  for (const { video } of films) {
    video.addEventListener('loadedmetadata', ask);
    video.addEventListener('seeked', ask);
  }
  ask();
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
  for (const hand of document.querySelectorAll('.hand')) {
    [...hand.children].forEach((card, n) => {
      if (card instanceof HTMLElement) card.style.setProperty('--n', String(n));
    });
    hand.classList.add('deal');
    seen.observe(hand);
  }
}

comeIn();
// Played by the scroll, a film is fetched whole: with data saved, it waits behind its play button.
if (!calm && !saveData) scrubFilms();

if (heroCanGoLive()) {
  const start = (): void => void goLive().catch((e: unknown) => console.error(e));
  if (document.readyState === 'complete') start();
  else addEventListener('load', start, { once: true });
}
