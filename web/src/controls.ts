// Controls the panels share: a popover its button opens, a row of toggle chips, and what an input holds.
import { $, $$, closest } from './ui.ts';
import { ASPECTS } from './geo.ts';

export const input = (sel: string): HTMLInputElement => $<HTMLInputElement>(sel);
// For listeners that sit on an <input>: what it holds now.
export const checked = (e: Event): boolean => (e.target as HTMLInputElement).checked;
export const valueOf = (e: Event): string => (e.target as HTMLInputElement).value;

/** A panel its button opens: the focus goes into it, and back to whoever opened it when it closes from inside. */
export function popover(el: HTMLElement, button: HTMLElement): (open?: boolean, opener?: HTMLElement) => void {
  let from = button;
  return (open = !!el.hidden, opener = button) => {
    if (open === !el.hidden) return;
    const inside = el.contains(document.activeElement);
    el.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (open) {
      from = opener;
      el.querySelector<HTMLElement>('button, input')?.focus();
    } else if (inside) from.focus();
  };
}

// Toggles (aspects unless told otherwise, as [value, label html, tooltip]); none pressed is any. Returns a setter.
export function toggleChips(
  el: HTMLElement,
  onChange: (pressed: string[]) => void,
  items: readonly (readonly [value: string, label: string, title?: string])[] = ASPECTS.map((a): [string, string] => [
    a,
    a,
  ]),
): (pressed: readonly string[]) => void {
  el.innerHTML = items
    .map(
      ([v, label, title]) =>
        `<button type="button" data-asp="${v}" aria-pressed="false"${title ? ` title="${title}"` : ''}>${label}</button>`,
    )
    .join('');
  el.addEventListener('click', (e) => {
    const b = closest(e, '[data-asp]');
    if (!b) return;
    b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
    onChange($$('[aria-pressed="true"]', el).map((x) => x.dataset.asp ?? ''));
  });
  return (list) =>
    $$('[data-asp]', el).forEach((x) => x.setAttribute('aria-pressed', String(list.includes(x.dataset.asp ?? ''))));
}
