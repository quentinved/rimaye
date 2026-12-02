// Run by the app in the map page (MapScreen.swift), after the page is parsed. It makes the page answer a finger the
// way the rest of the app does, and reshapes its bottom panel for a phone that already has the app's tab bar under
// it: the map first, the panel folded down to its handle; its section bar moves to the top of the panel, so two bars
// never stack; and the panel follows a finger between three heights, where the page only offers a tap on its handle.
// shortcut: this leans on the page's own names (#sidebar, #grabber, .tabbar, .views, body.sheet-collapsed, .dock);
// when the page gets a draggable sheet of its own, in web/style.css and web/src/panel.ts, delete this file.

// An app screen, not a page: two fingers zoom the map, never the whole page; a tap answers at once, with no grey
// flash; a long press selects no text and opens no callout; a control dims while the finger is on it, and a switch
// thrown is felt.
(() => {
  document
    .querySelector('meta[name="viewport"]')
    ?.setAttribute('content', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover');
  const css = document.createElement('style');
  css.textContent = `
    html { -webkit-tap-highlight-color: transparent; -webkit-touch-callout: none; -webkit-user-select: none;
           user-select: none; touch-action: manipulation; }
    input, textarea, [contenteditable] { -webkit-user-select: text; user-select: text; }
    :is(.maplibregl-ctrl, .map-tools, .winter-chip, .seg, .chips, .tabbar, .brand, .view-bar)
      :is(button, summary, a):active:not(:disabled),
    .feedback-fab:active { opacity: 0.55; }`;
  document.head.append(css);
  // WebKit shows :active on a touch only once the page listens to touches.
  addEventListener('touchstart', () => {}, { passive: true });

  const feel = () => webkit.messageHandlers.haptic?.postMessage('select');
  let touchedAt = -1e9;
  addEventListener('pointerdown', () => { touchedAt = performance.now(); }, true);
  // Only what a finger switched: the page sets the same attributes as it starts and brings back what was on.
  new MutationObserver((changes) => {
    if (performance.now() - touchedAt < 800 && changes.some((c) => c.oldValue !== c.target.getAttribute(c.attributeName))) feel();
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['aria-pressed'], attributeOldValue: true });
  addEventListener('change', (e) => { if (e.target.matches?.('input[type="checkbox"], input[type="radio"]')) feel(); }, true);
})();

(() => {
  const side = document.querySelector('#sidebar');
  const grab = document.querySelector('#grabber');
  const tabs = document.querySelector('.tabbar');
  const views = document.querySelector('.views');
  if (!side || !grab || !tabs || !views) return;

  // Close to the curve of an iOS sheet: quick off the mark, settling without a bounce.
  const EASE = 'cubic-bezier(0.2, 0.9, 0.25, 1)';
  const css = document.createElement('style');
  css.textContent = `
    @media (max-width: 760px) {
      body { --sheet-h: 46vh; }
      body.sheet-full { --sheet-h: 86vh; }
      body.sheet-collapsed { --sheet-h: var(--peek, 44px); }
      body:has(#filters:not([hidden])):not(.sheet-collapsed) { --sheet-h: 86vh; }
      /* Always at its tallest and slid down: moving a transform is the GPU's work alone, where a height would lay the
         panel out again on every frame of a drag. The list's last lines stay in reach through its padding. */
      body:not(.side-full) .sidebar { height: 86vh !important; overflow: hidden; will-change: transform;
        transform: translateY(calc(86vh - var(--sheet-h))); transition: transform 0.5s ${EASE} !important; }
      body:not(.side-full) .sidebar .views { padding-bottom: calc(18px + 86vh - var(--sheet-h)); }
      body.sheet-dragging .sidebar { transition: none !important; }
      /* Folded, what slid out of sight is out of reach too, once it is out of sight. */
      body.sheet-collapsed .sidebar > :not(.grabber) { visibility: hidden; transition: visibility 0s 0.5s; }
      body.sheet-dragging .sidebar > * { visibility: visible !important; }
      .profile { bottom: calc(var(--sheet-h) + 8px) !important; transition: bottom 0.5s ${EASE}, opacity 0.2s; }
      .maplibregl-ctrl-bottom-right { bottom: var(--sheet-h) !important; transition: bottom 0.5s ${EASE}, opacity 0.2s; }
      /* At its tallest the panel leaves no map for the profile and the scale, only the status bar to sit under. */
      body.sheet-full:not(.sheet-collapsed) :is(.profile, .maplibregl-ctrl-bottom-right),
      body:has(#filters:not([hidden])):not(.sheet-collapsed) :is(.profile, .maplibregl-ctrl-bottom-right) {
        opacity: 0; pointer-events: none; }
      .grabber { order: -2; height: 44px !important; padding-top: 12px !important; touch-action: none; }
      .grabber::before { width: 40px !important; }
      .tabbar { order: -1; border-top: 0 !important; border-bottom: 0.5px solid var(--hairline);
                padding: 0 8px 6px !important; background: transparent !important; touch-action: none; }
    }`;
  document.head.append(css);

  const phone = matchMedia('(max-width: 760px)');
  const is = (name) => document.body.classList.contains(name);
  const full = () => innerHeight * 0.86;
  const peek = () => grab.offsetHeight;
  const stops = () => [['peek', peek()], ['half', innerHeight * 0.46], ['full', full()]];
  const nearest = (h) => stops().reduce((best, stop, i, all) => (Math.abs(stop[1] - h) < Math.abs(all[best][1] - h) ? i : best), 0);
  const clamp = (h) => Math.max(peek(), Math.min(full(), h));
  // What is on screen now, halfway through a slide too.
  const shown = () => innerHeight - side.getBoundingClientRect().top;
  const snap = (state) => {
    document.body.style.setProperty('--peek', `${peek()}px`);
    document.body.classList.toggle('sheet-collapsed', state === 'peek');
    document.body.classList.toggle('sheet-full', state === 'full');
    grab.setAttribute('aria-expanded', String(state !== 'peek'));
  };

  // The map first, unless the page was opened on an itinerary. After `load`: the page unfolds its panel as it
  // starts. No slide: the panel is simply where it starts.
  addEventListener('load', () => setTimeout(() => {
    if (new URLSearchParams(location.search).has('doc')) return document.body.style.setProperty('--peek', `${peek()}px`);
    document.body.classList.add('sheet-dragging');
    snap('peek');
    requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.remove('sheet-dragging')));
  }, 0));
  // The page's own tap on the handle only knows folded and unfolded: leaving "full" goes through it cleanly.
  grab.addEventListener('click', () => document.body.classList.remove('sheet-full'));

  // A drag is led by the pointer on the handle and the section bar, by the touch on the rest of the panel: never both.
  let drag = null;
  let dragged = false;
  // Times are the events' own: a page busy drawing the map hands them over in bursts, and the finger's speed is
  // when it moved, not when the page heard of it.
  const begin = (y, t, by) => {
    if (!phone.matches || is('side-full')) return;
    drag = { y, by, h: shown(), moves: [[t, y]], last: y, moved: false };
  };
  const follow = (y, t) => {
    if (!drag) return;
    drag.last = y;
    if (!drag.moved && Math.abs(drag.y - y) < 6) return; // a tap that trembles is still a tap
    drag.moved = dragged = true;
    document.body.classList.add('sheet-dragging');
    drag.moves.push([t, y]);
    side.style.transform = `translateY(${full() - clamp(drag.h + drag.y - y)}px)`;
  };
  const release = (y, t) => {
    const was = drag;
    drag = null;
    if (!was?.moved) return;
    // The speed of the last tenth of a second: a finger that stopped before it lifted throws nothing.
    const [t0, y0] = was.moves.find(([at]) => t - at <= 100) ?? [t - 100, y];
    const speed = (y0 - y) / Math.max((t - t0) / 1000, 0.016); // px/s, up is positive
    const h = clamp(was.h + was.y - y);
    // Let go, the panel coasts on as a flick would (UIKit projects one about a quarter second on), to the stop
    // nearest where it would come to rest, never more than one stop past where the finger left it.
    const at = nearest(h);
    const to = Math.max(at - 1, Math.min(at + 1, nearest(h + speed * 0.25)));
    const distance = Math.abs(stops()[to][1] - h);
    // It leaves at the finger's speed: the curve starts at 4.5 times its mean speed.
    const ms = Math.round(Math.max(240, Math.min(550, (4500 * distance) / Math.max(Math.abs(speed), 1))));
    side.style.setProperty('transition-duration', `${ms}ms`, 'important');
    side.style.removeProperty('transform');
    document.body.classList.remove('sheet-dragging');
    snap(stops()[to][0]);
    setTimeout(() => side.style.removeProperty('transition-duration'), ms);
    setTimeout(() => { dragged = false; }, 80);
  };
  // The click that ends a drag is not a tap on the handle or on a section.
  addEventListener('click', (e) => {
    if (!dragged) return;
    dragged = false;
    e.stopPropagation();
    e.preventDefault();
  }, true);
  for (const zone of [grab, tabs]) zone.addEventListener('pointerdown', (e) => begin(e.clientY, e.timeStamp, 'pointer'));
  addEventListener('pointermove', (e) => { if (drag?.by === 'pointer') follow(e.clientY, e.timeStamp); });
  addEventListener('pointerup', (e) => { if (drag?.by === 'pointer') release(e.clientY, e.timeStamp); });
  // A cancelled pointer has no position of its own: the panel settles from the last one.
  addEventListener('pointercancel', (e) => { if (drag?.by === 'pointer') release(drag.last, e.timeStamp); });

  // The rest of the panel hands a vertical drag to it, as an iOS sheet does: the search and the rows above the list
  // always; the list when pushed up while the panel is not at its tallest, or pulled down from its first line.
  // Decided on the first move, while the page can still keep it from scrolling. A sideways swipe stays with a row
  // of photos, and a finger drawing on a topo stays with the drawing.
  let pull = null;
  side.addEventListener('touchstart', (e) => {
    const touch = e.touches[0];
    const own = e.target.closest?.('.grabber, .tabbar, canvas, textarea, select, input[type="range"], [draggable="true"]');
    pull = touch && e.touches.length === 1 && !own ? { x: touch.clientX, y: touch.clientY, t: e.timeStamp, sheet: null } : null;
  }, { passive: true });
  side.addEventListener('touchmove', (e) => {
    const touch = e.touches[0];
    if (!pull || !touch || e.touches.length !== 1) return;
    if (pull.sheet === null) {
      const dx = touch.clientX - pull.x;
      const dy = touch.clientY - pull.y;
      if (Math.hypot(dx, dy) < 3) return;
      const list = views.contains(e.target);
      const tallest = is('sheet-full') || !!document.querySelector('#filters:not([hidden])');
      pull.sheet = Math.abs(dy) > Math.abs(dx) && (!list || (dy > 0 ? views.scrollTop <= 0 : !tallest));
      if (pull.sheet) begin(pull.y, pull.t, 'touch');
      pull.sheet &&= !!drag;
    }
    if (!pull.sheet) return;
    e.preventDefault();
    follow(touch.clientY, e.timeStamp);
  }, { passive: false });
  const done = (e) => {
    if (pull?.sheet && drag?.by === 'touch') release(e.changedTouches[0]?.clientY ?? drag.last, e.timeStamp);
    pull = null;
  };
  side.addEventListener('touchend', done);
  side.addEventListener('touchcancel', done);
})();

// The map tools, at the top. On a phone the page shows them as a row of bare icons, which nobody can read. Here
// the row is folded to a "Tools" button with the tools that are on beside it; opened, it is two rows of named
// tools, and it folds again once one is picked.
// shortcut: leans on the page's .dock, its [data-tool] buttons and their aria-pressed; same exit as above.
(() => {
  const dock = document.querySelector('.dock');
  if (!dock || !dock.querySelector('[data-tool]')) return;

  const css = document.createElement('style');
  css.textContent = `
    @media (max-width: 760px) {
      .dock { overflow: visible !important; max-width: calc(100vw - 16px); margin-left: auto; width: fit-content; }
      .dock .dock-fold { display: inline-flex; align-items: center; gap: 6px; padding: 8px 12px 8px 10px;
                         color: var(--ink); font-size: 13px; font-weight: 600; }
      .dock .dock-fold svg { width: 18px; height: 18px; }
      .dock .dock-fold b { display: inline !important; }
      /* Folded: the button, and what is switched on, each as wide as a fingertip. */
      .dock.folded button[data-tool]:not([aria-pressed="true"]) { display: none; }
      .dock.folded button[data-tool] { min-width: 44px; justify-content: center; }
      /* Open: every tool with its name, five to a row. */
      .dock:not(.folded) { display: grid !important; grid-template-columns: repeat(5, 1fr); gap: 4px; padding: 8px;
                           width: calc(100vw - 16px); }
      .dock:not(.folded) button { display: grid !important; justify-items: center; align-content: start; gap: 5px;
                                  padding: 9px 2px 7px !important; font-size: 11px; min-height: 54px; }
      .dock:not(.folded) button b { display: block !important; font-weight: 600; }
      .dock:not(.folded) button span, .dock:not(.folded) .dock-fold svg { width: 22px; height: 22px; }
      .dock button:active { background: var(--fill); }
    }`;
  document.head.append(css);

  const fold = document.createElement('button');
  fold.type = 'button';
  fold.className = 'dock-fold';
  const icons = {
    tools: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  };
  const set = (open) => {
    dock.classList.toggle('folded', !open);
    fold.setAttribute('aria-expanded', String(open));
    fold.innerHTML = open ? `${icons.close}<b>Close</b>` : `${icons.tools}<b>Tools</b>`;
    // Folded, the button leads the row; open, it closes the grid from its last cell.
    if (open) dock.append(fold); else dock.prepend(fold);
  };
  fold.addEventListener('click', () => set(dock.classList.contains('folded')));
  // A tool was picked: leave a moment to see it switch on, then fold.
  dock.addEventListener('click', (e) => {
    if (e.target.closest('[data-tool]')) setTimeout(() => set(false), 350);
  });
  addEventListener('pointerdown', (e) => {
    if (!dock.classList.contains('folded') && !e.target.closest('.dock')) set(false);
  });
  set(false);
})();
