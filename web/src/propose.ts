// A line for a route that has none: drawn in Plan's editor or brought from a GPS file, sent with who to credit and
// their yes to the licence. The owner reads it on the board before it shows on the route (POST /api/lines).
import type { LngLat } from './geo.ts';
import { $, toast } from './ui.ts';
import { proposeLine } from './sites/versant.ts';

/** The route a line is drawn for. */
export interface ProposedFor {
  source: string;
  id: number;
  title: string;
}

export interface Proposal {
  /** Shows the form in Plan's editor, for this route, until the line is sent or the editor is left. */
  start(route: ProposedFor): void;
}

export function createProposal(line: () => LngLat[][]): Proposal {
  const form = $<HTMLFormElement>('#plan-propose');
  let route: ProposedFor | null = null;
  let fromFile = false;

  function stop(): void {
    route = null;
    form.hidden = true;
  }
  $('#import').addEventListener('change', () => (fromFile = true));
  $('#plan-editor-back').addEventListener('click', stop);
  $('[data-propose-cancel]', form).addEventListener('click', stop);
  $('[data-propose-gpx]', form).addEventListener('click', () => $('#import').click());

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const to = route;
    const parts = line().filter((p) => p.length > 1);
    if (!to) return;
    if (!parts.length) return toast('Trace d’abord la ligne sur la carte, ou importe ton GPX.');
    const f = new FormData(form);
    const text = (k: string): string => String(f.get(k) ?? '').trim();
    const send = $<HTMLButtonElement>('[type="submit"]', form);
    send.disabled = true;
    proposeLine({
      source: to.source,
      id: to.id,
      line: { type: 'MultiLineString', coordinates: parts.map((p) => p.map(([lon, lat]) => [lon, lat])) },
      drawn: !fromFile,
      author: text('author'),
      email: text('email'),
      link: text('link'),
      note: text('note'),
      agreed: f.get('agreed') === 'on',
    })
      .then(
        () => {
          toast(`Merci\u00a0! Ta ligne pour «\u00a0${to.title}\u00a0» part en relecture, puis sur la carte.`);
          form.reset();
          stop();
        },
        (err: unknown) => toast(`Pas envoyée\u00a0: ${err instanceof Error ? err.message : String(err)}`),
      )
      .finally(() => (send.disabled = false));
  });

  return {
    start(r: ProposedFor): void {
      route = r;
      fromFile = false;
      $('#plan-propose-title').textContent = r.title;
      form.hidden = false;
    },
  };
}
