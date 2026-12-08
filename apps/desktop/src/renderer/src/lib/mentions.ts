import type { Options } from "react-markdown";
import type { Agent } from "@shared/types";
import { mentionName, type Group } from "./agents";
import type { MentionApp } from "./connect";

/**
 * Ce qu'on peut @mentionner : un agent, un groupe (tous ses membres répondent), ou une application connectée (l'agent
 * passe par elle : « @Replicate ajoute un lapin sur mes photos »).
 */
export type Mentionable = { kind: "agent"; agent: Agent } | { kind: "group"; group: Group } | { kind: "app"; app: MentionApp };

/** Une mention de groupe porte l'identifiant du groupe, préfixé ; d'application, son slug, préfixé ; d'agent, son identifiant. */
const GROUP = "group:";
const APP = "app:";

export function mentionId(target: Mentionable): string {
  if (target.kind === "group") return GROUP + target.group.id;
  if (target.kind === "app") return APP + target.app.toolkit;
  return target.agent.id;
}

/** Ce qui suit le @ : le prénom d'un agent (« Léa »), le nom entier d'un groupe (« Équipe maison ») ou d'une application (« Google Drive »). */
export function mentionLabel(target: Mentionable): string {
  if (target.kind === "group") return target.group.title;
  if (target.kind === "app") return target.app.name;
  return mentionName(target.agent);
}

/** L'agent, le groupe ou l'application qu'une mention désigne, par son identifiant (`mentionId`). */
export function resolveMention(id: string | undefined, agents: Agent[], groups: Group[], apps: MentionApp[] = []): Mentionable | undefined {
  if (!id) return undefined;
  if (id.startsWith(GROUP)) {
    const group = groups.find((g) => g.id === id.slice(GROUP.length));
    return group && { kind: "group", group };
  }
  if (id.startsWith(APP)) {
    const app = apps.find((a) => a.toolkit === id.slice(APP.length));
    return app && { kind: "app", app };
  }
  const agent = agents.find((a) => a.id === id);
  return agent && { kind: "agent", agent };
}

/** Le début d'une @mention : en début de texte ou après une espace, jamais au milieu d'une adresse e-mail. */
const AT = /(?<![\p{L}\p{N}_.@-])@(?=[\p{L}\p{N}_-])/gu;
const WORD = /^[\p{L}\p{N}_-]+/u;

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** L'agent qu'une @mention désigne : par son prénom (« @Léa »), ou par son nom écrit d'un seul mot. */
export function mentionedAgent(name: string, agents: Agent[]): Agent | undefined {
  const n = fold(name);
  return agents.find((a) => fold(mentionName(a)) === n) ?? agents.find((a) => fold(a.name.replace(/\s+/g, "")) === n);
}

/** Du plus long nom au plus court : « Équipe maison » passe avant « Équipe ». */
const longestFirst = <T>(list: T[], name: (item: T) => string): T[] => [...list].sort((a, b) => name(b).length - name(a).length);

/**
 * La @mention dont le nom commence à `from` (après le @) : un groupe par son nom entier, le plus long d'abord (il peut
 * avoir plusieurs mots), sinon un agent par son prénom, sinon une application par son nom entier. Un agent passe avant
 * une application du même nom : c'est lui que l'app fait répondre. `end` : où elle s'arrête dans le texte.
 */
function mentionAt(text: string, from: number, agents: Agent[], groups: Group[], apps: MentionApp[]): { target: Mentionable; end: number } | undefined {
  const whole = (name: string) => {
    const end = from + name.length;
    return fold(text.slice(from, end)) === fold(name) && !WORD.test(text.slice(end, end + 1)) ? end : undefined;
  };
  for (const group of longestFirst(groups, (g) => g.title)) {
    const end = whole(group.title);
    if (end !== undefined) return { target: { kind: "group", group }, end };
  }
  const word = WORD.exec(text.slice(from))?.[0] ?? "";
  const agent = mentionedAgent(word, agents);
  if (agent) return { target: { kind: "agent", agent }, end: from + word.length };
  for (const app of longestFirst(apps, (a) => a.name)) {
    const end = whole(app.name);
    if (end !== undefined) return { target: { kind: "app", app }, end };
  }
  return undefined;
}

export type TextPart = string | { target: Mentionable; text: string };

/** Découpe un texte en morceaux : du texte, ou la @mention d'un agent, d'un groupe ou d'une application connus. */
export function splitMentions(text: string, agents: Agent[], groups: Group[] = [], apps: MentionApp[] = []): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const match of text.matchAll(AT)) {
    if (match.index < last) continue;
    const found = mentionAt(text, match.index + 1, agents, groups, apps);
    if (!found) continue;
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push({ target: found.target, text: text.slice(match.index, found.end) });
    last = found.end;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

type MdNode = { type: string; value?: string; children?: MdNode[]; data?: Record<string, unknown> };
type Plugin = NonNullable<Options["remarkPlugins"]>[number];

/**
 * Extension Markdown : les @mentions d'agents, de groupes et d'applications connus deviennent des
 * `<span data-mention="id">`, que la réponse affiche en pastille (voir `Mention.tsx`). Le texte des liens et le code ne
 * sont pas touchés.
 */
export function remarkMentions(agents: Agent[], groups: Group[], apps: MentionApp[] = []): Plugin {
  const walk = (node: MdNode): void => {
    if (!node.children || node.type === "link" || node.type === "linkReference") return;
    node.children = node.children.flatMap((child) => {
      if (child.type !== "text") {
        walk(child);
        return [child];
      }
      return splitMentions(child.value ?? "", agents, groups, apps).map((part) =>
        typeof part === "string"
          ? { type: "text", value: part }
          : { type: "text", value: part.text, data: { hName: "span", hProperties: { dataMention: mentionId(part.target) } } },
      );
    });
  };
  return () => (tree: MdNode) => walk(tree);
}
