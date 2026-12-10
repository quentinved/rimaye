// The Feedback sheet, opened by anything marked `data-feedback` (the Beta sheet, the line under Explore).
import { $, ICON, closeOnBackdrop, closest, toast } from './ui.ts';
import { sendFeedback } from './sites/versant.ts';
import { shareable } from './sites/phone.ts';

export function createFeedback(): void {
  const dialog = document.createElement('dialog');
  dialog.className = 'feedback glass';
  dialog.setAttribute('aria-labelledby', 'feedback-title');
  dialog.innerHTML = `<form>
    <header><h2 id="feedback-title">Donne ton avis</h2><button type="button" class="icon-btn" data-close aria-label="Fermer">${ICON.close}</button></header>
    <p class="lead">Rimaye est en bêta. Dis-nous ce qui est cassé, ce qui manque ou ce qui te plaît\u00a0: chaque message est lu. Ce que nous retenons va sur la feuille de route publique, avec nos mots\u202f; ton message et ton email restent privés.</p>
    <label class="field"><span>Ton message</span><textarea name="message" required maxlength="4000" rows="6" autofocus placeholder="Que s’est-il passé, ou qu’aimerais-tu\u202f?"></textarea></label>
    <label class="field"><span>Ton email, si tu veux une réponse</span><input name="email" type="email" maxlength="254" autocomplete="email" placeholder="Facultatif"></label>
    <p class="footnote">Envoyé avec l’adresse de ce que tu as à l’écran, pour que nous puissions l’ouvrir aussi. Gardé 12 mois au plus : <a href="/about/fr/#legal" target="_blank" rel="noopener">ce que Rimaye garde</a>.</p>
    <p class="feedback-error" role="alert" hidden></p>
    <div class="button-row"><button type="button" class="pill" data-close>Annuler</button><button class="pill primary">Envoyer</button></div>
  </form>`;
  document.body.append(dialog);
  const form = $<HTMLFormElement>('form', dialog);
  const error = $('.feedback-error', dialog);
  const send = $<HTMLButtonElement>('.primary', dialog);

  dialog.addEventListener('keydown', (e) => e.stopPropagation()); // typing here must not reach the map's shortcuts
  // What was typed stays for next time.
  closeOnBackdrop(dialog);
  dialog.addEventListener('click', (e) => {
    if (closest(e, '[data-close]')) dialog.close();
  });
  document.addEventListener('click', (e) => {
    if (!closest(e, '[data-feedback]')) return;
    error.hidden = true;
    dialog.showModal();
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const data = new FormData(form);
    send.disabled = true;
    error.hidden = true;
    sendFeedback({
      message: String(data.get('message') ?? ''),
      email: String(data.get('email') ?? ''),
      page: shareable().slice(0, 4000),
    })
      .then(() => {
        form.reset();
        dialog.close();
        toast('Merci\u00a0: ton message est envoyé');
      })
      .catch((err: unknown) => {
        error.textContent = `Pas envoyé\u00a0: ${err instanceof Error ? err.message : String(err)}. Ton message est toujours là, réessaie dans un instant.`;
        error.hidden = false;
      })
      .finally(() => (send.disabled = false));
  });
}
