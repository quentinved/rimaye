// Run by the app in the map page (MapScreen.swift), after the page is parsed. It reshapes the page's bottom
// panel for a phone that already has the app's tab bar under it: the map first, the panel folded down to its
// handle; its section bar moves to the top of the panel, so two bars never stack; and the panel is dragged with
// a finger between three heights, where the page only offers a tap on a thin handle.
// shortcut: this leans on the page's own names (#sidebar, #grabber, .tabbar, body.sheet-collapsed); when the
// page gets a draggable sheet of its own, in web/style.css and web/src/app.ts, delete this file.
(() => {
  const side = document.querySelector('#sidebar');
  const grab = document.querySelector('#grabber');
  const tabs = document.querySelector('.tabbar');
  if (!side || !grab || !tabs) return;

  const css = document.createElement('style');
  css.textContent = `
    @media (max-width: 760px) {
      body { --sheet-h: 46vh; }
      body.sheet-full { --sheet-h: 86vh; }
      body.sheet-collapsed { --sheet-h: var(--peek, 34px); }
      body:has(#filters:not([hidden])):not(.sheet-collapsed) { --sheet-h: 86vh; }
      .sidebar { height: var(--sheet-h) !important; overflow: hidden; }
      body.sheet-dragging .sidebar { transition: none !important; }
      body.sheet-collapsed .sidebar > :not(.grabber) { visibility: hidden; }
      .profile { bottom: calc(var(--sheet-h) + 8px) !important; }
      .maplibregl-ctrl-bottom-right { bottom: var(--sheet-h) !important; }
      .grabber { order: -2; height: 34px !important; padding-top: 14px !important; touch-action: none; }
      .grabber::before { width: 46px !important; }
      .tabbar { order: -1; border-top: 0 !important; border-bottom: 0.5px solid var(--hairline);
                padding: 0 8px 6px !important; background: transparent !important; touch-action: none; }
    }`;
  document.head.append(css);

  const peek = () => grab.offsetHeight;
  const stops = () => [['peek', peek()], ['half', innerHeight * 0.46], ['full', innerHeight * 0.86]];
  const nearest = (h) => stops().reduce((best, stop, i, all) => (Math.abs(stop[1] - h) < Math.abs(all[best][1] - h) ? i : best), 0);
  const snap = (state) => {
    document.body.style.setProperty('--peek', `${peek()}px`);
    document.body.classList.toggle('sheet-collapsed', state === 'peek');
    document.body.classList.toggle('sheet-full', state === 'full');
    grab.setAttribute('aria-expanded', String(state !== 'peek'));
  };

  // The map first, unless the page was opened on an itinerary. After `load`: the page unfolds its panel as it starts.
  addEventListener('load', () => setTimeout(() => {
    if (!new URLSearchParams(location.search).has('doc')) snap('peek');
    else document.body.style.setProperty('--peek', `${peek()}px`);
  }, 0));
  // The page's own tap on the handle only knows folded and unfolded: leaving "full" goes through it cleanly.
  grab.addEventListener('click', () => document.body.classList.remove('sheet-full'));

  let drag = null;
  let moved = false;
  const down = (e) => {
    drag = { y: e.clientY, h: side.offsetHeight, from: nearest(side.offsetHeight) };
    moved = false;
  };
  const move = (e) => {
    if (!drag) return;
    const dy = drag.y - e.clientY;
    if (!moved && Math.abs(dy) < 6) return; // a tap that trembles is still a tap
    moved = true;
    document.body.classList.add('sheet-dragging');
    const h = Math.max(peek(), Math.min(innerHeight * 0.86, drag.h + dy));
    document.body.style.setProperty('--sheet-h', `${h}px`);
  };
  const up = (e) => {
    if (!drag) return;
    const dy = drag.y - e.clientY;
    const from = drag.from;
    const h = side.offsetHeight;
    drag = null;
    if (!moved) return; // a tap: the page's own handlers take it
    document.body.classList.remove('sheet-dragging');
    document.body.style.removeProperty('--sheet-h');
    // Where the finger let go; a clear flick moves at least one stop that way, however short.
    let to = nearest(h);
    if (dy > 50) to = Math.max(to, Math.min(2, from + 1));
    if (dy < -50) to = Math.min(to, Math.max(0, from - 1));
    snap(stops()[to][0]);
    setTimeout(() => { moved = false; }, 80);
  };
  // The click that ends a drag is not a tap on the handle or on a section.
  addEventListener('click', (e) => {
    if (!moved) return;
    moved = false;
    e.stopPropagation();
    e.preventDefault();
  }, true);
  for (const zone of [grab, tabs]) zone.addEventListener('pointerdown', down);
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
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
      /* Folded: the button, and what is switched on. */
      .dock.folded button[data-tool]:not([aria-pressed="true"]) { display: none; }
      /* Open: every tool with its name, five to a row. */
      .dock:not(.folded) { display: grid !important; grid-template-columns: repeat(5, 1fr); gap: 4px; padding: 8px;
                           width: calc(100vw - 16px); }
      .dock:not(.folded) button { display: grid !important; justify-items: center; align-content: start; gap: 5px;
                                  padding: 9px 2px 7px !important; font-size: 11px; min-height: 54px; }
      .dock:not(.folded) button b { display: block !important; font-weight: 600; }
      .dock:not(.folded) button span, .dock:not(.folded) .dock-fold svg { width: 22px; height: 22px; }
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
