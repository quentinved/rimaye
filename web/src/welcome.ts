// The guide for a first visit: what Versant is, what you are going for, and the four things to know to find your way
// in it. It opens by itself once, asking the activity first, and again from the ? button at the top of the panel.
import { $, ICON, closeOnBackdrop, closest, escapeHtml, readStored, writeStored } from './ui.ts';

const SEEN = 'versant.welcome.seen';

/** An activity the welcome offers; picking it is the app's business (`data-pick`). */
export interface Sport {
  id: string;
  label: string;
  color: string;
}

export function createWelcome(sports: readonly Sport[]): void {
  const touch = matchMedia('(hover: none)').matches;
  const tap = touch ? 'Tap' : 'Click';
  const move = touch
    ? 'drag it with one finger, pinch to zoom, and drag with two fingers to tilt it in 3D'
    : 'drag it, scroll to zoom, and drag with the right mouse button to tilt it in 3D';
  // The map opens on Mont Blanc; where the browser can tell, the first way in is the mountains around the visitor.
  const nearMe =
    'geolocation' in navigator
      ? '<button type="button" class="pill" data-close data-near-me>Mountains near me</button>'
      : '';
  const pick = (id: string, label: string, color?: string): string =>
    `<button type="button" class="pill" data-close data-pick="${escapeHtml(id)}">${color ? `<i class="dot" style="background:${escapeHtml(color)}"></i>` : ''}${escapeHtml(label)}</button>`;
  const picks = [
    ...sports.map((s) => pick(s.id, s.label, s.color)),
    pick('fly', 'Paragliding'),
    pick('all', 'Everything'),
  ];
  const dialog = document.createElement('dialog');
  dialog.className = 'welcome glass';
  dialog.setAttribute('aria-labelledby', 'welcome-title');
  dialog.innerHTML = `
    <header><h2 id="welcome-title">Welcome to Versant</h2><button type="button" class="icon-btn" data-close aria-label="Close">${ICON.close}</button></header>
    <p class="lead">A 3D map of the mountains, with the routes people hike, climb and ski, and what they found up there lately. It is free, and you need no account.</p>
    <h3 class="welcome-ask">What are you going for?</h3>
    <div class="welcome-sports">${picks.join('')}</div>
    <p class="welcome-note">The map then shows its routes and the tools that go with them. You can change it any time with Lines, at the edge of the map.</p>
    <details class="welcome-how"><summary>How the map works</summary><ol class="welcome-steps">
      <li>${ICON.search}<div><b>Find a place</b>Type a summit, a hut or a village in the search box, or move the map: ${move}.</div></li>
      <li>${ICON.route}<div><b>Open a line</b>Each coloured line is a route: green is easy, blue moderate, red hard, black very hard. ${tap} one to read its grade, its ascent and the latest outings on it.</div></li>
      <li>${ICON.layers}<div><b>Show more on the map</b>The buttons along the edge of the map add how steep the slopes are, the sun at any hour, huts, wind and more. Each one shows a small card that says what its colours mean.</div></li>
      <li>${ICON.plan}<div><b>Plan your own</b>In the Plan tab, ${tap.toLowerCase()} the map where you start and where you go: Versant follows the paths and gives the distance, the ascent and the time.</div></li>
    </ol></details>
    <p class="welcome-safety">${ICON.shield}<span>Versant helps you read the mountain, it does not tell you it is safe. It cannot see today’s snow or weather: check them, and the avalanche bulletin, before you go.</span></p>
    <div class="button-row"><button type="button" class="pill" data-close data-safety="guide">Safety basics</button>${nearMe}</div>
    <p class="footnote">The ? button at the top of the panel opens this guide again.</p>`;
  document.body.append(dialog);
  dialog.addEventListener('keydown', (e) => e.stopPropagation()); // Esc closes the guide, not what is open under it
  closeOnBackdrop(dialog);
  dialog.addEventListener('click', (e) => {
    if (closest(e, '[data-close]')) dialog.close();
  });
  // A first visit asks one thing; the ? button is someone asking how it works.
  const open = (how: boolean): void => {
    $<HTMLDetailsElement>('details', dialog).open = how;
    dialog.showModal();
    writeStored(SEEN, true);
  };
  document.addEventListener('click', (e) => {
    if (closest(e, '[data-welcome]')) open(true);
  });
  // Not over a link someone shared, which opens on what they wanted to show, nor in the iPhone app, whose screens
  // are not the ones the guide describes.
  if (!readStored(SEEN, false) && !location.search && !navigator.userAgent.includes('VersantApp/')) open(false);
}
