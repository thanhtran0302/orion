/**
 * Les niveaux de confiance (ticket 7) : ce que chaque agent peut faire sans demander, réglé dans sa fiche (`trust` de
 * l'agent) ou pour une conversation (`trust` de la conversation, qui l'emporte et vaut pour tous les membres d'un
 * groupe). Le service décide au moment de chaque action, en relisant la base : baisser un niveau protège dès l'action
 * suivante, même pendant une réponse.
 *
 * | Niveau                                       | Ce qui demande le feu vert                                       |
 * |----------------------------------------------|------------------------------------------------------------------|
 * | `ask`   Me demander avant d'agir             | lire, modifier, envoyer, les actions risquées sur son ordinateur |
 * | `read`  Lire sans demander (par défaut)      | modifier, envoyer, les actions risquées sur son ordinateur       |
 * | `sends` Me demander seulement pour les envois | envoyer, publier, payer                                         |
 * | `full`  Me laisser faire                     | payer avec une carte du coffre, ranger un secret                 |
 *
 * - **Sans niveau** (un agent d'avant, Orion compris) : « Lire sans demander », comme avant pour la lecture ; les
 *   modifications demandent désormais. Une valeur illisible : « Me demander ».
 * - **Les autorisations** (`grant`, synchronisées, retirées d'un toucher) : un outil exact sur un compte exact (`app_tool`),
 *   la lecture d'une application sur un compte (`app_read`), ou le texte exact d'une demande de Hermes
 *   (`agent_command`). Jamais par motif, jamais pour un envoi. `scope: "conversation"` : seulement dans cette conversation.
 * - **Qui agit** : la seule réponse en cours (`runningReplies`), sinon une routine qui tourne sans doute en ce moment
 *   (routines.ts). Plusieurs à la fois : chacun doit pouvoir le faire. Personne : comme avant ce ticket (la lecture et
 *   les modifications passent, les envois restent retenus), pour ne jamais bloquer une routine de nuit sur une carte.
 * - **Une seule voix** : seul le service répond à la place de l'utilisateur (`once` à Hermes, jamais `always`), et
 *   chaque réponse laisse un enregistrement `answer` (la ligne « Autorisé seul » sur les appareils) et une ligne au
 *   journal (journal.ts).
 */
import { force, record, recordsOf, runningReplies } from "./db.ts";
import { routinesAtWork } from "./routines.ts";

const SERVICE_DEVICE = "orion-sync";

export type TrustLevel = "ask" | "read" | "sends" | "full";
export const LEVELS: readonly TrustLevel[] = ["ask", "read", "sends", "full"];
/** Le niveau d'un agent qui n'en a pas (ticket 7, question 1). */
export const DEFAULT_LEVEL: TrustLevel = "read";
/** L'agent maître (`MASTER_ID` des apps) : il répond aussi dans les conversations libres, sans agent. */
export const MASTER = "orion";

/** Les noms affichés, pour le journal et les lignes « Autorisé seul · … ». */
export const LEVEL_NAMES: Record<TrustLevel, string> = {
  ask: "Me demander avant d'agir",
  read: "Lire sans demander",
  sends: "Me demander seulement pour les envois",
  full: "Me laisser faire",
};

/** `device.write` : ajouter, modifier ou supprimer sur le Mac ou l'iPhone (device.ts), comme `app.write`, sauf sans auteur connu. */
export type ActionClass = "app.read" | "app.write" | "app.send" | "agent.approval" | "vault.payment" | "device.write";

/** Qui fait l'appel : une réponse en cours (sa conversation, son message) ou une routine (sa conversation). */
export type Caller = { agentId: string; conversationId?: string; messageId?: string; via: "reply" | "routine" };

/** Une autorisation mémorisée (fiche `grant`). */
export type Grant = {
  id: string;
  scope: "agent" | "conversation";
  agentId: string;
  conversationId?: string;
  type: "app_read" | "app_tool" | "agent_command";
  toolkit?: string;
  tool?: string;
  account?: string;
  command?: string;
  label: string;
  createdAt: number;
  createdBy?: string;
};

/** Ce sur quoi porte l'action : un outil sur un compte, ou le texte d'une demande de Hermes. */
export type Target = { toolkit?: string; tool?: string; account?: string; command?: string };

/** `rule` : `level:<niveau>`, `grant:<id>`, `unknown` (auteur inconnu), `card` (il faut demander), `always` (paiement). */
export type Decision = { verdict: "allow" | "ask"; rule: string; level?: TrustLevel; grant?: Grant };

/** Le service décide (TRUST=off : comme avant ce ticket). */
export function trustAvailable(): boolean {
  return (process.env.TRUST ?? "on").trim().toLowerCase() !== "off";
}

/** Un niveau enregistré : absent → undefined ; illisible → « Me demander ». */
export function levelValue(value: unknown): TrustLevel | undefined {
  if (value === undefined || value === null) return undefined;
  return LEVELS.includes(value as TrustLevel) ? (value as TrustLevel) : "ask";
}

/** Le niveau de l'appelant, relu à chaque décision : celui de la conversation, sinon celui de l'agent. */
export async function levelFor(caller: Caller): Promise<TrustLevel> {
  if (caller.conversationId) {
    const conversation = (await record("conversation", caller.conversationId))?.data as { trust?: unknown } | null | undefined;
    const own = levelValue(conversation?.trust);
    if (own) return own;
  }
  const agent = (await record("agent", caller.agentId))?.data as { trust?: unknown } | null | undefined;
  return levelValue(agent?.trust) ?? DEFAULT_LEVEL;
}

const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

/** Une fiche `grant` lisible, ou null (une sorte inconnue, un envoi, un champ qui manque : elle ne vaut rien). */
export function grantOf(id: string, data: unknown): Grant | null {
  const d = (data ?? {}) as Record<string, unknown>;
  if (d.scope !== "agent" && d.scope !== "conversation") return null;
  if (d.type !== "app_read" && d.type !== "app_tool" && d.type !== "agent_command") return null;
  const agentId = text(d.agentId, 100);
  if (!agentId) return null;
  const grant: Grant = {
    id,
    scope: d.scope,
    agentId,
    type: d.type,
    ...(text(d.conversationId, 200) ? { conversationId: text(d.conversationId, 200) } : {}),
    ...(text(d.toolkit, 60) ? { toolkit: text(d.toolkit, 60)!.toLowerCase() } : {}),
    ...(text(d.tool, 200) ? { tool: text(d.tool, 200)!.toUpperCase() } : {}),
    ...(typeof d.account === "string" ? { account: d.account.trim().slice(0, 200) } : {}),
    ...(typeof d.command === "string" && d.command ? { command: d.command.slice(0, 20_000) } : {}),
    label: text(d.label, 300) ?? "",
    createdAt: typeof d.createdAt === "number" ? d.createdAt : 0,
    ...(text(d.createdBy, 100) ? { createdBy: text(d.createdBy, 100) } : {}),
  };
  if (grant.scope === "conversation" && !grant.conversationId) return null;
  if (grant.type === "agent_command" && !grant.command) return null;
  if (grant.type !== "agent_command" && !grant.toolkit) return null;
  if (grant.type === "app_tool" && !grant.tool) return null;
  return grant;
}

/** Les autorisations qui valent pour cet appelant : les siennes, et celles de cette conversation. */
export async function grantsFor(caller: Caller): Promise<Grant[]> {
  return (await recordsOf("grant")).flatMap((r) => {
    const g = grantOf(r.id, r.data);
    if (!g || g.agentId !== caller.agentId) return [];
    return g.scope === "agent" || g.conversationId === caller.conversationId ? [g] : [];
  });
}

/** Le même compte : comparés sans casse ni espaces autour (« Perso » = « perso »). */
const sameAccount = (a: string | undefined, b: string | undefined) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/** La décision, d'après le niveau et les autorisations (sans la base : de quoi la tester case par case). */
export function verdict(action: ActionClass, level: TrustLevel, grants: Grant[], target: Target): Decision {
  const allow = (rule: string, grant?: Grant): Decision => ({ verdict: "allow", rule, level, ...(grant ? { grant } : {}) });
  const ask = (rule = "card"): Decision => ({ verdict: "ask", rule, level });
  const byLevel = allow(`level:${level}`);
  // Un paiement par une carte du coffre : à tous les niveaux.
  if (action === "vault.payment") return ask("always");
  if (action === "app.send") return level === "full" ? byLevel : ask();
  const tool = (g: Grant) => g.type === "app_tool" && g.toolkit === target.toolkit && g.tool === target.tool?.toUpperCase() && sameAccount(g.account, target.account);
  if (action === "app.read") {
    if (level !== "ask") return byLevel;
    const g = grants.find((g) => (g.type === "app_read" && g.toolkit === target.toolkit && sameAccount(g.account, target.account)) || tool(g));
    return g ? allow(`grant:${g.id}`, g) : ask();
  }
  if (action === "app.write" || action === "device.write") {
    if (level === "sends" || level === "full") return byLevel;
    const g = grants.find(tool);
    return g ? allow(`grant:${g.id}`, g) : ask();
  }
  // Une action risquée sur l'ordinateur de l'agent (une approbation de Hermes) : la commande à l'identique.
  if (level === "sends" || level === "full") return byLevel;
  const g = target.command !== undefined ? grants.find((g) => g.type === "agent_command" && g.command === target.command) : undefined;
  return g ? allow(`grant:${g.id}`, g) : ask();
}

/** La décision pour cet appelant, relue dans la base au moment de l'action. */
export async function decide(action: ActionClass, caller: Caller, target: Target): Promise<Decision> {
  const [level, grants] = await Promise.all([levelFor(caller), grantsFor(caller)]);
  return verdict(action, level, grants, target);
}

/**
 * Qui fait l'appel arrivé par un relais MCP, que rien ne nomme : les réponses en cours, sinon les routines qui tournent
 * sans doute en ce moment. Vide : personne de connu.
 */
export async function callersNow(now = Date.now()): Promise<Caller[]> {
  const running = await runningReplies(now - 15 * 60_000);
  if (running.length) return running.map((r) => ({ agentId: r.agentId ?? MASTER, conversationId: r.conversationId, messageId: r.id, via: "reply" as const }));
  return routinesAtWork(now).map((r) => ({ agentId: r.agentId, ...(r.conversationId ? { conversationId: r.conversationId } : {}), via: "routine" as const }));
}

/**
 * La décision quand on ne sait pas lequel agit : chacun doit pouvoir le faire (la première qui demande est rendue).
 * Personne de connu : comme avant ce ticket (`unknown`) pour la lecture et les modifications des applications ; une
 * modification sur ses appareils, elle, demande (une tâche planifiée de Hermes ne touche pas à son iPhone sans lui).
 */
export async function decideFor(action: ActionClass, callers: Caller[], target: Target): Promise<Decision> {
  if (callers.length === 0) return action === "app.read" || action === "app.write" ? { verdict: "allow", rule: "unknown" } : { verdict: "ask", rule: "card" };
  const decisions = await Promise.all(callers.map((c) => decide(action, c, target)));
  return decisions.find((d) => d.verdict === "ask") ?? decisions[0];
}

// ---------------------------------------------------------------- Le texte d'une demande de Hermes

function str(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * Le texte d'une demande d'approbation de Hermes, tel que les apps le gardent (`Approval.detail`, apps/desktop/src/main/
 * runs.ts, et groups.ts) : une autorisation `agent_command` le compare à l'identique.
 */
export function approvalDetail(raw: Record<string, unknown>): string {
  return str(raw.command ?? raw.preview ?? raw.description ?? raw.message ?? raw.question ?? raw.tool) ?? JSON.stringify(raw, null, 2);
}

/** Ce que l'agent veut lancer, pour le journal : jamais la commande entière, le nom du programme seulement. */
export function commandWord(detail: string): string {
  const word = detail.trim().split(/\s+/)[0]?.replace(/^.*\//, "").slice(0, 40) ?? "";
  return /^[A-Za-z0-9._+-]+$/.test(word) ? word : "";
}

// ---------------------------------------------------------------- Écrire comme le service

type Deps = { serialize: <T>(task: () => Promise<T>) => Promise<T>; broadcast: (rev: number) => void };
let deps: Deps | undefined;

export function startTrust(next: Deps): void {
  deps = next;
}

/** Une écriture du service (une réponse `answer`, une autorisation `grant`, une demande `access`), vers les appareils. */
export async function writeAsService(changes: { kind: string; id: string; parent?: string | null; data: unknown }[]): Promise<void> {
  if (!deps || changes.length === 0) return;
  const at = Date.now();
  const rev = await deps.serialize(() => force(SERVICE_DEVICE, changes.map((c) => ({ ...c, at }))));
  deps.broadcast(rev);
}

/** Le texte d'une règle pour le journal et les lignes : « Lire sans demander », « ton autorisation « … » ». */
export function ruleText(decision: Pick<Decision, "grant" | "level">): string {
  if (decision.grant) return `ton autorisation « ${decision.grant.label} »`;
  return decision.level ? LEVEL_NAMES[decision.level] : "";
}

/**
 * La réponse que le service vient de donner à Hermes à la place de l'utilisateur (`once`), pour les appareils : la carte
 * de cette demande devient « Autorisé seul · Lire sans demander », ou « · ton autorisation « … » ».
 */
export async function answerByTrust(where: { conversationId: string; messageId: string; requestId: string; generation: number }, decision: Decision): Promise<void> {
  const by = decision.grant ? "grant" : "trust";
  const label = decision.grant ? decision.grant.label : decision.level ? LEVEL_NAMES[decision.level] : "";
  const data = { messageId: where.messageId, requestId: where.requestId, generation: where.generation, choice: "once", by, rule: decision.rule, label, at: Date.now() };
  await writeAsService([{ kind: "answer", id: `${where.messageId}:${where.requestId}:${where.generation}`, parent: where.conversationId, data }]);
}
