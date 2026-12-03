# TunnelDiagram

Diagrama animado extraído do site do OpenTunnel (`browser` → `*.opentunnel.xyz` → `your machine`), com todas as animações intactas:

- **Fios e pulsos SVG** com trilha luminosa, reflexo nas bordas dos cards e absorção no impacto (`SignalEffects.jsx`)
- **Shaders WebGL2** embutidos: frente de onda + afterburn no relay (`RelayField`), brilho interno nos cards (`CardField`) e membranas de entrada/saída com partículas (`GateField`) (`shaders.jsx`)
- **Canvas 2D do pacote criptografado**: roleta de formas no nó de origem, morphing de forma → ruído criptografado → forma original e encaixe nos sockets (`CipherCanvas`)
- **Áudio procedural (Web Audio API)** opcional, 100% sintetizado em tempo real, sem arquivos de áudio externos (`sound.js`)
- **Responsivo** via CSS Container Queries e `ResizeObserver`, respeitando `prefers-reduced-motion`, visibilidade da aba e `IntersectionObserver`.

## Dependências

```bash
npm install react react-dom motion
```

> Se o seu projeto já usa `framer-motion` em vez de `motion`, troque os imports de `"motion/react"` para `"framer-motion"`.

## Uso básico

```jsx
import { TunnelDiagram } from "./tunnel-diagram";

export function Page() {
  return (
    <div style={{ background: "#000", padding: "48px 24px" }}>
      <div style={{ maxWidth: 940, margin: "0 auto" }}>
        <TunnelDiagram />
      </div>
    </div>
  );
}
```

## Customização via props

```jsx
<TunnelDiagram
  sourceLabel="client"
  relayLabel="edge.meuapp.com"
  machineLabel="cluster"
  routes={[
    { id: "web", name: "web", target: "localhost:5173", shape: 0 },
    { id: "api", name: "api", target: "localhost:3000", shape: 1 },
    { id: "worker", name: "worker", target: "localhost:9000", shape: 2 },
  ]}
  sequence={[0, 1, 2, 1, 0, 2]}
  enableSound={true}
/>
```

- `shape`: `0` = círculo, `1` = triângulo, `2` = quadrado.
- **Fonte opcional**: defina `--font-text` no CSS (ex.: `"IBM Plex Mono"`) ou deixe usar o fallback `ui-monospace`.
