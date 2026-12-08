import { createContext, useContext, type CSSProperties } from "react";
import { AGENT_HEX, groupMembers, useAgents, useGroups } from "../lib/agents";
import { BrandIcon } from "../lib/brands";
import { useMentionApps } from "../lib/connections";
import { mentionLabel, resolveMention, type Mentionable } from "../lib/mentions";
import { AgentAvatar, GroupAvatar } from "./AgentAvatar";
import { AgentHoverCard, AppHoverCard, GroupHoverCard } from "./AgentHoverCard";

/** Fourni par la conversation : qui (ou quelle application) peut-on @mentionner d'un clic, et le champ de saisie qui reçoit la mention. */
export const MentionContext = createContext<{ can: (target: Mentionable) => boolean; mention: (target: Mentionable) => void } | null>(null);

/** L'agent, le groupe ou l'application d'une mention, par son identifiant (`mentionId`). */
export function useMention(id: string | undefined): Mentionable | undefined {
  return resolveMention(id, useAgents(), useGroups(), useMentionApps());
}

/**
 * @mention d'un agent : sa mascotte et son prénom, sur un fond à sa couleur. D'un groupe : les mascottes de ses membres
 * et son nom, sur le fond d'accent. D'une application : son logo et son nom, sur un fond neutre. Au survol, sa fiche
 * (rôle, membres, ou comptes) ; un clic le mentionne dans ta réponse.
 * `onUser` : dans une bulle de l'utilisateur (orange), en noir translucide.
 */
export function MentionChip({ target, onUser = false }: { target: Mentionable; onUser?: boolean }) {
  const context = useContext(MentionContext);
  const agents = useAgents();
  const clickable = Boolean(context?.can(target));
  const agent = target.kind === "agent" ? target.agent : undefined;
  // Orion est bleu nuit : invisible sur fond sombre, il prend la couleur d'accent, comme les groupes. Une application,
  // qui n'est pas quelqu'un, reste neutre.
  const color = target.kind === "app" ? "var(--muted)" : agent && !agent.master ? AGENT_HEX[agent.color] : "var(--accent)";
  const style = { "--chip": color } as CSSProperties;
  const className = `mention-chip ${onUser ? "on-user" : ""}`;
  const name = mentionLabel(target);
  const content = (
    <>
      {target.kind === "agent" ? (
        <AgentAvatar agent={target.agent} size={16} />
      ) : target.kind === "app" ? (
        <BrandIcon brand={target.app.toolkit} name={target.app.name} src={target.app.logo} size={16} />
      ) : (
        <GroupAvatar agents={groupMembers(target.group, agents)} size={16} />
      )}
      {name}
    </>
  );
  const chip = clickable ? (
    <button type="button" onClick={() => context?.mention(target)} className={className} style={style} aria-label={`Mentionner ${agent?.name ?? name}`}>
      {content}
    </button>
  ) : (
    <span className={className} style={style}>
      {content}
    </span>
  );
  const what = target.kind === "agent" ? "le mentionner" : target.kind === "app" ? "la mentionner" : "mentionner le groupe";
  const hint = clickable ? `Clique pour ${what} dans ta réponse.` : undefined;
  if (target.kind === "app")
    return (
      <AppHoverCard app={target.app} hint={hint}>
        {chip}
      </AppHoverCard>
    );
  if (target.kind === "group")
    return (
      <GroupHoverCard group={target.group} hint={hint}>
        {chip}
      </GroupHoverCard>
    );
  return (
    <AgentHoverCard agent={target.agent} hint={hint}>
      {chip}
    </AgentHoverCard>
  );
}
