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
    name: "Me demander avant d'agir",
    short: "Me demander",
    phrase: "Je te demande avant de lire tes applications, d'y changer quoi que ce soit ou d'envoyer en ton nom.",
    asks: "Tout ce qui touche à tes comptes ou à ton Mac, et les actions risquées sur son ordinateur.",
  },
  read: {
    name: "Lire sans demander",
    short: "Lire seul",
    phrase: "Je lis tes e-mails, ton agenda et tes documents sans te déranger. Je te demande avant de modifier ou d'envoyer.",
    asks: "Modifier, supprimer, envoyer, les actions risquées sur son ordinateur.",
  },
  sends: {
    name: "Me demander seulement pour les envois",
    short: "Envois",
    phrase: "Je range, je prépare et je modifie seul. Je te demande avant tout ce qui part en ton nom : e-mail, message, publication, paiement.",
    asks: "Envoyer, publier, payer.",
  },
  full: {
    name: "Me laisser faire",
    short: "Libre",
    phrase: "Je fais tout sans te demander, envois compris. Les paiements et tes mots de passe demandent toujours ton accord.",
    asks: "Payer avec une carte du coffre, ranger un secret.",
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
    title: `Laisser ${name} tout faire ?`,
    text: `Il pourra envoyer des e-mails et des messages en ton nom sans te les montrer. Les paiements et tes mots de passe demanderont toujours ton accord.`,
    yes: "Oui, le laisser faire",
  };
}

/** Sous le menu, pendant que l'agent travaille. */
export const workingNote = (name: string) => `${name} travaille : ton choix compte dès sa prochaine action.`;

// ---------------------------------------------------------------- Les cartes

/** La ligne d'une demande de son ordinateur réglée sans toi. null : réglée par toi (la ligne habituelle). */
export function approvalLine(approval: Pick<Approval, "by" | "label">): string | null {
  if (approval.by === "grant") return `Autorisé seul · ton autorisation${approval.label ? ` « ${approval.label} »` : ""}`;
  if (approval.by === "trust") return `Autorisé seul${approval.label ? ` · ${approval.label}` : ""}`;
  return null;
}

/** « Orion veut lire tes e-mails », et où : « Gmail « Perso » ». */
export function accessTitle(request: Pick<AccessRequest, "agentName" | "summary">): string {
  return `${request.agentName ?? "Ton agent"} veut ${request.summary}`;
}

export function accessWhere(request: Pick<AccessRequest, "appName" | "account">): string {
  return `${request.appName}${request.account ? ` « ${request.account} »` : ""}`;
}

/**
 * Les boutons d'une carte, dans l'ordre : pour une lecture, « Autoriser pour cette conversation » d'abord ; pour une
 * modification, « Autoriser une fois » d'abord. « Toujours » nomme ce qu'il autorise et pour qui.
 */
export function accessButtons(request: Pick<AccessRequest, "kind" | "choices" | "agentName" | "actions">): { choice: AccessChoice; label: string }[] {
  const who = request.agentName ?? "cet agent";
  const what = request.actions.find((a) => a.kind === request.kind)?.label ?? "";
  const labels: Record<AccessChoice, string> =
    request.kind === "read"
      ? { conversation: "Autoriser pour cette conversation", once: "Une fois", always: `Toujours pour ${who}`, deny: "Refuser" }
      : { once: "Autoriser une fois", always: `Toujours autoriser « ${what} » pour ${who}`, conversation: "Pour toute cette conversation", deny: "Refuser" };
  const order: AccessChoice[] = request.kind === "read" ? ["conversation", "once", "always", "deny"] : ["once", "always", "conversation", "deny"];
  // Seulement les réponses que le service propose (une action sur un site en ligne : « once » et « deny ») ; une fiche
  // qui n'en dit rien les garde toutes.
  const allowed: readonly AccessChoice[] = Array.isArray(request.choices) ? request.choices : order;
  return order.filter((c) => allowed.includes(c)).map((choice) => ({ choice, label: labels[choice] }));
}

/** Ce que dit une carte réglée ; « Autorisé seul · … » pour une action faite sans te demander (son niveau, ton autorisation). */
export function accessDone(request: Pick<AccessRequest, "state" | "decision" | "deviceName" | "auto">): string {
  if (request.auto && request.state === "allowed") return `Autorisé seul · ${request.auto}`;
  const from = request.deviceName ? ` depuis ${request.deviceName}` : "";
  if (request.state === "denied") return `Tu as refusé${from}`;
  if (request.state === "expired") return "Sans réponse à temps : rien n'a été fait";
  if (request.decision === "always") return `Autorisé pour toujours${from}`;
  if (request.decision === "conversation") return `Autorisé pour cette conversation${from}`;
  return `Autorisé une fois${from}`;
}

/** Un champ d'une carte de modification : une date lisible (« samedi 14 novembre à 18:30 »), le reste tel quel. */
export function fieldText(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(value);
  if (!m || value.length > 30) return value;
  // Une heure avec son fuseau (« …17:30:00Z », « …09:30-08:00 ») : celle d'ici, pas les chiffres tels quels.
  const zoned = m[4] !== undefined && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  const date = zoned ? new Date(value) : new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0));
  if (Number.isNaN(date.getTime())) return value;
  const day = date.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
  if (!m[4]) return day;
  return zoned ? `${day} à ${date.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}` : `${day} à ${m[4]}:${m[5]}`;
}

// ---------------------------------------------------------------- Les autorisations

/** Une autorisation « Toujours autoriser exactement cette commande » : écrite par l'appareil, jamais par motif. */
export function commandGrant(agentId: string, command: string, at: number, device?: string): Omit<Grant, "id"> {
  return { scope: "agent", agentId, type: "agent_command", command, label: "Commande sur son ordinateur", createdAt: at, ...(device ? { createdBy: device } : {}) };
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
  return `depuis le ${new Date(at).toLocaleDateString("fr-FR", { day: "numeric", month: "long" })}`;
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
  return `${e.agentName ?? (e.agentId ? "Un agent" : "Ton agent")} ${e.summary}`;
}

/** La règle en mots simples : « Lire sans demander », « ton autorisation « … » ». */
export function ruleWords(rule: string | undefined, detail?: Record<string, unknown>): string {
  if (!rule) return "";
  if (rule.startsWith("level:")) {
    const level = trustValue(rule.slice(6));
    return level ? TRUST[level].name : "";
  }
  if (rule.startsWith("grant:")) return typeof detail?.ruleLabel === "string" ? `ton autorisation « ${detail.ruleLabel} »` : "ton autorisation";
  if (rule.startsWith("rule:")) return typeof detail?.ruleLabel === "string" ? `ta règle « ${detail.ruleLabel} »` : "ta règle des envois";
  if (rule === "jev") return "tu l'avais demandé";
  if (rule === "mac") return "le réglage du Mac";
  return "";
}

/** Ce qui a décidé : « seul, Lire sans demander », « avec ton feu vert depuis l'iPhone de Julie », « refusé ». */
export function journalDecision(e: Pick<JournalEntry, "decision" | "rule" | "device" | "detail">): string {
  const from = e.device ? ` depuis ${e.device}` : "";
  switch (e.decision) {
    case "auto": {
      const why = ruleWords(e.rule, e.detail);
      return why ? `seul, ${why}` : "seul";
    }
    case "approved":
      return `avec ton feu vert${from}`;
    case "denied":
      return `refusé${from}`;
    case "expired":
      return "sans réponse à temps";
    case "cancelled":
      return `annulé${from}`;
    case "failed":
      return "n'a pas abouti";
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
    const day = key === today ? "Aujourd'hui" : key === yesterday ? "Hier" : d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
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
  if (level === "full") return "L'utilisateur te laisse agir seul dans ses applications, envois compris. Les paiements et ses mots de passe demandent toujours son accord dans Orion.";
  return "Orion demande à l'utilisateur son feu vert quand il le faut, pour les actions que tu fais dans ses applications. Appelle l'outil directement : ne lui redemande pas son accord dans la conversation. Si l'outil te répond que rien n'a été fait, ne réessaie pas : dis-le-lui.";
}
