import { MessageCircle } from "lucide-react";
import { useId } from "react";
import type { Agent } from "@shared/types";
import { AGENT_HEX } from "../lib/agents";

/** Petit nombre stable tiré de l'identifiant : chaque agent garde sa forme et son regard. */
function seed(id: string): number {
  let h = 7;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}

const SHAPES = [
  <circle key="c" cx="20" cy="20" r="19.5" />,
  <rect key="s" x="0.5" y="0.5" width="39" height="39" rx="13.5" />,
  <path key="d" d="M20 0.8c7.6 4.4 19.2 9.7 19.2 20.6A19.2 19.2 0 0 1 0.8 21.4C0.8 10.5 12.4 5.2 20 0.8Z" />,
  <polygon key="h" points="20,2.6 35.6,11.3 35.6,28.7 20,37.4 4.4,28.7 4.4,11.3" strokeWidth="5" strokeLinejoin="round" />,
];

function Eyes({ style }: { style: number }) {
  if (style === 1)
    return (
      <g fill="#fff">
        <circle cx="16.5" cy="17" r="2.6" />
        <circle cx="25" cy="17" r="2.6" />
      </g>
    );
  if (style === 2)
    return (
      <g fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round">
        <path d="M13.5 18.2q2.6-3.4 5.2 0" />
        <path d="M22 18.2q2.6-3.4 5.2 0" />
      </g>
    );
  return (
    <g fill="#fff">
      <rect x="15.4" y="11.6" width="3.8" height="8" rx="1.9" transform="rotate(16 17.3 15.6)" />
      <rect x="23.4" y="12.4" width="3.8" height="8" rx="1.9" transform="rotate(16 25.3 16.4)" />
    </g>
  );
}

/** Le sourire d'Orion : les trois étoiles de sa ceinture, comme sur son logo (`build/icon.svg`). */
function Belt() {
  return (
    <g fill="#fff">
      <circle cx="16.6" cy="25.6" r="1.25" />
      <circle cx="21.3" cy="27.2" r="1.5" />
      <circle cx="26" cy="25.6" r="1.25" />
    </g>
  );
}

/**
 * Mascotte d'un agent : une forme colorée avec deux yeux, comme un petit personnage.
 * Orion, l'agent maître, est bleu nuit, sourit avec sa ceinture et porte l'étoile de Bételgeuse en badge.
 * Le soir, chacune brille un peu de sa couleur (`agent-star`), comme une étoile.
 */
export function AgentAvatar({ agent, size = 28, badge = false }: { agent: Agent | undefined; size?: number; badge?: boolean }) {
  const id = useId().replace(/:/g, "");
  const n = agent ? (agent.master ? 0 : seed(agent.id)) : 0;
  // Orion : le bleu de la nuit, un cran plus clair le soir (--master, styles.css) pour ne pas s'y fondre.
  const color = !agent ? "var(--faint)" : agent.master ? "var(--master)" : AGENT_HEX[agent.color];
  const glow = agent?.master ? "var(--star)" : color;
  const shape = SHAPES[agent?.master ? 0 : n % SHAPES.length];
  return (
    <span className="agent-star relative inline-flex shrink-0" style={{ width: size, height: size, ["--glow" as string]: glow }} aria-hidden="true">
      <svg width={size} height={size} viewBox="0 0 40 40">
        <defs>
          <radialGradient id={`${id}l`} cx="0.3" cy="0.22" r="0.75">
            <stop offset="0" stopColor="#fff" stopOpacity="0.3" />
            <stop offset="1" stopColor="#fff" stopOpacity="0" />
          </radialGradient>
        </defs>
        <g style={{ fill: color, stroke: color }}>{shape}</g>
        <g fill={`url(#${id}l)`} stroke="none">{shape}</g>
        {agent && <Eyes style={agent.master ? 0 : (n >> 3) % 3} />}
        {agent?.master && <Belt />}
      </svg>
      {badge && agent?.master && (
        <span
          className="absolute flex items-center justify-center rounded-full bg-warm ring-2 ring-sidebar"
          style={{ width: size * 0.3, height: size * 0.3, right: -size * 0.02, bottom: -size * 0.02 }}
        >
          <svg viewBox="0 0 10 10" width={size * 0.17} height={size * 0.17} fill="#fff">
            <path d="M5 0.6l1.3 2.7 3 .4-2.2 2.1.5 3L5 7.4 2.4 8.8l.5-3L.7 3.7l3-.4Z" />
          </svg>
        </span>
      )}
    </span>
  );
}

/** Conversation libre, sans agent. */
export function TopicAvatar({ size = 40 }: { size?: number }) {
  return (
    <span className="flex shrink-0 items-center justify-center rounded-full bg-bubble text-muted" style={{ width: size, height: size }} aria-hidden="true">
      <MessageCircle size={size * 0.45} />
    </span>
  );
}

/** Groupe : les mascottes des membres, rangées dans un carré. */
export function GroupAvatar({ agents, size = 40 }: { agents: (Agent | undefined)[]; size?: number }) {
  const members = agents.slice(0, 4);
  const small = members.length > 2 ? size * 0.5 : size * 0.6;
  const spots =
    members.length > 2
      ? [
          [0, 0],
          [1, 0],
          [0, 1],
          [1, 1],
        ]
      : [
          [0, 0],
          [1, 1],
        ];
  return (
    <span className="relative shrink-0" style={{ width: size, height: size }} aria-hidden="true">
      {members.map((a, i) => {
        const [x, y] = spots[i] ?? [1, 1];
        return (
          <span key={a?.id ?? i} className="absolute flex" style={{ left: x * (size - small), top: y * (size - small) }}>
            <AgentAvatar agent={a} size={small} />
          </span>
        );
      })}
    </span>
  );
}

/** Avatars superposés des membres d'un groupe (en-tête, choix des membres). */
export function AvatarStack({ agents, size = 20, max = 3 }: { agents: (Agent | undefined)[]; size?: number; max?: number }) {
  return (
    <span className="flex shrink-0 -space-x-1.5">
      {agents.slice(0, max).map((a, i) => (
        <span key={a?.id ?? i} className="rounded-full ring-2 ring-bg">
          <AgentAvatar agent={a} size={size} />
        </span>
      ))}
    </span>
  );
}
