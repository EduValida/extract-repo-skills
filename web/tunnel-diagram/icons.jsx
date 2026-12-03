import { useRef } from "react";
import { useMotionValueEvent, useTransform } from "motion/react";

export function SpinningGlobe({ clock, reduced = false, period, size = 16, className }) {
  const radius = 6.5;
  const step = (2 * Math.PI) / 6;
  const speed = period ? (Math.round((0.52 * period) / step) * step) / period : 0.52;

  const meridianPath = useTransform(clock, (t) => {
    const angle = reduced ? 0.3 : t * speed;
    let d = "";
    for (let i = 0; i < 6; i++) {
      const a = angle + i * step;
      if (Math.cos(a) <= 0) continue;
      const rx = radius * Math.abs(Math.sin(a));
      d += `M8 ${8 - radius}A${rx} ${radius} 0 0 ${+(Math.sin(a) > 0)} 8 14.5`;
    }
    return d;
  });

  const pathRef = useRef(null);
  useMotionValueEvent(meridianPath, "change", (d) => {
    pathRef.current?.setAttribute("d", d);
  });

  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.2}
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx={8} cy={8} r={radius} />
      <path d={`M${8 - radius} 8h${2 * radius}`} />
      <path ref={pathRef} d={meridianPath.get()} />
    </svg>
  );
}

export function RouteShapeIcon({ shape }) {
  const kind = ((shape % 3) + 3) % 3;
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      {kind === 0 ? (
        <circle cx={8} cy={8} r={5} />
      ) : kind === 1 ? (
        <path d="M8 2.4L13.6 12.4H2.4Z" />
      ) : (
        <rect x={3.6} y={3.6} width={8.8} height={8.8} />
      )}
    </svg>
  );
}

export function ArrowsLeftRightIcon({ size = 16, className }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      fill="currentColor"
      viewBox="0 0 256 256"
      className={className}
      aria-hidden="true"
    >
      <path d="M213.66,181.66l-32,32a8,8,0,0,1-11.32-11.32L188.69,184H48a8,8,0,0,1,0-16H188.69l-18.35-18.34a8,8,0,0,1,11.32-11.32l32,32A8,8,0,0,1,213.66,181.66Zm-139.32-64a8,8,0,0,0,11.32-11.32L67.31,88H208a8,8,0,0,0,0-16H67.31L85.66,53.66A8,8,0,0,0,74.34,42.34l-32,32a8,8,0,0,0,0,11.32Z" />
    </svg>
  );
}

export function SpeakerHighIcon({ size = 13, className }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      fill="currentColor"
      viewBox="0 0 256 256"
      className={className}
      aria-hidden="true"
    >
      <path d="M155.51,24.81a8,8,0,0,0-8.42.88L77.25,80H32A16,16,0,0,0,16,96v64a16,16,0,0,0,16,16H77.25l69.84,54.31A8,8,0,0,0,160,224V32A8,8,0,0,0,155.51,24.81ZM32,96H72v64H32ZM144,207.64,88,164.09V91.91l56-43.55Zm54-106.08a40,40,0,0,1,0,52.88,8,8,0,0,1-12-10.58,24,24,0,0,0,0-31.72,8,8,0,0,1,12-10.58ZM248,128a79.9,79.9,0,0,1-20.37,53.34,8,8,0,0,1-11.92-10.67,64,64,0,0,0,0-85.33,8,8,0,1,1,11.92-10.67A79.83,79.83,0,0,1,248,128Z" />
    </svg>
  );
}

export function SpeakerSlashIcon({ size = 13, className }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      fill="currentColor"
      viewBox="0 0 256 256"
      className={className}
      aria-hidden="true"
    >
      <path d="M53.92,34.62A8,8,0,1,0,42.08,45.38L73.55,80H32A16,16,0,0,0,16,96v64a16,16,0,0,0,16,16H77.25l69.84,54.31A8,8,0,0,0,160,224V175.09l42.08,46.29a8,8,0,1,0,11.84-10.76ZM32,96H72v64H32ZM144,207.64,88,164.09V95.89l56,61.6Zm42-63.77a24,24,0,0,0,0-31.72,8,8,0,1,1,12-10.57,40,40,0,0,1,0,52.88,8,8,0,0,1-12-10.59Zm-80.16-76a8,8,0,0,1,1.4-11.23l39.85-31A8,8,0,0,1,160,32v74.83a8,8,0,0,1-16,0V48.36l-26.94,21A8,8,0,0,1,105.84,67.91ZM248,128a79.9,79.9,0,0,1-20.37,53.34,8,8,0,0,1-11.92-10.67,64,64,0,0,0,0-85.33,8,8,0,1,1,11.92-10.67A79.83,79.83,0,0,1,248,128Z" />
    </svg>
  );
}
