// Ways to read the ground beside its slope: the way it faces, its height, where it lies flat, its hollows and its
// ridges, how rough it is. Each colours a whole tile; the terrain worker draws them as read:// tiles (terrain.ts).
import { aspectGrid, boxBlur, slopeGrid } from './geo.ts';
import type { Grid, Rgb, Rgba } from './geo.ts';

/** One entry of a reading's legend. */
export interface ReadingClass {
  label: string;
  rgb: Rgb;
}

export interface Reading {
  id: 'aspect' | 'altitude' | 'flat' | 'shape' | 'position' | 'rough';
  name: string;
  lead: string;
  classes: readonly ReadingClass[];
}

// North cold, south warm, as sun and snow treat them.
const ASPECT_CLASSES: readonly ReadingClass[] = [
  { label: 'N', rgb: [37, 99, 235] },
  { label: 'NE', rgb: [56, 189, 248] },
  { label: 'E', rgb: [52, 211, 153] },
  { label: 'SE', rgb: [190, 220, 60] },
  { label: 'S', rgb: [250, 204, 21] },
  { label: 'SO', rgb: [249, 115, 22] },
  { label: 'O', rgb: [217, 70, 160] },
  { label: 'NO', rgb: [124, 58, 237] },
];

/** From each height up to the next, from sea level; the last colour holds above. */
const BAND_M = 500;
const ALTITUDE_CLASSES: readonly ReadingClass[] = [
  { label: '0 m', rgb: [38, 115, 77] },
  { label: '500 m', rgb: [92, 158, 83] },
  { label: '1000 m', rgb: [163, 196, 98] },
  { label: '1500 m', rgb: [233, 217, 120] },
  { label: '2000 m', rgb: [232, 172, 83] },
  { label: '2500 m', rgb: [211, 116, 63] },
  { label: '3000 m', rgb: [168, 74, 66] },
  { label: '3500 m', rgb: [132, 90, 140] },
  { label: '4000 m', rgb: [120, 144, 205] },
  { label: '4500 m', rgb: [225, 235, 250] },
];

/** In the order the read:// address numbers them. */
export const READINGS: readonly Reading[] = [
  {
    id: 'aspect',
    name: 'Orientation',
    lead: 'Le côté vers lequel chaque pente regarde. Les replats (moins de 5°) restent nus.',
    classes: ASPECT_CLASSES,
  },
  {
    id: 'altitude',
    name: 'Altitude',
    lead: 'Une couleur tous les 500 m.',
    classes: ALTITUDE_CLASSES,
  },
  {
    id: 'flat',
    name: 'Replats',
    lead: 'Où le terrain se couche, pour une pause ou une tente.',
    classes: [
      { label: 'moins de 5°', rgb: [16, 185, 129] },
      { label: '5 à 10°', rgb: [163, 230, 53] },
    ],
  },
  {
    id: 'shape',
    name: 'Creux et bosses',
    lead: 'La forme du terrain sur une trentaine de mètres. Les creux gardent la neige et l’eau, les bosses les perdent.',
    classes: [
      { label: 'Creux', rgb: [37, 99, 235] },
      { label: 'Bosse', rgb: [234, 88, 12] },
    ],
  },
  {
    id: 'position',
    name: 'Crêtes et vallons',
    lead: 'Plus haut ou plus bas que le terrain 300 m autour.',
    classes: [
      { label: 'Vallon', rgb: [13, 148, 136] },
      { label: 'Crête', rgb: [219, 39, 119] },
    ],
  },
  {
    id: 'rough',
    name: 'Rugosité',
    lead: 'Blocs, ressauts et ravines, là où le relevé laser les voit. Une pente lisse reste nue, même raide.',
    classes: [
      { label: 'Accidenté', rgb: [250, 204, 21] },
      { label: 'Très accidenté', rgb: [190, 18, 60] },
    ],
  },
];

// Metres of ground each reading compares a place with. The others read the slope, blurred over as much.
const REACH_M: Partial<Record<Reading['id'], number>> = { shape: 30, position: 300, rough: 10 };
const SMOOTH_M = 12;
const reach = (id: Reading['id'], cell: number): number => Math.max(1, Math.round((REACH_M[id] ?? SMOOTH_M) / cell));

/** Pixels of the neighbouring tiles a reading needs around its own tile. */
export const readingPad = (id: Reading['id'], cell: number): number => 2 * reach(id, cell) + 1;

/** Colours a tile of `size` pixels a side, `cell` metres each, from ground that holds `pad` more pixels all round. */
export function readingRGBA(id: Reading['id'], ground: Grid, size: number, cell: number, pad: number): Rgba {
  const out = new Uint8ClampedArray(size * size * 4);
  const side = size + 2 * pad;
  const classes = READINGS.find((r) => r.id === id)?.classes ?? [];
  const paint = (i: number, c: ReadingClass | undefined, alpha = 1): void => {
    if (!c || !(alpha > 0)) return;
    out.set(c.rgb, i * 4);
    out[i * 4 + 3] = Math.min(1, alpha) * 255;
  };
  const inner = (i: number): number => (Math.floor(i / size) + pad) * side + (i % size) + pad;
  if (id === 'altitude') {
    for (let i = 0; i < size * size; i++) {
      const e = ground[inner(i)]!;
      if (Number.isFinite(e)) paint(i, classes[Math.min(classes.length - 1, Math.max(0, Math.floor(e / BAND_M)))]);
    }
    return out;
  }
  const r = reach(id, cell);
  const smooth = boxBlur(ground, side, r);
  if (id === 'aspect' || id === 'flat') {
    const slopes = slopeGrid(smooth, side, cell, pad);
    const aspects = aspectGrid(smooth, side, cell, pad);
    slopes.forEach((s, i) => {
      if (id === 'flat') paint(i, s < 5 ? classes[0] : s < 10 ? classes[1] : undefined);
      else if (s >= 5) paint(i, classes[aspects[i]!]);
    });
    return out;
  }
  if (id === 'rough') {
    // How far the ground stands off its own smoothed self: nothing on an even slope, however steep.
    const off = boxBlur(
      ground.map((e, i) => Math.abs(e - smooth[i]!)),
      side,
      r,
    );
    for (let i = 0; i < size * size; i++) {
      const share = off[inner(i)]! / (r * cell);
      paint(i, classes[share < 0.22 ? 0 : 1], (share - 0.1) / 0.06);
    }
    return out;
  }
  // Height over the mean of the ground around, as a share of the distance compared: the same at every zoom.
  const [none, full] = id === 'shape' ? [0.015, 0.09] : [0.05, 0.2];
  for (let i = 0; i < size * size; i++) {
    const at = inner(i);
    const share = (ground[at]! - smooth[at]!) / (r * cell);
    paint(i, classes[share < 0 ? 0 : 1], (Math.abs(share) - none) / (full - none));
  }
  return out;
}
