// The side panel: dragged wider, over the whole window to read a topo, or slid off for the map alone. On a phone its
// lists are a bottom sheet that follows a finger between three heights, as an iOS sheet does: folded to its first
// line, half open, and up to the search; the search and the sections stay where they are, around the map (style.css).
import { $, $$, ICON, SHEET, readStored, sheetHeights, writeStored } from './ui.ts';

/** A height the phone's sheet rests at. */
export type Stop = 'peek' | 'half' | 'full';
const STOPS: readonly Stop[] = ['peek', 'half', 'full'];

export interface PanelOptions {
  /** True while a page is open in the panel: the only views that go full screen. */
  reading: () => boolean;
  /** A finger moved the sheet: it showed `from` pixels of the screen and comes to rest at `to`, in `ms`. */
  onMove?: (from: number, to: number, ms: number) => void;
  /** A finger sent the sheet below its tallest: what held it there (Explore's filters, open) lets go. */
  onLower?: () => void;
}

export interface Panel {
  /** True while the panel covers the whole window. */
  readonly full: boolean;
  setFull(on: boolean): void;
  /** Slides the side panel off the screen, for the map alone, or brings it back. */
  setClosed(on: boolean): void;
  /** Opens the phone's bottom sheet half way, if it was folded down. */
  expand(): void;
  /** Takes the phone's bottom sheet to a stop. */
  sheet(stop: Stop): void;
}

const SIDE = 'versant.side';
const SIDE_MIN = 320;

// What a keyboard comes up for.
const TYPED = 'textarea, input:not([type="range"], [type="checkbox"], [type="radio"], [type="file"])';

/** Which of `stops` (pixels shown, lowest first) a sheet let go at `h` comes to rest at, moving at `speed` px/s
 *  (up is positive): the one nearest where it would coast to, half a second on as UIKit projects a flick at its
 *  normal deceleration, and never more than one past the stop nearest the finger. */
export function settle(stops: readonly number[], h: number, speed: number): number {
  const nearest = (y: number): number =>
    stops.reduce((best, s, i) => (Math.abs(s - y) < Math.abs((stops[best] ?? s) - y) ? i : best), 0);
  const at = nearest(h);
  return Math.max(at - 1, Math.min(at + 1, nearest(h + speed * 0.5)));
}

export function createPanel({ reading, onMove, onLower }: PanelOptions): Panel {
  const body = document.body;
  const sheetEl = $('.sheet');
  const grab = $('#sheet-grab');
  const tabs = $('.tabbar');
  const phone = matchMedia(SHEET);
  const is = (name: string): boolean => body.classList.contains(name);
  // The iPhone app has its own tab bar under the page: the sections ride on the sheet, under its handle.
  if (navigator.userAgent.includes('VersantApp/')) {
    body.classList.add('in-app');
    grab.after(tabs);
  }

  const stopNow = (): Stop => (is('sheet-collapsed') ? 'peek' : is('sheet-full') ? 'full' : 'half');
  function sheet(stop: Stop): void {
    body.classList.toggle('sheet-collapsed', stop === 'peek');
    body.classList.toggle('sheet-full', stop === 'full');
    grab.setAttribute('aria-expanded', String(stop !== 'peek'));
    grab.setAttribute('aria-label', stop === 'peek' ? 'Ouvrir le panneau' : 'Replier le panneau');
    rest();
  }
  /** Folded, the sheet still shows its first line: in sight, out of reach of a finger and of a screen reader. */
  function rest(): void {
    for (const el of [$('.views'), $('#filters')]) el.inert = phone.matches && is('sheet-collapsed');
  }
  rest();
  phone.addEventListener('change', rest);
  /** Moves the sheet for a finger, and tells the map how far. */
  function moved(stop: Stop, ms: number): void {
    const from = sheetHeights().now;
    if (stop !== 'full') onLower?.();
    sheet(stop);
    if (phone.matches) onMove?.(from, sheetHeights().now, ms);
  }
  // A tap on the handle unfolds the sheet, or folds it from any height.
  grab.addEventListener('click', () => moved(stopNow() === 'peek' ? 'half' : 'peek', 450));

  // A drag is led by the pointer on the handle (and the sections, in the app), by the touch on the lists: never both.
  // Times are the events' own: a page busy drawing the map hands them over in bursts.
  interface Drag {
    y: number;
    by: 'pointer' | 'touch';
    h: number;
    moves: [t: number, y: number][];
    last: number;
    moved: boolean;
  }
  let drag: Drag | null = null;
  let dragged = false;
  const clamp = (h: number): number => {
    const { peek, full } = sheetHeights();
    return Math.max(peek, Math.min(full, h));
  };
  function begin(y: number, t: number, by: Drag['by']): void {
    if (!phone.matches || is('side-full')) return;
    // What is on screen now, halfway through a slide too.
    drag = {
      y,
      by,
      h: window.innerHeight - sheetEl.getBoundingClientRect().top,
      moves: [[t, y]],
      last: y,
      moved: false,
    };
  }
  function follow(y: number, t: number): void {
    if (!drag) return;
    drag.last = y;
    if (!drag.moved && Math.abs(drag.y - y) < 6) return; // a tap that trembles is still a tap
    drag.moved = dragged = true;
    body.classList.add('sheet-dragging');
    drag.moves.push([t, y]);
    sheetEl.style.transform = `translateY(${sheetEl.offsetHeight - clamp(drag.h + drag.y - y)}px)`;
  }
  function release(y: number, t: number): void {
    const was = drag;
    drag = null;
    if (!was?.moved) return;
    // The speed of the last tenth of a second: a finger that stopped before it lifted throws nothing.
    const [t0, y0] = was.moves.find(([at]) => t - at <= 100) ?? [t - 100, y];
    const speed = (y0 - y) / Math.max((t - t0) / 1000, 0.016);
    const h = clamp(was.h + was.y - y);
    const { peek, half, full } = sheetHeights();
    const stops = [peek, half, full];
    const to = settle(stops, h, speed);
    // It leaves at the finger's speed: the curve starts at about 4.5 times its mean speed.
    const ms = Math.round(
      Math.max(240, Math.min(550, (4500 * Math.abs((stops[to] ?? h) - h)) / Math.max(Math.abs(speed), 1))),
    );
    sheetEl.style.transitionDuration = `${ms}ms`;
    sheetEl.style.removeProperty('transform');
    body.classList.remove('sheet-dragging');
    moved(STOPS[to] ?? 'half', ms);
    setTimeout(() => sheetEl.style.removeProperty('transition-duration'), ms);
    setTimeout(() => (dragged = false), 80);
  }
  // The click that ends a drag is not a tap on the handle or on a tab.
  addEventListener(
    'click',
    (e) => {
      if (!dragged) return;
      dragged = false;
      e.stopPropagation();
      e.preventDefault();
    },
    true,
  );
  for (const zone of [grab, tabs])
    zone.addEventListener('pointerdown', (e) => {
      if (sheetEl.contains(zone)) begin(e.clientY, e.timeStamp, 'pointer');
    });
  addEventListener('pointermove', (e) => {
    if (drag?.by === 'pointer') follow(e.clientY, e.timeStamp);
  });
  addEventListener('pointerup', (e) => {
    if (drag?.by === 'pointer') release(e.clientY, e.timeStamp);
  });
  // A cancelled pointer has no position of its own: the sheet settles from the last one.
  addEventListener('pointercancel', (e) => {
    if (drag?.by === 'pointer') release(drag.last, e.timeStamp);
  });

  // A list hands a vertical drag to the sheet when it is pushed up while the sheet is not at its tallest, or pulled
  // down from its first line. Decided on the first move, while the page can still keep it from scrolling. A
  // sideways swipe stays with a row of photos, a finger drawing on a canvas or moving a mark of a cut with that.
  let pull: { x: number; y: number; t: number; sheet: boolean | null } | null = null;
  sheetEl.addEventListener(
    'touchstart',
    (e) => {
      const touch = e.touches[0];
      const own =
        e.target instanceof Element &&
        e.target.closest('.grabber, .tabbar, canvas, .cut, textarea, select, input[type="range"], [draggable="true"]');
      pull =
        touch && e.touches.length === 1 && !own
          ? { x: touch.clientX, y: touch.clientY, t: e.timeStamp, sheet: null }
          : null;
    },
    { passive: true },
  );
  sheetEl.addEventListener(
    'touchmove',
    (e) => {
      const touch = e.touches[0];
      if (!pull || !touch || e.touches.length !== 1) return;
      if (pull.sheet === null) {
        const dx = touch.clientX - pull.x;
        const dy = touch.clientY - pull.y;
        if (Math.hypot(dx, dy) < 3) return;
        const list = e.target instanceof Element ? e.target.closest('.views, .filters') : null;
        const tallest = is('sheet-full') || !$('#filters').hidden;
        pull.sheet = Math.abs(dy) > Math.abs(dx) && (!list || (dy > 0 ? list.scrollTop <= 0 : !tallest));
        if (pull.sheet) begin(pull.y, pull.t, 'touch');
        pull.sheet &&= !!drag;
      }
      if (!pull.sheet) return;
      e.preventDefault();
      follow(touch.clientY, e.timeStamp);
    },
    { passive: false },
  );
  const done = (e: TouchEvent): void => {
    if (pull?.sheet && drag?.by === 'touch') release(e.changedTouches[0]?.clientY ?? drag.last, e.timeStamp);
    pull = null;
  };
  sheetEl.addEventListener('touchend', done);
  sheetEl.addEventListener('touchcancel', done);

  // A field of the sheet brings the keyboard up over the lower half of a phone: the sheet goes to its tallest and
  // the field to the top of its list, where it and what it suggests stay in sight. The room to scroll that far
  // (style.css) outlasts the field by a moment: a tap on a suggestion must find it where it was.
  let typed: ReturnType<typeof setTimeout> | undefined;
  sheetEl.addEventListener('focusin', (e) => {
    if (!phone.matches || !(e.target instanceof HTMLElement) || !e.target.matches(TYPED)) return;
    clearTimeout(typed);
    body.classList.add('typing');
    sheet('full');
    e.target.scrollIntoView({ block: 'start' });
  });
  sheetEl.addEventListener('focusout', () => {
    typed = setTimeout(() => body.classList.remove('typing'), 400);
  });
  const sideEdge = $('#side-edge');
  function setSide(width: number | null): void {
    // Wider, the map would have no room left for its tool column and the cards they open beside it.
    const max = window.innerWidth - 640;
    const w = width === null ? null : Math.round(Math.max(SIDE_MIN, Math.min(width, max)));
    // min(): a width kept from a big screen still leaves some map on a smaller one.
    if (w === null) document.documentElement.style.removeProperty('--side-set');
    else document.documentElement.style.setProperty('--side-set', `min(${w}px, 100vw - ${SIDE_MIN}px)`);
    const now = $('#sidebar').getBoundingClientRect().width;
    sideEdge.setAttribute('aria-valuenow', String(Math.round((now / window.innerWidth) * 100)));
  }
  setSide(readStored<number | null>(SIDE, null));
  let dragFrom = 0;
  sideEdge.addEventListener('pointerdown', (e) => {
    e.preventDefault(); // no text selected on the way
    dragFrom = $('#sidebar').getBoundingClientRect().width;
    sideEdge.setPointerCapture(e.pointerId);
    sideEdge.classList.add('dragging');
  });
  sideEdge.addEventListener('pointermove', (e) => {
    if (!sideEdge.hasPointerCapture(e.pointerId)) return;
    const x = e.clientX - $('#sidebar').getBoundingClientRect().left;
    // In full screen the edge sits at the window's: pulled back in, it gives the panel its width again.
    if (document.body.classList.contains('side-full')) {
      if (x < $('#sidebar').getBoundingClientRect().width - 60) {
        sideEdge.releasePointerCapture(e.pointerId);
        setFull(false);
      }
      return;
    }
    setSide(x);
    // Pulled on past the widest it goes, a page takes the whole window; out of it, the panel is back as it was.
    if (reading() && x > $('#sidebar').getBoundingClientRect().width + 60) {
      setSide(dragFrom);
      sideEdge.releasePointerCapture(e.pointerId);
      setFull(true);
    }
  });
  sideEdge.addEventListener('lostpointercapture', () => {
    sideEdge.classList.remove('dragging');
    if (!document.body.classList.contains('side-full'))
      writeStored(SIDE, Math.round($('#sidebar').getBoundingClientRect().width));
  });
  sideEdge.addEventListener('dblclick', () => {
    setFull(false);
    setSide(null);
    writeStored(SIDE, null);
  });
  sideEdge.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowLeft' ? -40 : e.key === 'ArrowRight' ? 40 : 0;
    if (!step) return;
    e.preventDefault();
    if (document.body.classList.contains('side-full')) {
      if (step < 0) setFull(false);
      return;
    }
    setSide($('#sidebar').getBoundingClientRect().width + step);
    writeStored(SIDE, Math.round($('#sidebar').getBoundingClientRect().width));
  });

  function expand(): void {
    if (is('sheet-collapsed')) sheet('half');
  }
  const toggle = $('#side-toggle');
  function setClosed(on: boolean): void {
    body.classList.toggle('side-closed', on);
    const say = on ? 'Afficher le panneau' : 'Masquer le panneau';
    toggle.setAttribute('aria-expanded', String(!on));
    toggle.setAttribute('aria-label', say);
    toggle.title = say;
  }
  toggle.addEventListener('click', () => setClosed(!is('side-closed')));
  // A phone has no side panel to close, only its sheet to fold.
  phone.addEventListener('change', () => {
    if (phone.matches) setClosed(false);
  });

  function setFull(on: boolean): void {
    document.body.classList.toggle('side-full', on);
    if (on) {
      expand();
      setClosed(false);
    }
    for (const b of $$('[data-full]')) {
      $('span', b).innerHTML = ICON[on ? 'shrink' : 'expand'];
      $('b', b).textContent = on ? 'Quitter le plein écran' : 'Plein écran';
    }
  }
  $$('[data-full]').forEach((b) =>
    b.addEventListener('click', () => setFull(!document.body.classList.contains('side-full'))),
  );

  return {
    get full() {
      return document.body.classList.contains('side-full');
    },
    setFull,
    setClosed,
    expand,
    sheet,
  };
}
