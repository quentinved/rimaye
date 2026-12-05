// The showcase page's motion as arithmetic: how far the scroll has gone through a block, the hour a film shows, where
// the hero's camera is. No DOM here, so the tests run it in Node.

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

/** How far a pinned block of `height` px, its top `top` px below the viewport's top, has been scrolled through: 0 until
 *  it reaches the top, 1 once its bottom meets the viewport's bottom. */
export function scrubProgress(top: number, height: number, viewport: number): number {
  const run = height - viewport;
  return run > 0 ? clamp01(-top / run) : top <= 0 ? 1 : 0;
}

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

/** The hero's camera as the hero scrolls away (`progress` 0 to 1): it lifts and pulls back, slow at both ends. */
export function heroCamera(progress: number): { zoom: number; pitch: number } {
  const t = clamp01(progress);
  const s = t * t * (3 - 2 * t);
  return { zoom: 11.8 - 0.8 * s, pitch: 70 - 18 * s };
}
