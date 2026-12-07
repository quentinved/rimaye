// Run by the app in the map page (MapScreen.swift), after the page is parsed. It makes the page answer a finger the
// way the rest of the app does. The page lays itself out for a phone (web/style.css), and knows the app by its user
// agent: there its sections ride on the sheet, since the app's own tab bar is under the page (web/src/panel.ts).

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
