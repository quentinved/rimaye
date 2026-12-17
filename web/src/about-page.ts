// The showcase page's own script (/about/ and its translations): the films play while they are in sight, the page
// follows the reader through its story, and the waiting list sends its email. Without it, with reduced motion or
// with data saved, the page reads the same, still, its films behind play buttons.
import { clockAt, countUp, layers, track } from './about-motion.ts';
import { sendFeedback } from './sites/versant.ts';

const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;

/** The `.film` films play, muted and looped, while they are in sight, and pause once out of it. A `data-from` and
 *  `data-to` hour runs the clock of its section alongside: the hero's film plays a day from dawn to dusk. The
 *  hero's chip pauses its film and plays it again; with motion unwelcome the hero waits on that chip. */
function playFilms(): void {
  for (const film of document.querySelectorAll<HTMLElement>('.film')) {
    const video = film.querySelector('video');
    if (!video) continue;
    const hero = film.closest('.hero');
    const paused = hero?.querySelector<HTMLInputElement>('#turn-toggle');
    if (!hero && (calm || saveData)) continue;
    if (paused) paused.checked = calm || saveData;
    film.classList.add('on');
    hero?.classList.add('live');
    video.controls = false;
    let inSight = false;
    const go = (): void => {
      if (!inSight || paused?.checked) return video.pause();
      // A browser that will not play it (iPhone's Low Power Mode) gets the film back with its controls.
      video.play().catch(() => {
        film.classList.remove('on');
        hero?.classList.remove('live');
        video.controls = !hero;
      });
    };
    paused?.addEventListener('change', go);
    // Fetched half a screen ahead, so it starts at once.
    new IntersectionObserver(
      ([entry], near) => {
        if (!entry?.isIntersecting) return;
        near.disconnect();
        video.preload = 'auto';
      },
      { rootMargin: '50% 0px' },
    ).observe(film);
    new IntersectionObserver(
      ([entry]) => {
        inSight = entry?.isIntersecting ?? false;
        go();
      },
      { threshold: 0.2 },
    ).observe(film);
    const clock = film.closest('section')?.querySelector('.clock');
    if (!clock || !film.dataset.from) continue;
    const tick = (): void => {
      const played = video.duration ? video.currentTime / video.duration : 0;
      clock.textContent = clockAt(played, film.dataset.from ?? '00:00', film.dataset.to ?? '00:00');
      if (!video.paused) requestAnimationFrame(tick);
    };
    video.addEventListener('play', () => requestAnimationFrame(tick));
  }
}

/** What the scroll drives, read once a frame. The hero stays while the same mountain is wiped, skin after skin, into
 *  each of the map's layers: this moves only with the reader's own scroll, so it runs with motion unwelcome too.
 *  With motion welcome, the hero also draws a little closer as it goes, the statement lights up word by word as it
 *  crosses the screen, and the fly-over's stage opens to the full width, then shows its three beats while it stays. */
function followScroll(): void {
  const hero = document.querySelector<HTMLElement>('.hero');
  const heroTrack = hero?.querySelector<HTMLElement>('.hero-track');
  const skins = [...(hero?.querySelectorAll<HTMLElement>('.skin') ?? [])];
  const edge = hero?.querySelector<HTMLElement>('.edge');
  const rail = [...(hero?.querySelectorAll('.rail li') ?? [])];
  hero?.classList.add('layered');
  const statement = calm ? null : document.querySelector<HTMLElement>('.statement p');
  const trackEl = calm ? null : document.querySelector<HTMLElement>('.pin .track');
  const stage = trackEl?.querySelector<HTMLElement>('.stage');
  trackEl?.closest('.pin')?.classList.add('pinned');
  if (statement) {
    const words = statement.textContent?.trim().split(/\s+/) ?? [];
    statement.setAttribute('aria-label', statement.textContent?.trim() ?? '');
    statement.replaceChildren(
      ...words.flatMap((w, k) => {
        const span = document.createElement('span');
        span.ariaHidden = 'true';
        span.style.setProperty('--k', String(k));
        span.textContent = w;
        return k ? [' ', span] : [span];
      }),
    );
    statement.style.setProperty('--n', String(words.length));
    statement.classList.add('lit');
  }
  let queued = false;
  const frame = (): void => {
    queued = false;
    const vh = innerHeight;
    if (hero && heroTrack) {
      const box = heroTrack.getBoundingClientRect();
      const { wiped, shown, gone } = layers(box.top, box.height, vh, skins.length);
      skins.forEach((skin, i) => skin.style.setProperty('--r', (wiped[i] ?? 0).toFixed(4)));
      // The edge rides the skin being wiped in, and hides between two.
      const moving = wiped.findIndex((w) => w > 0 && w < 1);
      edge?.style.setProperty('--at', moving < 0 ? '0' : (wiped[moving] ?? 0).toFixed(4));
      edge?.classList.toggle('on', moving >= 0);
      hero.dataset.shown = String(shown);
      hero.style.setProperty('--gone', gone.toFixed(3));
      hero.classList.toggle('past', gone > 0.95);
      rail.forEach((li, i) =>
        i === shown ? li.setAttribute('aria-current', 'true') : li.removeAttribute('aria-current'),
      );
      if (!calm)
        hero.style.setProperty('--near', Math.min(1, -Math.min(0, box.top) / Math.max(1, box.height - vh)).toFixed(4));
    }
    if (statement) {
      const box = statement.getBoundingClientRect();
      // From its first line at the foot of the screen to its last line at two fifths of it.
      const lit = (vh * 0.9 - box.top) / (box.height + vh * 0.5);
      statement.style.setProperty('--p', Math.min(1, Math.max(0, lit)).toFixed(3));
    }
    if (trackEl && stage) {
      const box = trackEl.getBoundingClientRect();
      const { open, beat } = track(box.top, box.height, vh);
      stage.style.setProperty('--open', open.toFixed(3));
      stage.dataset.beat = String(beat);
    }
  };
  const ask = (): void => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(frame);
  };
  addEventListener('scroll', ask, { passive: true });
  addEventListener('resize', ask);
  frame();
}

/** The nav lights the chapter being read. */
function markChapter(): void {
  const links = new Map<Element, HTMLAnchorElement>();
  for (const a of document.querySelectorAll<HTMLAnchorElement>('.top nav a[href^="#"]')) {
    const section = document.getElementById(a.hash.slice(1));
    if (section) links.set(section, a);
  }
  const reading = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) links.get(entry.target)?.setAttribute('aria-current', 'true');
        else links.get(entry.target)?.removeAttribute('aria-current');
      }
    },
    { rootMargin: '-45% 0px -50% 0px' },
  );
  for (const section of links.keys()) reading.observe(section);
}

/** The figures of the page count up to their number when they come into sight, written as the page writes them. */
function countNumbers(): void {
  const format = new Intl.NumberFormat(document.documentElement.lang);
  const shown = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        shown.unobserve(entry.target);
        const dd = entry.target as HTMLElement;
        const last = Number(dd.dataset.count);
        const text = dd.textContent ?? '';
        const written = format.format(last);
        // Only a number the page writes the way this browser would: anything else stays as it is.
        if (!text.includes(written)) continue;
        const start = performance.now();
        const step = (now: number): void => {
          const n = countUp((now - start) / 1600, last);
          dd.textContent = text.replace(written, format.format(n));
          if (n < last) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }
    },
    { threshold: 0.6 },
  );
  for (const dd of document.querySelectorAll<HTMLElement>('[data-count]')) shown.observe(dd);
}

/** The iPhone app's waiting list: the email goes where the feedback goes, read by the owner alone. */
function waitingList(): void {
  const form = document.querySelector<HTMLFormElement>('#waitlist');
  if (!form) return;
  const said = form.querySelector('.waitlist-said');
  const button = form.querySelector('button');
  const input = form.querySelector('input');
  form.hidden = false;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!input || !button || !said) return;
    button.disabled = true;
    const message = form.dataset.message ?? 'Waiting list';
    sendFeedback({ message, email: input.value.trim(), page: location.href })
      .then(() => {
        form.classList.add('sent');
        said.textContent = form.dataset.sent ?? '';
      })
      .catch((e: unknown) => {
        said.textContent = `${form.dataset.failed ?? ''} ${e instanceof Error ? e.message : String(e)}`;
        button.disabled = false;
      });
  });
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

/** Titles rise in as they reach the screen, a contour line traced under each; pictures tilt up into place, run by
 *  the scroll where the browser can; phones rise one after the other; the national maps are dealt onto the table
 *  one by one. Once each; with reduced motion the same, as fades only (about.css). */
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
  const scrollRuns = !calm && CSS.supports('animation-timeline: view()');
  const risers = scrollRuns ? '.head, .phone' : '.head, .section figure';
  for (const item of document.querySelectorAll(risers)) {
    item.classList.add('reveal');
    seen.observe(item);
  }
  document.querySelectorAll<HTMLElement>('.phone').forEach((phone, n) => phone.style.setProperty('--n', String(n)));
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
waitingList();
markChapter();
playFilms();
followScroll();
if (!calm) countNumbers();
