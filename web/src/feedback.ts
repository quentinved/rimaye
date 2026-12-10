// The Feedback sheet, opened by anything marked `data-feedback` (the Beta sheet, the line under Explore).
import { $, ICON, closeOnBackdrop, closest, toast } from './ui.ts';
import { sendFeedback } from './sites/versant.ts';
import { shareable } from './sites/phone.ts';

export function createFeedback(): void {
  const dialog = document.createElement('dialog');
  dialog.className = 'feedback glass';
  dialog.setAttribute('aria-labelledby', 'feedback-title');
  dialog.innerHTML = `<form>
    <header><h2 id="feedback-title">Send feedback</h2><button type="button" class="icon-btn" data-close aria-label="Close">${ICON.close}</button></header>
    <p class="lead">Rimaye is in beta. Tell us what is broken, what is missing or what you like: every message is read. What we take up goes on the public roadmap in our own words; your message and email stay private.</p>
    <label class="field"><span>Your message</span><textarea name="message" required maxlength="4000" rows="6" autofocus placeholder="What happened, or what would you like?"></textarea></label>
    <label class="field"><span>Your email, if you would like an answer</span><input name="email" type="email" maxlength="254" autocomplete="email" placeholder="Optional"></label>
    <p class="footnote">Sent with the address of what is on your screen, so we can open it too. Kept 12 months at most: <a href="/about/#legal" target="_blank" rel="noopener">what Rimaye keeps</a>.</p>
    <p class="feedback-error" role="alert" hidden></p>
    <div class="button-row"><button type="button" class="pill" data-close>Cancel</button><button class="pill primary">Send</button></div>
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
        toast('Thank you: your message is sent');
      })
      .catch((err: unknown) => {
        error.textContent = `Not sent: ${err instanceof Error ? err.message : String(err)}. Your message is still here, try again in a moment.`;
        error.hidden = false;
      })
      .finally(() => (send.disabled = false));
  });
}
