// The guide for a first visit: what Versant is, what you are going for, and the four things to know to find your way
// in it. It opens by itself once, asking the activity first, and again from the ? button at the top of the panel.
import { $, ICON, chooseUnits, closeOnBackdrop, closest, escapeHtml, readStored, writeStored } from './ui.ts';
import { units } from './units.ts';

const SEEN = 'versant.welcome.seen';

/** An activity the welcome offers; picking it is the app's business (`data-pick`). */
export interface Sport {
  id: string;
  label: string;
  color: string;
}

export function createWelcome(sports: readonly Sport[]): void {
  const touch = matchMedia('(hover: none)').matches;
  const tap = touch ? 'Touche' : 'Clique sur';
  const move = touch
    ? 'fais-la glisser d’un doigt, pince pour zoomer, et glisse avec deux doigts pour l’incliner en 3D'
    : 'fais-la glisser, fais défiler pour zoomer, et glisse avec le bouton droit de la souris pour l’incliner en 3D';
  // The map opens on Mont Blanc; where the browser can tell, the first way in is the mountains around the visitor.
  const nearMe =
    'geolocation' in navigator
      ? '<button type="button" class="pill" data-close data-near-me>Les montagnes près de moi</button>'
      : '';
  const pick = (id: string, label: string, color?: string): string =>
    `<button type="button" class="pill" data-close data-pick="${escapeHtml(id)}">${color ? `<i class="dot" style="background:${escapeHtml(color)}"></i>` : ''}${escapeHtml(label)}</button>`;
  const picks = [...sports.map((s) => pick(s.id, s.label, s.color)), pick('fly', 'Parapente'), pick('all', 'Tout')];
  const unitButton = (u: string, label: string): string =>
    `<button type="button" data-units="${u}" aria-pressed="${u === units()}">${label}</button>`;
  const dialog = document.createElement('dialog');
  dialog.className = 'welcome glass';
  dialog.setAttribute('aria-labelledby', 'welcome-title');
  dialog.innerHTML = `
    <header><h2 id="welcome-title">Bienvenue sur Rimaye</h2><button type="button" class="icon-btn" data-close aria-label="Fermer">${ICON.close}</button></header>
    <p class="lead">Une carte 3D de la montagne, avec les itinéraires que l’on fait à pied, en grimpant ou à ski, et ce que les gens y ont trouvé dernièrement. C’est gratuit, et sans compte.</p>
    <h3 class="welcome-ask">Tu pars faire quoi\u202f?</h3>
    <div class="welcome-sports">${picks.join('')}</div>
    <p class="welcome-note">La carte montre alors ses itinéraires et les outils qui vont avec. Tu peux changer à tout moment avec Lignes, au bord de la carte.</p>
    <details class="welcome-how"><summary>Comment marche la carte</summary><ol class="welcome-steps">
      <li>${ICON.search}<div><b>Trouver un lieu</b>Tape un sommet, un refuge ou un village dans la recherche, ou déplace la carte\u00a0: ${move}.</div></li>
      <li>${ICON.route}<div><b>Ouvrir une ligne</b>Chaque ligne de couleur est un itinéraire\u00a0: vert facile, bleu moyen, rouge difficile, noir très difficile. ${tap} une ligne pour lire sa cotation, son dénivelé et ses dernières sorties.</div></li>
      <li>${ICON.layers}<div><b>En voir plus sur la carte</b>La carte est éclairée par le soleil de l’heure qu’il est&nbsp;; sa fiche Soleil en choisit une autre. Les boutons au bord de la carte ajoutent la raideur des pentes, les photos, les refuges et le reste. Chacun affiche une petite fiche qui dit ce que ses couleurs veulent dire.</div></li>
      <li>${ICON.plan}<div><b>Préparer ta sortie</b>Dans l’onglet Préparer, ${tap.toLowerCase()} la carte là où tu pars et là où tu vas\u00a0: Rimaye suit les sentiers et donne la distance, le dénivelé et l’horaire.</div></li>
    </ol></details>
    <p class="welcome-safety">${ICON.shield}<span>Rimaye t’aide à lire la montagne, elle ne te dit pas qu’elle est sûre. Elle ne voit ni la neige ni la météo du jour\u00a0: vérifie-les, avec le bulletin d’avalanche, avant de partir.</span></p>
    <div class="button-row"><button type="button" class="pill" data-close data-safety="guide">Les bases de la sécurité</button>${nearMe}</div>
    <div class="welcome-units"><span id="welcome-units">Unités</span><div class="seg small" role="group" aria-labelledby="welcome-units">${unitButton('metric', 'Mètres, km/h, °C')}${unitButton('imperial', 'Pieds, miles, mph, °F')}</div></div>
    <p class="footnote">Le bouton ? en haut du panneau rouvre ce guide.</p>`;
  document.body.append(dialog);
  dialog.addEventListener('keydown', (e) => e.stopPropagation()); // Esc closes the guide, not what is open under it
  closeOnBackdrop(dialog);
  dialog.addEventListener('click', (e) => {
    if (closest(e, '[data-close]')) dialog.close();
    const u = closest(e, '[data-units]')?.dataset.units;
    if ((u === 'metric' || u === 'imperial') && u !== units()) chooseUnits(u);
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
  if (
    !readStored(SEEN, false) &&
    !location.search &&
    location.pathname === '/' &&
    !navigator.userAgent.includes('VersantApp/')
  )
    open(false);
}
