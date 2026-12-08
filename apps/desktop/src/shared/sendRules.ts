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
  ["messages", "iMessage et SMS"],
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
        ? "Réponse"
        : p.action === "message"
          ? `Message ${appName(p.app)}`
          : p.action === "post"
            ? "Publication"
            : "Mail";
  return to ? `${what} à ${to}` : what;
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
      return d ? `Ta règle : « ${/^avant /i.test(d) ? `Toujours me demander ${d.charAt(0).toLowerCase()}${d.slice(1)}` : d} ».` : "Une de tes règles demande ton accord.";
    case "draft":
      return "Tu avais demandé de préparer, pas d'envoyer.";
    case "new_fact":
      return d ? `Le texte contient « ${d} », que tu n'as pas écrit.` : "Le texte contient quelque chose que tu n'as pas écrit.";
    case "recipient":
      return !d ? "Tu n'as pas nommé ce destinataire dans ta demande." : d.includes(", ") ? "Tu n'as pas nommé tous ces destinataires dans ta demande." : `Tu n'as pas nommé ${personOf(d)} dans ta demande.`;
    case "attachment":
      return "Il y a une pièce jointe.";
    case "copy":
      return d ? (/\(copie cachée\)$/.test(d) ? `Il y a une copie cachée à ${d.replace(/\s*\(copie cachée\)$/, "")}.` : `Il y a une copie à ${d}.`) : "Il y a une copie.";
    case "forward":
      return "C'est un transfert de mail.";
    case "post":
      return "C'est une publication : elle attend toujours ton accord.";
    case "recipients":
      return "Il part à plusieurs personnes.";
    case "several":
      return "Il y a plusieurs envois d'un coup.";
    case "routine":
      return "Ce n'est pas toi qui l'as demandé : une routine.";
    case "agent":
      return "Ce n'est pas toi qui l'as demandé : un autre agent.";
    case "wait":
      return "Ce n'est pas toi qui l'as demandé : la suite d'une attente.";
    case "followup":
      return "Ce n'est pas toi qui l'as demandé : la suite d'une tâche en arrière-plan.";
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
      return "tu avais dit oui à ce texte";
    case "rule":
      return "ta règle";
    case "level":
      return `tu laisses ${send.agentName ?? "ton agent"} faire`;
    default:
      return "tu l'avais demandé";
  }
}

export type SendLine = { kind: "leaving" | "sent" | "failed" | "cancelled" | "blocked"; text: string; seconds?: number };

/** La ligne d'un envoi sous la réponse qui l'a fait, ou null (un envoi passé par la fenêtre n'en a pas). */
export function sendLine(send: HeldSend, now: number): SendLine | null {
  if (send.state === "blocked") return { kind: "blocked", text: `${send.agentName ?? "Ton agent"} voulait réessayer : rien n'est parti. Dis-lui ce que tu veux changer.` };
  if (!send.auto) return null;
  const why = autoWhy(send);
  if (send.state === "leaving") {
    const seconds = Math.max(0, Math.ceil((send.auto.leavesAt - now) / 1000));
    return { kind: "leaving", text: seconds > 0 ? `Part dans ${seconds} s sans te redemander : ${why}` : `Part sans te redemander : ${why}`, seconds };
  }
  if (send.state === "sent") return { kind: "sent", text: `Parti sans te redemander : ${why}` };
  if (send.state === "failed") return { kind: "failed", text: send.error ? `Pas parti : ${send.error}` : "Pas parti : l'envoi a échoué." };
  if (send.state === "cancelled") return { kind: "cancelled", text: "Annulé : rien n'est parti" };
  return null;
}

/** « Pourquoi ? » : ce que tu avais écrit, et ce qui l'a laissé partir. `clock` : l'heure, « 19:41 ». */
export function whyText(send: HeldSend, clock: (at: number) => string): string {
  const request = send.auto?.request;
  switch (send.auto?.reason) {
    case "approved":
      return request ? `Tu as répondu « ${request.excerpt} » à ${clock(request.at)}, juste après avoir vu ce texte : il part tel quel.` : "Tu avais dit oui à ce texte : il part tel quel.";
    case "rule":
      return `Ta règle : « ${send.auto.ruleLabel ?? "Laisser partir sans me demander"} ».`;
    case "level":
      return `Tu laisses ${send.agentName ?? "ton agent"} envoyer sans te demander.`;
    default:
      return request
        ? `Tu as écrit à ${clock(request.at)} : « ${request.excerpt} ». Le message part à la personne que tu as nommée, avec tes mots.`
        : "Le message part à la personne que tu as nommée, avec tes mots.";
  }
}

// ---------------------------------------------------------------- Les règles

/** Le nom de la règle, comme les Réglages la montrent. `agentName` : le nom de son agent, s'il en a un. */
/** « que Léa », « qu'Orion » (comme `thatName` de text.ts : ce fichier se teste sans Vite, sans import de voisin). */
const thatName = (name: string): string => (/^[aeiouyàâäéèêëîïôöûüh]/i.test(name) ? `qu'${name}` : `que ${name}`);

export function ruleLabel(r: SendRuleInput, agentName?: string): string {
  const who = r.toLabel ?? (r.to ? personOf(r.to) : "");
  if (r.effect === "allow") return `${agentName ?? "Ton agent"} peut envoyer ${r.content ?? "un message"} à ${who} par ${appShort(r.app ?? "")}`;
  const from = r.app ? ` depuis ${appName(r.app)}${r.account ? ` « ${r.account} »` : ""}` : r.account ? ` depuis « ${r.account} »` : "";
  return `Avant ${r.agentId ? `${thatName(agentName ?? "cet agent")} écrive` : "d'écrire"}${who ? ` à ${who}` : ""}${from}`;
}

/**
 * Une règle telle qu'elle sera gardée : les champs propres, son nom, ou une erreur en mots simples. `allow` : un agent,
 * une application, une seule personne, une sorte de message sans chiffre ni lien ; `ask` : au moins une chose à quoi
 * l'appliquer.
 */
export function cleanRuleInput(raw: unknown, agentName?: (id: string) => string | undefined): SendRuleInput & { label: string } {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (r.effect !== "ask" && r.effect !== "allow") throw new Error("Cette règle n'est pas valable.");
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
    if (!input.agentId || !input.app || !input.to || !input.content) throw new Error("Il faut l'agent, l'application, la personne et la sorte de message.");
    if (/[,;]|\set\s/i.test(input.to)) throw new Error("Une seule personne par règle.");
    if (/\d|https?:|www\.|@/.test(input.content)) throw new Error("La sorte de message se dit sans chiffre ni lien (« un merci court »).");
  } else if (!input.agentId && !input.app && !input.account && !input.to) {
    throw new Error("Dis pour quoi te demander : un agent, une application, un compte ou une personne.");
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
