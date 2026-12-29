import type { UiStyle } from '../api.js';
import type { Paint } from './paint.js';
import {
  BOX_F,
  BOX_V,
  CELL,
  DUST_F,
  DUST_V,
  LAND_F,
  LAND_V,
  LINE_F,
  LINE_V,
  NODE_F,
  NODE_V,
  SHOCKS,
  SKY_F,
  SKY_V,
} from './shaders.js';

// The quest line as a place: a line that runs through a landscape, and a camera that flies along
// it. One engine draws five places, one for each style. Plain WebGL2, so the app carries no 3D
// library.

const COLS = 92;
const ROWS = 100;
/** How far ahead of the camera the lit end of the line runs. */
const HEAD = 27;
/** The order the shaders count the styles in. */
const LOOKS: readonly UiStyle[] = ['handheld', 'line', 'paper', 'neon', 'minimal'];
/** Handheld is drawn small and shown large: this many CSS pixels for each of its own. */
const PIXEL = 4;
const MOTES = 420;
/** The gap between two stops on the line. */
const STOP = 14;

type Vec3 = readonly [number, number, number];

/** One moment of a flight. */
export interface View {
  /** How far along the line the camera is. */
  readonly d: number;
  /** Seconds since the flight began. */
  readonly time: number;
  /** 0 to 1: widens the view and stretches the light into streaks. */
  readonly warp: number;
  /** 0 to 1: how near the end is; the sun grows with it. */
  readonly goal: number;
  /** 0 to 1: towards the page's own colour, so that words in front stay readable. */
  readonly fade: number;
  /** Moves the horizon, in half screens; below 0 is lower. */
  readonly low: number;
}

export interface World {
  render(view: View): void;
  /** Sends a ring out over the land from ahead of the camera. */
  shock(time: number): void;
  /** 1 is sharp; less is faster. */
  setQuality(quality: number): void;
  /** Gives the graphics memory back. */
  dispose(): void;
}

/** The way the line winds. LAND_V and LINE_V have the same formula. */
const path = (d: number): number => 9 * Math.sin(d * 0.021) + 5 * Math.sin(d * 0.047 + 1.3);
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** a * s + b * t */
const sum = (a: Vec3, s: number, b: Vec3, t: number): Vec3 => [
  a[0] * s + b[0] * t,
  a[1] * s + b[1] * t,
  a[2] * s + b[2] * t,
];
const unit = (v: Vec3): Vec3 => sum(v, 1 / (Math.hypot(...v) || 1), v, 0);

/** The camera's matrix, column by column as WebGL wants it. `low` shifts the whole picture. */
function lens(
  cam: Vec3,
  [right, up, fwd]: readonly [Vec3, Vec3, Vec3],
  fov: number,
  aspect: number,
  low: number,
): Float32Array {
  const near = 0.3;
  const far = 400;
  const f = 1 / Math.tan(fov / 2);
  const a = (far + near) / (near - far);
  const b = (2 * far * near) / (near - far);
  const back = sum(fwd, -1, fwd, 0);
  // Each row of the picture's matrix as [x, y, z, 1] of the world.
  const row = (axis: Vec3, scale: number, shift: number): readonly number[] => {
    const v = sum(axis, scale, back, shift);
    return [...v, -dot(v, cam)];
  };
  const x = row(right, f / aspect, 0);
  const y = row(up, f, -low);
  const z = row(back, a, 0).map((v, i) => (i === 3 ? v + b : v));
  const w = row(back, -1, 0);
  const out = new Float32Array(16);
  [x, y, z, w].forEach((r, i) => {
    r.forEach((v, c) => {
      out[c * 4 + i] = v;
    });
  });
  return out;
}

/** A box from -1..1 across and along, 0..1 up: position and normal for each corner. */
function boxMesh(): Float32Array {
  const faces: readonly (readonly [Vec3, Vec3, Vec3])[] = [
    [
      [1, 0, 0],
      [0, 0, 1],
      [0, 1, 0],
    ],
    [
      [-1, 0, 0],
      [0, 0, 1],
      [0, 1, 0],
    ],
    [
      [0, 0, 1],
      [1, 0, 0],
      [0, 1, 0],
    ],
    [
      [0, 0, -1],
      [1, 0, 0],
      [0, 1, 0],
    ],
    [
      [0, 1, 0],
      [1, 0, 0],
      [0, 0, 1],
    ],
  ];
  const corners = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, -1],
    [1, 1],
    [-1, 1],
  ] as const;
  return new Float32Array(
    faces.flatMap(([n, u, v]) =>
      corners.flatMap(([s, t]) => {
        const p = sum(n, 1, sum(u, s, v, t), 1);
        return [p[0], (p[1] + 1) / 2, p[2], ...n];
      }),
    ),
  );
}

/** A folded paper plane: two wings and the keel between them. */
function planeMesh(): Float32Array {
  const nose: Vec3 = [0, 0.2, 1];
  const parts: readonly (readonly [Vec3, Vec3, Vec3])[] = [
    [
      [-1, 0.35, -1],
      [-0.12, 0.2, -1],
      [-1, 1, 0],
    ],
    [
      [1, 0.35, -1],
      [0.12, 0.2, -1],
      [1, 1, 0],
    ],
    [
      [-0.12, 0.2, -1],
      [0, -0.35, -1],
      [-1, 0, 0],
    ],
    [
      [0.12, 0.2, -1],
      [0, -0.35, -1],
      [1, 0, 0],
    ],
  ];
  return new Float32Array(parts.flatMap(([b, c, n]) => [nose, b, c].flatMap((p) => [...p, ...n])));
}

interface Program {
  readonly p: WebGLProgram;
  readonly u: (name: string) => WebGLUniformLocation | null;
}

/** Null where the device has no graphics chip for it; the caller then shows its flat version. */
export function createWorld(canvas: HTMLCanvasElement, paint: Paint): World | null {
  const gl = canvas.getContext('webgl2', {
    antialias: true,
    // Drawn by the processor instead, it would stutter, and Android's emulator has crashed on it.
    failIfMajorPerformanceCaveat: true,
  });
  if (!gl) return null;

  const program = (vertex: string, fragment: string, names: readonly string[]): Program => {
    const p = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const s = gl.createShader(type);
      if (!s) throw new Error('no shader');
      gl.shaderSource(s, source);
      gl.compileShader(s);
      gl.attachShader(p, s);
      gl.deleteShader(s);
    }
    names.forEach((n, i) => {
      gl.bindAttribLocation(p, i, n);
    });
    gl.linkProgram(p);
    const at = new Map<string, WebGLUniformLocation | null>();
    return {
      p,
      u: (name) => {
        let u = at.get(name);
        if (u === undefined) at.set(name, (u = gl.getUniformLocation(p, name)));
        return u;
      },
    };
  };
  const buffer = (data: BufferSource, target: number = gl.ARRAY_BUFFER): void => {
    gl.bindBuffer(target, gl.createBuffer());
    gl.bufferData(target, data, gl.STATIC_DRAW);
  };
  const attribute = (i: number, size: number, stride = 0, offset = 0): void => {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride, offset);
  };
  const shape = (setup: () => void): WebGLVertexArrayObject => {
    const a = gl.createVertexArray();
    gl.bindVertexArray(a);
    setup();
    gl.bindVertexArray(null);
    return a;
  };

  const sky = program(SKY_V, SKY_F, ['a']);
  const land = program(LAND_V, LAND_F, ['a']);
  const line = program(LINE_V, LINE_F, ['a']);
  const node = program(NODE_V, NODE_F, ['a', 'i']);
  const box = program(BOX_V, BOX_F, ['a', 'n']);
  const dust = program(DUST_V, DUST_F, ['a']);
  // Asked for once, after all of them, so that the driver can build them side by side.
  for (const { p } of [sky, land, line, node, box, dust])
    if (!gl.getProgramParameter(p, gl.LINK_STATUS))
      throw new Error(gl.getProgramInfoLog(p) ?? 'shader');

  const quad = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
  const skyShape = shape(() => {
    buffer(quad);
    attribute(0, 2);
  });

  const ground: number[] = [];
  const index: number[] = [];
  for (let r = 0; r <= ROWS; r++) for (let c = 0; c <= COLS; c++) ground.push(c - COLS / 2, r);
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLS; c++) {
      const i = r * (COLS + 1) + c;
      index.push(i, i + 1, i + COLS + 1, i + 1, i + COLS + 2, i + COLS + 1);
    }
  const landShape = shape(() => {
    buffer(new Float32Array(ground));
    attribute(0, 2);
    buffer(new Uint16Array(index), gl.ELEMENT_ARRAY_BUFFER);
  });

  const strip = Array.from({ length: 201 }, (_, i) => [i * 0.8, -1, i * 0.8, 1]).flat();
  const lineShape = shape(() => {
    buffer(new Float32Array(strip));
    attribute(0, 2);
  });

  // A stop every so often, and every fifth one a goal.
  const stops = Array.from({ length: 60 }, (_, i) => [i * STOP, i % 5 === 4 ? 2 : 1, 0]);
  const nodeShape = shape(() => {
    buffer(quad);
    attribute(0, 2);
    buffer(new Float32Array(stops.flat()));
    attribute(1, 3);
    gl.vertexAttribDivisor(1, 1);
  });

  const mesh = (data: Float32Array<ArrayBuffer>) => ({
    count: data.length / 6,
    shape: shape(() => {
      buffer(data);
      attribute(0, 3, 24, 0);
      attribute(1, 3, 24, 12);
    }),
  });
  const cube = mesh(new Float32Array(boxMesh()));
  const plane = mesh(new Float32Array(planeMesh()));

  const motes = Array.from({ length: MOTES }, () => {
    const m = [Math.random(), Math.random(), Math.random(), Math.random()];
    return [...m, ...m];
  }).flat();
  const dustShape = shape(() => {
    buffer(new Float32Array(motes));
    attribute(0, 4);
  });

  const look = Math.max(0, LOOKS.indexOf(paint.look));
  const colours = Object.entries({
    uBg: paint.rgb(paint.bg),
    uInk: paint.rgb(paint.text),
    uAcc: paint.rgb(paint.accent),
    uNow: paint.rgb(paint.now),
    uRule: paint.rgb(paint.rule),
    uLift: paint.rgb(paint.lift),
  });
  canvas.style.imageRendering = look === 0 ? 'pixelated' : '';

  const shocks = new Float32Array(SHOCKS * 4);
  let shockAt = 0;
  let quality = 1;
  let at = 0;

  const resize = () => {
    const scale = look === 0 ? 1 / PIXEL : Math.min(devicePixelRatio || 1, 1.6) * quality;
    const w = Math.max(1, Math.round(canvas.clientWidth * scale));
    const h = Math.max(1, Math.round(canvas.clientHeight * scale));
    if (canvas.width === w && canvas.height === h) return;
    canvas.width = w;
    canvas.height = h;
  };

  return {
    setQuality(q) {
      quality = q;
    },
    shock(time) {
      const d = at + 34;
      shocks.set([path(d), d, time, 1], shockAt * 4);
      shockAt = (shockAt + 1) % SHOCKS;
    },
    dispose() {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
    render({ d, time, warp, goal, fade, low }) {
      resize();
      at = d;
      const { width: w, height: h } = canvas;
      const aspect = w / h;
      gl.viewport(0, 0, w, h);
      const tall = aspect < 0.8;
      const fov = (tall ? 1.25 : 0.95) + warp * 0.75;
      const x = path(d);
      const ahead = path(d + 22);
      const cam: Vec3 = [x + 3.2, 6.2 - warp * 2.6, -d];
      const target: Vec3 = [mix(ahead, x, 0.35) + 1.5, 5.5 + warp, -d - 24];
      const fwd = unit(sum(target, 1, cam, -1));
      // It leans into the bends.
      const roll = -(path(d + 30) - 2 * path(d + 15) + x) * 0.012;
      const flat = unit(cross(fwd, [0, 1, 0]));
      const upright = cross(flat, fwd);
      const right = sum(flat, Math.cos(roll), upright, Math.sin(roll));
      const up = sum(upright, Math.cos(roll), flat, -Math.sin(roll));
      const vp = lens(cam, [right, up, fwd], fov, aspect, low);

      const begin = (prog: Program) => {
        gl.useProgram(prog.p);
        gl.uniformMatrix4fv(prog.u('uVP'), false, vp);
        gl.uniform1i(prog.u('uLook'), look);
        gl.uniform1f(prog.u('uDark'), paint.dark ? 1 : 0);
        gl.uniform1f(prog.u('uTime'), time);
        gl.uniform1f(prog.u('uFade'), fade);
        gl.uniform1f(prog.u('uLit'), d + HEAD);
        gl.uniform3fv(prog.u('uCam'), cam);
        for (const [name, c] of colours) gl.uniform3fv(prog.u(name), c);
      };

      // The sun sits far ahead on the horizon.
      const far = [cam[0] + 34, cam[1] + 26 + goal * 16, cam[2] - 300, 1];
      const onScreen = (row: number) => far.reduce((s, v, c) => s + v * (vp[c * 4 + row] ?? 0), 0);
      const depth = onScreen(3);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      begin(sky);
      gl.uniform2f(sky.u('uRes'), w, h);
      gl.uniform2f(sky.u('uSun'), onScreen(0) / depth, onScreen(1) / depth);
      gl.uniform1f(
        sky.u('uSunR'),
        mix(tall ? 0.2 : 0.3, tall ? 0.5 : 0.8, goal) * (1 + warp * 0.5),
      );
      gl.bindVertexArray(skyShape);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.enable(gl.DEPTH_TEST);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      begin(land);
      // The ground moves in whole squares, or its hills would shimmer.
      gl.uniform2f(land.u('uOrg'), Math.round(x / CELL) * CELL, (Math.floor(d / CELL) - 2) * CELL);
      gl.uniform4fv(land.u('uShock'), shocks);
      gl.bindVertexArray(landShape);
      gl.drawElements(gl.TRIANGLES, index.length, gl.UNSIGNED_SHORT, 0);

      // The city or the trees, for the three styles that have them.
      if (look === 0 || look === 1 || look === 3) {
        begin(box);
        gl.uniform1f(box.u('uRow'), Math.floor(d / (look === 0 ? 6 : 8)));
        gl.uniform1f(box.u('uRun'), 0);
        gl.bindVertexArray(cube.shape);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, cube.count, look === 0 ? 120 : 108);
      }

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      begin(line);
      gl.uniform1f(line.u('uFrom'), Math.floor(d / 0.8) * 0.8);
      gl.bindVertexArray(lineShape);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, strip.length / 2);

      begin(node);
      gl.uniform3fv(node.u('uR'), right);
      gl.uniform3fv(node.u('uU'), up);
      gl.bindVertexArray(nodeShape);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, stops.length);

      // What runs ahead on the line: a train, a hopping block, a car or a paper plane.
      if (look !== 4) {
        gl.depthMask(true);
        const runner = look === 2 ? plane : cube;
        begin(box);
        gl.uniform1f(box.u('uRun'), 1);
        gl.bindVertexArray(runner.shape);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, runner.count, look === 1 ? 3 : 1);
        gl.depthMask(false);
      }

      begin(dust);
      gl.uniform1f(dust.u('uCx'), x);
      gl.uniform1f(dust.u('uWarp'), warp);
      gl.uniform1f(dust.u('uLen'), 3 + warp * 26);
      gl.bindVertexArray(dustShape);
      gl.drawArrays(gl.LINES, 0, MOTES * 2);
      gl.depthMask(true);
      gl.bindVertexArray(null);
    },
  };
}
