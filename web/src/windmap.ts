// The wind map: how hard the wind blows as colour on the ground, and where it goes as streaks that drift with it,
// both drawn into the terrain's own textures so they lie on the 3D relief. fly.ts gives the model's hour; the
// terrain worker reads the relief that steers it (flow.ts).
import { cellLngLat, cellOf, lattice, sample, speedColor, summarize, windAt, windGrid } from './flow.ts';
import type { FieldSummary, Lattice, ModelHour, Relief, WindGrid } from './flow.ts';
import { flatViewBox, mercX, mercY, metersPerPixel } from './geo.ts';
import { reliefUnder } from './terrain.ts';
import type { Wind } from './wind.ts';
import type { CustomLayerInterface, Map as MapLibreMap } from 'maplibre-gl';

/** What the colour shows: the mean wind, or its gusts. */
export type Paint = 'wind' | 'gust';

export interface WindMap {
  /** Draws an hour of the model, or nothing. */
  show(hour: ModelHour | null, paint: Paint): void;
  setOn(on: boolean): void;
  /** Whether the streaks drift with the wind. */
  readonly moving: boolean;
  setMoving(moving: boolean): void;
  /** The wind drawn at a point. */
  at(lon: number, lat: number): Wind | null;
  /** The wind over the part of the map in front of the camera. */
  inView(): FieldSummary | null;
}

const CELLS = 256; // along the longer side of the lattice: ~20 m cells close in, a valley still a few cells far out
const TRAIL = 32; // the positions a streak keeps, one per frame: its length
const PACE = 1.6; // screen pixels a 20 km/h wind moves a streak each frame
const LINE = 1.6; // a streak's width in CSS pixels
const OPACITY = 0.55; // of the colour over the imagery where the wind is strong; a calm shows the ground through
const SPAWN = 24; // the spawn table is SPAWN × SPAWN blocks of the lattice

// Fades the last 5 % of the field out: its edge is the end of the forecast asked for, not a front.
const EDGE = `float edge(vec2 uv) { vec2 d = min(uv, 1.0 - uv); return smoothstep(0.0, 0.05, min(d.x, d.y)); }`;
// Positions are in the lattice's own frame, 0 to 1 from its north-west corner: u_matrix takes them to clip space.
const COLOUR_VERTEX = `#version 300 es
uniform mat4 u_matrix;
layout(location = 0) in vec2 a_pos;
out vec2 v_uv;
void main() { v_uv = a_pos; gl_Position = u_matrix * vec4(a_pos, 0.0, 1.0); }`;
const COLOUR_FRAGMENT = `#version 300 es
precision mediump float;
uniform sampler2D u_speed;
uniform float u_opacity;
in vec2 v_uv;
out vec4 colour;
${EDGE}
void main() { colour = texture(u_speed, v_uv) * (u_opacity * edge(v_uv)); }`;
// A streak is a run of segments, each a quad widened across its length on screen.
const FLOW_VERTEX = `#version 300 es
uniform mat4 u_matrix;
uniform vec2 u_pixel;
uniform float u_width;
layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_ends;
layout(location = 2) in vec2 a_alpha;
out float v_alpha;
out float v_px;
${EDGE}
void main() {
  vec4 a = u_matrix * vec4(a_ends.xy, 0.0, 1.0);
  vec4 b = u_matrix * vec4(a_ends.zw, 0.0, 1.0);
  vec2 d = (b.xy / b.w - a.xy / a.w) / u_pixel;
  vec2 across = length(d) > 0.0 ? normalize(vec2(-d.y, d.x)) : vec2(0.0);
  vec4 p = mix(a, b, a_corner.x);
  // Wider than the line by its shadow and a pixel to fade its edges over.
  float half_quad = 0.5 * u_width + 1.5;
  p.xy += across * u_pixel * (half_quad * a_corner.y) * p.w;
  gl_Position = p;
  v_alpha = mix(a_alpha.x, a_alpha.y, a_corner.x) * edge(mix(a_ends.xy, a_ends.zw, a_corner.x));
  v_px = half_quad * a_corner.y;
}`;
const FLOW_FRAGMENT = `#version 300 es
precision mediump float;
uniform highp float u_width;
in float v_alpha;
in float v_px;
out vec4 colour;
// A thin white line in a soft shadow, so that it reads on snow as on forest; its edges fade over a pixel.
void main() {
  float d = abs(v_px);
  float core = clamp(0.5 * u_width + 0.5 - d, 0.0, 1.0);
  float shadow = 0.5 * clamp(0.5 * u_width + 1.5 - d, 0.0, 1.0);
  colour = vec4(vec3(core), core + shadow * (1.0 - core)) * v_alpha;
}`;

interface Gpu {
  colour: WebGLProgram;
  flow: WebGLProgram;
  quad: WebGLVertexArrayObject;
  streaks: WebGLVertexArrayObject;
  segments: WebGLBuffer;
  texture: WebGLTexture;
}
/** The lattice in Web Mercator: its north-west corner, width and height. */
interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
}

function compile(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error('wind map: no shader');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`wind map: ${gl.getShaderInfoLog(shader)}`);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`wind map: ${gl.getProgramInfoLog(program)}`);
  return program;
}

// Made at the first draw, not in onAdd: MapLibre resets its own record of the GL state only after a layer draws.
function setUp(gl: WebGL2RenderingContext): Gpu {
  const buffer = (data: Float32Array): WebGLBuffer => {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return b;
  };
  const quad = gl.createVertexArray();
  gl.bindVertexArray(quad);
  buffer(new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]));
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const streaks = gl.createVertexArray();
  gl.bindVertexArray(streaks);
  buffer(new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]));
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const segments = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, segments);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 24, 0);
  gl.vertexAttribDivisor(1, 1);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 24, 16);
  gl.vertexAttribDivisor(2, 1);
  gl.bindVertexArray(null);

  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return {
    colour: compile(gl, COLOUR_VERTEX, COLOUR_FRAGMENT),
    flow: compile(gl, FLOW_VERTEX, FLOW_FRAGMENT),
    quad,
    streaks,
    segments,
    texture,
  };
}

// The lattice frame onto the map's own matrix (Web Mercator 0..1 to clip space), multiplied in doubles so that the
// streaks stay steady close in, where single floats would make them shake.
function onMap(m: ArrayLike<number>, f: Frame): Float32Array {
  const out = new Float32Array(16);
  for (let r = 0; r < 4; r++) {
    out[r] = m[r]! * f.w;
    out[4 + r] = m[4 + r]! * f.h;
    out[8 + r] = m[8 + r]!;
    out[12 + r] = m[r]! * f.x + m[4 + r]! * f.y + m[12 + r]!;
  }
  return out;
}

// The lattice frame onto a terrain tile, whose clip space runs from its south-west corner (-1, -1) to its north-east
// corner (1, 1).
function onTile(z: number, x: number, y: number, wrap: number, f: Frame): Float32Array {
  const k = 2 ** z;
  // prettier-ignore
  return new Float32Array([
    2 * f.w * k, 0, 0, 0,
    0, -2 * f.h * k, 0, 0,
    0, 0, 1, 0,
    2 * ((f.x + wrap) * k - x) - 1, 1 - 2 * (f.y * k - y), 0, 1,
  ]);
}

export function createWindMap(map: MapLibreMap, { onDraw }: { onDraw: () => void }): WindMap {
  // The drift is the wind's direction itself, so it moves under reduced motion too; the Animate button stops it.
  let still = false;
  let on = false;
  let hour: ModelHour | null = null;
  let paint: Paint = 'wind';
  let grid: WindGrid | null = null;
  let lat: Lattice | null = null;
  let frame: Frame | null = null;
  let relief: Relief | null = null;
  let reliefAsk = 0;
  let gpu: Gpu | null = null;
  let colours: Uint8Array<ArrayBuffer> | null = null;
  let coloursDirty = false;
  let segmentsDirty = false;
  let raf = 0;

  // Streaks: TRAIL positions each, in cells, in a ring shared by all (they move in step); `head` is the newest.
  let count = 0;
  let head = 0;
  let xs = new Float32Array(0);
  let ys = new Float32Array(0);
  let age = new Float32Array(0);
  let life = new Float32Array(0);
  let speed = new Float32Array(0);
  let segments = new Float32Array(0);
  // Where new streaks start: blocks of the lattice weighted by the screen area they cover, so the streaks look as
  // dense close in as near the horizon.
  let spawn = new Float64Array(0);

  const colourLayer: CustomLayerInterface = {
    id: 'wind-colour',
    type: 'custom',
    renderingMode: '2d',
    terrainTileRevision: 0,
    render: (context, { defaultProjectionData }) =>
      frame && drawColour(context, onMap(defaultProjectionData.mainMatrix, frame)),
    renderToTerrainTile: (context, { tileID: { canonical, wrap = 0 } }) =>
      frame && drawColour(context, onTile(canonical.z, canonical.x, canonical.y, wrap, frame)),
  };
  const flowLayer: CustomLayerInterface = {
    id: 'wind-flow',
    type: 'custom',
    renderingMode: '2d',
    terrainTileRevision: 0,
    render: (context, { defaultProjectionData }) =>
      frame &&
      drawFlow(
        context,
        onMap(defaultProjectionData.mainMatrix, frame),
        context.drawingBufferWidth,
        context.drawingBufferHeight,
        LINE * (context.drawingBufferWidth / map.getCanvas().clientWidth),
      ),
    renderToTerrainTile: (context, { tileID: { canonical, wrap = 0 }, width, height }) =>
      frame &&
      drawFlow(context, onTile(canonical.z, canonical.x, canonical.y, wrap, frame), width, height, width / 300),
  };
  const redraw = (layer: CustomLayerInterface): void => {
    layer.terrainTileRevision = (layer.terrainTileRevision ?? 0) + 1;
    map.triggerRepaint();
  };

  function drawColour(context: WebGL2RenderingContext, matrix: Float32Array): void {
    gpu ??= setUp(context);
    if (!colours || !grid) return;
    context.useProgram(gpu.colour);
    context.activeTexture(context.TEXTURE0);
    context.bindTexture(context.TEXTURE_2D, gpu.texture);
    if (coloursDirty) {
      context.pixelStorei(context.UNPACK_ALIGNMENT, 1);
      context.pixelStorei(context.UNPACK_FLIP_Y_WEBGL, false);
      context.pixelStorei(context.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      const { nx, ny } = grid.lattice;
      context.texImage2D(context.TEXTURE_2D, 0, context.RGBA, nx, ny, 0, context.RGBA, context.UNSIGNED_BYTE, colours);
      coloursDirty = false;
    }
    context.uniformMatrix4fv(context.getUniformLocation(gpu.colour, 'u_matrix'), false, matrix);
    context.uniform1i(context.getUniformLocation(gpu.colour, 'u_speed'), 0);
    context.uniform1f(context.getUniformLocation(gpu.colour, 'u_opacity'), OPACITY);
    context.bindVertexArray(gpu.quad);
    context.drawArrays(context.TRIANGLE_STRIP, 0, 4);
    context.bindVertexArray(null);
  }

  function drawFlow(context: WebGL2RenderingContext, matrix: Float32Array, w: number, h: number, px: number): void {
    gpu ??= setUp(context);
    if (!count) return;
    context.useProgram(gpu.flow);
    context.bindVertexArray(gpu.streaks);
    if (segmentsDirty) {
      context.bindBuffer(context.ARRAY_BUFFER, gpu.segments);
      context.bufferData(context.ARRAY_BUFFER, segments, context.DYNAMIC_DRAW);
      segmentsDirty = false;
    }
    context.uniformMatrix4fv(context.getUniformLocation(gpu.flow, 'u_matrix'), false, matrix);
    context.uniform2f(context.getUniformLocation(gpu.flow, 'u_pixel'), 2 / w, 2 / h);
    context.uniform1f(context.getUniformLocation(gpu.flow, 'u_width'), px);
    context.drawArraysInstanced(context.TRIANGLE_STRIP, 0, 4, count * (TRAIL - 1));
    context.bindVertexArray(null);
  }

  // ---- The field ----
  function show(next: ModelHour | null, nextPaint: Paint): void {
    hour = next;
    paint = nextPaint;
    if (!hour) {
      grid = colours = null;
      count = 0;
      redraw(colourLayer);
      redraw(flowLayer);
      return;
    }
    const fresh = !lat || lat.bounds.join() !== hour.bounds.join();
    if (fresh) {
      lat = lattice(hour.bounds, CELLS);
      const [w, s, e, n] = hour.bounds;
      frame = { x: mercX(w), y: mercY(n), w: mercX(e) - mercX(w), h: mercY(s) - mercY(n) };
      relief = null;
      const ask = ++reliefAsk;
      reliefUnder(lat).then(
        (r) => {
          if (ask !== reliefAsk) return;
          relief = r;
          regrid(false);
        },
        (err: unknown) => console.warn('relief under the wind', err),
      );
    }
    regrid(fresh || !count);
  }

  function regrid(reseed: boolean): void {
    if (!hour || !lat) return;
    grid = windGrid(hour, lat, relief);
    const { u, v, gust } = grid;
    colours = new Uint8Array(u.length * 4);
    for (let k = 0; k < u.length; k++) {
      const wind = Math.hypot(u[k]!, v[k]!);
      const value = paint === 'gust' && Number.isFinite(gust[k]) ? gust[k]! : wind;
      if (!Number.isFinite(value)) continue;
      const alpha = 0.4 + 0.6 * Math.min(1, Math.max(0, (value - 3) / 17));
      const [r, g, b] = speedColor(value);
      colours.set([r * alpha, g * alpha, b * alpha, 255 * alpha], k * 4); // premultiplied, as MapLibre blends
    }
    coloursDirty = true;
    redraw(colourLayer);
    if (reseed) {
      weigh();
      seed();
    }
    if (still) settle();
    else start();
    onDraw();
  }

  // ---- Streaks ----
  function weigh(): void {
    if (!lat) return;
    const l = lat;
    const { clientWidth: width, clientHeight: height } = map.getCanvas();
    const block = (gi: number, gj: number): [number, number] => [(gi / SPAWN) * l.nx - 0.5, (gj / SPAWN) * l.ny - 0.5];
    const screen = (gi: number, gj: number): { x: number; y: number } => map.project(cellLngLat(l, ...block(gi, gj)));
    spawn = new Float64Array(SPAWN * SPAWN);
    let total = 0;
    for (let gj = 0; gj < SPAWN; gj++) {
      for (let gi = 0; gi < SPAWN; gi++) {
        const c = screen(gi + 0.5, gj + 0.5);
        const shown = c.x >= 0 && c.x <= width && c.y >= 0 && c.y <= height;
        if (shown) {
          const a = screen(gi, gj);
          const e = screen(gi + 1, gj);
          const s = screen(gi, gj + 1);
          total += Math.abs((e.x - a.x) * (s.y - a.y) - (e.y - a.y) * (s.x - a.x));
        }
        spawn[gj * SPAWN + gi] = total;
      }
    }
  }

  function respawn(p: number): void {
    if (!lat) return;
    const total = spawn[spawn.length - 1] ?? 0;
    const pick = Math.random() * total;
    const k = total > 0 ? spawn.findIndex((c) => c > pick) : Math.floor(Math.random() * SPAWN * SPAWN);
    const x = (((k % SPAWN) + Math.random()) / SPAWN) * lat.nx - 0.5;
    const y = ((Math.floor(k / SPAWN) + Math.random()) / SPAWN) * lat.ny - 0.5;
    xs.fill(x, p * TRAIL, (p + 1) * TRAIL);
    ys.fill(y, p * TRAIL, (p + 1) * TRAIL);
    age[p] = 0;
    life[p] = 60 + Math.random() * 90;
  }

  function seed(): void {
    const { clientWidth, clientHeight } = map.getCanvas();
    count = Math.round(Math.min(5000, Math.max(700, (clientWidth * clientHeight) / 300)));
    xs = new Float32Array(count * TRAIL);
    ys = new Float32Array(count * TRAIL);
    age = new Float32Array(count);
    life = new Float32Array(count);
    speed = new Float32Array(count);
    segments = new Float32Array(count * (TRAIL - 1) * 6);
    for (let p = 0; p < count; p++) {
      respawn(p);
      age[p] = Math.random() * life[p]!; // not all at once
    }
  }

  function advance(): void {
    if (!grid) return;
    const { nx, ny, cell } = grid.lattice;
    const centre = map.getCenter();
    // Cells per frame, so that a streak moves at the same pace on screen at any zoom. The pace grows with the square
    // root of the speed: a breeze still flows and a gale stays on screen; the colour tells the speed.
    const pace = PACE * (metersPerPixel(centre.lat, map.getZoom(), 512) / cell);
    const prev = head;
    head = (head + 1) % TRAIL;
    for (let p = 0; p < count; p++) {
      if (age[p]! >= life[p]!) {
        respawn(p);
        continue;
      }
      const x = xs[p * TRAIL + prev]!;
      const y = ys[p * TRAIL + prev]!;
      const u = sample(grid.u, nx, ny, x, y);
      const v = sample(grid.v, nx, ny, x, y);
      const outside = x < -0.5 || y < -0.5 || x > nx - 0.5 || y > ny - 0.5;
      if (outside || !Number.isFinite(u) || !Number.isFinite(v)) {
        age[p] = life[p]!;
        xs[p * TRAIL + head] = x;
        ys[p * TRAIL + head] = y;
        continue;
      }
      const s = Math.hypot(u, v);
      const k = s > 0 ? pace / Math.sqrt(20 * s) : 0;
      xs[p * TRAIL + head] = x + u * k;
      ys[p * TRAIL + head] = y - v * k; // rows run south
      speed[p] = s;
      age[p]!++;
    }
  }

  // Each streak as TRAIL - 1 segments, bright at its head and fading to its tail, in and out over its life, and away
  // in a calm, where a streak would only be a dot.
  function build(): void {
    if (!grid) return;
    const { nx, ny } = grid.lattice;
    let o = 0;
    for (let p = 0; p < count; p++) {
      const a = age[p]!;
      const calm = Math.min(1, Math.max(0, (speed[p]! - 0.5) / 3));
      const fade = Math.min(1, a / 8, (life[p]! - a) / 8) * calm;
      for (let s = 0; s < TRAIL - 1; s++) {
        const from = p * TRAIL + ((head - s + TRAIL) % TRAIL);
        const to = p * TRAIL + ((head - s - 1 + TRAIL) % TRAIL);
        segments[o++] = (xs[from]! + 0.5) / nx;
        segments[o++] = (ys[from]! + 0.5) / ny;
        segments[o++] = (xs[to]! + 0.5) / nx;
        segments[o++] = (ys[to]! + 0.5) / ny;
        segments[o++] = fade * (1 - s / (TRAIL - 1)) ** 2;
        segments[o++] = fade * (1 - (s + 1) / (TRAIL - 1)) ** 2;
      }
    }
    segmentsDirty = true;
    redraw(flowLayer);
  }

  // The streaks step 60 times a second whatever the screen's rate: at 120 Hz they would go twice as fast, with
  // trails half as long. A tab coming back from the background catches up three steps at most.
  let last = 0;
  let owed = 0;
  function tick(now: number): void {
    raf = 0;
    if (!on || !grid) return;
    owed = Math.min(3, owed + (last ? (now - last) / (1000 / 60) : 1));
    last = now;
    if (owed >= 1) {
      for (; owed >= 1; owed--) advance();
      build();
    }
    raf = requestAnimationFrame(tick);
  }
  function start(): void {
    if (!on || !grid || raf) return;
    last = 0;
    raf = requestAnimationFrame(tick);
  }
  // Stopped, the streaks are drawn once, full length, and stay where they are.
  function settle(): void {
    for (let i = 0; i < TRAIL + 20; i++) advance();
    build();
  }

  let weighed = 0;
  map.on('move', () => {
    if (!on || Date.now() - weighed < 300) return;
    weighed = Date.now();
    weigh();
  });
  map.on('moveend', () => {
    if (!on) return;
    weigh();
    if (still) settle();
  });

  return {
    show,
    setOn(next) {
      on = next;
      for (const [layer, before] of [
        [colourLayer, 'overview-clusters'],
        [flowLayer, 'wind-field'],
      ] as const) {
        if (on && !map.getLayer(layer.id)) map.addLayer(layer, map.getLayer(before) ? before : undefined);
        else if (!on && map.getLayer(layer.id)) map.removeLayer(layer.id);
      }
      if (!on) {
        cancelAnimationFrame(raf);
        raf = 0;
      } else if (still) settle();
      else start();
    },
    get moving() {
      return !still;
    },
    setMoving(moving) {
      still = !moving;
      cancelAnimationFrame(raf);
      raf = 0;
      if (still) settle();
      else start();
    },
    at: (lon, lat) => (grid ? windAt(grid, lon, lat) : null),
    inView() {
      if (!grid) return null;
      const c = map.getCenter();
      const { clientWidth, clientHeight } = map.getCanvas();
      const [w, s, e, n] = flatViewBox(c.lng, c.lat, map.getZoom(), clientWidth, clientHeight, 1, 60);
      const [i0, j0] = cellOf(grid.lattice, w, n);
      const [i1, j1] = cellOf(grid.lattice, e, s);
      return summarize(grid, i0, j0, i1, j1);
    },
  };
}
