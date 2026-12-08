import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Agent } from "@shared/types";
import { groupMembers, useAgents, type Group } from "../lib/agents";
import { BrandLogo } from "../lib/brands";
import type { MentionApp } from "../lib/connect";
import { isIOS } from "../lib/platform";
import { AgentAvatar, GroupAvatar } from "./AgentAvatar";

/** Délai avant d'afficher la fiche : la souris qui ne fait que passer ne la montre pas. */
const DELAY_MS = 350;
const WIDTH = 264;

/**
 * Fiche d'un agent au survol (ou au focus clavier) : sa mascotte, son nom, son rôle. Pour se rappeler qui fait quoi.
 * Rendue dans <body>, en position fixe : ni une bulle ni un tableau qui défile ne la coupent.
 * Sur iOS, pas de survol : un appui la montre, un appui ailleurs la ferme. Une @mention qu'on peut toucher garde son
 * action (mentionner l'agent).
 */
export function AgentHoverCard({ agent, hint, className, children }: { agent: Agent; hint?: string; className?: string; children: ReactNode }) {
  const kind = agent.master ? "Agent maître" : "Agent";
  const role = agent.role || (agent.master ? "Il peut tout faire, et coordonne tes agents." : "Pas encore de rôle : tu peux lui en donner un dans sa fiche.");
  return (
    <HoverCard art={<AgentAvatar agent={agent} size={34} />} title={agent.name} kind={kind} text={role} hint={hint} className={className}>
      {children}
    </HoverCard>
  );
}

/** La même fiche pour un groupe (sur sa @mention) : ses mascottes, son nom, ses membres. */
export function GroupHoverCard({ group, hint, children }: { group: Group; hint?: string; children: ReactNode }) {
  const agents = useAgents();
  const members = groupMembers(group, agents);
  const names = members.map((m) => m.name);
  const list = names.length <= 1 ? (names[0] ?? "Plus de membres") : `${names.slice(0, -1).join(", ")} et ${names.at(-1)}`;
  const kind = `Groupe · ${members.length} membre${members.length > 1 ? "s" : ""}`;
  return (
    <HoverCard art={<GroupAvatar agents={members} size={34} />} title={group.title} kind={kind} text={list} hint={hint}>
      {children}
    </HoverCard>
  );
}

/** La fiche d'une application connectée (sur sa @mention) : son logo, son nom, ses comptes. */
export function AppHoverCard({ app, hint, children }: { app: MentionApp; hint?: string; children: ReactNode }) {
  const names = app.accounts.map((a) => a.alias || a.identity).filter((n): n is string => Boolean(n));
  const expired = app.accounts.every((a) => a.status === "expired");
  const kind = expired ? "Application · à reconnecter" : "Application connectée";
  const accounts = names.length > 1 ? `Tes comptes : ${names.slice(0, -1).join(", ")} et ${names.at(-1)}.` : names.length ? `Ton compte : ${names[0]}.` : "";
  const text = `${accounts} Mentionne-la, et ton agent passe par elle.`.trim();
  return (
    <HoverCard art={<BrandLogo brand={app.toolkit} name={app.name} src={app.logo} size={34} />} title={app.name} kind={kind} text={text} hint={hint}>
      {children}
    </HoverCard>
  );
}

type CardProps = { art: ReactNode; title: string; kind: string; text: string; hint?: string; className?: string; children: ReactNode };

function HoverCard({ art, title, kind, text, hint, className = "inline", children }: CardProps) {
  const anchor = useRef<HTMLSpanElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [at, setAt] = useState<{ left: number; top: number; above: boolean } | null>(null);

  const place = () => {
    const rect = anchor.current?.getBoundingClientRect();
    if (!rect) return;
    const left = Math.min(Math.max(8, rect.left + rect.width / 2 - WIDTH / 2), window.innerWidth - WIDTH - 8);
    const above = rect.top > 160;
    setAt({ left, top: above ? rect.top - 8 : rect.bottom + 8, above });
  };
  const show = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(place, DELAY_MS);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setAt(null);
  };
  const tap = (e: MouseEvent) => {
    if (at || (e.target as Element).closest("button")) hide();
    else place();
  };

  // La fiche est en position fixe : elle se ferme si la conversation défile.
  useEffect(() => {
    if (!at) return;
    window.addEventListener("scroll", hide, true);
    return () => window.removeEventListener("scroll", hide, true);
  }, [at]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!at || !isIOS) return;
    const outside = (e: PointerEvent) => !anchor.current?.contains(e.target as Node) && hide();
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, [at]);

  return (
    <span ref={anchor} {...(isIOS ? { onClick: tap } : { onMouseEnter: show, onMouseLeave: hide, onFocus: show, onBlur: hide, onClick: hide })} className={className}>
      {children}
      {at &&
        createPortal(
          <div
            role="tooltip"
            style={{ left: at.left, top: at.top, width: WIDTH, transform: at.above ? "translateY(-100%)" : undefined }}
            className="pop-in pointer-events-none fixed z-50 rounded-2xl bg-surface p-3 text-left text-text shadow-pop"
          >
            <div className="flex items-center gap-2.5">
              {art}
              <div className="min-w-0">
                <p className="truncate text-[14px] font-semibold">{title}</p>
                <p className="truncate text-[12px] text-muted">{kind}</p>
              </div>
            </div>
            <p className="mt-2 text-[13px] leading-snug font-normal">{text}</p>
            {hint && <p className="mt-2 text-[11px] font-normal text-faint">{hint}</p>}
          </div>,
          document.body,
        )}
    </span>
  );
}
