import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useMotionValue, useMotionValueEvent } from "motion/react";
import { FLIGHT_TUNING, clamp01, reelTickTimes, smoothstep01 } from "./timeline.js";

// --- Procedural Web Audio synthesizer (no external audio assets) -------------

const TAIL_PAD = 0.05;
const CLEANUP_PAD = 0.05;
const FEEDBACK_FLOOR = 0.001;
const BUS_GAIN = 4;

function cosineEnvelope(attack, decay, peak, samples = 257) {
  const total = attack + decay;
  return Float32Array.from({ length: samples }, (_, i) => {
    const t = (total * i) / (samples - 1);
    const u = t <= attack ? t / attack : 1 - (t - attack) / decay;
    return peak * (0.5 - 0.5 * Math.cos(Math.PI * clamp01(u)));
  });
}

function playToneLayer(ctx, dest, layer, startAt) {
  const osc = ctx.createOscillator();
  osc.type = layer.waveform;
  osc.frequency.setValueAtTime(layer.frequency, startAt);
  if (layer.detune) osc.detune.value = layer.detune;
  if (layer.glideTo !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(
      layer.glideTo,
      startAt + (layer.glideTime ?? layer.attack + layer.decay),
    );
  }
  const gain = ctx.createGain();
  if (layer.envelope === "smooth") {
    gain.gain.setValueCurveAtTime(
      cosineEnvelope(layer.attack, layer.decay, layer.peak),
      startAt,
      layer.attack + layer.decay,
    );
  } else {
    gain.gain.setValueAtTime(1e-4, startAt);
    gain.gain.exponentialRampToValueAtTime(layer.peak, startAt + layer.attack);
    gain.gain.exponentialRampToValueAtTime(1e-4, startAt + layer.attack + layer.decay);
  }
  osc.connect(gain).connect(dest);
  osc.start(startAt);
  osc.stop(startAt + layer.attack + layer.decay + TAIL_PAD);
}

function playNoiseLayer(ctx, dest, layer, startAt) {
  const dur = layer.attack + layer.decay + TAIL_PAD;
  const len = Math.max(1, Math.floor(dur * ctx.sampleRate));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = 2 * Math.random() - 1;

  const src = ctx.createBufferSource();
  src.buffer = buf;

  const filter = ctx.createBiquadFilter();
  filter.type = layer.filterType;
  filter.frequency.value = layer.filterFrequency;
  if (layer.filterQ !== undefined) filter.Q.value = layer.filterQ;
  if (layer.filterTo !== undefined) {
    filter.frequency.setValueAtTime(layer.filterFrequency, startAt);
    filter.frequency.exponentialRampToValueAtTime(
      layer.filterTo,
      startAt + (layer.filterTime ?? layer.attack),
    );
  }

  const gain = ctx.createGain();
  if (layer.envelope === "smooth") {
    gain.gain.setValueCurveAtTime(
      cosineEnvelope(layer.attack, layer.decay, layer.peak),
      startAt,
      layer.attack + layer.decay,
    );
  } else {
    gain.gain.setValueAtTime(1e-4, startAt);
    gain.gain.exponentialRampToValueAtTime(layer.peak, startAt + layer.attack);
    gain.gain.exponentialRampToValueAtTime(1e-4, startAt + layer.attack + layer.decay);
  }
  src.connect(filter).connect(gain).connect(dest);
  src.start(startAt);
  src.stop(startAt + dur);
}

function attachShimmer(ctx, input, dest, cfg) {
  const delay = ctx.createDelay(1);
  delay.delayTime.value = cfg.delay;
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = cfg.lowpass;
  const fb = ctx.createGain();
  fb.gain.value = cfg.feedback;
  const wet = ctx.createGain();
  wet.gain.value = cfg.wet;

  input.connect(delay);
  delay.connect(lp);
  lp.connect(fb);
  fb.connect(delay);
  lp.connect(wet);
  wet.connect(dest);
  return [delay, lp, fb, wet];
}

function soundDuration(sound) {
  return Math.max(
    ...sound.layers.map((l) => (l.offset ?? 0) + l.attack + l.decay + TAIL_PAD),
  );
}

function shimmerTail(cfg) {
  if (!cfg || cfg.feedback <= 0) return 0;
  if (cfg.feedback >= 1) return cfg.delay;
  return cfg.delay * (1 + Math.ceil(Math.log(FEEDBACK_FLOOR) / Math.log(cfg.feedback)));
}

const masterBuses = new WeakMap();
function getMasterBus(ctx) {
  const existing = masterBuses.get(ctx);
  if (existing) return existing;
  const gain = ctx.createGain();
  gain.gain.value = BUS_GAIN;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -8;
  comp.knee.value = 6;
  comp.ratio.value = 12;
  comp.attack.value = 0.002;
  comp.release.value = 0.08;
  gain.connect(comp).connect(ctx.destination);
  masterBuses.set(ctx, gain);
  return gain;
}

function holdParam(param, now) {
  if (typeof param.cancelAndHoldAtTime === "function") {
    param.cancelAndHoldAtTime(now);
    return;
  }
  const v = param.value;
  param.cancelScheduledValues(now);
  param.setValueAtTime(v, now);
}

const finite01 = (v, fallback) =>
  typeof v === "number" && Number.isFinite(v) ? clamp01(v) : fallback;

const finiteNonNeg = (v, fallback) =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : fallback;

function bindGainStore(gainNode, store, onZero) {
  return store.subscribe((val) => {
    const target = finite01(val, 0);
    const now = gainNode.context.currentTime;
    holdParam(gainNode.gain, now);
    if (target === 0) {
      gainNode.gain.setValueAtTime(0, now);
      onZero?.();
    } else {
      gainNode.gain.setTargetAtTime(target, now, 0.025);
    }
  });
}

function triggerSound(ctx, sound, volume, gainStore) {
  const gVal = finite01(gainStore?.get(), 1);
  if (gVal === 0 || sound.layers.length === 0) return;

  const now = ctx.currentTime;
  const master = getMasterBus(ctx);
  const subBus = gainStore ? ctx.createGain() : master;
  let unsubGain;
  if (gainStore) {
    subBus.gain.value = gVal;
    subBus.connect(master);
    unsubGain = bindGainStore(subBus, gainStore);
  }

  const mix = ctx.createGain();
  mix.gain.value = sound.masterGain * volume;
  mix.connect(subBus);

  const shimmerNodes = sound.shimmer ? attachShimmer(ctx, mix, subBus, sound.shimmer) : [];
  for (const layer of sound.layers) {
    const at = now + (layer.offset ?? 0);
    if (layer.kind === "tone") playToneLayer(ctx, mix, layer, at);
    else playNoiseLayer(ctx, mix, layer, at);
  }

  const cleanupMs = (soundDuration(sound) + shimmerTail(sound.shimmer) + CLEANUP_PAD) * 1000;
  setTimeout(() => {
    unsubGain?.();
    mix.disconnect();
    for (const n of shimmerNodes) n.disconnect();
    if (gainStore) subBus.disconnect();
  }, cleanupMs);
}

let sharedAudioCtx = null;
function getAudioContext() {
  if (sharedAudioCtx) return sharedAudioCtx;
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext ?? window.webkitAudioContext;
  if (!Ctor) return null;
  try {
    sharedAudioCtx = new Ctor();
  } catch {
    return null;
  }
  return sharedAudioCtx;
}

function playSound(sound, opts) {
  const vol = finiteNonNeg(opts?.volume, 1);
  if (vol === 0) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  if (ctx.state === "running") {
    triggerSound(ctx, sound, vol, opts?.gain);
  } else {
    if (typeof navigator !== "undefined" && navigator.userActivation?.hasBeenActive === false) {
      return;
    }
    const t0 = performance.now();
    const maxDelay = opts?.maxDelay ?? 120;
    try {
      ctx.resume().then(
        () => {
          if (maxDelay > 0 && performance.now() - t0 > maxDelay) return;
          if (ctx.state === "running") triggerSound(ctx, sound, vol, opts?.gain);
        },
        () => {},
      );
    } catch {
      // ignore resume errors
    }
  }
}

// --- Continuous flight drone voice -------------------------------------------

const BASE_FLIGHT_VOICE = {
  volume: 1.702,
  fadeIn: 0.22,
  fadeOut: 0.32,
  pitch: 330,
  cutoff: 1000,
  air: 0.25,
  tone: 0.1,
  triangle: 0,
  overtone: 0,
  resonance: 0,
};

function evalRamp(ramp, time) {
  const u = clamp01((time - ramp.at) / ramp.duration);
  return ramp.from + (ramp.to - ramp.from) * (0.5 - 0.5 * Math.cos(Math.PI * u));
}

function createFlightVoice(ctx, dest = ctx.destination) {
  let nodes;
  let stopTimer;
  let ramp = { from: 0, to: 0, at: 0, duration: 0.01 };

  // Deterministic white-noise buffer
  const noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const chan = noiseBuf.getChannelData(0);
  let seed = 1979;
  for (let i = 0; i < chan.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    chan[i] = seed / 2147483648;
  }

  function spawn(cfg) {
    const source = ctx.createBufferSource();
    source.buffer = noiseBuf;
    source.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = Math.max(80, Math.min(ctx.sampleRate / 2, cfg.cutoff));
    filter.Q.value = 0.7 + cfg.resonance * 4;

    const air = ctx.createGain();
    air.gain.value = clamp01(cfg.air) * 0.04;

    const pitch = Math.max(40, Math.min(4000, cfg.pitch));
    const tone = ctx.createOscillator();
    tone.type = "sine";
    tone.frequency.value = pitch;

    const body = ctx.createGain();
    body.gain.value = clamp01(cfg.tone) * 0.012;

    const triangle = ctx.createOscillator();
    triangle.type = "triangle";
    triangle.frequency.value = pitch;

    const harmonic = ctx.createOscillator();
    harmonic.type = "sine";
    harmonic.frequency.value = pitch * 2;

    const round = ctx.createGain();
    round.gain.value = 1 - cfg.triangle;
    const edge = ctx.createGain();
    edge.gain.value = cfg.triangle * 0.6;
    const overtone = ctx.createGain();
    overtone.gain.value = cfg.overtone * 0.5;

    const toneFilter = ctx.createBiquadFilter();
    toneFilter.type = "lowpass";
    toneFilter.frequency.value = Math.min(4800, pitch * 3);
    toneFilter.Q.value = 0.7;

    const envelope = ctx.createGain();
    envelope.gain.value = 0;
    const level = ctx.createGain();
    level.gain.value = 0;

    source.connect(filter).connect(air).connect(envelope);
    tone.connect(round).connect(body);
    triangle.connect(edge).connect(body);
    harmonic.connect(overtone).connect(body);
    body.connect(toneFilter).connect(envelope);
    envelope.connect(level).connect(dest);

    source.start();
    tone.start();
    triangle.start();
    harmonic.start();

    return {
      source,
      tone,
      triangle,
      harmonic,
      round,
      edge,
      overtone,
      toneFilter,
      filter,
      air,
      body,
      envelope,
      level,
    };
  }

  const silence = () => {
    clearTimeout(stopTimer);
    stopTimer = undefined;
    if (nodes) {
      nodes.envelope.gain.cancelScheduledValues(ctx.currentTime);
      nodes.envelope.gain.setValueAtTime(0, ctx.currentTime);
      nodes.source.stop();
      nodes.tone.stop();
      nodes.triangle.stop();
      nodes.harmonic.stop();
      for (const node of Object.values(nodes)) node.disconnect();
      nodes = undefined;
    }
    ramp = { from: 0, to: 0, at: ctx.currentTime, duration: 0.01 };
  };

  return {
    set(active, cfg = BASE_FLIGHT_VOICE) {
      if (!nodes && !active) return;
      nodes ??= spawn(cfg);
      const now = ctx.currentTime;
      const pitch = Math.max(40, Math.min(4000, cfg.pitch));
      nodes.tone.frequency.setTargetAtTime(pitch, now, 0.04);
      nodes.triangle.frequency.setTargetAtTime(pitch, now, 0.04);
      nodes.harmonic.frequency.setTargetAtTime(pitch * 2, now, 0.04);
      nodes.round.gain.setTargetAtTime(1 - cfg.triangle, now, 0.04);
      nodes.edge.gain.setTargetAtTime(cfg.triangle * 0.6, now, 0.04);
      nodes.overtone.gain.setTargetAtTime(cfg.overtone * 0.5, now, 0.04);
      nodes.toneFilter.frequency.setTargetAtTime(Math.min(4800, pitch * 3), now, 0.04);
      nodes.filter.frequency.setTargetAtTime(
        Math.max(80, Math.min(ctx.sampleRate / 2, cfg.cutoff)),
        now,
        0.04,
      );
      nodes.filter.Q.setTargetAtTime(0.7 + cfg.resonance * 4, now, 0.04);
      nodes.air.gain.setTargetAtTime(clamp01(cfg.air) * 0.04, now, 0.025);
      nodes.body.gain.setTargetAtTime(clamp01(cfg.tone) * 0.012, now, 0.025);
      nodes.level.gain.setTargetAtTime(Math.max(0, cfg.volume) * 1.92, now, 0.025);

      const target = active ? 1 : 0;
      if (ramp.to === target) return;
      clearTimeout(stopTimer);

      const cur = evalRamp(ramp, now);
      ramp = {
        from: cur,
        to: target,
        at: now,
        duration: Math.max(0.01, active ? cfg.fadeIn : cfg.fadeOut),
      };
      const curve = Float32Array.from({ length: 65 }, (_, i) =>
        evalRamp(ramp, now + (ramp.duration * i) / 64),
      );
      holdParam(nodes.envelope.gain, now);
      nodes.envelope.gain.setValueAtTime(cur, now);
      nodes.envelope.gain.setValueCurveAtTime(curve, now, ramp.duration);
      if (!active) {
        stopTimer = setTimeout(silence, ramp.duration * 1000 + 30);
      }
    },
    silence,
    dispose: silence,
  };
}

// --- Sound palette -----------------------------------------------------------

const ROOT_HZ = BASE_FLIGHT_VOICE.pitch;
const SINE = "sine";

const SFX_SELECT = {
  masterGain: 0.4,
  layers: [
    { kind: "noise", filterType: "bandpass", filterFrequency: 4600, filterQ: 1.8, attack: 0.001, decay: 0.016, peak: 0.12 },
    { kind: "tone", waveform: SINE, frequency: 3200, offset: 0.006, attack: 0.001, decay: 0.05, peak: 0.02 },
  ],
};

const SFX_DISPATCH = {
  masterGain: 0.4,
  layers: [
    { kind: "tone", waveform: SINE, frequency: ROOT_HZ * 0.5, attack: 0.004, decay: 0.035, peak: 0.03 },
    { kind: "tone", waveform: SINE, frequency: ROOT_HZ * 0.75, glideTo: ROOT_HZ * 1.3, glideTime: 0.07, offset: 0.045, attack: 0.006, decay: 0.1, peak: 0.04 },
    { kind: "tone", waveform: SINE, frequency: ROOT_HZ * 2, offset: 0.07, attack: 0.008, decay: 0.12, peak: 0.01 },
  ],
};

const SFX_PLUNGE = {
  masterGain: 0.5,
  layers: [
    { kind: "tone", waveform: SINE, frequency: 150, glideTo: 68, glideTime: 0.16, attack: 0.004, decay: 0.22, peak: 0.07 },
    { kind: "noise", filterType: "lowpass", filterFrequency: 1800, filterTo: 240, filterTime: 0.14, attack: 0.006, decay: 0.16, peak: 0.05 },
  ],
};

const makeStrikeSound = (ratio) => {
  const f = ROOT_HZ * ratio;
  return {
    masterGain: 0.45,
    layers: [
      { kind: "noise", filterType: "highpass", filterFrequency: 2800, attack: 0.002, decay: 0.03, peak: 0.045 },
      { kind: "tone", waveform: SINE, frequency: f * 1.1, glideTo: f, glideTime: 0.045, attack: 0.004, decay: 0.16, peak: 0.045 },
      { kind: "tone", waveform: SINE, frequency: f * 0.5, attack: 0.003, decay: 0.05, peak: 0.02 },
      { kind: "tone", waveform: SINE, frequency: f * 2, offset: 0.1, attack: 0.025, decay: 0.5, peak: 0.02, envelope: "smooth" },
      { kind: "tone", waveform: SINE, frequency: f * 3, offset: 0.1, attack: 0.03, decay: 0.35, peak: 0.006 },
    ],
    shimmer: { delay: 0.12, feedback: 0.22, wet: 0.12, lowpass: 3600 },
  };
};

const STRIKE_RATIOS = [1, 1.25, 1.5];

const SFX_TICK = {
  masterGain: 0.35,
  layers: [
    { kind: "noise", filterType: "highpass", filterFrequency: 3200, attack: 0.001, decay: 0.01, peak: 0.07 },
    { kind: "tone", waveform: SINE, frequency: 2350, attack: 0.001, decay: 0.016, peak: 0.01 },
  ],
};

const SFX_PICK = {
  masterGain: 0.4,
  layers: [
    { kind: "noise", filterType: "bandpass", filterFrequency: 2600, filterQ: 2, attack: 0.001, decay: 0.02, peak: 0.07 },
    { kind: "tone", waveform: SINE, frequency: ROOT_HZ * 3, attack: 0.002, decay: 0.14, peak: 0.018 },
    { kind: "tone", waveform: SINE, frequency: ROOT_HZ * 1.5, offset: 0.012, attack: 0.004, decay: 0.2, peak: 0.014 },
  ],
};

const makeCrackleLayers = (count, span, startWeight, endWeight, peakScale) =>
  Array.from({ length: count }, (_, i) => {
    const jitter = [0.3, -0.2, 0.45, -0.4, 0.1, 0.35, -0.3, 0.2, -0.1, 0.4, -0.35, 0.15][i % 12];
    const u = i / Math.max(1, count - 1);
    return {
      kind: "noise",
      filterType: "bandpass",
      filterFrequency: 1700 + 2800 * ((i * 0.618) % 1),
      filterQ: 3,
      offset: Math.max(0, u * span + (jitter * span) / count),
      attack: 0.001,
      decay: 0.018 + 0.02 * ((i * 0.37) % 1),
      peak: peakScale * (startWeight + (endWeight - startWeight) * u),
    };
  });

const SFX_SEAL = {
  masterGain: 0.4,
  layers: [
    ...makeCrackleLayers(11, 0.8, 1, 0.25, 0.05),
    { kind: "tone", waveform: SINE, frequency: ROOT_HZ * 0.5, glideTo: ROOT_HZ * 0.36, glideTime: 0.6, attack: 0.06, decay: 0.7, peak: 0.012 },
  ],
};

const SFX_OPEN = {
  masterGain: 0.4,
  layers: [
    ...makeCrackleLayers(9, 0.55, 0.3, 1, 0.045),
    { kind: "tone", waveform: SINE, frequency: ROOT_HZ * 2, offset: 0.58, attack: 0.02, decay: 0.7, peak: 0.03, envelope: "smooth" },
    { kind: "tone", waveform: SINE, frequency: ROOT_HZ * 3, offset: 0.6, attack: 0.03, decay: 0.45, peak: 0.008 },
  ],
  shimmer: { delay: 0.11, feedback: 0.2, wet: 0.12, lowpass: 3800 },
};

const SOUND_EVENTS = {
  select: [{ sound: SFX_SELECT, volume: 2.3 }],
  dispatch: [{ sound: SFX_DISPATCH, volume: 0.7 }],
  plunge: [{ sound: SFX_PLUNGE, volume: 0.28 }],
  strike0: [{ sound: makeStrikeSound(STRIKE_RATIOS[0]), volume: 0.5 }],
  strike1: [{ sound: makeStrikeSound(STRIKE_RATIOS[1]), volume: 0.5 }],
  strike2: [{ sound: makeStrikeSound(STRIKE_RATIOS[2]), volume: 0.5 }],
  tick: [{ sound: SFX_TICK, volume: 0.45 }],
  pick: [{ sound: SFX_PICK, volume: 0.8 }],
  seal: [{ sound: SFX_SEAL, volume: 0.9 }],
  open: [{ sound: SFX_OPEN, volume: 0.6 }],
};

function flightVoiceConfig({ speed, depth }) {
  const s = clamp01((speed - 0.6) / 2.2);
  const d = clamp01(depth);
  return {
    ...BASE_FLIGHT_VOICE,
    fadeIn: 0.18,
    fadeOut: 0.12,
    volume: BASE_FLIGHT_VOICE.volume * 0.9 * (0.7 + 0.3 * s) * (1 - 0.5 * d),
    pitch: ROOT_HZ * (0.8 + 0.45 * s) * (1 - 0.25 * d),
    cutoff: (700 + 2300 * s) * (1 - 0.72 * d),
    air: 0.2 + 0.35 * s,
    tone: 0.1 + 0.15 * d,
    resonance: 0.25 * d,
  };
}

// --- Sound preference + browser autoplay unlock store ------------------------

const STORAGE_KEY = "opentunnel:sfx";

function createPrefStore() {
  const read = () => {
    try {
      return typeof window !== "undefined" && window.localStorage?.getItem(STORAGE_KEY) === "on";
    } catch {
      return false;
    }
  };
  let enabled = read();
  const listeners = new Set();
  const set = (next) => {
    if (next !== enabled) {
      enabled = next;
      for (const fn of listeners) fn();
    }
  };
  return {
    get: () => enabled,
    toggle() {
      const next = !enabled;
      try {
        window.localStorage?.setItem(STORAGE_KEY, next ? "on" : "off");
      } catch {
        // ignore storage errors
      }
      set(next);
      return next;
    },
    refresh: () => set(read()),
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

function createUnlockStore() {
  let ctx = null;
  let running = false;
  const listeners = new Set();

  const update = () => {
    const next = ctx?.state === "running";
    if (next !== running) {
      running = next;
      for (const fn of listeners) fn();
    }
  };

  const attach = () => {
    const nextCtx = getAudioContext();
    if (nextCtx !== ctx) {
      ctx?.removeEventListener("statechange", update);
      ctx = nextCtx;
      ctx?.addEventListener("statechange", update);
    }
    update();
    return ctx;
  };

  return {
    get: () => running,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    unlock() {
      const cur = attach();
      if (!cur || cur.state === "running" || cur.state === "closed") return;
      if (
        typeof navigator !== "undefined" &&
        navigator.userActivation &&
        !navigator.userActivation.hasBeenActive
      ) {
        update();
        return;
      }
      try {
        cur.resume().then(update, update);
      } catch {
        update();
      }
    },
    needsUnlock: () => attach()?.state !== "running",
  };
}

const prefStore = createPrefStore();
const unlockStore = createUnlockStore();
let justUnlocked = false;
let unlockCooldown;

const tryUnlock = () => {
  if (!prefStore.get()) return;
  if (unlockStore.needsUnlock()) {
    justUnlocked = true;
    clearTimeout(unlockCooldown);
    unlockCooldown = setTimeout(() => {
      justUnlocked = false;
    }, 600);
  }
  unlockStore.unlock();
};

const onStorage = (ev) => {
  if (ev.key === STORAGE_KEY || ev.key === null) {
    prefStore.refresh();
    tryUnlock();
  }
};

let subscriberCount = 0;
function subscribeAudioStores(cb) {
  const u1 = prefStore.subscribe(cb);
  const u2 = unlockStore.subscribe(cb);
  if (subscriberCount++ === 0 && typeof window !== "undefined") {
    window.addEventListener("pointerdown", tryUnlock, { capture: true, passive: true });
    window.addEventListener("keydown", tryUnlock, true);
    window.addEventListener("storage", onStorage);
    tryUnlock();
  }
  return () => {
    u1();
    u2();
    if (--subscriberCount === 0 && typeof window !== "undefined") {
      window.removeEventListener("pointerdown", tryUnlock, true);
      window.removeEventListener("keydown", tryUnlock, true);
      window.removeEventListener("storage", onStorage);
    }
  };
}

export function useSoundEnabled() {
  return useSyncExternalStore(subscribeAudioStores, prefStore.get, () => false);
}

export function useAudioUnlocked() {
  return useSyncExternalStore(subscribeAudioStores, unlockStore.get, () => false);
}

export function toggleSound() {
  if (prefStore.get() && (justUnlocked || unlockStore.needsUnlock())) {
    justUnlocked = false;
    unlockStore.unlock();
    return;
  }
  if (prefStore.toggle()) {
    unlockStore.unlock();
    for (const item of SOUND_EVENTS.select) {
      playSound(item.sound, { volume: item.volume });
    }
  }
}

// --- Viewport-attenuated cue & flight audio driver ---------------------------

function viewportOverlap(rect, vp) {
  if (rect.width <= 0 || rect.height <= 0 || vp.width <= 0 || vp.height <= 0) return 0;
  const overlap1D = (a, al, b, bl) =>
    Math.max(0, Math.min(a + al, b + bl) - Math.max(a, b)) / Math.min(al, bl);
  const ratio = Math.min(
    1,
    overlap1D(rect.left, rect.width, vp.left, vp.width) *
      overlap1D(rect.top, rect.height, vp.top, vp.height),
  );
  return ratio * ratio * (3 - 2 * ratio);
}

function useViewportGain(hostRef, active) {
  const enabled = useSoundEnabled();
  const gain = useMotionValue(0);

  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el || !enabled || !active) {
      gain.set(0);
      return;
    }

    let rafId = 0;
    const measure = () => {
      rafId = 0;
      if (document.hidden) {
        gain.set(0);
        return;
      }
      const vv = window.visualViewport;
      gain.set(
        viewportOverlap(el.getBoundingClientRect(), {
          left: vv?.offsetLeft ?? 0,
          top: vv?.offsetTop ?? 0,
          width: vv?.width ?? window.innerWidth,
          height: vv?.height ?? window.innerHeight,
        }),
      );
    };
    const schedule = () => {
      rafId ||= requestAnimationFrame(measure);
    };

    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    document.addEventListener("visibilitychange", measure);
    measure();

    return () => {
      ro.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("visibilitychange", measure);
      if (rafId) cancelAnimationFrame(rafId);
      gain.set(0);
    };
  }, [hostRef, active, enabled, gain]);

  return useMemo(
    () => ({ get: () => gain.get(), subscribe: (fn) => gain.on("change", fn) }),
    [gain],
  );
}

function createFlightFollower(gainStore) {
  let state;
  let lastCfg;
  const silence = () => {
    lastCfg = undefined;
    state?.voice.silence();
  };
  return {
    follow(cfg) {
      if (!cfg) {
        if (lastCfg) state?.voice.set(false, lastCfg);
        lastCfg = undefined;
        return;
      }
      if (!state) {
        const ctx = getAudioContext();
        if (!ctx || ctx.state !== "running" || gainStore.get() <= 0) return;
        const bus = ctx.createGain();
        bus.gain.value = gainStore.get();
        bus.connect(ctx.destination);
        state = {
          bus,
          voice: createFlightVoice(ctx, bus),
          stopGain: bindGainStore(bus, gainStore, silence),
        };
      }
      lastCfg = cfg;
      state.voice.set(true, cfg);
    },
    silence,
    dispose() {
      silence();
      state?.stopGain();
      state?.voice.dispose();
      state?.bus.disconnect();
      state = undefined;
    },
  };
}

function buildCueList(dispatches, crossings, duration) {
  const cues = dispatches.flatMap((d, idx) => {
    const c = crossings[idx];
    return [
      ...reelTickTimes(d.send).map((at) => ({ at, event: "tick" })),
      { at: d.send - FLIGHT_TUNING.slide - FLIGHT_TUNING.rest, event: "pick" },
      { at: d.send - FLIGHT_TUNING.slide * 0.36, event: "seal" },
      ...(c
        ? [{ at: c.gate.start + (c.gate.end - c.gate.start) * 0.15, event: "open" }]
        : []),
      { at: d.send - 0.045, event: "dispatch" },
      ...(c ? [{ at: c.enter, event: "plunge" }] : []),
      { at: d.contact, event: `strike${d.route % 3}` },
    ];
  });

  return cues
    .map((cue) => ({ ...cue, at: ((cue.at % duration) + duration) % duration }))
    .sort((a, b) => a.at - b.at);
}

function cuesBetween(cues, duration, from, to) {
  if (to <= from || to - from > 0.12) return [];
  const hits = [];
  const firstCycle = Math.max(0, Math.floor(from / duration));
  const lastCycle = Math.floor(to / duration);
  for (let cycle = firstCycle; cycle <= lastCycle; cycle++) {
    for (const cue of cues) {
      const t = cycle * duration + cue.at;
      if (from < t && t <= to) hits.push({ ...cue, at: t });
    }
  }
  return hits;
}

function activeFlightConfig(elapsedTime, dispatches, crossings, duration) {
  if (elapsedTime < 0) return undefined;
  const mod = elapsedTime % duration;
  for (let i = 0; i < dispatches.length; i++) {
    const d = dispatches[i];
    if (mod < d.send || mod >= d.contact) continue;
    const c = crossings[i];
    return flightVoiceConfig({
      speed: c?.speedAt(mod) ?? 1,
      depth: c
        ? smoothstep01((mod - c.enter) / 0.12) * (1 - smoothstep01((mod - c.leave + 0.08) / 0.08))
        : 0,
    });
  }
  return undefined;
}

function fireCueEvent(eventName, gainStore) {
  if (gainStore.get() <= 0) return;
  const items = SOUND_EVENTS[eventName];
  if (!items) return;
  for (const item of items) {
    playSound(item.sound, { volume: item.volume, gain: gainStore, maxDelay: 0 });
  }
}

export function useDiagramAudio(elapsed, hostRef, active, crossings, dispatches, duration) {
  const gainStore = useViewportGain(hostRef, active);
  const cues = useMemo(
    () => buildCueList(dispatches, crossings, duration),
    [dispatches, crossings, duration],
  );
  const follower = useMemo(() => createFlightFollower(gainStore), [gainStore]);

  useEffect(() => () => follower.dispose(), [follower]);
  useEffect(() => elapsed.on("animationCancel", follower.silence), [elapsed, follower]);

  const prevRef = useRef(elapsed.get());
  useMotionValueEvent(elapsed, "change", (cur) => {
    const prev = prevRef.current;
    prevRef.current = cur;
    if (!active || !elapsed.isAnimating() || cur <= prev || cur - prev > 0.12) {
      follower.silence();
      return;
    }
    for (const hit of cuesBetween(cues, duration, prev, cur)) {
      fireCueEvent(hit.event, gainStore);
    }
    follower.follow(activeFlightConfig(cur, dispatches, crossings, duration));
  });
}
