/**
 * Le feu vert intelligent (ticket 42 ; apps/sync/src/review.ts) : ce que l'app et l'interface en disent, sans Electron.
 * Les lignes sous la réponse (« Part dans 10 s sans te redemander : tu l'avais demandé »), la raison de la fenêtre
 * « Avant que ça parte », les règles des envois (« Toujours me demander », « Laisser partir sans me demander ») et le
 * bloc ```orion-rule``` qu'un agent propose.
 *
 * Ce fichier n'importe rien à l'exécution : les tests le lisent tel quel.
 */
import type { HeldSend, SendPreview, SendRule, SendRuleInput } from "./types";

/** Les applications d'une règle : le début du nom de leurs outils (Composio), ou `messages` pour les messages du Mac. */
export const RULE_APPS: [string, string][] = [
  ["messages", "iMessage and SMS"],
  ["gmail", "Gmail"],
  ["outlook", "Outlook"],
  ["slack", "Slack"],
  ["whatsapp", "WhatsApp"],
  ["telegram", "Telegram"],
  ["discord", "Discord"],
];

/** 20 règles « Laisser partir sans me demander » au plus : le serveur ne lit que les 20 plus récentes. */
export const MAX_ALLOW_RULES = 20;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const appName = (app: string) => RULE_APPS.find(([k]) => k === app)?.[1] ?? cap(app);
/** Dans une phrase : « par iMessage », « par Gmail ». */
const appShort = (app: string) => (app === "messages" ? "iMessage" : appName(app));

/** Le nom d'un destinataire, sans le numéro que le Mac y ajoute : « Paul Martin (+33…) » → « Paul Martin ». */
export const personOf = (display: string) => display.replace(/\s*\([^)]*\)\s*$/, "").trim() || display;

/** « iMessage à Paul Martin », « Mail à rh@hexa.com », « Message Slack à #equipe ». */
export function sendSummary(p: SendPreview): string {
  const to = p.to.map(personOf).join(", ");
  const what =
    p.app === "messages"
      ? (p.account ?? "iMessage").split(",")[0]
      : p.action === "reply"
        ? "Reply"
        : p.action === "message"
          ? `${appName(p.app)} message`
          : p.action === "post"
            ? "Post"
            : "Email";
  return to ? `${what} to ${to}` : what;
}

/** Le début du texte, sur une ligne. */
export function excerptOf(p: SendPreview, max = 80): string {
  const text = (p.body ?? p.subject ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// ---------------------------------------------------------------- La fenêtre

/** La ligne au-dessus des boutons : pourquoi la fenêtre est là. null : rien de plus à dire. */
export function reasonText(reason: HeldSend["reason"]): string | null {
  if (!reason) return null;
  const d = reason.detail;
  switch (reason.code) {
    case "rule":
      return d ? `Your rule: “${/^(avant|before) /i.test(d) ? `Always ask me ${d.charAt(0).toLowerCase()}${d.slice(1)}` : d}”.` : "One of your rules asks for your approval.";
    case "draft":
      return "You had asked to prepare, not to send.";
    case "new_fact":
      return d ? `The text contains “${d}”, which you didn't write.` : "The text contains something you didn't write.";
    case "recipient":
      return !d ? "You didn't name this recipient in your request." : d.includes(", ") ? "You didn't name all these recipients in your request." : `You didn't name ${personOf(d)} in your request.`;
    case "attachment":
      return "There's an attachment.";
    case "copy":
      return d ? (/\((copie cachée|bcc)\)$/.test(d) ? `There's a blind copy to ${d.replace(/\s*\((copie cachée|bcc)\)$/, "")}.` : `There's a copy to ${d}.`) : "There's a copy.";
    case "forward":
      return "It's a forwarded email.";
    case "post":
      return "It's a post: it always waits for your approval.";
    case "recipients":
      return "It goes to several people.";
    case "several":
      return "There are several messages at once.";
    case "routine":
      return "You didn't ask for it: a routine did.";
    case "agent":
      return "You didn't ask for it: another agent did.";
    case "wait":
      return "You didn't ask for it: it follows up on a wait.";
    case "followup":
      return "You didn't ask for it: it follows up on a background task.";
    default:
      return null;
  }
}

/** « Toujours laisser partir ce genre de message à Paul » : un seul envoi simple, à une seule personne. */
export function ruleFromSend(send: HeldSend, master: string): SendRuleInput | null {
  const p = send.previews[0];
  if (send.previews.length !== 1 || !p || !["mail", "reply", "message"].includes(p.action) || p.to.length !== 1 || p.cc.length || p.attachments.length) return null;
  return { effect: "allow", agentId: send.agentId ?? master, app: p.app, ...(p.account && p.app !== "messages" ? { account: p.account } : {}), to: p.to[0], toLabel: personOf(p.to[0]) };
}

// ---------------------------------------------------------------- Sous la réponse

/** Pourquoi c'est parti sans te redemander, en quelques mots. */
export function autoWhy(send: HeldSend): string {
  switch (send.auto?.reason) {
    case "approved":
      return "you had said yes to this text";
    case "rule":
      return "your rule";
    case "level":
      return `you let ${send.agentName ?? "your agent"} do it`;
    default:
      return "you had asked for it";
  }
}

export type SendLine = { kind: "leaving" | "sent" | "failed" | "cancelled" | "blocked"; text: string; seconds?: number };

/** La ligne d'un envoi sous la réponse qui l'a fait, ou null (un envoi passé par la fenêtre n'en a pas). */
export function sendLine(send: HeldSend, now: number): SendLine | null {
  if (send.state === "blocked") return { kind: "blocked", text: `${send.agentName ?? "Your agent"} wanted to try again: nothing went out. Tell it what you want to change.` };
  if (!send.auto) return null;
  const why = autoWhy(send);
  if (send.state === "leaving") {
    const seconds = Math.max(0, Math.ceil((send.auto.leavesAt - now) / 1000));
    return { kind: "leaving", text: seconds > 0 ? `Goes out in ${seconds} s without asking you again: ${why}` : `Goes out without asking you again: ${why}`, seconds };
  }
  if (send.state === "sent") return { kind: "sent", text: `Sent without asking you again: ${why}` };
  if (send.state === "failed") return { kind: "failed", text: send.error ? `Not sent: ${send.error}` : "Not sent: sending failed." };
  if (send.state === "cancelled") return { kind: "cancelled", text: "Cancelled: nothing went out" };
  return null;
}

/** « Pourquoi ? » : ce que tu avais écrit, et ce qui l'a laissé partir. `clock` : l'heure, « 19:41 ». */
export function whyText(send: HeldSend, clock: (at: number) => string): string {
  const request = send.auto?.request;
  switch (send.auto?.reason) {
    case "approved":
      return request ? `You replied “${request.excerpt}” at ${clock(request.at)}, right after seeing this text: it goes out as is.` : "You had said yes to this text: it goes out as is.";
    case "rule":
      return `Your rule: “${send.auto.ruleLabel ?? "Let it go out without asking me"}”.`;
    case "level":
      return `You let ${send.agentName ?? "your agent"} send without asking you.`;
    default:
      return request
        ? `You wrote at ${clock(request.at)}: “${request.excerpt}”. The message goes to the person you named, in your words.`
        : "The message goes to the person you named, in your words.";
  }
}

// ---------------------------------------------------------------- Les règles

/** Le nom de la règle, comme les Réglages la montrent. `agentName` : le nom de son agent, s'il en a un. */
export function ruleLabel(r: SendRuleInput, agentName?: string): string {
  const who = r.toLabel ?? (r.to ? personOf(r.to) : "");
  if (r.effect === "allow") return `${agentName ?? "Your agent"} can send ${r.content ?? "a message"} to ${who} via ${appShort(r.app ?? "")}`;
  const from = r.app ? ` from ${appName(r.app)}${r.account ? ` “${r.account}”` : ""}` : r.account ? ` from “${r.account}”` : "";
  return `Before ${r.agentId ? `${agentName ?? "this agent"} writes` : "writing"}${who ? ` to ${who}` : ""}${from}`;
}

/**
 * Une règle telle qu'elle sera gardée : les champs propres, son nom, ou une erreur en mots simples. `allow` : un agent,
 * une application, une seule personne, une sorte de message sans chiffre ni lien ; `ask` : au moins une chose à quoi
 * l'appliquer.
 */
export function cleanRuleInput(raw: unknown, agentName?: (id: string) => string | undefined): SendRuleInput & { label: string } {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (r.effect !== "ask" && r.effect !== "allow") throw new Error("This rule isn't valid.");
  const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : undefined);
  const input: SendRuleInput = { effect: r.effect };
  const fields: [keyof SendRuleInput, number][] = [
    ["agentId", 100],
    ["app", 50],
    ["account", 200],
    ["to", 200],
    ["toLabel", 100],
    ["content", 200],
    ["proposedBy", 100],
  ];
  for (const [key, max] of fields) {
    const value = text(r[key], max);
    if (value) (input as Record<string, unknown>)[key] = key === "app" ? value.toLowerCase() : value;
  }
  if (input.effect === "allow") {
    if (!input.agentId || !input.app || !input.to || !input.content) throw new Error("The agent, the app, the person and the kind of message are needed.");
    if (/[,;]|\set\s|\sand\s/i.test(input.to)) throw new Error("Only one person per rule.");
    if (/\d|https?:|www\.|@/.test(input.content)) throw new Error("The kind of message is described without numbers or links (“a short thank-you”).");
  } else if (!input.agentId && !input.app && !input.account && !input.to) {
    throw new Error("Say what to ask you about: an agent, an app, an account or a person.");
  }
  const label = text(r.label, 200) ?? ruleLabel(input, input.agentId ? agentName?.(input.agentId) : undefined);
  return { ...input, label };
}

const fold = (s?: string) =>
  (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();

/** La même règle, déjà gardée : même effet, agent, application, compte, personne et sorte de message. */
export function sameRule(a: SendRuleInput, b: SendRuleInput): boolean {
  return a.effect === b.effect && (["agentId", "app", "account", "to", "content"] as const).every((k) => fold(a[k]) === fold(b[k]));
}

/** Ce qu'un agent propose dans un bloc ```orion-rule``` : ajouter, retirer, ou changer une règle. */
export type RuleProposal = { kind: "add"; rule: SendRuleInput } | { kind: "remove"; id: string } | { kind: "replace"; id: string; rule: SendRuleInput };

/** Le bloc ```orion-rule``` ; `pending` : encore en cours d'écriture ; null : il ne dit rien de valable. */
export function parseRuleBlock(json: string, agentId: string): RuleProposal | "pending" | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return "pending";
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = (v: unknown) => (typeof v === "string" && /^sr_[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null);
  if (raw.remove !== undefined) return id(raw.remove) ? { kind: "remove", id: id(raw.remove)! } : null;
  try {
    // La règle est celle de l'agent qui la propose, pas d'un autre. Ses mots à lui (`label`, `toLabel`) ne sont pas
    // gardés : la carte que tu valides dit la règle d'après ce qu'elle fait vraiment (l'adresse, l'application), pas
    // d'après la description d'un agent qui a pu être trompé.
    const { label: _label, toLabel: _toLabel, ...asked } = raw;
    const { label: _named, ...rule } = cleanRuleInput({ ...asked, agentId: raw.effect === "allow" ? agentId : raw.agentId, proposedBy: agentId });
    if (raw.replace !== undefined) return id(raw.replace) ? { kind: "replace", id: id(raw.replace)!, rule } : null;
    return { kind: "add", rule };
  } catch {
    return null;
  }
}

/** Les règles qui partent au serveur : aucune s'il n'annonce pas `sends-review` (il refuserait tout l'envoi, ou les ignorerait). */
export const rulesToSend = <T>(rules: T[], features: string[]): T[] => (features.includes("sends-review") ? rules : []);

/** Les règles d'une sorte, les plus récentes d'abord. */
export const rulesOf = (rules: SendRule[], effect: SendRule["effect"]) => rules.filter((r) => r.effect === effect).sort((a, b) => b.createdAt - a.createdAt);
