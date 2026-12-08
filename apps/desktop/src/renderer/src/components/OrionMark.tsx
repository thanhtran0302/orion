import { useId } from "react";

/**
 * Logo Orion (`build/icon.svg`) : la mascotte d'Orion, l'agent maître, dans le style des mascottes des agents
 * (une forme et deux yeux). Son sourire est la ceinture d'Orion, et Bételgeuse brille en badge.
 * En dessous de 40 px, version simplifiée : la ceinture en points, sans halo.
 */
export function OrionMark({ size = 28, glow = false }: { size?: number; glow?: boolean }) {
  const id = useId().replace(/:/g, "");
  const compact = size < 40;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      aria-hidden="true"
      className={glow ? "drop-shadow-[0_8px_28px_rgb(123_108_255/0.45)]" : undefined}
    >
      <defs>
        <linearGradient id={`${id}sky`} x1="0" y1="0" x2="0.4" y2="1">
          <stop offset="0" stopColor="#34398A" />
          <stop offset="1" stopColor="#151842" />
        </linearGradient>
        <radialGradient id={`${id}shine`} cx="0.28" cy="0.18" r="0.7">
          <stop offset="0" stopColor="#fff" stopOpacity="0.28" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <filter id={`${id}glow`} x="-1" y="-1" width="3" height="3">
          <feGaussianBlur stdDeviation="1.6" />
        </filter>
      </defs>
      <rect width="64" height="64" rx="15" fill={`url(#${id}sky)`} />
      <rect width="64" height="64" rx="15" fill={`url(#${id}shine)`} />
      <g fill="#fff">
        <rect x="21.2" y="19.5" width="6.4" height="14" rx="3.2" transform="rotate(14 24.4 26.5)" />
        <rect x="35.2" y="20.5" width="6.4" height="14" rx="3.2" transform="rotate(14 38.4 27.5)" />
      </g>
      {compact ? (
        <g fill="#fff">
          <circle cx="24" cy="42" r="2.4" />
          <circle cx="32" cy="44.6" r="2.8" />
          <circle cx="40" cy="42" r="2.4" />
        </g>
      ) : (
        <>
          <g fill="#fff" filter={`url(#${id}glow)`} opacity="0.8">
            <circle cx="24" cy="42" r="1.6" />
            <circle cx="32" cy="44.6" r="2" />
            <circle cx="40" cy="42" r="1.6" />
          </g>
          <g fill="#fff">
            <path d="M24 39.6l.7 1.7 1.7.7-1.7.7-.7 1.7-.7-1.7-1.7-.7 1.7-.7Z" />
            <path d="M32 41.6l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9Z" />
            <path d="M40 39.6l.7 1.7 1.7.7-1.7.7-.7 1.7-.7-1.7-1.7-.7 1.7-.7Z" />
          </g>
        </>
      )}
      {!compact && <circle cx="50" cy="14" r="5" fill="#FF8A3D" filter={`url(#${id}glow)`} opacity="0.9" />}
      <path d="M50 8.6l1.5 3.3 3.6.5-2.6 2.5.6 3.5-3.1-1.7-3.1 1.7.6-3.5-2.6-2.5 3.6-.5Z" fill="#FFB074" />
    </svg>
  );
}
