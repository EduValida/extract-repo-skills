import { useEffect, useRef } from "react";

const INK_RGB = [232 / 255, 228 / 255, 220 / 255];

const FULLSCREEN_VERT = `#version 300 es
in vec2 position;
out vec2 uv;
void main() { uv = position * 0.5 + 0.5; gl_Position = vec4(position, 0.0, 1.0); }
`;

function initFullscreenProgram(gl, fragSrc) {
  const compile = (type, src) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader) ?? "shader compile error");
    }
    return shader;
  };

  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, FULLSCREEN_VERT));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragSrc));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) ?? "program link error");
  }
  gl.useProgram(program);

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 3, -1, -1, 3]),
    gl.STATIC_DRAW,
  );
  const posLoc = gl.getAttribLocation(program, "position");
  gl.enableVertexAttribArray(posLoc);
  gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

  return { program, buffer };
}

// --- 1. RelayField (.tunnel-relay-field) -------------------------------------

const RELAY_FRAG = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform vec2 resolution;
uniform float now, time;
uniform int frontCount;
uniform float fronts[4];
uniform vec3 ink;
uniform sampler2D passed;

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) { v += a * noise(p); p = rot * p * 2.03 + 11.7; a *= 0.5; }
  return v;
}

void main() {
  float aspect = resolution.x / resolution.y;
  vec2 p = vec2(uv.x * aspect, uv.y);
  float warp = (fbm(vec2(p.y * 5.0 + time * 0.8, p.x * 2.0 - time * 0.4)) - 0.5) * 0.09;
  float x = uv.x * aspect + warp;
  float line = 0.0, glow = 0.0;
  for (int i = 0; i < 4; i++) {
    if (i >= frontCount) break;
    float dx = x - fronts[i] * aspect;
    line += exp(-dx * dx * 700.0) * 0.8;
    glow += exp(-abs(dx) * 6.0) * 0.2;
  }

  float stamp = texture(passed, vec2(clamp(uv.x + warp / aspect, 0.0, 1.0), 0.5)).r;
  float since = max(0.0, now - stamp);
  float burn = exp(-since * 0.9);
  float turbulence = fbm(vec2(p.x * 6.0 - time * 1.2, p.y * 6.0 + since * 3.0));
  float wake = burn * (0.35 + 0.65 * turbulence) * 0.2;
  float ember = exp(-since * 4.0) * 0.16;
  float hatch = step(0.55, fract((p.x + p.y + warp * 4.0) * 22.0)) * burn * 0.14;
  float lane = 1.0 - 0.5 * pow(abs(uv.y - 0.5) * 2.0, 2.0);

  float alpha = clamp((line + glow + wake + ember + hatch) * lane, 0.0, 1.0);
  color = vec4(ink * alpha, alpha);
}
`;

const RELAY_AFTERBURN_S = 6;

export function RelayField({ fronts, now, className }) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl2", {
      antialias: false,
      alpha: true,
      premultipliedAlpha: true,
      powerPreference: "low-power",
    });
    if (!gl) return;

    const { program, buffer } = initFullscreenProgram(gl, RELAY_FRAG);
    const loc = (name) => gl.getUniformLocation(program, name);
    const u = {
      resolution: loc("resolution"),
      now: loc("now"),
      time: loc("time"),
      frontCount: loc("frontCount"),
      fronts: loc("fronts"),
    };
    gl.uniform3fv(loc("ink"), INK_RGB);
    gl.clearColor(0, 0, 0, 0);

    const FAR_PAST = -1e6;
    const columns = new Float32Array(256).fill(FAR_PAST);
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, 256, 1, 0, gl.RED, gl.FLOAT, columns);
    gl.uniform1i(loc("passed"), 0);

    let lastNow = -Infinity;
    let lastStamp = FAR_PAST;
    const prevXByLeg = new Map();

    const stampFronts = (activeFronts, curNow) => {
      if (curNow < lastNow) {
        columns.fill(FAR_PAST);
        prevXByLeg.clear();
        lastStamp = FAR_PAST;
      }
      lastNow = curNow;

      for (const f of activeFronts) {
        const prevX = prevXByLeg.get(f.leg) ?? -Infinity;
        prevXByLeg.set(f.leg, f.x);
        for (let i = 0; i < 256; i++) {
          const cx = (i + 0.5) / 256;
          if (cx > prevX && cx <= f.x) {
            columns[i] = curNow;
            lastStamp = curNow;
          }
        }
      }
      for (const leg of prevXByLeg.keys()) {
        if (!activeFronts.some((f) => f.leg === leg)) prevXByLeg.delete(leg);
      }
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RED, gl.FLOAT, columns);
    };

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let sizeKey = "";
    const resize = () => {
      const w = Math.round(canvas.clientWidth * dpr);
      const h = Math.round(canvas.clientHeight * dpr);
      const key = `${w}x${h}`;
      if (sizeKey !== key) {
        sizeKey = key;
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
        gl.uniform2f(u.resolution, w, h);
      }
    };

    const t0 = performance.now();
    const frontArr = new Float32Array(4);
    let rafId = 0;

    const render = () => {
      rafId = 0;
      resize();
      const activeFronts = fronts.get().filter((f) => f.x >= 0);
      const curNow = now.get();
      stampFronts(activeFronts, curNow);

      const visible = activeFronts.length > 0 || curNow - lastStamp < RELAY_AFTERBURN_S;
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (visible) {
        const count = Math.min(activeFronts.length, 4);
        for (let i = 0; i < count; i++) frontArr[i] = activeFronts[i].x;
        gl.uniform1i(u.frontCount, count);
        gl.uniform1fv(u.fronts, frontArr);
        gl.uniform1f(u.now, curNow);
        gl.uniform1f(u.time, (performance.now() - t0) / 1000);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    };

    const schedule = () => {
      rafId ||= requestAnimationFrame(render);
    };

    const unsubs = [fronts.on("change", schedule), now.on("change", schedule)];
    const ro = new ResizeObserver(schedule);
    ro.observe(canvas);
    schedule();

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      for (const unsub of unsubs) unsub();
      ro.disconnect();
      gl.deleteProgram(program);
      gl.deleteBuffer(buffer);
      gl.deleteTexture(tex);
    };
  }, [fronts, now]);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}

// --- 2. CardField (.tunnel-card-field) ---------------------------------------

const CARD_FRAG = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform vec2 resolution;
uniform vec2 origin;
uniform float age, duration, time, mode;
uniform vec3 ink;

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) { v += a * noise(p); p = rot * p * 2.03 + 11.7; a *= 0.5; }
  return v;
}

void main() {
  float aspect = resolution.x / resolution.y;
  vec2 p = vec2(uv.x * aspect, uv.y);
  vec2 o = vec2(origin.x * aspect, origin.y);
  float t = clamp(age / duration, 0.0, 1.0);

  float warp = (fbm(vec2(p.y * 5.0 + time * 0.8, p.x * 2.0 - time * 0.4)) - 0.5) * 0.09;
  vec2 q = p + vec2(warp, 0.0);
  float d = distance(q, o);
  float turbulence = fbm(vec2(p.x * 6.0 - time * 1.2, p.y * 6.0 + age * 3.0));

  float field;
  if (mode < 0.5) {
    float radius = 0.35 + 0.9 * sqrt(t);
    float core = smoothstep(0.0, 0.04, t) * pow(1.0 - t, 1.8);
    field = core * pow(max(0.0, 1.0 - d / radius), 2.2) * 0.55;
  } else {
    float radius = 0.5 + 0.7 * sqrt(t);
    float fade = pow(1.0 - t, 1.6);
    field = fade * pow(max(0.0, 1.0 - d / radius), 2.0) * 0.8;
  }

  float hatch = step(0.55, fract((p.x + p.y + warp * 4.0) * 22.0)) * field * 0.35;
  float alpha = clamp(field * (0.35 + 0.65 * turbulence) * 0.5 + hatch, 0.0, 1.0);
  color = vec4(ink * alpha, alpha);
}
`;

export function CardField({ clock, at, origin, mode, className }) {
  const canvasRef = useRef(null);
  const timesKey = at.join(",");
  const duration = mode === "ember" ? 1.6 : 1.4;
  const ox = origin[0];
  const oy = origin[1];

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl2", {
      antialias: false,
      alpha: true,
      premultipliedAlpha: true,
      powerPreference: "low-power",
    });
    if (!gl) return;

    const { program, buffer } = initFullscreenProgram(gl, CARD_FRAG);
    const loc = (name) => gl.getUniformLocation(program, name);
    const u = {
      resolution: loc("resolution"),
      age: loc("age"),
      time: loc("time"),
    };
    gl.uniform3fv(loc("ink"), INK_RGB);
    gl.uniform2f(loc("origin"), ox, oy);
    gl.uniform1f(loc("duration"), duration);
    gl.uniform1f(loc("mode"), mode === "ember" ? 0 : 1);
    gl.clearColor(0, 0, 0, 0);

    const triggers = timesKey ? timesKey.split(",").map(Number) : [];
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let sizeKey = "";
    const resize = () => {
      const w = Math.round(canvas.clientWidth * dpr);
      const h = Math.round(canvas.clientHeight * dpr);
      const key = `${w}x${h}`;
      if (sizeKey !== key) {
        sizeKey = key;
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
        gl.uniform2f(u.resolution, w, h);
      }
    };

    const t0 = performance.now();
    let rafId = 0;

    const render = () => {
      rafId = 0;
      resize();
      const now = clock.get();
      let minAge = Infinity;
      for (const trigger of triggers) {
        const dt = now - trigger;
        if (dt >= 0 && dt < minAge) minAge = dt;
      }
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (minAge < duration) {
        gl.uniform1f(u.age, minAge);
        gl.uniform1f(u.time, (performance.now() - t0) / 1000);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    };

    const schedule = () => {
      rafId ||= requestAnimationFrame(render);
    };

    const unsub = clock.on("change", schedule);
    const ro = new ResizeObserver(schedule);
    ro.observe(canvas);
    schedule();

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      unsub();
      ro.disconnect();
      gl.deleteProgram(program);
      gl.deleteBuffer(buffer);
    };
  }, [clock, timesKey, ox, oy, mode, duration]);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}

// --- 3. GateField (.tunnel-gate-field) ---------------------------------------

const GATE_FRAG = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform vec2 resolution;
uniform float pixel;
uniform float borderX, entryY, top, bottom, fade;
uniform float ambient, push, approach, sinceCross;
uniform vec3 ink;
const float BOW = 4.5;

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) { v += a * noise(p); p = rot * p * 2.03 + 11.7; a *= 0.5; }
  return v;
}
float ridge(vec2 p) { return 1.0 - abs(2.0 * fbm(p) - 1.0); }
float bayer(vec2 p) {
  vec2 c = mod(floor(p), 4.0);
  int i = int(c.x) + int(c.y) * 4;
  int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
  return (float(m[i]) + 0.5) / 16.0;
}

void main() {
  vec2 device = vec2(uv.x, 1.0 - uv.y) * resolution;
  vec2 p = device / pixel;
  float dy = p.y - entryY, ady = abs(dy);

  float warble = (fbm(vec2(p.y * 0.05 + ambient * 0.35, ambient * 0.17)) - 0.5) * 2.2;
  float bow = push * BOW * exp(-dy * dy / 110.0);
  float front = sinceCross * 70.0;
  float pulse = sinceCross < 4.0 ? exp(-pow((ady - front) / 10.0, 2.0)) * exp(-sinceCross * 1.1) : 0.0;
  float x = p.x - borderX - warble - bow - pulse * 2.4;

  float near = exp(-ady / 28.0);
  float breath = 0.75 + 0.25 * sin(ambient * 0.9 + p.y * 0.02);
  float energy = (0.06 + 0.08 * near) * breath + approach * 0.35 * near + push * 1.3 * exp(-ady / 18.0) + pulse * 0.8;
  float flow = ridge(vec2(p.y * 0.08 - ambient * (0.9 + 2.0 * push), x * 0.3 + ambient * 0.25));
  float filaments = pow(flow, 5.0);
  float width = 0.45 + 0.9 * push + 0.4 * pulse;
  float core = exp(-x * x / width) * min(1.0, energy * 1.6);
  float halo = exp(-abs(x) / (2.2 + 4.0 * push + 2.0 * pulse)) * energy * (0.2 + 0.8 * filaments) * 0.55;

  vec2 cell = vec2(floor((p.x - borderX) * 0.5 - ambient * 9.0), floor(p.y * 0.5));
  float spark = step(0.985, hash(cell + floor(ambient * 12.0))) * push * exp(-ady / 12.0) * step(0.0, p.x - borderX) * exp(-(p.x - borderX) / 10.0);

  float ends = smoothstep(top, top + fade, p.y) * smoothstep(bottom, bottom - fade, p.y);
  float soft = clamp((halo + spark) * ends, 0.0, 1.0);
  float hard = clamp(core * ends, 0.0, 1.0);
  float printed = soft > 0.8 ? soft : step(bayer(device), soft * 1.2) * min(1.0, 0.3 + soft);
  float alpha = max(hard, mix(soft, printed, 0.6));
  color = vec4(ink * alpha, alpha);
}
`;

const GATE_HALF_WIDTH = 44;

export function GateField({ clock, touch, border, entryY, top, bottom }) {
  const canvasRef = useRef(null);
  const left = border - GATE_HALF_WIDTH;
  const height = bottom - top + 20;
  const offsetTop = top - 10;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl2", {
      antialias: false,
      alpha: true,
      premultipliedAlpha: true,
      powerPreference: "low-power",
    });
    if (!gl) return;

    let program, buffer;
    try {
      ({ program, buffer } = initFullscreenProgram(gl, GATE_FRAG));
    } catch (err) {
      console.warn(err);
      return;
    }

    const loc = (name) => gl.getUniformLocation(program, name);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(GATE_HALF_WIDTH * 2 * dpr);
    canvas.height = Math.round(height * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);

    gl.uniform2f(loc("resolution"), canvas.width, canvas.height);
    gl.uniform1f(loc("pixel"), dpr);
    gl.uniform3fv(loc("ink"), INK_RGB);
    gl.uniform1f(loc("borderX"), GATE_HALF_WIDTH);
    gl.uniform1f(loc("entryY"), entryY - offsetTop);
    gl.uniform1f(loc("top"), top - offsetTop);
    gl.uniform1f(loc("bottom"), bottom - offsetTop);
    gl.uniform1f(loc("fade"), Math.min(14, (bottom - top) * 0.22));

    const u = {
      ambient: loc("ambient"),
      push: loc("push"),
      approach: loc("approach"),
      sinceCross: loc("sinceCross"),
    };
    gl.clearColor(0, 0, 0, 0);

    const t0 = performance.now();
    let rafId = 0;

    const render = () => {
      rafId = 0;
      const { push, approach, sinceCross } = touch(clock.get());
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(u.ambient, (performance.now() - t0) / 1000);
      gl.uniform1f(u.push, push);
      gl.uniform1f(u.approach, approach);
      gl.uniform1f(u.sinceCross, sinceCross);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const schedule = () => {
      rafId ||= requestAnimationFrame(render);
    };

    const unsub = clock.on("change", schedule);
    schedule();

    return () => {
      unsub();
      if (rafId) cancelAnimationFrame(rafId);
      gl.deleteProgram(program);
      gl.deleteBuffer(buffer);
    };
  }, [clock, touch, border, entryY, top, bottom, height, offsetTop]);

  return (
    <canvas
      ref={canvasRef}
      className="tunnel-gate-field"
      style={{
        left,
        top: offsetTop,
        width: GATE_HALF_WIDTH * 2,
        height,
      }}
      aria-hidden="true"
    />
  );
}
