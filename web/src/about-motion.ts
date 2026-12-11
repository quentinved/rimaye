// The showcase page's motion as arithmetic: the hour a film shows, how far the hero's layers and the fly-over have
// come, a number counting. No DOM here, so the
// tests run it in Node.

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

const minutes = (hhmm: string): number => {
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** The hour ("HH:MM", down to 5 minutes) a film running from `from` to `to` shows at `progress`. */
export function clockAt(progress: number, from: string, to: string): string {
  const start = minutes(from);
  const at = start + Math.floor((clamp01(progress) * (minutes(to) - start)) / 5) * 5;
  return `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
}

/** The hero's layers, from its track's place on the screen (as `track` takes it) and how many skins lie over the
 *  film: how far each skin is wiped in from the left (0 to 1), which layer shows (0 the film, 1 the first skin...),
 *  and how far the words have gone (0 to 1). The first stretch of the track is the film and the words alone. */
export function layers(
  top: number,
  height: number,
  vh: number,
  skins: number,
): { wiped: number[]; shown: number; gone: number } {
  const s = clamp01(-top / Math.max(1, height - vh)) * (skins + 1);
  const wiped = Array.from({ length: skins }, (_, i) => clamp01(s - 1 - i));
  return { wiped, shown: wiped.filter((w) => w >= 0.5).length, gone: clamp01((s - 0.35) / 0.5) };
}

/** The fly-over's stage, from its track's place on the screen (`top` and `height` as the browser gives them, `vh`
 *  the screen's height): how far it has opened to the full width as the track rose into the screen (0 to 1), then
 *  which of its three beats shows while it stays pinned. */
export function track(top: number, height: number, vh: number): { open: number; beat: number } {
  const open = clamp01((vh - top) / (vh * 0.8));
  const pinned = clamp01(-top / Math.max(1, height - vh));
  return { open, beat: Math.min(2, Math.floor(pinned * 3)) };
}

/** A number counting up to `last` at `t` (0 to 1) of its time, quick at first and settling on its last digits. */
export const countUp = (t: number, last: number): number => Math.round(last * (1 - (1 - clamp01(t)) ** 4));
