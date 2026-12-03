import { useEffect, useRef, useState } from "react";
import { animate, useMotionValue, useTransform } from "motion/react";

// --- Default configuration ---------------------------------------------------

export const DEFAULT_ROUTES = [
  { id: "opencode", name: "opencode", target: "localhost:47365", shape: 0 },
  { id: "api", name: "api", target: "localhost:3000", shape: 1 },
  { id: "webhooks", name: "webhooks", target: "localhost:8080", shape: 2 },
];

export const DEFAULT_SEQUENCE = [1, 2, 0, 2, 1, 0, 1, 2, 0];

export const FLIGHT_DURATION_S = 3.1;
export const FLIGHT_DURATION_MS = FLIGHT_DURATION_S * 1000;
export const GATHER_DURATION_MS = 340;
export const READ_PAUSE_S = 2.7; // 1.0 base read + 1.7 hold

export const ABSORPTION = {
  grow: 14 * 0.65,
  duration: 720,
  peak: 0.28 * 0.95,
  fade: 1.8 * 1.4,
  ease: (t) => 1 - (1 - t) ** 2,
};

export const FLIGHT_TUNING = {
  spin: 1.55,
  slots: 12,
  overshoot: 1.1,
  rest: 0.1,
  slide: 0.65,
  slideCarry: 0.3,
  pace: 0,
  drag: 5,
  rush: 0.9,
  exitDepth: 0.25,
  exitReach: 15,
  gateDepth: 0.85,
  gateReach: 33,
};

export const CARD_FLASH_CONFIG = {
  flash: { rest: 170, peak: 255, duration: 1.2 },
  frame: {
    rise: 0.18,
    decay: 1.1,
    outerDelay: 0.14,
    inset: { rest: 41, lift: 14 },
    outer: { rest: 56, lift: 8 },
  },
  icon: { rest: 119, active: 238 },
  ember: { size: 210, strength: 0.6 },
};

// --- Math helpers ------------------------------------------------------------

export const clamp01 = (v) => Math.max(0, Math.min(1, v));

export const smoothstep01 = (v) => {
  const t = clamp01(v);
  return t * t * (3 - 2 * t);
};

export const easeInOutCubic = (t) =>
  t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;

export const easeOutCubic = (t) => 1 - (1 - t) ** 3;

export const DEFAULT_EASE = {
  at: easeInOutCubic,
  inverse: (y) =>
    y < 0.5 ? Math.cbrt(y / 4) : 1 - Math.cbrt((1 - y) / 4),
};

// Critically damped spring (visualDuration = 0.3, bounce = 0), matching Motion's spring generator
const SPRING_OMEGA = (2 * Math.PI) / (0.3 * 1.2);

function stepSpring(seconds) {
  if (seconds <= 0) return 0;
  if (seconds >= 1.5) return 1;
  return 1 - Math.exp(-SPRING_OMEGA * seconds) * (1 + SPRING_OMEGA * seconds);
}

// --- Scene timeline builder --------------------------------------------------

export function buildPulseMoments(flightMs, absorptionMs = ABSORPTION.duration) {
  const gatherEnd = GATHER_DURATION_MS;
  const flightEnd = gatherEnd + flightMs;
  const absorptionEnd = flightEnd + absorptionMs;
  return {
    duration: absorptionEnd,
    moments: {
      gather: { start: 0, end: gatherEnd },
      flight: { start: gatherEnd, end: flightEnd },
      absorption: { start: flightEnd, end: absorptionEnd },
    },
  };
}

export function buildSchedule(
  sequence = DEFAULT_SEQUENCE,
  routeCount = DEFAULT_ROUTES.length,
) {
  const safeSeq = sequence.length > 0 ? sequence : [0];
  const pulseTemplate = buildPulseMoments(FLIGHT_DURATION_MS, ABSORPTION.duration);
  const pulseDurationS = pulseTemplate.duration / 1000;
  const sendOffsetS = pulseTemplate.moments.flight.start / 1000;
  const contactOffsetS = pulseTemplate.moments.flight.end / 1000;

  let cursor = 0;
  let totalDuration = 0;
  const dispatches = [];

  for (const rawRoute of safeSeq) {
    const route = ((rawRoute % routeCount) + routeCount) % routeCount;
    const start = cursor;
    const send = start + sendOffsetS;
    const contact = start + contactOffsetS;
    const end = start + pulseDurationS;
    const readEnd = contact + READ_PAUSE_S;

    dispatches.push({ start, send, contact, end, route });
    totalDuration = Math.max(totalDuration, end, readEnd);
    cursor = readEnd;
  }

  return { duration: totalDuration, dispatches };
}

// --- Reel & packet flight kinematics -----------------------------------------

export const CHOOSE_LEAD_TIME =
  FLIGHT_TUNING.spin + FLIGHT_TUNING.rest + FLIGHT_TUNING.slide;

export function reelPosition(progress) {
  const overshoot = FLIGHT_TUNING.overshoot;
  const t = clamp01(progress) - 1;
  return (
    FLIGHT_TUNING.slots * (1 + (overshoot + 1) * t * t * t + overshoot * t * t)
  );
}

export function reelTickTimes(sendTime) {
  const start = sendTime - CHOOSE_LEAD_TIME;
  const ticks = [];
  let prev = reelPosition(0);
  for (let i = 1; i <= 600; i++) {
    const cur = reelPosition(i / 600);
    if (Math.floor(cur) !== Math.floor(prev) && i < 600) {
      ticks.push(start + (i / 600) * FLIGHT_TUNING.spin);
    }
    prev = cur;
  }
  return ticks;
}

export function wrapDelta(time, target, duration) {
  const d = time - target;
  if (d > duration / 2) return d - duration;
  if (d < -duration / 2) return d + duration;
  return d;
}

export function reelAnchor(originRect) {
  return {
    x:
      originRect.width < 90
        ? originRect.x + originRect.width / 2
        : originRect.x + originRect.width - 22,
    y: originRect.y + originRect.height / 2,
  };
}

export function packetPosition(leg, time, originRect, travelS, sceneDuration) {
  const dt = wrapDelta(time, leg.send, sceneDuration);
  const u = dt / travelS;
  if (dt < -FLIGHT_TUNING.slide || u >= 1) return undefined;

  if (u <= 0) {
    const anchor = reelAnchor(originRect);
    const exitX = originRect.x + originRect.width;
    const p = clamp01((dt + FLIGHT_TUNING.slide) / FLIGHT_TUNING.slide);
    const carry = FLIGHT_TUNING.slideCarry;
    return {
      x: anchor.x + (exitX - anchor.x) * ((1 - carry) * smoothstep01(p) + carry * p * p),
      y: anchor.y,
    };
  }

  return leg.path.getPointAtLength(leg.ease.at(u) * leg.length);
}

export function browserChoosingIntensity(sendTimes, time, sceneDuration) {
  let maxVal = 0;
  for (const send of sendTimes) {
    const dt = wrapDelta(time, send, sceneDuration);
    const val = Math.min(
      smoothstep01((dt + CHOOSE_LEAD_TIME) / 0.3),
      1 - smoothstep01((dt + FLIGHT_TUNING.slide * 0.4) / 0.4),
    );
    if (val > maxVal) maxVal = val;
  }
  return maxVal;
}

export function membraneTouchBell(dx) {
  return Math.exp(-((dx / 9) ** 2));
}

export const GATE_BOW_PX = 4.5;

// --- Non-uniform path easing (relay drag/rush + gate & exit slowdowns) -------

function blendedPace(evenMix) {
  const fn = (t) => (1 - evenMix) * easeInOutCubic(t) + evenMix * t;
  return {
    at: (t) => fn(clamp01(t)),
    inverse: (y) => {
      let lo = 0;
      let hi = 1;
      for (let i = 0; i < 30; i++) {
        const mid = (lo + hi) / 2;
        if (fn(mid) < y) lo = mid;
        else hi = mid;
      }
      return (lo + hi) / 2;
    },
  };
}

function buildWarpedEase(enterFrac, leaveFrac, drag, slowdowns, baseEase, rush) {
  const STEPS = 1024;
  const span = leaveFrac - enterFrac;
  const minSpeed = 1 / drag;

  const relaySpeed = (s) => {
    const u = (s - enterFrac) / span;
    const slowWindow =
      smoothstep01(u / 0.3) * (1 - clamp01((u - 0.3) / 0.7) ** 3);
    const rushBoost =
      u <= 1
        ? rush * clamp01((u - 0.5) / 0.5) ** 2
        : rush * Math.exp(-(s - leaveFrac) / (span * 0.6));
    return 1 - (1 - minSpeed) * slowWindow + rushBoost;
  };

  const totalSpeed = (s) =>
    slowdowns.reduce(
      (acc, z) => acc * (1 - z.depth * Math.exp(-(((s - z.at) / z.width) ** 2))),
      relaySpeed(s),
    );

  const cdf = new Float64Array(STEPS + 1);
  for (let i = 1; i <= STEPS; i++) {
    cdf[i] = cdf[i - 1] + 1 / totalSpeed((i - 0.5) / STEPS) / STEPS;
  }
  const total = cdf[STEPS];
  for (let i = 0; i <= STEPS; i++) cdf[i] /= total;

  const forwardCdf = (s) => {
    const scaled = clamp01(s) * STEPS;
    const idx = Math.floor(scaled);
    const frac = scaled - idx;
    return idx >= STEPS ? 1 : cdf[idx] + (cdf[idx + 1] - cdf[idx]) * frac;
  };

  const invertCdf = (t) => {
    let lo = 0;
    let hi = STEPS;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid] < t) lo = mid;
      else hi = mid;
    }
    const frac = (t - cdf[lo]) / Math.max(1e-9, cdf[hi] - cdf[lo]);
    return (lo + frac) / STEPS;
  };

  return {
    at: (t) => invertCdf(baseEase.at(t)),
    inverse: (s) => baseEase.inverse(forwardCdf(s)),
  };
}

export function createCrossing(sendTime, fractions) {
  const travelS = FLIGHT_DURATION_S;
  const gateZone = {
    at: fractions.gate ?? 0.85,
    width: fractions.gateWidth ?? 0.06,
    depth: FLIGHT_TUNING.gateDepth,
  };
  const exitZone = {
    at: fractions.exit ?? 0.007,
    width: fractions.exitWidth ?? 0.028,
    depth: FLIGHT_TUNING.exitDepth,
  };

  const ease = buildWarpedEase(
    fractions.enter,
    fractions.leave,
    FLIGHT_TUNING.drag,
    [gateZone, exitZone],
    blendedPace(FLIGHT_TUNING.pace),
    FLIGHT_TUNING.rush,
  );

  const enter = sendTime + ease.inverse(fractions.enter) * travelS;
  const leave = sendTime + ease.inverse(fractions.leave) * travelS;
  const eps = 1 / 512;

  const windowTimes = (z) => ({
    start: sendTime + ease.inverse(Math.max(0, z.at - z.width)) * travelS,
    end: sendTime + ease.inverse(Math.min(1, z.at + z.width)) * travelS,
  });

  return {
    enter,
    leave,
    ease,
    fractions: { ...fractions },
    gate: windowTimes(gateZone),
    exit: windowTimes(exitZone),
    speedAt: (t) => {
      const u = (t - sendTime) / travelS;
      if (u <= 0 || u >= 1) return 0;
      const hi = Math.min(1, u + eps);
      const lo = Math.max(0, u - eps);
      return (ease.at(hi) - ease.at(lo)) / (hi - lo);
    },
  };
}

// --- Node card color/border animation ----------------------------------------

const flashCurve = (time, at) =>
  time < at ? 0 : Math.max(0, 1 - (time - at) / CARD_FLASH_CONFIG.flash.duration) ** 2;

const frameCurve = (time, at) => {
  const dt = time - at;
  const { rise, decay } = CARD_FLASH_CONFIG.frame;
  if (dt < 0) return 0;
  if (dt < rise) return Math.sin((dt / rise) * (Math.PI / 2));
  return Math.max(0, 1 - (dt - rise) / decay) ** 2;
};

const runningEnvelope = (time, start, end) =>
  stepSpring(time - start) * (1 - stepSpring(time - end));

const grayRgb = (v) => `rgb(${v} ${v} ${v})`;

export function computeCardMetrics(time, { dispatches, running = [], reduced = false }) {
  return {
    flash: reduced ? 0 : Math.max(0, ...dispatches.map((at) => flashCurve(time, at))),
    frame: reduced ? 0 : Math.max(0, ...dispatches.map((at) => frameCurve(time, at))),
    outer: reduced
      ? 0
      : Math.max(
          0,
          ...dispatches.map((at) =>
            frameCurve(time - CARD_FLASH_CONFIG.frame.outerDelay, at),
          ),
        ),
    running: Math.max(
      0,
      ...running.map(([start, end]) =>
        reduced ? Number(time >= start && time < end) : runningEnvelope(time, start, end),
      ),
    ),
  };
}

function computeCardColors(time, opts) {
  const { flash, frame, outer, running } = computeCardMetrics(time, opts);
  const { flash: fCfg, frame: bCfg, icon: iCfg } = CARD_FLASH_CONFIG;
  return {
    color: grayRgb(fCfg.rest + Math.round(flash * (fCfg.peak - fCfg.rest))),
    iconColor: grayRgb(Math.round(iCfg.rest + running * (iCfg.active - iCfg.rest))),
    insetColor: grayRgb(bCfg.inset.rest + frame * bCfg.inset.lift),
    frameColor: grayRgb(bCfg.outer.rest + outer * bCfg.outer.lift),
  };
}

export function useCardMotion(clock, opts) {
  const colors = useTransform(clock, (t) => computeCardColors(t, opts));
  return {
    color: useTransform(colors, (c) => c.color),
    iconColor: useTransform(colors, (c) => c.iconColor),
    insetColor: useTransform(colors, (c) => c.insetColor),
    frameColor: useTransform(colors, (c) => c.frameColor),
  };
}

// --- Scene clock hook (viewport + visibility + reduced-motion aware) ---------

function createPausable(startFn) {
  let ctrl = startFn();
  let pausedAt = 0;
  let paused = false;
  let stopped = false;

  return {
    get duration() {
      return ctrl.duration;
    },
    get state() {
      return paused ? "paused" : ctrl.duration ? ctrl.state : "finished";
    },
    pause() {
      if (stopped || paused || !ctrl.duration || ctrl.state !== "running") return;
      ctrl.pause();
      pausedAt = ctrl.time;
      ctrl.stop();
      paused = true;
    },
    play() {
      if (stopped || !paused) return;
      paused = false;
      ctrl = startFn();
      ctrl.time = pausedAt;
      ctrl.play();
    },
    stop() {
      stopped = true;
      paused = false;
      ctrl.stop();
    },
  };
}

const cycleBase = (elapsed, duration) =>
  Math.floor(elapsed / duration + 1e-6) * duration;

const reducedMotionQuery = () =>
  typeof window !== "undefined"
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : { matches: false, addEventListener() {}, removeEventListener() {} };

export function useSceneClock(
  duration,
  { repeat = false, autoplay = false, after = duration } = {},
) {
  const [reduced, setReduced] = useState(() => reducedMotionQuery().matches);
  const host = useRef(null);
  const elapsed = useMotionValue(reduced ? after : 0);
  const clock = useTransform(elapsed, (t) => (repeat ? t % duration : t));
  const animRef = useRef(undefined);
  const [inView, setInView] = useState(false);
  const [hidden, setHidden] = useState(
    () => typeof document !== "undefined" && document.hidden,
  );
  const [stopped, setStopped] = useState(!autoplay);
  const [cycle, setCycle] = useState(0);

  const active = inView && !hidden && !reduced && !stopped;
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    const mq = reducedMotionQuery();
    const onMotionChange = () => {
      animRef.current?.stop();
      elapsed.jump(mq.matches ? after : 0);
      setReduced(mq.matches);
      setStopped(!autoplay);
      setCycle((c) => c + 1);
    };
    const onVisChange = () => setHidden(document.hidden);
    const io = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) animRef.current?.pause();
      setInView(entry.isIntersecting);
    });

    if (host.current) io.observe(host.current);
    mq.addEventListener("change", onMotionChange);
    document.addEventListener("visibilitychange", onVisChange);
    return () => {
      io.disconnect();
      mq.removeEventListener("change", onMotionChange);
      document.removeEventListener("visibilitychange", onVisChange);
    };
  }, [elapsed, after, autoplay]);

  useEffect(() => {
    if (reduced || stopped) return;
    const from = elapsed.get();
    const to = (repeat ? cycleBase(from, duration) : 0) + duration;
    if (from >= to) return;

    const ctrl = createPausable(() =>
      animate(elapsed, [from, to], {
        duration: to - from,
        ease: "linear",
        onComplete: () => {
          if (repeat) setCycle((c) => c + 1);
          else setStopped(true);
        },
      }),
    );
    animRef.current = ctrl;
    if (!activeRef.current) ctrl.pause();
    return () => ctrl.stop();
  }, [elapsed, duration, repeat, reduced, stopped, cycle]);

  useEffect(() => {
    if (active) animRef.current?.play();
    else animRef.current?.pause();
  }, [active]);

  return {
    host,
    elapsed,
    clock,
    reduced,
    active,
    seek: (time) => {
      animRef.current?.stop();
      elapsed.jump(Math.max(0, Math.min(duration, time)));
      setStopped(true);
      setCycle((c) => c + 1);
    },
  };
}
