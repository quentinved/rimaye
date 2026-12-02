// The side panel: dragged wider, or over the whole window to read a topo. On a phone it is a bottom sheet.
import { $, $$, ICON, readStored, writeStored } from './ui.ts';

export interface PanelOptions {
  /** True while a page is open in the panel: the only views that go full screen. */
  reading: () => boolean;
}

export interface Panel {
  /** True while the panel covers the whole window. */
  readonly full: boolean;
  setFull(on: boolean): void;
  /** Opens the phone's bottom sheet, if it was folded down. */
  expand(): void;
}

const SIDE = 'versant.side';
const SIDE_MIN = 320;

export function createPanel({ reading }: PanelOptions): Panel {
  // Phone: the sidebar is a bottom sheet.
  function expandSheet(): void {
    document.body.classList.remove('sheet-collapsed');
    $('#grabber').setAttribute('aria-expanded', 'true');
  }
  $('#grabber').addEventListener('click', () => {
    const collapsed = document.body.classList.toggle('sheet-collapsed');
    $('#grabber').setAttribute('aria-expanded', String(!collapsed));
  });

  const sideEdge = $('#side-edge');
  function setSide(width: number | null): void {
    // Up to the map tools at the top: wider, the panel would slide under them.
    const max = window.innerWidth - $('.dock').getBoundingClientRect().width - 36;
    const w = width === null ? null : Math.round(Math.max(SIDE_MIN, Math.min(width, max)));
    // min(): a width kept from a big screen still leaves some map on a smaller one.
    if (w === null) document.documentElement.style.removeProperty('--side-set');
    else document.documentElement.style.setProperty('--side-set', `min(${w}px, 100vw - ${SIDE_MIN}px)`);
    const now = $('#sidebar').getBoundingClientRect().width;
    sideEdge.setAttribute('aria-valuenow', String(Math.round((now / window.innerWidth) * 100)));
  }
  setSide(readStored<number | null>(SIDE, null));
  let dragFrom = 0;
  sideEdge.addEventListener('pointerdown', (e) => {
    e.preventDefault(); // no text selected on the way
    dragFrom = $('#sidebar').getBoundingClientRect().width;
    sideEdge.setPointerCapture(e.pointerId);
    sideEdge.classList.add('dragging');
  });
  sideEdge.addEventListener('pointermove', (e) => {
    if (!sideEdge.hasPointerCapture(e.pointerId)) return;
    const x = e.clientX - $('#sidebar').getBoundingClientRect().left;
    // In full screen the edge sits at the window's: pulled back in, it gives the panel its width again.
    if (document.body.classList.contains('side-full')) {
      if (x < $('#sidebar').getBoundingClientRect().width - 60) {
        sideEdge.releasePointerCapture(e.pointerId);
        setFull(false);
      }
      return;
    }
    setSide(x);
    // Pulled on past the widest it goes, a page takes the whole window; out of it, the panel is back as it was.
    if (reading() && x > $('#sidebar').getBoundingClientRect().width + 60) {
      setSide(dragFrom);
      sideEdge.releasePointerCapture(e.pointerId);
      setFull(true);
    }
  });
  sideEdge.addEventListener('lostpointercapture', () => {
    sideEdge.classList.remove('dragging');
    if (!document.body.classList.contains('side-full'))
      writeStored(SIDE, Math.round($('#sidebar').getBoundingClientRect().width));
  });
  sideEdge.addEventListener('dblclick', () => {
    setFull(false);
    setSide(null);
    writeStored(SIDE, null);
  });
  sideEdge.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowLeft' ? -40 : e.key === 'ArrowRight' ? 40 : 0;
    if (!step) return;
    e.preventDefault();
    if (document.body.classList.contains('side-full')) {
      if (step < 0) setFull(false);
      return;
    }
    setSide($('#sidebar').getBoundingClientRect().width + step);
    writeStored(SIDE, Math.round($('#sidebar').getBoundingClientRect().width));
  });

  function setFull(on: boolean): void {
    document.body.classList.toggle('side-full', on);
    if (on) expandSheet();
    for (const b of $$('[data-full]')) {
      $('span', b).innerHTML = ICON[on ? 'shrink' : 'expand'];
      $('b', b).textContent = on ? 'Exit full screen' : 'Full screen';
    }
  }
  $$('[data-full]').forEach((b) =>
    b.addEventListener('click', () => setFull(!document.body.classList.contains('side-full'))),
  );

  return {
    get full() {
      return document.body.classList.contains('side-full');
    },
    setFull,
    expand: expandSheet,
  };
}
