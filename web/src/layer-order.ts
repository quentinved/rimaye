// What MapLibre paints onto the ground, before it bends the ground into mountains.
export const ON_THE_GROUND = new Set(['background', 'fill', 'line', 'raster', 'hillshade', 'color-relief']);

/** The layers with all that is painted on the ground first, in the order given, then what stands on the map: names,
 *  dots, icons. MapLibre paints each unbroken run of ground layers into a texture of its own per tile, and draws the
 *  mountains once more for each: names and dots between the lines made five of them, a gigabyte on a laptop, which
 *  turned at 30 frames a second instead of 60 (December 2026). */
export const groundFirst = <L extends { type: string }>(layers: readonly L[]): L[] => [
  ...layers.filter((l) => ON_THE_GROUND.has(l.type)),
  ...layers.filter((l) => !ON_THE_GROUND.has(l.type)),
];
