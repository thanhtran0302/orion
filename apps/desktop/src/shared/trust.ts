/**
 * Les niveaux de confiance (ticket 7 ; apps/sync/src/trust.ts) : ce que l'app et l'interface en disent, sans Electron.
 * Les quatre niveaux et leur phrase, le niveau qui vaut dans une conversation, les boutons des cartes de lecture et de
 * modification, la ligne d'une demande réglée sans toi (« Autorisé seul · Lire sans demander »), les lignes du journal,
 * et la consigne de l'agent.
 *
 * Ce fichier n'importe rien à l'exécution : les tests le lisent tel quel.
 */
import type { AccessChoice, AccessRequest, Agent, Approval, Conversation, Grant, JournalEntry, TrustLevel } from "./types";

export const TRUST_LEVELS: readonly TrustLevel[] = ["ask", "read", "sends", "full"];
/** Le niveau d'un agent qui n'en a pas, Orion compris (ticket 7, question 1). */
export const DEFAULT_TRUST: TrustLevel = "read";

/** Le nom, le nom court (la pastille), la phrase sous le nom, et ce qui demande encore ton feu vert. */
export const TRUST: Record<TrustLevel, { name: string; short: string; phrase: string; asks: string }> = {
  ask: {
    name: "Ask me before acting",
    short: "Ask me",
    phrase: "I ask you before reading your apps, changing anything in them or sending on your behalf.",
    asks: "Anything that touches your accounts or your Mac, and risky actions on its computer.",
  },
  read: {
    name: "Read without asking",
    short: "Read alone",
    phrase: "I read your emails, calendar and documents without bothering you. I ask you before changing or sending anything.",
    asks: "Changing, deleting, sending, risky actions on its computer.",
  },
  sends: {
    name: "Ask me only before sending",
    short: "Sends",
    phrase: "I sort, prepare and change things on my own. I ask you before anything that goes out on your behalf: email, message, post, payment.",
    asks: "Sending, publishing, paying.",
  },
  full: {
    name: "Let me do it",
    short: "Free",
    phrase: "I do everything without asking you, sending included. Payments and your passwords always need your approval.",
    asks: "Paying with a card from the vault, saving a secret.",
  },
};

/** Un niveau enregistré : absent → undefined ; illisible → « Me demander », le côté prudent. */
export function trustValue(value: unknown): TrustLevel | undefined {
  if (value === undefined || value === null) return undefined;
  return TRUST_LEVELS.includes(value as TrustLevel) ? (value as TrustLevel) : "ask";
}

/** Le niveau d'un agent : le sien, sinon « Lire sans demander ». */
export function agentTrust(agent: Pick<Agent, "trust"> | undefined): TrustLevel {
  return trustValue(agent?.trust) ?? DEFAULT_TRUST;
}

/** Le niveau qui vaut dans une conversation pour cet agent : celui de la conversation, sinon celui de sa fiche. */
export function effectiveTrust(conversation: Pick<Conversation, "trust"> | undefined, agent: Pick<Agent, "trust"> | undefined): TrustLevel {
  return trustValue(conversation?.trust) ?? agentTrust(agent);
}

/** La confirmation de « Me laisser faire ». */
export function fullConfirm(name: string): { title: string; text: string; yes: string } {
  return {
    title: `Let ${name} do everything?`,
    text: `It will be able to send emails and messages on your behalf without showing them to you. Payments and your passwords will always need your approval.`,
    yes: "Yes, let it",
  };
}

/** Sous le menu, pendant que l'agent travaille. */
export const workingNote = (name: string) => `${name} is working: your choice applies from its next action.`;

// ---------------------------------------------------------------- Les cartes

/** La ligne d'une demande de son ordinateur réglée sans toi. null : réglée par toi (la ligne habituelle). */
export function approvalLine(approval: Pick<Approval, "by" | "label">): string | null {
  if (approval.by === "grant") return `Allowed on its own · your permission${approval.label ? ` “${approval.label}”` : ""}`;
  if (approval.by === "trust") return `Allowed on its own${approval.label ? ` · ${approval.label}` : ""}`;
  return null;
}

/** « Orion veut lire tes e-mails », et où : « Gmail « Perso » ». */
export function accessTitle(request: Pick<AccessRequest, "agentName" | "summary">): string {
  return `${request.agentName ?? "Your agent"} wants to ${request.summary}`;
}

export function accessWhere(request: Pick<AccessRequest, "appName" | "account">): string {
  return `${request.appName}${request.account ? ` “${request.account}”` : ""}`;
}

/**
 * Les boutons d'une carte, dans l'ordre : pour une lecture, « Autoriser pour cette conversation » d'abord ; pour une
 * modification, « Autoriser une fois » d'abord. « Toujours » nomme ce qu'il autorise et pour qui.
 */
export function accessButtons(request: Pick<AccessRequest, "kind" | "choices" | "agentName" | "actions">): { choice: AccessChoice; label: string }[] {
  const who = request.agentName ?? "this agent";
  const what = request.actions.find((a) => a.kind === request.kind)?.label ?? "";
  const labels: Record<AccessChoice, string> =
    request.kind === "read"
      ? { conversation: "Allow for this conversation", once: "Once", always: `Always for ${who}`, deny: "Decline" }
      : { once: "Allow once", always: `Always allow “${what}” for ${who}`, conversation: "For this whole conversation", deny: "Decline" };
  const order: AccessChoice[] = request.kind === "read" ? ["conversation", "once", "always", "deny"] : ["once", "always", "conversation", "deny"];
  // Seulement les réponses que le service propose (une action sur un site en ligne : « once » et « deny ») ; une fiche
  // qui n'en dit rien les garde toutes.
  const allowed: readonly AccessChoice[] = Array.isArray(request.choices) ? request.choices : order;
  return order.filter((c) => allowed.includes(c)).map((choice) => ({ choice, label: labels[choice] }));
}

/** Ce que dit une carte réglée ; « Autorisé seul · … » pour une action faite sans te demander (son niveau, ton autorisation). */
export function accessDone(request: Pick<AccessRequest, "state" | "decision" | "deviceName" | "auto">): string {
  if (request.auto && request.state === "allowed") return `Allowed on its own · ${request.auto}`;
  const from = request.deviceName ? ` from ${request.deviceName}` : "";
  if (request.state === "denied") return `You declined${from}`;
  if (request.state === "expired") return "No answer in time: nothing was done";
  if (request.decision === "always") return `Allowed forever${from}`;
  if (request.decision === "conversation") return `Allowed for this conversation${from}`;
  return `Allowed once${from}`;
}

/** Un champ d'une carte de modification : une date lisible (« samedi 14 novembre à 18:30 »), le reste tel quel. */
export function fieldText(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(value);
  if (!m || value.length > 30) return value;
  // Une heure avec son fuseau (« …17:30:00Z », « …09:30-08:00 ») : celle d'ici, pas les chiffres tels quels.
  const zoned = m[4] !== undefined && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  const date = zoned ? new Date(value) : new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0));
  if (Number.isNaN(date.getTime())) return value;
  const day = date.toLocaleDateString("en-US", { weekday: "long", day: "numeric", month: "long" });
  if (!m[4]) return day;
  return zoned ? `${day} at ${date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}` : `${day} at ${m[4]}:${m[5]}`;
}

// ---------------------------------------------------------------- Les autorisations

/** Une autorisation « Toujours autoriser exactement cette commande » : écrite par l'appareil, jamais par motif. */
export function commandGrant(agentId: string, command: string, at: number, device?: string): Omit<Grant, "id"> {
  return { scope: "agent", agentId, type: "agent_command", command, label: "Command on its computer", createdAt: at, ...(device ? { createdBy: device } : {}) };
}

/** Une fiche `grant` lisible ; sinon null (elle ne s'affiche pas). */
export function isGrant(data: unknown): data is Omit<Grant, "id"> {
  const d = data as Record<string, unknown> | null;
  return (
    !!d &&
    typeof d === "object" &&
    (d.scope === "agent" || d.scope === "conversation") &&
    (d.type === "app_read" || d.type === "app_tool" || d.type === "agent_command") &&
    typeof d.agentId === "string" &&
    typeof d.label === "string"
  );
}

/** Les autorisations ne partent qu'à un service qui annonce « trust » : sinon il refuserait tout l'envoi. */
export const grantsToSend = <T>(grants: T[], features: string[]): T[] => (features.includes("trust") ? grants : []);

/** « depuis le 12 octobre ». */
export function sinceDay(at: number): string {
  return `since ${new Date(at).toLocaleDateString("en-US", { day: "numeric", month: "long" })}`;
}

// ---------------------------------------------------------------- Le journal

/**
 * « Orion a lu tes e-mails (Gmail « Perso ») » ; un réglage, tel quel (« Tu as passé Mariage à … ») ; un site que tu as
 * redémarré depuis la page Projets, tel quel aussi (« Tu as redémarré buy-house (Buy House) ») ; un mail que tu as
 * archivé depuis la vue Mail, sans agent, tel quel (« Tu as archivé le mail de Jean… », ticket 29).
 */
export function journalLine(e: Pick<JournalEntry, "agentName" | "agentId" | "area" | "summary">): string {
  if (e.area === "settings" || e.area === "vault") return e.summary;
  if (e.area === "projects" && /^Tu /.test(e.summary)) return e.summary;
  if (e.area === "apps" && !e.agentId && !e.agentName && /^Tu /.test(e.summary)) return e.summary;
  return `${e.agentName ?? (e.agentId ? "An agent" : "Your agent")} ${e.summary}`;
}

/** La règle en mots simples : « Lire sans demander », « ton autorisation « … » ». */
export function ruleWords(rule: string | undefined, detail?: Record<string, unknown>): string {
  if (!rule) return "";
  if (rule.startsWith("level:")) {
    const level = trustValue(rule.slice(6));
    return level ? TRUST[level].name : "";
  }
  if (rule.startsWith("grant:")) return typeof detail?.ruleLabel === "string" ? `your permission “${detail.ruleLabel}”` : "your permission";
  if (rule.startsWith("rule:")) return typeof detail?.ruleLabel === "string" ? `your rule “${detail.ruleLabel}”` : "your sending rule";
  if (rule === "jev") return "you had asked for it";
  if (rule === "mac") return "the Mac setting";
  return "";
}

/** Ce qui a décidé : « seul, Lire sans demander », « avec ton feu vert depuis l'iPhone de Julie », « refusé ». */
export function journalDecision(e: Pick<JournalEntry, "decision" | "rule" | "device" | "detail">): string {
  const from = e.device ? ` from ${e.device}` : "";
  switch (e.decision) {
    case "auto": {
      const why = ruleWords(e.rule, e.detail);
      return why ? `on its own, ${why}` : "on its own";
    }
    case "approved":
      return `with your go-ahead${from}`;
    case "denied":
      return `declined${from}`;
    case "expired":
      return "no answer in time";
    case "cancelled":
      return `cancelled${from}`;
    case "failed":
      return "didn't go through";
    case "changed":
      return e.device ?? "";
  }
}

/** Les lignes regroupées par jour, le plus récent d'abord : « Aujourd'hui », « Hier », « mardi 4 novembre ». */
export function journalDays(entries: JournalEntry[], now = Date.now()): { day: string; entries: JournalEntry[] }[] {
  const out: { day: string; entries: JournalEntry[] }[] = [];
  const today = new Date(now).toDateString();
  // La veille au calendrier, pas 24 h plus tôt : un jour de changement d'heure dure 23 ou 25 h, et « Hier » manquait
  // pendant une heure (lundi 0 h 30 après le passage à l'heure d'été).
  const before = new Date(now);
  before.setDate(before.getDate() - 1);
  const yesterday = before.toDateString();
  for (const e of entries) {
    const d = new Date(e.at);
    const key = d.toDateString();
    const day = key === today ? "Today" : key === yesterday ? "Yesterday" : d.toLocaleDateString("en-US", { weekday: "long", day: "numeric", month: "long" });
    const last = out.at(-1);
    if (last?.day === day) last.entries.push(e);
    else out.push({ day, entries: [e] });
  }
  return out;
}

// ---------------------------------------------------------------- La consigne de l'agent

/**
 * Une phrase selon le niveau, au début de chaque tâche : le service applique le niveau dès l'action suivante, même si
 * la consigne, elle, ne change pas en cours de route.
 */
export function trustNotes(level: TrustLevel): string {
  if (level === "full") return "The user lets you act on your own in their apps, sending included. Payments and their passwords always need their approval in Orion.";
  return "Orion asks the user for their go-ahead when needed, for the actions you take in their apps. Call the tool directly: don't ask for their approval again in the conversation. If the tool tells you nothing was done, don't try again: tell them.";
}
