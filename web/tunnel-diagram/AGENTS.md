# AGENTS.md — `tunnel-diagram` Integration & Customization Guide

This folder is a self-contained, reusable animated architecture diagram extracted from OpenTunnel (`source` → `relay` → `destination` with multiple routes). It combines React, `motion/react`, SVG path animations, 3 WebGL2 shaders, a 2D cipher/reel canvas, and procedural Web Audio synthesis.

---

## 1. Quick Integration Checklist

1. **Copy this folder** into the target project (you can omit `demo.html` in production).
2. **Install dependencies**:
   ```bash
   npm install motion
   ```
   - Peer dependencies: `react` and `react-dom` (tested with React 19; works with React 18+).
   - **If the project uses `framer-motion` instead of `motion`**: replace `"motion/react"` with `"framer-motion"` in:
     - `TunnelDiagram.jsx`
     - `timeline.js`
     - `icons.jsx`
     - `sound.js`
3. **Next.js App Router / RSC**: add `"use client";` at line 1 of `TunnelDiagram.jsx`, `shaders.jsx`, `SignalEffects.jsx`, `icons.jsx`, `timeline.js`, and `sound.js`.
4. **TypeScript projects**: either allow JS imports (`"allowJs": true` in `tsconfig.json`) or rename `.js`/`.jsx` to `.ts`/`.tsx`.
5. **Container styling**:
   - Place `<TunnelDiagram />` on a dark background (designed for `#000`).
   - Ensure the wrapper has an explicit or full width (e.g. `width: 100%; max-width: 940px`), because `.tunnel-scene` uses `container-type: inline-size`.
   - Optionally define `--font-text` on `:root` or a parent element (falls back to `"IBM Plex Mono", ui-monospace, monospace`).

---

## 2. Public API (`<TunnelDiagram />`)

Import from `./tunnel-diagram` (`index.js`):

```jsx
import { TunnelDiagram } from "./tunnel-diagram";

<TunnelDiagram
  sourceLabel="browser"
  relayLabel="*.opentunnel.xyz"
  machineLabel="your machine"
  routes={[
    { id: "opencode", name: "opencode", target: "localhost:47365", shape: 0 },
    { id: "api", name: "api", target: "localhost:3000", shape: 1 },
    { id: "webhooks", name: "webhooks", target: "localhost:8080", shape: 2 },
  ]}
  sequence={[1, 2, 0, 2, 1, 0, 1, 2, 0]}
  enableSound={true}
  className=""
/>
```

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `sourceLabel` | `string` | `"browser"` | Left node label |
| `relayLabel` | `string` | `"*.opentunnel.xyz"` | Middle node label |
| `machineLabel` | `string` | `"your machine"` | Right container frame label |
| `routes` | `Array<{ id, name, target, shape? }>` | `DEFAULT_ROUTES` (3 routes) | `id` must be unique per route; `shape`: `0` = circle, `1` = triangle, `2` = square (defaults to `index % 3`) |
| `sequence` | `number[]` | `DEFAULT_SEQUENCE` | Ordered indices into `routes` for each pulse cycle |
| `enableSound` | `boolean` | `true` | Enables click-to-toggle procedural Web Audio + corner button |
| `className` | `string` | `""` | Added to `<figure className="tunnel-scene ...">` (e.g. `"tunnel-layout-staggered"` or `"tunnel-layout-compact"`) |

---

## 3. File Map

- `index.js` — Barrel export (`TunnelDiagram`, `DEFAULT_ROUTES`, `DEFAULT_SEQUENCE`, `FLIGHT_TUNING`).
- `TunnelDiagram.jsx` — Main component, `NodeCard`s, `ResizeObserver` layout measurement, SVG wire & Bézier geometry (`smoothLink`, `branchPath`), and overlay orchestration (`SignalLayer`).
- `TunnelDiagram.css` — All layout, container queries (`<= 560px`, `<= 899px`, `>= 900px`), z-index layering, and optional layout modifiers (`.tunnel-layout-staggered`, `.tunnel-layout-compact`).
- `timeline.js` — Schedule compiler (`buildSchedule`), non-uniform flight speed/drag/gate easing (`FLIGHT_TUNING`, `createCrossing`), card flash/border motion (`useCardMotion`, `CARD_FLASH_CONFIG`), and viewport/visibility/reduced-motion-aware clock (`useSceneClock`).
- `shaders.jsx` — 3 self-contained WebGL2 components:
  - `RelayField` (`.tunnel-relay-field`): wave front + 256-column `R32F` afterburn wake texture + hatch shader.
  - `CardField` (`.tunnel-card-field`): `ember` (source) and `strike` (route) turbulence + hatch shader.
  - `GateField` (`.tunnel-gate-field`): membrane on browser exit & machine entry with bow, running pulse, sparks, and 4x4 Bayer dithering.
- `SignalEffects.jsx` — SVG & Canvas2D layers:
  - `SignalPulse`: 256-segment trailing pulse, gather ring, landing absorption, and dynamic border reflection gradient.
  - `PulseGlow`: 192-stop radial gradient (`ember`, `crack`, `flood`) for card glow and rim light.
  - `CipherCanvas`: slot-reel shape picker inside source card, encrypted scanline morph between source right edge and machine left edge, and route target sockets.
- `sound.js` — Procedural Web Audio synthesizer (reel ticks, pick, seal, dispatch, flight drone, relay plunge, gate open, per-route strike chime) + `localStorage` toggle (`opentunnel:sfx`). Zero external audio files.
- `icons.jsx` — `SpinningGlobe` (animated meridian SVG), `RouteShapeIcon`, `ArrowsLeftRightIcon`, `SpeakerHighIcon`, `SpeakerSlashIcon`.
- `demo.html` — Standalone browser preview (loads these exact files via `esm.sh` + `sucrase`; not needed in bundled apps).

---

## 4. Critical Invariants & Gotchas (Do Not Break)

1. **`data-node` and `data-machine` selectors**: `SignalLayer` in `TunnelDiagram.jsx` measures `[data-node="browser"]`, `[data-node="relay"]`, `[data-machine]`, and `[data-node="${route.id}"]` via `ResizeObserver`. Keep these attributes intact and ensure every `route.id` is unique.
2. **Left-to-right horizontal ordering**: `findFractionAtX` binary-searches the SVG path by `x`, `RelayField` maps fronts along `x`, and `CipherCanvas` encrypts packets between `browserRight` and `gateX`.
   - **Safe layout changes**: changing column widths/gaps, changing number of routes, shifting nodes vertically (`align-self`, margins — `smoothLink` automatically switches to smooth cubic Bézier curves), or resizing the container.
   - **Unsafe without rewriting geometry**: stacking columns vertically (top-to-bottom) or reversing left-to-right order.
3. **Container Queries width collapse**: `.tunnel-scene` sets `container-type: inline-size`. Never place it inside a flex/grid item with `width: auto` / `min-width: auto` that shrinks to content without an explicit width, or it may collapse to `0px`.
4. **Imperative SVG `<stop>` management in `PulseGlow`**: `PulseGlow` creates 192 `<stop>` elements in `useLayoutEffect` and uses `dangerouslySetInnerHTML={EMPTY_HTML}` on `<radialGradient>` so React will not wipe them on re-render. Preserve this pattern.
5. **WebGL2 context budget**: Each mounted `<TunnelDiagram />` creates `4 + routes.length` WebGL2 contexts (`CardField` per source/route, `RelayField`, and 2 `GateField`s). Avoid rendering multiple instances simultaneously on the same page (browsers typically cap active WebGL contexts at ~16).
6. **Pausing & `prefers-reduced-motion`**: `useSceneClock` automatically pauses when scrolled out of view (`IntersectionObserver`), when the tab is hidden (`visibilitychange`), or when `prefers-reduced-motion: reduce` is enabled (which renders a clean static diagram without WebGL/Canvas overlays).

---

## 5. Common Customization Recipes

- **Change layout / spacing**: override `.tunnel-panels`, `.tunnel-visitor`, `.tunnel-relay`, `.tunnel-machine`, or `.tunnel-routes` via a custom `className` (see `.tunnel-layout-staggered` and `.tunnel-layout-compact` at the bottom of `TunnelDiagram.css`).
- **Change color / ink theme**:
  - WebGL shaders: `INK_RGB` (normalized 0–1 RGB) in `shaders.jsx`.
  - SVG trails & glows + Canvas packets: `COLORS` and `PACKET_RGB` (and `#e8e4dc` / `#fffaf0`) in `SignalEffects.jsx`.
  - Static wires: `stroke="#383838"` in `Wire` (`TunnelDiagram.jsx`).
  - Card borders/text: `TunnelDiagram.css` and `CARD_FLASH_CONFIG` in `timeline.js`.
- **Change pacing / animation physics**: edit `FLIGHT_DURATION_S`, `READ_PAUSE_S`, or `FLIGHT_TUNING` (`spin`, `drag`, `rush`, `gateDepth`, etc.) in `timeline.js`.
- **Disable or strip sound**: pass `enableSound={false}` (keeps bundle intact, hides button/disables click toggle), or delete `sound.js` and remove its 4 imports + `useDiagramAudio` call in `TunnelDiagram.jsx`.
- **Avoid `localStorage` collision across apps**: rename `STORAGE_KEY` in `sound.js`.
