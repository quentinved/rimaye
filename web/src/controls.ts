// Controls the panels share: a popover its button opens, a row of toggle chips, and what an input holds.
import { $, $$, closest } from './ui.ts';
import { ASPECTS, aspectLabel } from './geo.ts';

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

/** A press on a legend whose chips are all lit while the map shows everything. `only` is what the map keeps,
 *  none being all of it: pressed, a value joins it or leaves it, and keeping each of the `total` is all again. So
 *  the first press keeps that one alone, and a press on the last one kept brings the others back. */
export function press<T>(only: ReadonlySet<T>, value: T, total: number): Set<T> {
  const next = new Set(only);
  if (!next.delete(value)) next.add(value);
  return next.size === total ? new Set() : next;
}

// Toggles (aspects unless told otherwise, as [value, label html]); none pressed is any. Returns a setter.
export function toggleChips(
  el: HTMLElement,
  onChange: (pressed: string[]) => void,
  items: readonly (readonly [value: string, label: string])[] = ASPECTS.map((a): [string, string] => [
    a,
    aspectLabel(a),
  ]),
): (pressed: readonly string[]) => void {
  el.innerHTML = items
    .map(([v, label]) => `<button type="button" data-asp="${v}" aria-pressed="false">${label}</button>`)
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
