import { useEffect, useId, useMemo, useRef, useState } from "react";
import { motion, useMotionValue, useMotionValueEvent, useTransform } from "motion/react";
import {
  CARD_FLASH_CONFIG,
  DEFAULT_ROUTES,
  DEFAULT_SEQUENCE,
  FLIGHT_DURATION_MS,
  FLIGHT_DURATION_S,
  FLIGHT_TUNING,
  GATHER_DURATION_MS,
  browserChoosingIntensity,
  buildSchedule,
  computeCardMetrics,
  createCrossing,
  membraneTouchBell,
  packetPosition,
  useCardMotion,
  useSceneClock,
} from "./timeline.js";
import { CardField, GateField, RelayField } from "./shaders.jsx";
import { CipherCanvas, PulseGlow, SignalPulse } from "./SignalEffects.jsx";
import {
  ArrowsLeftRightIcon,
  RouteShapeIcon,
  SpeakerHighIcon,
  SpeakerSlashIcon,
  SpinningGlobe,
} from "./icons.jsx";
import {
  toggleSound,
  useAudioUnlocked,
  useDiagramAudio,
  useSoundEnabled,
} from "./sound.js";
import "./TunnelDiagram.css";

// --- Layout primitives -------------------------------------------------------

function DiagramFrame({ className = "", ...props }) {
  return <section {...props} className={`diagram-frame ${className}`} />;
}

function NodeCard({
  name,
  icon,
  color,
  iconColor,
  frameColor,
  insetColor,
  children,
  className = "",
  ...props
}) {
  return (
    <motion.section
      {...props}
      className={`diagram-frame node-card ${className}`}
      style={{ borderColor: frameColor }}
    >
      <motion.span
        className="node-card-inset"
        style={{ borderColor: insetColor }}
        aria-hidden="true"
      />
      <motion.div className="node-card-name" style={{ color }}>
        <motion.span
          className="node-card-icon"
          style={{ color: iconColor }}
          aria-hidden="true"
        >
          {icon}
        </motion.span>
        <span className="node-card-label">{name}</span>
      </motion.div>
      {children}
    </motion.section>
  );
}

function Wire({ d }) {
  return <path d={d} fill="none" stroke="#383838" strokeWidth={1} />;
}

function SignalGroup({ glows, children }) {
  return (
    <>
      {glows}
      <g>{children}</g>
    </>
  );
}

const rectToBorderPath = (r) =>
  `M${r.x + 0.5} ${r.y + 0.5}h${r.width - 1}v${r.height - 1}h${1 - r.width}Z`;

function findFractionAtX(svgPath, totalLen, targetX) {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (svgPath.getPointAtLength(mid * totalLen).x < targetX) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

// --- Node components ---------------------------------------------------------

function BrowserNode({ label, clock, reduced, dispatchStarts, sceneDuration }) {
  const anim = useCardMotion(clock, { dispatches: dispatchStarts, reduced });
  return (
    <NodeCard
      name={label}
      icon={<SpinningGlobe clock={clock} reduced={reduced} period={sceneDuration} />}
      data-node="browser"
      aria-label={`A visitor's ${label}`}
      {...anim}
    >
      {!reduced && (
        <CardField
          clock={clock}
          at={dispatchStarts}
          origin={[1, 0.5]}
          mode="ember"
          className="tunnel-card-field"
        />
      )}
    </NodeCard>
  );
}

function RelayNode({ label, clock, reduced, crossings, fronts, now }) {
  const running = useMemo(() => crossings.map((c) => [c.enter, c.leave]), [crossings]);
  const anim = useCardMotion(clock, { dispatches: [], running, reduced });
  return (
    <NodeCard
      name={label}
      icon={<ArrowsLeftRightIcon size={16} />}
      data-node="relay"
      aria-label="The relay, which cannot decrypt"
      {...anim}
    >
      {!reduced && (
        <RelayField fronts={fronts} now={now} className="tunnel-relay-field" />
      )}
    </NodeCard>
  );
}

function RouteNode({ route, routeIndex, clock, reduced, dispatches }) {
  const contacts = useMemo(
    () => dispatches.filter((d) => d.route === routeIndex).map((d) => d.contact),
    [dispatches, routeIndex],
  );
  const opts = useMemo(() => ({ dispatches: contacts, reduced }), [contacts, reduced]);
  const anim = useCardMotion(clock, opts);
  const { rest, active } = CARD_FLASH_CONFIG.icon;

  const iconColor = useTransform(clock, (t) => {
    const v = Math.round(rest + computeCardMetrics(t, opts).flash * (active - rest));
    return `rgb(${v} ${v} ${v})`;
  });

  return (
    <NodeCard
      name={route.name}
      icon={<RouteShapeIcon shape={route.shape ?? routeIndex} />}
      data-node={route.id}
      aria-label={`${route.name} on ${route.target}`}
      {...anim}
      iconColor={iconColor}
    >
      {!reduced && (
        <CardField
          clock={clock}
          at={contacts}
          origin={[0, 0.5]}
          mode="strike"
          className="tunnel-card-field"
        />
      )}
      <span className="node-card-detail">{route.target}</span>
    </NodeCard>
  );
}

// --- Geometry, SVG wires, signals, gates & cipher overlay --------------------

function SignalLayer({
  clock,
  reduced,
  panelsRef,
  routes,
  dispatches,
  dispatchStarts,
  sceneDuration,
  onCrossings,
  fronts,
  now,
}) {
  const uid = useId().replace(/:/g, "");
  const clockMs = useTransform(clock, (s) => s * 1000);
  const [layout, setLayout] = useState(null);

  useEffect(() => {
    const container = panelsRef.current;
    if (!container) return;

    const measure = () => {
      const rootRect = container.getBoundingClientRect();
      const rel = (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left - rootRect.left, y: r.top - rootRect.top, width: r.width, height: r.height };
      };
      const node = (id) => container.querySelector(`[data-node="${id}"]`);
      const browserEl = node("browser");
      const relayEl = node("relay");
      const machineEl = container.querySelector("[data-machine]");
      const routeEls = routes.map((r) => node(r.id));

      if (!browserEl || !relayEl || !machineEl || routeEls.some((el) => !el)) return;

      setLayout({
        width: container.clientWidth,
        height: container.clientHeight,
        browser: rel(browserEl),
        relay: rel(relayEl),
        machine: rel(machineEl),
        routes: routeEls.map(rel),
      });
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    for (const el of container.querySelectorAll("[data-node], [data-machine]")) {
      ro.observe(el);
    }
    return () => ro.disconnect();
  }, [panelsRef, routes]);

  const geometry = useMemo(() => {
    if (!layout) return null;
    const { browser, relay, machine, routes: routeRects } = layout;
    const midY = (r) => r.y + r.height / 2;

    const browserOut = { x: browser.x + browser.width, y: midY(browser) };
    const relayIn = { x: relay.x, y: midY(relay) };
    const relayOut = { x: relay.x + relay.width, y: midY(relay) };
    const routeIn = (r) => ({ x: r.x, y: midY(r) });
    const entry = {
      x: machine.x,
      y: Math.max(
        machine.y + 28,
        Math.min(machine.y + machine.height - 28, relayOut.y),
      ),
    };
    const splitX = entry.x + Math.max(14, Math.min(36, (routeRects[0].x - machine.x) * 0.5));

    const smoothLink = (a, b) => {
      if (Math.abs(a.y - b.y) < 1) return `L${b.x} ${b.y}`;
      const mx = (a.x + b.x) / 2;
      return `C${mx} ${a.y} ${mx} ${b.y} ${b.x} ${b.y}`;
    };

    const branchPath = (rect) => {
      const dst = routeIn(rect);
      if (Math.abs(dst.y - entry.y) < 1) return `H${dst.x}`;
      const cx = (splitX + dst.x) / 2;
      return `H${splitX}C${cx} ${entry.y} ${cx} ${dst.y} ${dst.x} ${dst.y}`;
    };

    const reqSeg = smoothLink(browserOut, relayIn);
    const machineSeg = smoothLink(relayOut, entry);
    const trunk = `M${browserOut.x} ${browserOut.y}${reqSeg}L${relayOut.x} ${relayOut.y}${machineSeg}`;

    const legs = dispatches.map((disp) => {
      const rect = routeRects[disp.route];
      const d = trunk + branchPath(rect);
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", d);
      const length = path.getTotalLength();
      const enter = findFractionAtX(path, length, relay.x);
      const leave = findFractionAtX(path, length, relay.x + relay.width);
      const gate = findFractionAtX(path, length, machine.x);
      const crossing = createCrossing(disp.send, {
        enter,
        leave,
        gate,
        gateWidth: FLIGHT_TUNING.gateReach / length,
        exit: 4 / length,
        exitWidth: FLIGHT_TUNING.exitReach / length,
      });
      return {
        d,
        path,
        length,
        ease: crossing.ease,
        crossing,
        send: disp.send,
        route: disp.route,
        shape: routes[disp.route]?.shape ?? disp.route,
        border: gate,
      };
    });

    const makeTouch = (borderX, crossTimeOf) => (time) => {
      let push = 0;
      let approach = 0;
      let sinceCross = 99;
      for (const leg of legs) {
        const crossAt = crossTimeOf(leg);
        if (time >= crossAt) sinceCross = Math.min(sinceCross, time - crossAt);
        const pt = packetPosition(leg, time, browser, FLIGHT_DURATION_S, sceneDuration);
        if (!pt) continue;
        const dx = pt.x - borderX;
        push = Math.max(push, membraneTouchBell(dx));
        if (dx < 0) approach = Math.max(approach, Math.exp(dx / 60));
      }
      return { push, approach, sinceCross };
    };

    return {
      browserOut,
      routeIn,
      entry,
      legs,
      touches: {
        browser: makeTouch(browserOut.x, (leg) => leg.send),
        machine: makeTouch(
          machine.x,
          (leg) => leg.send + leg.ease.inverse(leg.border) * FLIGHT_DURATION_S,
        ),
      },
      wires: {
        request: `M${browserOut.x} ${browserOut.y}${reqSeg}`,
        toMachine: `M${relayOut.x} ${relayOut.y}${machineSeg}`,
        hops: routeRects.map((r) => `M${entry.x} ${entry.y}${branchPath(r)}`),
      },
    };
  }, [layout, dispatches, routes, sceneDuration]);

  useMotionValueEvent(clock, "change", (t) => {
    now.set(t);
    if (!geometry || !layout) {
      fronts.set([]);
      return;
    }
    const relayInner = { x: layout.relay.x + 1, width: layout.relay.width - 2 };
    const activeFronts = [];
    for (let i = 0; i < geometry.legs.length; i++) {
      const leg = geometry.legs[i];
      const dt = t - leg.send;
      if (dt < 0 || dt > FLIGHT_DURATION_S) continue;
      const x = leg.path.getPointAtLength(leg.ease.at(dt / FLIGHT_DURATION_S) * leg.length).x;
      activeFronts.push({ leg: i, x: (x - relayInner.x) / relayInner.width });
    }
    fronts.set(activeFronts);
  });

  const crossings = useMemo(
    () => (geometry ? geometry.legs.map((l) => l.crossing) : []),
    [geometry],
  );

  useEffect(() => {
    if (geometry) onCrossings(crossings);
  }, [geometry, crossings, onCrossings]);

  if (!layout || !geometry) return null;

  const { browser, relay, machine, routes: routeRects } = layout;
  const { browserOut, routeIn, entry, legs, touches, wires } = geometry;
  const openingRect = (w) => ({
    x: machine.x - Math.floor(w / 2),
    y: entry.y - 18,
    width: w,
    height: 36,
  });

  const reflection = {
    borders: [browser, relay, machine, ...routeRects].map(rectToBorderPath).join(""),
    strength: 0.9,
    radius: 110,
  };

  return (
    <>
      <svg
        className="tunnel-signals"
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        aria-hidden="true"
      >
        <defs>
          <mask
            id={`${uid}-relay-cutout`}
            maskUnits="userSpaceOnUse"
            x={0}
            y={0}
            width={layout.width}
            height={layout.height}
          >
            <rect width={layout.width} height={layout.height} fill="white" />
            <rect
              x={relay.x + 1}
              y={relay.y + 1}
              width={relay.width - 2}
              height={relay.height - 2}
              fill="black"
            />
          </mask>
          <linearGradient id={`${uid}-opening`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#000" stopOpacity="0" />
            <stop offset=".5" stopColor="#000" stopOpacity="1" />
            <stop offset="1" stopColor="#000" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={`${uid}-opening-dim`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#fff" />
            <stop offset=".5" stopColor="#333" />
            <stop offset="1" stopColor="#fff" />
          </linearGradient>
          <mask
            id={`${uid}-openings`}
            maskUnits="userSpaceOnUse"
            x={0}
            y={0}
            width={layout.width}
            height={layout.height}
          >
            <rect width={layout.width} height={layout.height} fill="white" />
            <rect {...openingRect(5)} fill={`url(#${uid}-opening-dim)`} />
          </mask>
        </defs>

        <rect {...openingRect(3)} fill={`url(#${uid}-opening)`} />
        <Wire d={wires.request} />
        <Wire d={wires.toMachine} />
        {wires.hops.map((d, i) => (
          <Wire key={i} d={d} />
        ))}

        <SignalGroup
          glows={
            !reduced && (
              <>
                <PulseGlow
                  id={`${uid}-browser-leave`}
                  {...browser}
                  rx={0}
                  cx={browserOut.x}
                  cy={browserOut.y}
                  clock={clockMs}
                  at={dispatchStarts.map((s) => s * 1000)}
                  role="leaving"
                  {...CARD_FLASH_CONFIG.ember}
                />
                {routeRects.map((rect, idx) => {
                  const hitsMs = dispatches
                    .filter((d) => d.route === idx)
                    .map((d) => d.contact * 1000);
                  const pt = routeIn(rect);
                  return (
                    <g key={idx}>
                      <PulseGlow
                        id={`${uid}-route-strike-${idx}`}
                        {...rect}
                        rx={0}
                        cx={pt.x}
                        cy={pt.y}
                        clock={clockMs}
                        at={hitsMs}
                        style="crack"
                        strength={1}
                        size={300}
                      />
                      <PulseGlow
                        id={`${uid}-route-${idx}`}
                        {...rect}
                        rx={0}
                        cx={pt.x}
                        cy={pt.y}
                        clock={clockMs}
                        at={hitsMs}
                        style="flood"
                        strength={1.2}
                      />
                    </g>
                  );
                })}
              </>
            )
          }
        >
          {!reduced && (
            <g mask={`url(#${uid}-relay-cutout)`}>
              {legs.map((leg, i) => (
                <SignalPulse
                  key={i}
                  d={leg.d}
                  clock={clockMs}
                  delay={leg.send * 1000 - GATHER_DURATION_MS}
                  duration={FLIGHT_DURATION_MS}
                  ease={leg.ease}
                  reflection={reflection}
                  underlayMask={`url(#${uid}-openings)`}
                />
              ))}
            </g>
          )}
        </SignalGroup>
      </svg>

      <GateField
        clock={clock}
        touch={touches.browser}
        border={browserOut.x}
        entryY={browserOut.y}
        top={browser.y}
        bottom={browser.y + browser.height}
      />
      <GateField
        clock={clock}
        touch={touches.machine}
        border={machine.x}
        entryY={entry.y}
        top={machine.y}
        bottom={machine.y + machine.height}
      />
      {!reduced && (
        <CipherCanvas
          clock={clock}
          legs={legs}
          width={layout.width}
          height={layout.height}
          origin={browser}
          relay={relay}
          gateX={machine.x}
          travel={FLIGHT_DURATION_S}
          sceneDuration={sceneDuration}
        />
      )}
    </>
  );
}

// --- Main exported component -------------------------------------------------

export function TunnelDiagram({
  sourceLabel = "browser",
  relayLabel = "*.opentunnel.xyz",
  machineLabel = "your machine",
  routes = DEFAULT_ROUTES,
  sequence = DEFAULT_SEQUENCE,
  enableSound = true,
  className = "",
}) {
  const schedule = useMemo(
    () => buildSchedule(sequence, routes.length),
    [sequence, routes.length],
  );
  const { duration: sceneDuration, dispatches } = schedule;
  const sendTimes = useMemo(() => dispatches.map((d) => d.send), [dispatches]);
  const dispatchStarts = useMemo(() => dispatches.map((d) => d.start), [dispatches]);

  const scene = useSceneClock(sceneDuration, {
    repeat: true,
    autoplay: true,
    after: 0,
  });

  const panelsRef = useRef(null);
  const [crossings, setCrossings] = useState([]);
  const fronts = useMotionValue([]);
  const now = useMotionValue(0);

  const prefOn = useSoundEnabled();
  const audioUnlocked = useAudioUnlocked();
  const soundActive = enableSound && prefOn && audioUnlocked;

  useDiagramAudio(
    scene.elapsed,
    scene.host,
    enableSound && scene.active && !scene.reduced,
    crossings,
    dispatches,
    sceneDuration,
  );

  const choosing = useTransform(scene.clock, (t) =>
    browserChoosingIntensity(sendTimes, t, sceneDuration),
  );

  return (
    <figure
      ref={scene.host}
      className={`tunnel-scene ${className}`.trim()}
      aria-label="A visitor's browser sends encrypted traffic through the relay, which scans it without being able to read it, to apps on your machine. Only your machine decrypts it."
    >
      {enableSound && (
        <button
          type="button"
          className="tunnel-sound"
          onClick={toggleSound}
          aria-pressed={soundActive}
          aria-label={
            soundActive ? "Turn the diagram's sound off" : "Turn the diagram's sound on"
          }
        >
          {soundActive ? <SpeakerHighIcon size={13} /> : <SpeakerSlashIcon size={13} />}
          <span>{soundActive ? "sound on" : "sound off"}</span>
        </button>
      )}

      <div
        ref={panelsRef}
        className={`tunnel-panels${enableSound ? " tunnel-panels-interactive" : ""}`}
        onClick={
          enableSound
            ? (e) => {
                if (!e.target.closest("a, button")) toggleSound();
              }
            : undefined
        }
      >
        <motion.div
          className="tunnel-column tunnel-visitor"
          style={{ "--choosing": choosing }}
        >
          <BrowserNode
            label={sourceLabel}
            clock={scene.clock}
            reduced={scene.reduced}
            dispatchStarts={dispatchStarts}
            sceneDuration={sceneDuration}
          />
        </motion.div>

        <div className="tunnel-column tunnel-relay">
          <RelayNode
            label={relayLabel}
            clock={scene.clock}
            reduced={scene.reduced}
            crossings={crossings}
            fronts={fronts}
            now={now}
          />
        </div>

        <DiagramFrame
          className="tunnel-machine"
          data-machine=""
          aria-label={machineLabel}
        >
          <span className="tunnel-machine-label" aria-hidden="true">
            <span>{machineLabel}</span>
          </span>
          <div className="tunnel-routes">
            {routes.map((route, idx) => (
              <RouteNode
                key={route.id}
                route={route}
                routeIndex={idx}
                clock={scene.clock}
                reduced={scene.reduced}
                dispatches={dispatches}
              />
            ))}
          </div>
        </DiagramFrame>

        <SignalLayer
          clock={scene.clock}
          reduced={scene.reduced}
          panelsRef={panelsRef}
          routes={routes}
          dispatches={dispatches}
          dispatchStarts={dispatchStarts}
          sceneDuration={sceneDuration}
          onCrossings={setCrossings}
          fronts={fronts}
          now={now}
        />
      </div>
    </figure>
  );
}
