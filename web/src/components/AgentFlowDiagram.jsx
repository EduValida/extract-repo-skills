import { useEffect, useId, useMemo, useRef, useState } from "react";
import { motion, useTransform } from "motion/react";
import {
  GATHER_DURATION_MS,
  useCardMotion,
  useSceneClock,
} from "../../tunnel-diagram/timeline.js";
import { CardField } from "../../tunnel-diagram/shaders.jsx";
import { PulseGlow, SignalPulse } from "../../tunnel-diagram/SignalEffects.jsx";
import "./AgentFlowDiagram.css";

const SCENE_DURATION_S = 12.2;

const PULSES = [
  { id: "git-llm", wire: "gitToLlm", send: 0.35, duration: 1.05 },
  { id: "cat-llm", wire: "catToLlm", send: 0.58, duration: 1.05 },
  { id: "llm-tools", wire: "llmToTools", send: 2.05, duration: 0.95 },
  { id: "tools-llm", wire: "toolsToLlm", send: 3.30, duration: 0.95 },
  { id: "llm-sub-1", wire: "llmToSubmit", send: 4.80, duration: 0.95 },
  { id: "sub-retry", wire: "submitToLlm", send: 6.15, duration: 1.0 },
  { id: "llm-sub-2", wire: "llmToSubmit", send: 7.60, duration: 0.95 },
  { id: "sub-out", wire: "submitToOut", send: 9.00, duration: 1.1 },
];

const ARRIVALS = {
  git: [0.35],
  catalog: [0.58],
  llm: [1.4, 1.63, 4.25, 7.15],
  tools: [3.0],
  submit: [5.75, 8.55],
  output: [10.1],
};

const ARRIVALS_MS = Object.fromEntries(
  Object.entries(ARRIVALS).map(([k, list]) => [k, list.map((s) => s * 1000)]),
);

const rectToBorderPath = (r) =>
  `M${r.x + 0.5} ${r.y + 0.5}h${r.width - 1}v${r.height - 1}h${1 - r.width}Z`;

function AgentCard({
  id,
  name,
  detail,
  clock,
  reduced,
  dispatches,
  origin,
  fieldMode = "strike",
  variant = "default",
  dotVariant = "default",
}) {
  const anim = useCardMotion(clock, { dispatches, reduced });
  const cardClass =
    variant === "external" ? "agent-card agent-card--external" : "agent-card";
  const dotClass =
    dotVariant === "external"
      ? "agent-card-dot agent-card-dot--external"
      : dotVariant === "verify"
        ? "agent-card-dot agent-card-dot--verify"
        : "agent-card-dot";

  return (
    <motion.div
      data-node={id}
      className={cardClass}
      style={{ borderColor: anim.frameColor }}
    >
      <motion.span
        className="agent-card-inset"
        style={{ borderColor: anim.insetColor }}
        aria-hidden="true"
      />
      {!reduced && (
        <CardField
          clock={clock}
          at={dispatches}
          origin={origin}
          mode={fieldMode}
          className="agent-card-field"
        />
      )}
      <div className="agent-card-head">
        <span className={dotClass} aria-hidden="true" />
        <motion.span className="agent-card-name" style={{ color: anim.color }}>
          {name}
        </motion.span>
      </div>
      <span className="agent-card-detail">{detail}</span>
    </motion.div>
  );
}

function SignalOverlay({ boardRef, clock, reduced }) {
  const uid = useId().replace(/:/g, "");
  const clockMs = useTransform(clock, (s) => s * 1000);
  const [layout, setLayout] = useState(null);

  useEffect(() => {
    const container = boardRef.current;
    if (!container) return;

    const measure = () => {
      const rootRect = container.getBoundingClientRect();
      const rel = (el) => {
        const r = el.getBoundingClientRect();
        return {
          x: r.left - rootRect.left,
          y: r.top - rootRect.top,
          width: r.width,
          height: r.height,
        };
      };
      const byNode = (id) => container.querySelector(`[data-node="${id}"]`);
      const ids = ["git", "catalog", "llm", "tools", "submit", "output"];
      const nodes = {};
      for (const id of ids) {
        const el = byNode(id);
        if (!el) return;
        nodes[id] = rel(el);
      }
      const loopEl = container.querySelector("[data-loop]");
      if (!loopEl) return;

      setLayout({
        width: container.clientWidth,
        height: container.clientHeight,
        loop: rel(loopEl),
        nodes,
      });
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    for (const el of container.querySelectorAll("[data-node], [data-loop]")) {
      ro.observe(el);
    }
    return () => ro.disconnect();
  }, [boardRef]);

  const geometry = useMemo(() => {
    if (!layout) return null;
    const { git, catalog, llm, tools, submit, output } = layout.nodes;

    const smoothH = (a, b) => {
      const mx = (a.x + b.x) / 2;
      return `M${a.x} ${a.y}C${mx} ${a.y} ${mx} ${b.y} ${b.x} ${b.y}`;
    };

    const smoothV = (a, b, bendX = 0) => {
      const my = (a.y + b.y) / 2;
      return `M${a.x} ${a.y}C${a.x + bendX} ${my} ${b.x + bendX} ${my} ${b.x} ${b.y}`;
    };

    const gitOut = { x: git.x + git.width, y: git.y + git.height * 0.5 };
    const llmInTop = { x: llm.x, y: llm.y + llm.height * 0.34 };
    const catOut = { x: catalog.x + catalog.width, y: catalog.y + catalog.height * 0.5 };
    const llmInBot = { x: llm.x, y: llm.y + llm.height * 0.68 };

    const llmToolsOut = { x: llm.x + llm.width * 0.22, y: llm.y + llm.height };
    const toolsIn = { x: tools.x + tools.width * 0.3, y: tools.y };
    const toolsOut = { x: tools.x + tools.width * 0.7, y: tools.y };
    const llmToolsIn = { x: llm.x + llm.width * 0.42, y: llm.y + llm.height };

    const llmSubOut = { x: llm.x + llm.width * 0.58, y: llm.y + llm.height };
    const subIn = { x: submit.x + submit.width * 0.3, y: submit.y };
    const subRetryOut = { x: submit.x + submit.width * 0.7, y: submit.y };
    const llmSubRetryIn = { x: llm.x + llm.width * 0.78, y: llm.y + llm.height };

    const subOut = { x: submit.x + submit.width, y: submit.y + submit.height * 0.5 };
    const outIn = { x: output.x, y: output.y + output.height * 0.5 };

    const wires = {
      gitToLlm: smoothH(gitOut, llmInTop),
      catToLlm: smoothH(catOut, llmInBot),
      llmToTools: smoothV(llmToolsOut, toolsIn, -18),
      toolsToLlm: smoothV(toolsOut, llmToolsIn, 16),
      llmToSubmit: smoothV(llmSubOut, subIn, -16),
      submitToLlm: smoothV(subRetryOut, llmSubRetryIn, 18),
      submitToOut: smoothH(subOut, outIn),
    };

    const labels = [
      {
        text: "tools ↔ diffs",
        x: ((llmToolsOut.x + toolsIn.x) / 2 + (toolsOut.x + llmToolsIn.x) / 2) / 2,
        y: (llm.y + llm.height + tools.y) / 2 + 3,
      },
      {
        text: "submit / retry",
        x: ((llmSubOut.x + subIn.x) / 2 + (subRetryOut.x + llmSubRetryIn.x) / 2) / 2,
        y: (llm.y + llm.height + submit.y) / 2 + 3,
      },
      {
        text: "accepted",
        x: (subOut.x + outIn.x) / 2,
        y: (subOut.y + outIn.y) / 2 - 9,
      },
    ];

    const impacts = {
      git: gitOut,
      catalog: catOut,
      llm: { x: llm.x + llm.width * 0.5, y: llm.y + llm.height * 0.5 },
      tools: toolsIn,
      submit: subIn,
      output: outIn,
    };

    const borders = [git, catalog, layout.loop, llm, tools, submit, output]
      .map(rectToBorderPath)
      .join("");

    return { wires, labels, impacts, borders };
  }, [layout]);

  if (!layout || !geometry) return null;

  const reflection = {
    borders: geometry.borders,
    strength: 0.85,
    radius: 105,
  };

  return (
    <svg
      className="agent-signals"
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      aria-hidden="true"
    >
      <path d={geometry.wires.gitToLlm} fill="none" stroke="#343434" strokeWidth={1} />
      <path d={geometry.wires.catToLlm} fill="none" stroke="#343434" strokeWidth={1} />
      <path d={geometry.wires.llmToTools} fill="none" stroke="#343434" strokeWidth={1} />
      <path d={geometry.wires.toolsToLlm} fill="none" stroke="#343434" strokeWidth={1} />
      <path d={geometry.wires.llmToSubmit} fill="none" stroke="#343434" strokeWidth={1} />
      <path
        d={geometry.wires.submitToLlm}
        fill="none"
        stroke="#524532"
        strokeWidth={1}
        strokeDasharray="3 3"
      />
      <path d={geometry.wires.submitToOut} fill="none" stroke="#343434" strokeWidth={1} />

      {geometry.labels.map((lbl) => (
        <text key={lbl.text} x={lbl.x} y={lbl.y} className="agent-wire-label">
          {lbl.text}
        </text>
      ))}

      {!reduced &&
        Object.entries(layout.nodes).map(([nodeId, rect]) => {
          const pt = geometry.impacts[nodeId];
          const isSource = nodeId === "git" || nodeId === "catalog";
          return (
            <PulseGlow
              key={nodeId}
              id={`${uid}-glow-${nodeId}`}
              {...rect}
              rx={0}
              cx={pt.x}
              cy={pt.y}
              clock={clockMs}
              at={ARRIVALS_MS[nodeId]}
              style={isSource ? "ember" : "flood"}
              strength={isSource ? 0.65 : 1.05}
              size={isSource ? 190 : 240}
            />
          );
        })}

      {!reduced &&
        PULSES.map((p) => (
          <SignalPulse
            key={p.id}
            d={geometry.wires[p.wire]}
            clock={clockMs}
            delay={p.send * 1000 - GATHER_DURATION_MS}
            duration={p.duration * 1000}
            reflection={reflection}
          />
        ))}
    </svg>
  );
}

export default function AgentFlowDiagram({ loading }) {
  const scene = useSceneClock(SCENE_DURATION_S, {
    repeat: true,
    autoplay: true,
    after: 0,
  });
  const boardRef = useRef(null);

  return (
    <section
      className={`diagram-stage${loading ? " diagram-stage--active" : ""}`}
      aria-label="Diagrama animado da arquitetura agêntica"
    >
      <div className="diagram-stage-inner">
        <figure ref={scene.host} className="agent-scene">
          <div ref={boardRef} className="agent-board">
            <div className="agent-col">
              <AgentCard
                id="git"
                name="git repo"
                detail="leitura lazy"
                clock={scene.clock}
                reduced={scene.reduced}
                dispatches={ARRIVALS.git}
                origin={[1, 0.5]}
                fieldMode="ember"
              />
              <AgentCard
                id="catalog"
                name="roadmap.sh"
                detail="catálogo"
                clock={scene.clock}
                reduced={scene.reduced}
                dispatches={ARRIVALS.catalog}
                origin={[1, 0.5]}
                fieldMode="ember"
              />
            </div>

            <div className="agent-loop-frame" data-loop="">
              <span className="agent-loop-label">loop agêntico</span>

              <div className="agent-loop-top">
                <AgentCard
                  id="llm"
                  name="provedor llm"
                  detail="tool calling"
                  clock={scene.clock}
                  reduced={scene.reduced}
                  dispatches={ARRIVALS.llm}
                  origin={[0.5, 0.5]}
                  variant="external"
                  dotVariant="external"
                />
              </div>

              <div className="agent-loop-bottom">
                <AgentCard
                  id="tools"
                  name="6 tools read-only"
                  detail="diffs · commits · ctx"
                  clock={scene.clock}
                  reduced={scene.reduced}
                  dispatches={ARRIVALS.tools}
                  origin={[0.5, 0]}
                />
                <AgentCard
                  id="submit"
                  name="submit_assessments"
                  detail="validador git"
                  clock={scene.clock}
                  reduced={scene.reduced}
                  dispatches={ARRIVALS.submit}
                  origin={[0.5, 0]}
                  dotVariant="verify"
                />
              </div>
            </div>

            <div className="agent-col agent-col-right">
              <AgentCard
                id="output"
                name="relatório v2"
                detail="evidências git"
                clock={scene.clock}
                reduced={scene.reduced}
                dispatches={ARRIVALS.output}
                origin={[0, 0.5]}
                dotVariant="verify"
              />
            </div>

            <SignalOverlay
              boardRef={boardRef}
              clock={scene.clock}
              reduced={scene.reduced}
            />
          </div>
        </figure>
      </div>
    </section>
  );
}
