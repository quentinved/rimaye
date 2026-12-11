// The showcase page's motion as arithmetic: the hour a film shows, how far the fly-over has come, a number counting. No DOM here, so the
// tests run it in Node.

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

/** How far through its day a film that plays its hours forward then back again (so its loop has no jump) is, at
 *  `played` (0 to 1) of its length. */
export const thereAndBack = (played: number): number => 1 - Math.abs(1 - 2 * clamp01(played));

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
