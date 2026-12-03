import { useEffect, useId, useLayoutEffect, useMemo, useRef } from "react";
import {
  ABSORPTION,
  CHOOSE_LEAD_TIME,
  DEFAULT_EASE,
  FLIGHT_TUNING,
  GATE_BOW_PX,
  buildPulseMoments,
  clamp01,
  easeOutCubic,
  membraneTouchBell,
  packetPosition,
  reelAnchor,
  reelPosition,
  smoothstep01,
  wrapDelta,
} from "./timeline.js";

// --- Shared palette & math ---------------------------------------------------

const lerpRgb = (a, b, t) =>
  `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(", ")})`;

const COLORS = {
  field: (t) => lerpRgb([140, 136, 130], [236, 233, 228], t),
  pop: ["#e8e4dc", "#9a948c"],
  dot: "#ddd8d0",
};

// --- 1. SignalPulse (SVG trail + border reflection + gather/absorb) ----------

const DOT_SIZE = 4;
const TRAIL_DECAY_MS = 300;
const TRAIL_SEGMENTS = 256;
const trailOpacity = (ageMs) => 0.7 * (1 - clamp01(ageMs / TRAIL_DECAY_MS)) ** 1.7;

export function SignalPulse({
  d,
  clock,
  duration,
  delay,
  reflection,
  underlayMask,
  ease = DEFAULT_EASE,
}) {
  const dotRef = useRef(null);
  const ringRef = useRef(null);
  const segRefs = useRef([]);
  const reflPathRef = useRef(null);
  const reflGradRef = useRef(null);
  const reflStrength = reflection?.strength ?? 0.6;
  const gradId = useId();

  useEffect(() => {
    const dot = dotRef.current;
    const ring = ringRef.current;
    if (!dot || !ring) return;

    const svgPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
    svgPath.setAttribute("d", d);
    const totalLen = svgPath.getTotalLength();
    const pointAt = (u) => svgPath.getPointAtLength(totalLen * u);
    const endPt = pointAt(1);
    dot.setAttribute("cx", String(endPt.x));
    dot.setAttribute("cy", String(endPt.y));

    const reflPath = reflPathRef.current;
    const reflGrad = reflGradRef.current;
    let lastTransform = "";
    let lastReflOpacity = -1;

    const updateReflection = (pt, intensity) => {
      if (!reflPath || !reflGrad) return;
      const tr = `translate(${pt.x} ${pt.y})`;
      if (tr !== lastTransform && intensity > 0) {
        reflGrad.setAttribute("gradientTransform", tr);
        lastTransform = tr;
      }
      if (intensity !== lastReflOpacity) {
        reflPath.setAttribute("opacity", String(intensity * reflStrength));
        lastReflOpacity = intensity;
      }
    };

    const moments = buildPulseMoments(duration, ABSORPTION.duration).moments;
    const gatherMs = moments.gather.end;
    const flightMs = moments.flight.end - moments.flight.start;
    const absorbMs = moments.absorption.end - moments.absorption.start;
    const sendMs = delay + gatherMs;

    let nextSeg = 0;
    let lastClock = -Infinity;
    const hitTimes = new Float64Array(TRAIL_SEGMENTS).fill(-Infinity);

    const segArrivalMs = Array.from({ length: TRAIL_SEGMENTS }, (_, idx) => {
      const startLen = (totalLen * idx) / TRAIL_SEGMENTS;
      const stepLen = totalLen / TRAIL_SEGMENTS / 3;
      const pts = Array.from({ length: 4 }, (_, k) =>
        svgPath.getPointAtLength(Math.min(totalLen, startLen + k * stepLen)),
      );
      segRefs.current[idx]?.setAttribute(
        "d",
        pts.map((p, k) => `${k ? "L" : "M"}${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(""),
      );
      return flightMs * ease.inverse((idx + 0.5) / TRAIL_SEGMENTS);
    });

    const prevOpacities = new Float64Array(TRAIL_SEGMENTS);

    const hideAll = () => {
      dot.setAttribute("r", "0");
      ring.setAttribute("r", "0");
      ring.setAttribute("opacity", "0");
      updateReflection(endPt, 0);
    };

    const updateTrail = (nowMs, sinceSend) => {
      while (nextSeg < TRAIL_SEGMENTS && sinceSend >= segArrivalMs[nextSeg]) {
        hitTimes[nextSeg] = sendMs + segArrivalMs[nextSeg];
        nextSeg++;
      }
      for (let i = 0; i < TRAIL_SEGMENTS; i++) {
        const op = trailOpacity(nowMs - hitTimes[i]);
        if (op === prevOpacities[i]) continue;
        prevOpacities[i] = op;
        const el = segRefs.current[i];
        if (!el) continue;
        if (op === 0) {
          el.setAttribute("visibility", "hidden");
        } else {
          el.removeAttribute("visibility");
          el.setAttribute("stroke-opacity", op.toFixed(3));
        }
      }
    };

    const onTick = (nowMs) => {
      if (nowMs < lastClock) {
        nextSeg = 0;
        hitTimes.fill(-Infinity);
      }
      lastClock = nowMs;
      const sinceSend = nowMs - sendMs;
      updateTrail(nowMs, sinceSend);

      if (sinceSend < -gatherMs) {
        hideAll();
        return;
      }
      if (sinceSend < 0) {
        const u = easeOutCubic((sinceSend + gatherMs) / gatherMs);
        const startPt = pointAt(0);
        updateReflection(startPt, u ** 1.5);
        dot.setAttribute("r", "0");
        ring.setAttribute("cx", String(startPt.x));
        ring.setAttribute("cy", String(startPt.y));
        ring.setAttribute("r", String(DOT_SIZE + 14 * (1 - u)));
        ring.setAttribute("opacity", String(0.5 * Math.sin(u * Math.PI)));
        return;
      }
      if (sinceSend < flightMs) {
        updateReflection(pointAt(ease.at(sinceSend / flightMs)), 1);
        dot.setAttribute("r", "0");
        ring.setAttribute("opacity", "0");
      } else if (sinceSend < flightMs + absorbMs) {
        const u = (sinceSend - flightMs) / absorbMs;
        updateReflection(endPt, (1 - u) ** 2);
        const pop = smoothstep01(u / 0.24);
        dot.setAttribute("stroke-width", String(DOT_SIZE + (1.5 - DOT_SIZE) * pop));
        dot.setAttribute(
          "r",
          String(DOT_SIZE / 2 + (DOT_SIZE / 2) * pop + ABSORPTION.grow * ABSORPTION.ease(u)),
        );
        dot.setAttribute(
          "opacity",
          String((1 + (ABSORPTION.peak - 1) * pop) * (1 - u) ** ABSORPTION.fade),
        );
        ring.setAttribute("opacity", "0");
      } else {
        hideAll();
      }
    };

    onTick(clock.get());
    return clock.on("change", onTick);
  }, [d, clock, duration, delay, gradId, ease, reflection?.borders, reflStrength]);

  return (
    <g className="pulse">
      <defs>
        <radialGradient id={gradId}>
          <stop offset="0" stopColor={COLORS.pop[0]} stopOpacity="0.55" />
          <stop offset="0.5" stopColor={COLORS.pop[1]} stopOpacity="0.22" />
          <stop offset="1" stopColor={COLORS.pop[1]} stopOpacity="0" />
        </radialGradient>
        {reflection && (
          <radialGradient
            ref={reflGradRef}
            id={`${gradId}-reflection`}
            gradientUnits="userSpaceOnUse"
            cx={0}
            cy={0}
            r={reflection.radius ?? 80}
          >
            <stop offset="0" stopColor={COLORS.dot} />
            <stop offset=".3" stopColor={COLORS.dot} stopOpacity=".65" />
            <stop offset=".7" stopColor={COLORS.dot} stopOpacity=".16" />
            <stop offset="1" stopColor={COLORS.dot} stopOpacity="0" />
          </radialGradient>
        )}
      </defs>

      <g mask={underlayMask}>
        {reflection && (
          <path
            ref={reflPathRef}
            d={reflection.borders}
            fill="none"
            stroke={`url(#${gradId}-reflection)`}
            strokeWidth={reflection.width ?? 1}
            opacity={0}
          />
        )}
        {Array.from({ length: TRAIL_SEGMENTS }, (_, idx) => (
          <path
            key={idx}
            ref={(el) => {
              segRefs.current[idx] = el;
            }}
            className="pulse-trail"
            fill="none"
            stroke={COLORS.dot}
            strokeWidth={1.6}
            strokeOpacity={0}
            strokeLinecap="butt"
            visibility="hidden"
          />
        ))}
        <circle
          ref={ringRef}
          className="pulse-ring"
          fill={`url(#${gradId})`}
          r={0}
          opacity={0}
        />
      </g>

      <circle
        ref={dotRef}
        className="pulse-dot"
        r={0}
        fill="none"
        stroke={COLORS.dot}
      />
    </g>
  );
}

// --- 2. PulseGlow (radial gradient impact glow & rim on cards) ---------------

const rampUp = (t, len) => Math.min(1, t / len);
const gaussianRing = (r, center, width) => Math.exp(-(((r - center) / width) ** 2) * 2);
const DECAY_EXP = 4;
const LANDING_DAMP = 0.3;
const easeOutQuart = (t) => 1 - (1 - clamp01(t)) ** DECAY_EXP;

const GLOW_PROFILES = {
  ember: {
    duration: 2200,
    profile: (r, t, strength) => {
      const maxR = 0.1 + 0.7 * Math.sqrt(t);
      const amp = strength * 0.26 * rampUp(t, 0.04) * (1 - t) ** 0.9;
      return r >= maxR ? 0 : amp * (1 - r / maxR) ** 2.4;
    },
  },
  crack: {
    duration: 2800,
    profile: (r, t, strength) => {
      const k = easeOutQuart(t);
      const c = 0.05 + 0.85 * k;
      const w = 0.035 + 0.07 * k;
      return (
        strength * 0.38 * smoothstep01(t / 0.055) * (1 - t) ** (1.6 * LANDING_DAMP) * gaussianRing(r, c, w) +
        strength * 0.025 * smoothstep01(t / 0.08) * (1 - t) ** (1.1 * LANDING_DAMP) * gaussianRing(r, c * 0.75, w * 2)
      );
    },
  },
  flood: {
    duration: 2400,
    profile: (r, t, strength) => {
      const k = easeOutQuart(t);
      const spread = 0.07 + 0.6 * Math.sqrt(k);
      const norm = Math.sqrt(0.12 / (0.12 + spread));
      const fade = Math.exp(-3 * t * LANDING_DAMP) * (1 - smoothstep01((t - 0.65) / 0.35));
      return strength * 0.32 * smoothstep01(t / 0.07) * norm * fade * Math.exp((-r * r) / (2 * spread * spread));
    },
  },
};

const GRAD_STOPS = 192;
const INITIAL_STOPS_HTML = Array.from(
  { length: GRAD_STOPS },
  (_, i) => `<stop offset="${i / (GRAD_STOPS - 1)}" stop-color="${COLORS.field(0)}" stop-opacity="0"></stop>`,
).join("");
const EMPTY_HTML = { __html: "" };
const RADIAL_EXTENT = 2;
const edgeFalloff = (r) => 1 - smoothstep01((r - 0.62) / 0.38);
const LANDING_SCALE = { timing: 0.5, brightness: 0.4, radius: 0.5 };

export function PulseGlow({
  id,
  x,
  y,
  width,
  height,
  rx,
  cx,
  cy,
  clock,
  at,
  role = "landing",
  size,
  strength,
  style,
}) {
  const mode = style ?? (role === "landing" ? "flood" : "ember");
  const radius =
    size ??
    (role === "landing"
      ? Math.min(Math.max(width, height) * 1.15, Math.min(width, height) * 2.6)
      : 170);
  const gain = strength ?? (role === "landing" ? 0.48 : 0.5);
  const gradRef = useRef(null);
  const triggers = useMemo(() => (typeof at === "number" ? [at] : [...at]), [at]);

  useLayoutEffect(() => {
    const el = gradRef.current;
    if (el && !el.hasChildNodes()) el.innerHTML = INITIAL_STOPS_HTML;
  }, []);

  useEffect(() => {
    const stops = gradRef.current?.querySelectorAll("stop");
    const prof = GLOW_PROFILES[mode];
    const isLandingMode = mode !== "ember";
    const buf = new Float32Array(GRAD_STOPS);

    const update = (nowMs) => {
      buf.fill(0);
      for (const trigger of triggers) {
        const u = (nowMs - trigger) / (prof.duration * (isLandingMode ? LANDING_SCALE.timing : 1));
        if (u < 0 || u >= 1) continue;
        const amp = gain * (isLandingMode ? LANDING_SCALE.brightness : 1);
        for (let i = 0; i < GRAD_STOPS; i++) {
          const r =
            (RADIAL_EXTENT * i) / (GRAD_STOPS - 1) / (isLandingMode ? LANDING_SCALE.radius : 1);
          buf[i] += prof.profile(r, u, amp) * edgeFalloff(r);
        }
      }
      const cap = role === "landing" ? 0.18 : 0.3;
      for (let i = 0; i < GRAD_STOPS; i++) {
        const stop = stops?.[i];
        if (!stop) continue;
        stop.setAttribute("stop-opacity", String(cap * (1 - Math.exp(-buf[i] / cap))));
        stop.setAttribute("stop-color", COLORS.field(clamp01(buf[i] / 0.22)));
      }
    };

    update(clock.get());
    return clock.on("change", update);
  }, [gain, role, clock, triggers, mode]);

  return (
    <>
      <defs>
        <clipPath id={`${id}-clip`}>
          <rect x={x} y={y} width={width} height={height} rx={rx} />
        </clipPath>
        <radialGradient
          ref={gradRef}
          id={`${id}-field`}
          gradientUnits="userSpaceOnUse"
          cx={cx}
          cy={cy}
          r={radius * RADIAL_EXTENT}
          dangerouslySetInnerHTML={EMPTY_HTML}
        />
      </defs>
      <g clipPath={`url(#${id}-clip)`}>
        <rect
          className="pulse-glow"
          x={x}
          y={y}
          width={width}
          height={height}
          fill={`url(#${id}-field)`}
        />
      </g>
      <rect
        className="pulse-rim"
        x={x}
        y={y}
        width={width}
        height={height}
        rx={rx}
        fill="none"
        stroke={`url(#${id}-field)`}
        strokeWidth={1.5}
        opacity={0.4}
      />
    </>
  );
}

// --- 3. CipherCanvas (reel spinner, encrypted packet morph, target sockets) --

const PACKET_RGB = [232, 228, 220];

function shapeSdf(shape, x, y) {
  const kind = ((shape % 3) + 3) % 3;
  if (kind === 0) return Math.hypot(x, y) - 5;
  if (kind === 2) {
    const dx = Math.abs(x) - 4.4;
    const dy = Math.abs(y) - 4.4;
    return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0);
  }
  const a = [0, -5.6];
  const b = [5.6, 4.4];
  const c = [-5.6, 4.4];
  const edge = (p1, p2) => {
    const ex = p2[0] - p1[0];
    const ey = p2[1] - p1[1];
    const len = Math.hypot(ex, ey);
    return ((x - p1[0]) * ey - (y - p1[1]) * ex) / len;
  };
  return Math.max(edge(a, b), edge(b, c), edge(c, a));
}

const hash2 = (x, y) => {
  const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return v - Math.floor(v);
};

const noise1D = (x, y) => {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return hash2(i, y) * (1 - u) + hash2(i + 1, y) * u;
};

export function CipherCanvas({
  clock,
  legs,
  width,
  height,
  origin,
  relay,
  gateX,
  travel,
  sceneDuration,
}) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    const spriteSize = Math.round(20 * dpr);
    const spriteCanvas = document.createElement("canvas");
    spriteCanvas.width = spriteSize;
    spriteCanvas.height = spriteSize;
    const sCtx = spriteCanvas.getContext("2d");

    const traceShape = (shape, x, y, scale) => {
      const kind = ((shape % 3) + 3) % 3;
      ctx.beginPath();
      if (kind === 0) {
        ctx.arc(x, y, 5 * scale, 0, Math.PI * 2);
      } else if (kind === 1) {
        ctx.moveTo(x, y - 5.6 * scale);
        ctx.lineTo(x + 5.6 * scale, y + 4.4 * scale);
        ctx.lineTo(x - 5.6 * scale, y + 4.4 * scale);
        ctx.closePath();
      } else {
        ctx.rect(x - 4.4 * scale, y - 4.4 * scale, 8.8 * scale, 8.8 * scale);
      }
    };

    const renderPacketSprite = (time, shape, worldX, leftGate, rightGate, seed) => {
      const img = sCtx.createImageData(spriteSize, spriteSize);
      const scanStep = (1 / dpr) * Math.max(1, Math.round(dpr * 0.75));
      const glitchFrame = Math.floor(time * 7);

      for (let py = 0; py < spriteSize; py++) {
        const ly = (py + 0.5) / dpr - 10;
        const row = Math.floor((ly + 10) / scanStep);
        const drift = (noise1D(row * 0.35 + time * 1.3, seed * 7 + 1) - 0.5) * 2.2;
        const band = Math.floor(row / 3);
        const tear =
          hash2(band + seed * 13, glitchFrame) > 0.78
            ? (hash2(band * 3.1 + seed, glitchFrame + 9) - 0.5) * 7
            : 0;
        const shift = drift + tear;
        const rowFlicker = 0.45 + 0.55 * hash2(row + seed * 5, Math.floor(time * 3 + row * 0.07));
        const edgeJitter = (hash2(row * 1.7 + seed, 4) - 0.5) * 3.2;

        for (let px = 0; px < spriteSize; px++) {
          const lx = (px + 0.5) / dpr - 10;
          const solidAlpha = clamp01(0.5 - shapeSdf(shape, lx, ly) * dpr);
          const dist = Math.hypot(lx - tear * 0.35, ly);
          const cloudMask = clamp01((7 + (noise1D(ly * 0.9 + time * 2, seed) - 0.5) * 1.4 - dist) * dpr);
          const bits = smoothstep01(
            (noise1D((lx + shift) * 0.42 + row * 13.7 + time * (1.4 + (row % 3) * 0.5), seed + row * 3) - 0.4) /
              0.14,
          );
          const scanline = row % 2 === 0 ? 1 : 0.14;
          const cipherAlpha = cloudMask * (0.1 + 0.9 * bits * rowFlicker * scanline);
          const inTunnel =
            smoothstep01((worldX + lx - leftGate + edgeJitter) / 1.6 + 0.5) *
            (1 - smoothstep01((worldX + lx - rightGate + edgeJitter) / 1.6 + 0.5));
          const alpha = cipherAlpha * inTunnel + solidAlpha * (1 - inTunnel);
          const off = (py * spriteSize + px) * 4;
          img.data[off] = PACKET_RGB[0];
          img.data[off + 1] = PACKET_RGB[1];
          img.data[off + 2] = PACKET_RGB[2];
          img.data[off + 3] = alpha * 255;
        }
      }
      sCtx.putImageData(img, 0, 0);
      return spriteCanvas;
    };

    let rafId = 0;

    const render = () => {
      rafId = 0;
      const now = clock.get();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Punch out the relay card rectangle so packets pass underneath its WebGL field
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, width, height);
      ctx.rect(relay.x, relay.y, relay.width, relay.height);
      ctx.clip("evenodd");

      const anchor = { ...reelAnchor(origin), half: origin.height / 2 - 4 };
      const browserRight = origin.x + origin.width;

      // 1. Draw target sockets on each route's left border
      const sockets = new Map();
      for (const leg of legs) {
        const dt = wrapDelta(now, leg.send, sceneDuration);
        const u = dt / travel;
        const sinceHit = dt - travel;
        const entry = sockets.get(leg.route) ?? {
          end: leg.path.getPointAtLength(leg.length),
          shape: leg.shape,
          lit: 0,
          plugged: 0,
        };
        entry.plugged = Math.max(entry.plugged, sinceHit >= 0 ? Math.exp(-sinceHit * 1.1) : 0);
        entry.lit = Math.max(
          entry.lit,
          entry.plugged,
          u > 0 && u < 1 ? smoothstep01((u - 0.85) / 0.15) * 0.4 : 0,
        );
        sockets.set(leg.route, entry);
      }

      for (const { end, shape, lit, plugged } of sockets.values()) {
        ctx.save();
        ctx.fillStyle = "#000";
        traceShape(shape, end.x, end.y, 1.05);
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = `rgba(232,228,220,${0.42 + 0.58 * lit})`;
        traceShape(shape, end.x, end.y, 1);
        ctx.stroke();
        if (plugged > 0.002) {
          ctx.globalAlpha = plugged;
          ctx.fillStyle = "#e8e4dc";
          traceShape(shape, end.x, end.y, 1);
          ctx.fill();
        }
        ctx.restore();
      }

      // 2. Draw reel spinner inside browser card + flying cipher packets
      for (const leg of legs) {
        const dt = wrapDelta(now, leg.send, sceneDuration);
        const u = dt / travel;
        if (dt < -CHOOSE_LEAD_TIME || u >= 1) continue;

        const spinStart = -CHOOSE_LEAD_TIME;
        const slideStart = -FLIGHT_TUNING.slide;
        const sincePick = dt - (spinStart + FLIGHT_TUNING.spin);

        if (dt < slideStart + 0.05) {
          const spinU = clamp01((dt - spinStart) / FLIGHT_TUNING.spin);
          const totalSlots = FLIGHT_TUNING.slots;
          const pos = reelPosition(spinU);
          const baseShape = (((leg.shape - totalSlots) % 3) + 3) % 3;
          const eps = 0.004;
          const hi = Math.min(1, spinU + eps);
          const lo = Math.max(0, spinU - eps);
          const speedPx = ((reelPosition(hi) - reelPosition(lo)) / (hi - lo) / FLIGHT_TUNING.spin) * 17;
          const blurSpan = Math.min(17 * 0.9, Math.abs(speedPx) / 40);
          const fadeOut =
            1 -
            smoothstep01(
              (dt - (slideStart - FLIGHT_TUNING.rest)) / Math.max(0.1, FLIGHT_TUNING.rest + 0.15),
            );
          const fadeIn = clamp01((dt - spinStart) / 0.25);
          const settleScale =
            sincePick >= 0 ? 1 + 0.3 * Math.exp(-sincePick * 7) * Math.cos(sincePick * 17) : 1;

          ctx.save();
          ctx.beginPath();
          ctx.rect(origin.x + 1, origin.y + 1, origin.width - 2, origin.height - 2);
          ctx.clip();

          for (let slot = Math.floor(pos) - 3; slot <= Math.ceil(pos) + 3; slot++) {
            const dy = (slot - pos) * 17;
            if (Math.abs(dy) > anchor.half + 17) continue;
            const isPicked = slot === totalSlots;
            if (isPicked && dt >= slideStart) continue;
            const alpha =
              fadeIn * (isPicked ? 0.55 + 0.45 * smoothstep01((spinU - 0.7) / 0.3) : 0.55 * fadeOut);
            if (alpha <= 0.002) continue;

            ctx.fillStyle = isPicked && sincePick >= 0 ? "rgba(255,250,240,1)" : "#e8e4dc";
            for (let s = 0; s < 7; s++) {
              const sampleY = dy + (s / 6 - 0.5) * blurSpan;
              const edgeFade = 1 - Math.abs(sampleY) / anchor.half;
              if (edgeFade <= 0) continue;
              ctx.globalAlpha = 1 - (1 - Math.min(0.999, alpha * edgeFade)) ** (1 / 7);
              traceShape((baseShape + slot) % 3, anchor.x, anchor.y + sampleY, 0.85 * (isPicked ? settleScale : 1));
              ctx.fill();
            }
          }
          ctx.restore();
        }

        // Pick flash & shockwave ring
        if (sincePick >= 0 && sincePick < 0.9) {
          const pt = dt < slideStart ? anchor : packetPosition(leg, now, origin, travel, sceneDuration) ?? anchor;
          const decay = Math.exp(-sincePick * 4.5);
          ctx.save();
          ctx.beginPath();
          ctx.rect(origin.x + 1, origin.y + 1, origin.width - 2, origin.height - 2);
          ctx.clip();

          const grad = ctx.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, 16 + 10 * sincePick);
          grad.addColorStop(0, `rgba(255,250,240,${0.32 * decay})`);
          grad.addColorStop(1, "rgba(255,250,240,0)");
          ctx.fillStyle = grad;
          ctx.fillRect(pt.x - 30, pt.y - 30, 60, 60);

          ctx.globalAlpha = 0.55 * decay * (1 - sincePick / 0.9);
          ctx.strokeStyle = "#fffaf0";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 7 + 26 * (1 - Math.exp(-sincePick * 5)), 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        if (dt < slideStart) continue;

        const pt = packetPosition(leg, now, origin, travel, sceneDuration);
        if (!pt) continue;
        const leftGate = browserRight + GATE_BOW_PX * membraneTouchBell(pt.x - browserRight);
        const rightGate = gateX + GATE_BOW_PX * membraneTouchBell(pt.x - gateX);
        const sprite = renderPacketSprite(now, leg.shape, pt.x, leftGate, rightGate, leg.send);
        ctx.drawImage(sprite, pt.x - 10, pt.y - 10, 20, 20);
      }

      ctx.restore();
    };

    const schedule = () => {
      rafId ||= requestAnimationFrame(render);
    };

    const unsub = clock.on("change", schedule);
    schedule();

    return () => {
      unsub();
      if (rafId) cancelAnimationFrame(rafId);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [clock, legs, width, height, origin, relay, gateX, travel, sceneDuration]);

  return (
    <canvas
      ref={canvasRef}
      className="tunnel-cipher-canvas"
      style={{ width, height }}
      aria-hidden="true"
    />
  );
}
