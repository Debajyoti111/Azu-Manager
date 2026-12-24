// The landscape behind the page: the mountains and sun of the app's project covers, with the
// quest line running through them. Scrolling flies the camera along the line. Plain WebGL2, so
// the page needs no library.

const CELL = 1.7;
const COLS = 92;
const ROWS = 128;
/** How far ahead of the camera the lit end of the line runs. */
const HEAD = 15;
const SHOCKS = 4;

const NOISE = `
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
float path(float d){return 9.*sin(d*.021)+5.*sin(d*.047+1.3);}
`;

const SKY_V = `#version 300 es
in vec2 a;out vec2 uv;void main(){uv=a;gl_Position=vec4(a,1.,1.);}`;

const SKY_F = `#version 300 es
precision highp float;in vec2 uv;out vec4 o;
uniform vec2 uRes,uSun;uniform float uTime,uSunR,uGlow,uDim,uWarp;
${NOISE}
void main(){
  float asp=uRes.x/uRes.y;vec2 p=vec2(uv.x*asp,uv.y);
  vec2 s=vec2(uSun.x*asp,uSun.y);
  float h=uv.y-uSun.y;
  vec3 top=vec3(.027,.024,.059),mid=vec3(.13,.05,.24),low=vec3(.42,.09,.40);
  vec3 c=mix(low,mid,smoothstep(-.05,.42,h));c=mix(c,top,smoothstep(.22,1.15,h));
  c=mix(top,c,uGlow);
  float d=length(p-s);
  c+=vec3(1.,.24,.72)*exp(-d*2.1/(.35+uSunR))*.34*uGlow;
  // Stars, thinner towards the horizon.
  vec2 g=p*34.;vec2 id=floor(g);float r=hash(id);
  vec2 q=fract(g)-.5-(vec2(hash(id+3.),hash(id+7.))-.5)*.7;
  float tw=.6+.4*sin(uTime*(1.+r*3.)+r*40.);
  c+=vec3(.8,.9,1.)*smoothstep(.055*(r+.35),0.,length(q))*step(.72,r)*tw*smoothstep(.12,.7,h)*.9;
  float edge=fwidth(d)*1.5;
  float disc=smoothstep(uSunR+edge,uSunR-edge,d);
  float g2=clamp((p.y-s.y)/uSunR*.5+.5,0.,1.);
  vec3 sun=mix(vec3(.55,.09,.52),vec3(1.,.25,.72),smoothstep(.0,.55,g2));
  sun=mix(sun,vec3(1.,.72,.45),smoothstep(.6,1.15,g2));
  c=mix(c,sun,disc);
  c+=vec3(.37,.95,1.)*uWarp*.10;
  o=vec4(c*uDim,1.);
}`;

const LAND_V = `#version 300 es
in vec2 a;uniform mat4 uVP;uniform vec2 uOrg;uniform vec3 uCam;uniform vec4 uShock[${SHOCKS}];uniform float uTime;
out vec3 vP;out vec2 vG;out float vS;
${NOISE}
void main(){
  float x=uOrg.x+a.x*${CELL.toFixed(2)};float d=uOrg.y+a.y*${CELL.toFixed(2)};
  float dx=abs(x-path(d));
  float v=smoothstep(3.5,30.,dx);
  float n=noise(vec2(x,d)*.075),m=noise(vec2(x,d)*.21+9.),k=noise(vec2(x,d)*.028+4.);
  float y=v*(1.5+26.*pow(n,1.9)*(.35+k*1.1)+4.*m)+(1.-v)*.35*m-.4;
  float s=0.;
  for(int i=0;i<${SHOCKS};i++){float age=uTime-uShock[i].z;
    if(uShock[i].w>0.&&age<3.5){float r=length(vec2(x-uShock[i].x,d-uShock[i].y))-age*46.;
      float w=exp(-r*r*.035)*exp(-age*1.15)*uShock[i].w;y+=w*5.5;s+=w;}}
  vP=vec3(x,y,-d);vG=a;vS=s;gl_Position=uVP*vec4(vP,1.);
}`;

const LAND_F = `#version 300 es
precision highp float;in vec3 vP;in vec2 vG;in float vS;out vec4 o;
uniform vec3 uCam,uFog;uniform float uLit,uDim,uTime;uniform vec2 uPt;
${NOISE}
void main(){
  vec3 n=normalize(cross(dFdx(vP),dFdy(vP)));
  if(n.y<0.)n=-n;
  float d=-vP.z;
  float l=.5+.5*dot(n,normalize(vec3(-.75,.45,.35)));
  float hgt=clamp(vP.y/22.,0.,1.);
  vec3 c=mix(vec3(.045,.035,.12),vec3(.36,.17,.62),hgt*1.15);
  c*=.35+l*1.05;
  // Edges of the facets.
  vec2 f=abs(fract(vG-.5)-.5)/fwidth(vG);float e=1.-min(min(f.x,f.y),1.);
  float dg=abs(fract(vG.x+vG.y-.5)-.5)/fwidth(vG.x+vG.y);e=max(e,1.-min(dg,1.));
  float px=vP.x-path(d);
  float near=exp(-abs(px)*.085);
  float lit=smoothstep(uLit+1.,uLit-6.,d);
  vec3 line=mix(vec3(.30,.20,.62),vec3(.37,.95,1.),near*lit);
  float dist=length(vP-uCam);
  c+=line*e*(.10+near*.42*(.35+lit))*exp(-dist*.017);
  float hov=exp(-length(vec2(vP.x,d)-uPt)*.16);
  c+=(vec3(1.,.37,.82)*e*.9+vec3(.2,.05,.2))*hov*exp(-dist*.012);
  c+=vec3(.37,.95,1.)*near*lit*.055;
  c+=mix(vec3(1.,.37,.82),vec3(.37,.95,1.),.5+.5*sin(d*.2))*clamp(vS,0.,1.5)*(.22+e*.9);
  c=mix(uFog,c,exp(-pow(dist*.0088,2.2)));
  o=vec4(c*uDim,1.);
}`;

const LINE_V = `#version 300 es
in vec2 a;uniform mat4 uVP;uniform float uFrom,uTime;out vec2 v;
${NOISE}
void main(){float d=uFrom+a.x;float x=path(d);
  vec2 t=normalize(vec2(path(d+.5)-path(d-.5),1.));
  vec2 p=vec2(x,d)+vec2(t.y,-t.x)*a.y*1.5;
  v=vec2(d,a.y);gl_Position=uVP*vec4(p.x,.62,-p.y,1.);}`;

const LINE_F = `#version 300 es
precision highp float;in vec2 v;out vec4 o;uniform float uLit,uTime,uDim,uFade;uniform vec3 uCam;
void main(){float y=abs(v.y);float lit=smoothstep(uLit+.4,uLit-.4,v.x);
  float core=smoothstep(.16,.07,y),glow=exp(-y*5.5);
  float pulse=pow(.5+.5*sin(v.x*.32-uTime*5.),14.);
  vec3 on=vec3(.37,.95,1.)*(core*1.15+glow*(.55+pulse*.9))+vec3(1.)*core*pulse*.8;
  vec3 off=vec3(.36,.32,.78)*(core*.75+glow*.14);
  float head=exp(-pow((v.x-uLit)*.55,2.));
  vec3 c=mix(off,on,lit)+vec3(.9,1.,1.)*head*glow*2.2;
  c*=exp(-max(0.,v.x+uCam.z-70.)*.014)*smoothstep(1.,6.,v.x+uCam.z);
  o=vec4(c*uDim,0.);}`;

const NODE_V = `#version 300 es
in vec2 a;in vec3 i;uniform mat4 uVP;uniform vec3 uCam,uR,uU;uniform float uTime,uLit;out vec2 v;out float lit;out float kind;
${NOISE}
void main(){kind=i.y;lit=step(i.x,uLit+.5);
  float pop=lit*exp(-max(0.,uLit-i.x)*.12);
  float s=(kind>1.5?3.4:1.9)*(1.+pop*.55);
  vec3 c=vec3(path(i.x),.62+s*.62+sin(uTime*1.4+i.x)*.14,-i.x);
  vec3 p=c+(uR*a.x+uU*a.y)*s*1.6;v=a*1.6;gl_Position=uVP*vec4(p,1.);}`;

const NODE_F = `#version 300 es
precision highp float;in vec2 v;in float lit;in float kind;out vec4 o;uniform float uDim;
float seg(vec2 p,vec2 a,vec2 b){vec2 q=p-a,e=b-a;return length(q-e*clamp(dot(q,e)/dot(e,e),0.,1.));}
void main(){float d=abs(v.x)+abs(v.y)-.62;float w=fwidth(d);
  vec3 on=kind>1.5?vec3(1.,.77,.42):vec3(.37,.95,1.),off=vec3(.42,.38,.86);
  vec3 col=mix(off,on,lit);
  float fill=smoothstep(w,-w,d),ring=smoothstep(.06+w,.06-w,abs(d));
  float tick=min(seg(v,vec2(-.2,0.),vec2(-.05,-.16)),seg(v,vec2(-.05,-.16),vec2(.24,.16)));
  float t=smoothstep(.065+w,.065-w,tick)*lit;
  vec3 c=col*ring+mix(vec3(.07,.06,.17),col,lit)*fill;c=mix(c,vec3(.03,.03,.07),t);
  float a=max(fill,ring);
  c+=col*exp(-max(d,0.)*4.6)*(.12+.5*lit)*(1.-fill);
  o=vec4(c*uDim,a);}`;

const DUST_V = `#version 300 es
in vec4 a;uniform mat4 uVP;uniform vec3 uCam;uniform float uTime,uLen,uCx;out float v;out float tone;
void main(){float span=130.;float d=-uCam.z+mod(a.z*span-(-uCam.z)-uTime*(1.2+a.w*2.),span)-4.;
  float x=uCx+(a.x-.5)*90.;float y=1.+a.y*a.y*34.;
  float e=float(gl_VertexID&1);
  v=(1.-e)*smoothstep(0.,14.,d+uCam.z)*smoothstep(126.,70.,d+uCam.z);tone=a.w;
  gl_Position=uVP*vec4(x,y,-(d+e*uLen),1.);}`;
const DUST_F = `#version 300 es
precision mediump float;in float v;in float tone;out vec4 o;uniform float uDim;
void main(){vec3 c=tone<.6?vec3(.37,.95,1.):tone<.9?vec3(1.,.37,.82):vec3(1.,.77,.42);o=vec4(c*v*uDim,0.);}`;

const path = (d) => 9 * Math.sin(d * 0.021) + 5 * Math.sin(d * 0.047 + 1.3);

function perspective(fov, aspect, near, far) {
  const f = 1 / Math.tan(fov / 2);
  const n = 1 / (near - far);
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * n, -1, 0, 0, 2 * far * near * n, 0];
}
function times(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
  return o;
}
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (v) => {
  const l = Math.hypot(...v) || 1;
  return v.map((x) => x / l);
};
const mix = (a, b, t) => a + (b - a) * t;

/** Returns null where WebGL2 is missing; the page then keeps its painted background. */
export function createWorld(canvas) {
  const gl = canvas.getContext('webgl2', {
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
  });
  if (!gl) return null;

  const program = (v, f, names) => {
    const p = gl.createProgram();
    for (const [type, src] of [
      [gl.VERTEX_SHADER, v],
      [gl.FRAGMENT_SHADER, f],
    ]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    names.forEach((n, i) => gl.bindAttribLocation(p, i, n));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const cache = {};
    return { p, u: (n) => (cache[n] ??= gl.getUniformLocation(p, n)) };
  };
  const buffer = (data, target = gl.ARRAY_BUFFER) => {
    const b = gl.createBuffer();
    gl.bindBuffer(target, b);
    gl.bufferData(target, data, gl.STATIC_DRAW);
    return b;
  };
  const vao = (setup) => {
    const a = gl.createVertexArray();
    gl.bindVertexArray(a);
    setup();
    gl.bindVertexArray(null);
    return a;
  };
  const attr = (i, size, stride = 0, offset = 0) => {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride, offset);
  };

  const quad = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
  const sky = program(SKY_V, SKY_F, ['a']);
  const skyVao = vao(() => {
    buffer(quad);
    attr(0, 2);
  });

  const land = program(LAND_V, LAND_F, ['a']);
  const verts = [];
  const index = [];
  for (let r = 0; r <= ROWS; r++) for (let c = 0; c <= COLS; c++) verts.push(c - COLS / 2, r);
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLS; c++) {
      const i = r * (COLS + 1) + c;
      index.push(i, i + 1, i + COLS + 1, i + 1, i + COLS + 2, i + COLS + 1);
    }
  const landVao = vao(() => {
    buffer(new Float32Array(verts));
    attr(0, 2);
    buffer(new Uint16Array(index), gl.ELEMENT_ARRAY_BUFFER);
  });

  const line = program(LINE_V, LINE_F, ['a']);
  const strip = [];
  for (let i = 0; i <= 260; i++) strip.push(i * 0.8, -1, i * 0.8, 1);
  const lineVao = vao(() => {
    buffer(new Float32Array(strip));
    attr(0, 2);
  });

  const node = program(NODE_V, NODE_F, ['a', 'i']);
  let nodeCount = 0;
  let nodeBuf = null;
  const nodeVao = vao(() => {
    buffer(quad);
    attr(0, 2);
    nodeBuf = buffer(new Float32Array(3));
    attr(1, 3);
    gl.vertexAttribDivisor(1, 1);
  });

  const dust = program(DUST_V, DUST_F, ['a']);
  const DUST = 420;
  const motes = [];
  for (let i = 0; i < DUST; i++) {
    const m = [Math.random(), Math.random(), Math.random(), Math.random()];
    motes.push(...m, ...m);
  }
  const dustVao = vao(() => {
    buffer(new Float32Array(motes));
    attr(0, 4);
  });

  const shocks = new Float32Array(SHOCKS * 4);
  let shockAt = 0;
  let quality = 1;
  let cam = null;
  let inverse = null;

  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 1.6) * quality;
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  }

  /** The point of the ground under a screen position (-1..1), or null above the horizon. */
  function ground(nx, ny) {
    if (!inverse) return null;
    const { right, up, fwd, tan, aspect } = inverse;
    const dir = [0, 1, 2].map((k) => fwd[k] + right[k] * nx * tan * aspect + up[k] * ny * tan);
    if (dir[1] > -0.02) return null;
    const t = Math.min(cam[1] / -dir[1], 110);
    return [cam[0] + dir[0] * t, -(cam[2] + dir[2] * t)];
  }

  return {
    /** Stops on the line: [distance, 1 for a stop or 2 for the goal]. */
    setStops(stops) {
      nodeCount = stops.length;
      gl.bindBuffer(gl.ARRAY_BUFFER, nodeBuf);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array(stops.flatMap(([d, kind]) => [d, kind, 0])),
        gl.STATIC_DRAW,
      );
    },
    setQuality(q) {
      quality = q;
    },
    /** A ring that runs out over the land from a screen position (-1..1). */
    shock(nx, ny, time, power = 1) {
      const at = ground(nx, ny) ?? [cam ? cam[0] : 0, cam ? -cam[2] + 34 : 34];
      shocks.set([at[0], at[1], time, power], shockAt * 4);
      shockAt = (shockAt + 1) % SHOCKS;
    },
    /**
     * s: d (distance flown), time, px/py (pointer -1..1), warp 0..1, speed, sun 0..1 (how near
     * the goal), dim 0..1, shift (moves the horizon's centre, -1..1).
     */
    render(s) {
      resize();
      const w = canvas.width;
      const h = canvas.height;
      const aspect = w / h;
      gl.viewport(0, 0, w, h);
      const tall = aspect < 0.8;
      const fov = (tall ? 1.25 : 0.95) + s.warp * 0.75;
      const x = path(s.d);
      const ahead = path(s.d + 22);
      const bend = (path(s.d + 30) - 2 * path(s.d + 15) + x) * 0.012;
      cam = [x + s.px * 1.6, 5.4 + s.py * 1.1 - s.warp * 2.2, -s.d];
      const target = [mix(ahead, x, 0.35) + s.px * 5, 5.5 + s.py * 2.4 + s.warp, -s.d - 24];
      const fwd = unit(target.map((v, i) => v - cam[i]));
      const roll = -bend + s.px * -0.025;
      const right0 = unit(cross(fwd, [0, 1, 0]));
      const up0 = cross(right0, fwd);
      const cr = Math.cos(roll);
      const sr = Math.sin(roll);
      const right = right0.map((v, i) => v * cr + up0[i] * sr);
      const up = up0.map((v, i) => v * cr - right0[i] * sr);
      const dot = (a) => -(a[0] * cam[0] + a[1] * cam[1] + a[2] * cam[2]);
      const view = [
        ...[right[0], up[0], -fwd[0], 0],
        ...[right[1], up[1], -fwd[1], 0],
        ...[right[2], up[2], -fwd[2], 0],
        ...[dot(right), dot(up), -dot(fwd), 1],
      ];
      const proj = perspective(fov, aspect, 0.3, 400);
      proj[8] = -s.shift;
      const vp = new Float32Array(times(proj, view));
      const tan = Math.tan(fov / 2);
      inverse = { right, up, fwd, tan, aspect };

      // The sun sits far ahead on the horizon.
      const far = [
        cam[0] + (s.sunX ?? 0) * 100,
        cam[1] + 6 + s.sun * 12 + (s.lift ?? 0) * 60,
        cam[2] - 300,
      ];
      const clip = [0, 1, 3].map(
        (r) => vp[r] * far[0] + vp[4 + r] * far[1] + vp[8 + r] * far[2] + vp[12 + r],
      );
      const sun = [clip[0] / clip[2], clip[1] / clip[2]];
      const sunR = mix(tall ? 0.24 : 0.36, tall ? 0.62 : 0.98, s.sun) * (1 + s.warp * 0.5);

      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.useProgram(sky.p);
      gl.uniform2f(sky.u('uRes'), w, h);
      gl.uniform2f(sky.u('uSun'), sun[0], sun[1]);
      gl.uniform1f(sky.u('uTime'), s.time);
      gl.uniform1f(sky.u('uSunR'), sunR);
      gl.uniform1f(sky.u('uGlow'), 0.85 + s.sun * 0.5);
      gl.uniform1f(sky.u('uDim'), s.dim);
      gl.uniform1f(sky.u('uWarp'), s.warp);
      gl.bindVertexArray(skyVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.enable(gl.DEPTH_TEST);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      const lit = s.d + HEAD;
      gl.useProgram(land.p);
      gl.uniformMatrix4fv(land.u('uVP'), false, vp);
      gl.uniform2f(
        land.u('uOrg'),
        Math.round(x / CELL) * CELL,
        (Math.floor(s.d / CELL) - 2) * CELL,
      );
      gl.uniform3fv(land.u('uCam'), cam);
      gl.uniform3f(land.u('uFog'), 0.2 + s.sun * 0.14, 0.055, 0.27 + s.sun * 0.06);
      gl.uniform4fv(land.u('uShock'), shocks);
      gl.uniform1f(land.u('uTime'), s.time);
      gl.uniform1f(land.u('uLit'), lit);
      gl.uniform1f(land.u('uDim'), s.dim);
      const pt = s.hover ? ground(s.px, s.py) : null;
      gl.uniform2f(land.u('uPt'), pt ? pt[0] : 1e4, pt ? pt[1] : 1e4);
      gl.bindVertexArray(landVao);
      gl.drawElements(gl.TRIANGLES, index.length, gl.UNSIGNED_SHORT, 0);

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.useProgram(line.p);
      gl.uniformMatrix4fv(line.u('uVP'), false, vp);
      gl.uniform1f(line.u('uFrom'), Math.floor(s.d / 0.8) * 0.8);
      gl.uniform1f(line.u('uLit'), lit);
      gl.uniform1f(line.u('uTime'), s.time);
      gl.uniform1f(line.u('uDim'), s.dim);
      gl.uniform3fv(line.u('uCam'), cam);
      gl.bindVertexArray(lineVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, strip.length / 2);

      if (nodeCount) {
        gl.useProgram(node.p);
        gl.uniformMatrix4fv(node.u('uVP'), false, vp);
        gl.uniform3fv(node.u('uR'), right);
        gl.uniform3fv(node.u('uU'), up);
        gl.uniform1f(node.u('uTime'), s.time);
        gl.uniform1f(node.u('uLit'), lit);
        gl.uniform1f(node.u('uDim'), s.dim);
        gl.bindVertexArray(nodeVao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nodeCount);
      }

      gl.useProgram(dust.p);
      gl.uniformMatrix4fv(dust.u('uVP'), false, vp);
      gl.uniform3fv(dust.u('uCam'), cam);
      gl.uniform1f(dust.u('uTime'), s.time);
      gl.uniform1f(dust.u('uCx'), x);
      gl.uniform1f(dust.u('uLen'), 0.14 + Math.min(s.speed, 1) * 9 + s.warp * 26);
      gl.uniform1f(dust.u('uDim'), s.dim * (0.75 + s.warp));
      gl.bindVertexArray(dustVao);
      gl.drawArrays(gl.LINES, 0, DUST * 2);
      gl.depthMask(true);
      gl.bindVertexArray(null);
    },
  };
}
