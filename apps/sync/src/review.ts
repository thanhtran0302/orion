/**
 * Le feu vert intelligent (ticket 42) : entre l'envoi retenu (sends.ts) et la fenêtre « Avant que ça parte », une
 * vérification, envoi par envoi. Ce que l'utilisateur a demandé lui-même, avec ses mots (« Envoie à Paul : j'arrive à
 * 20 h »), part sans fenêtre, avec 10 secondes pour l'annuler ; tout le reste attend son accord, comme avant, avec la
 * raison quand elle est utile (« Le texte contient « 21 h », que tu n'as pas écrit. »).
 *
 * Elle ne peut que laisser partir plus tôt un envoi qu'on aurait de toute façon montré : chaque doute, erreur ou
 * lenteur mène à la fenêtre. Le code d'abord (`precheck`, sans réseau, en quelques millisecondes), puis Jev (jev.ts,
 * `jevSends`), qui ne peut pas laisser partir ce que le code a écarté. Allumée par `JEV_SENDS=on` (fonction
 * `sends-review` du service) ; `shadow` : Jev juge à côté de la fenêtre, pour la mesure, sans rien changer.
 *
 * L'ordre :
 * 1. une règle « Toujours me demander » qui s'applique → la fenêtre ;
 * 2. un refus récent (même conversation, même application, même destinataire), sans message de l'utilisateur depuis
 *    → refusé, sans fenêtre (`blocked`) ;
 * 3. le niveau de l'agent pour les envois (`levelOf`, les niveaux de confiance du ticket 7, trust.ts) : « retenir »
 *    → la fenêtre ; « laisser partir » (« Me laisser faire ») → part ; « vérifier » (les autres niveaux) → la suite ;
 * 4. une règle « Laisser partir sans me demander » (un agent, une application, une personne, une sorte de message,
 *    sans chiffre ni lien) → part, si Jev confirme que le texte s'y tient ;
 * 5. les mots de l'utilisateur (l'interrupteur « Laisser partir ce que tu as demandé toi-même ») → part, si Jev le
 *    confirme ;
 * 6. sinon, la fenêtre.
 *
 * Jamais sans la conversation : une routine (pas de réponse en cours), plusieurs réponses en cours, une réponse que le
 * service a relancée (une attente, des sous-tâches, une mission), une demande venue d'un autre agent, une demande de
 * plus de 15 minutes : la fenêtre. Ni pour un transfert, une publication, une pièce jointe, une copie, plusieurs
 * personnes pour un message (plus de trois pour un mail).
 */
import { lastMessages, record, recordsOf, refusalsIn } from "./db.ts";
import { jevSends, type Asked, type SendsAsk, type SendsDecision, type SendsState } from "./jev.ts";
import { zoneOf } from "./routines.ts";
import type { Preview } from "./sends.ts";
import { levelFor, MASTER as TRUST_MASTER, trustAvailable, type Caller } from "./trust.ts";

/** Ta demande doit dater de moins de 15 minutes. */
const FRESH_MS = 15 * 60_000;
/** Un refus compte 24 heures au plus. */
export const REFUSAL_MS = 24 * 3600_000;
/** Les règles « Laisser partir sans me demander » lues : les 20 plus récentes. */
const MAX_ALLOW = 20;
/** L'agent maître (`MASTER_ID` des apps) : il répond aussi dans les conversations libres, sans agent. */
const MASTER = "orion";

/** Le niveau d'un agent pour les envois (ticket 7) : retenir, vérifier, ou laisser partir. */
export type Level = "hold" | "check" | "allow";

/** Pourquoi la fenêtre est là ; les apps l'écrivent au-dessus des boutons (shared/sendRules.ts, `reasonText`). */
export type Reason =
  | "rule"
  | "draft"
  | "new_fact"
  | "recipient"
  | "attachment"
  | "copy"
  | "forward"
  | "post"
  | "recipients"
  | "several"
  | "routine"
  | "agent"
  | "wait"
  | "followup";

/** Une règle des envois (fiche `sendRule`, écrite par les apps). */
export type SendRule = {
  id: string;
  effect: "ask" | "allow";
  agentId?: string;
  app?: string;
  account?: string;
  to?: string;
  content?: string;
  label: string;
  createdAt: number;
};

/**
 * Ce que l'utilisateur a demandé : ses messages (3 au plus) ; la réponse finie de l'agent juste avant (`previous`), et
 * tes messages d'avant elle (`earlier`), pour un « oui, envoie-le » au texte qu'il venait de montrer.
 */
export type Request = { lines: { at: number; text: string }[]; previous?: string; earlier?: string[] };

export type Verdict =
  | {
      verdict: "send";
      by: "jev" | "rule" | "level";
      reason: "asked" | "approved" | "rule" | "level";
      rule?: SendRule;
      request?: { at: number; excerpt: string };
    }
  | { verdict: "card"; reason?: Reason; detail?: string; offer?: true }
  | { verdict: "blocked" };

/** Ce que le code laisse à Jev : les questions à poser, et la règle qui pourrait s'appliquer. */
export type Asking = { verdict: "ask"; request: Request; ask: SendsAsk; rule?: SendRule; offer: boolean };

/** Un message de la conversation, tel que le code le lit. */
export type Line = { id: string; role: string; text: string; createdAt: number; status?: string; delivery?: string; handoff?: boolean; relaunch?: string; agentId?: string };

export type Context = {
  now: number;
  previews: Preview[];
  /** Combien de réponses d'agent sont en cours ; `reply` : la seule, quand il n'y en a qu'une. */
  running: number;
  reply?: { id: string; agentId?: string };
  /** Les 20 derniers messages de sa conversation. */
  messages: Line[];
  rules: SendRule[];
  refusals: { app: string; recipientKey: string; lastUserAt: number; at: number }[];
  level: Level;
  /** L'interrupteur « Laisser partir ce que tu as demandé toi-même » (fiche `profile`, `sends.auto`). */
  auto: boolean;
  /** Il est coupé, et la fenêtre ne l'a pas encore proposé. */
  offer: boolean;
};

const card = (reason?: Reason, detail?: string): Verdict => ({ verdict: "card", ...(reason ? { reason } : {}), ...(detail ? { detail } : {}) });

// ---------------------------------------------------------------- Le code

/** Ce que le code décide seul, ou les questions qu'il laisse à Jev. */
export function precheck(ctx: Context): Verdict | Asking {
  const agentId = ctx.reply ? (ctx.reply.agentId ?? MASTER) : undefined;
  // 1. « Toujours me demander » passe avant tout.
  const ask = ctx.rules.find((r) => r.effect === "ask" && ctx.previews.some((p) => ruleMatches(r, p, agentId, false)));
  if (ask) return card("rule", ask.label);
  // 2. Un refus récent, sans message de l'utilisateur depuis.
  if (ctx.reply) {
    const lastMine = lastUserAt(ctx.messages);
    const refused = ctx.previews.some((p) => ctx.refusals.some((r) => r.app === p.app && r.recipientKey === recipientKey(p.to) && lastMine <= r.lastUserAt && ctx.now - r.at < REFUSAL_MS));
    if (refused) return { verdict: "blocked" };
  }
  // 3. Le niveau de l'agent (ticket 7).
  if (ctx.level === "hold") return card();
  if (ctx.level === "allow") return { verdict: "send", by: "level", reason: "level" };

  // La conversation : une seule réponse en cours, qui suit directement tes messages.
  if (ctx.running === 0) return card("routine");
  if (!ctx.reply) return card();
  const found = requestOf(ctx.messages, ctx.reply.id, ctx.now);
  if (!("request" in found)) return card(found.reason);
  const { request } = found;
  // La forme de l'envoi : un seul envoi, un mail, une réponse ou un message, à une personne (trois pour un mail).
  const shape = shapeOf(ctx.previews);
  if (shape) return card(shape.reason, shape.detail);
  const preview = ctx.previews[0];
  // « Prépare », « brouillon », « montre-moi » : seulement préparer, jamais sans fenêtre.
  const mine = request.lines.map((l) => l.text).join("\n");
  if (draftAsked(mine)) return card("draft");

  // 4. Une règle « Laisser partir sans me demander » : par le code, l'agent, l'application, le compte et la personne,
  // et un texte sans chiffre, lien, adresse ni numéro ; Jev dira s'il s'en tient à la sorte de message permise.
  const text = [preview.subject, preview.body].filter(Boolean).join("\n");
  const rule = factsOf(text).length === 0 ? ctx.rules.find((r) => r.effect === "allow" && ruleMatches(r, preview, agentId, true)) : undefined;

  // 5. Tes mots : chaque chiffre, heure, lien, adresse et numéro du texte est dans ta demande, et le destinataire aussi.
  const gap = missingFact(text, mine);
  const named = recipientNamed(preview.to, mine);
  const words = !gap && named;
  // « Oui, envoie-le » : le texte envoyé est, mot pour mot, dans la réponse que l'agent venait de montrer.
  const previous = request.previous;
  const shown = previous !== undefined && [preview.body, preview.subject].every((t) => !t || previous.includes(t.trim()));
  const context = [mine, previous ?? "", ...(request.earlier ?? [])].join("\n");
  const approved = shown && !missingFact(text, context) && recipientNamed(preview.to, context);
  const useWords = (words || approved) && (ctx.auto || ctx.offer);
  if (!rule && !useWords) {
    if (words || approved) return card();
    return gap ? card("new_fact", gap) : card("recipient", preview.to.join(", "));
  }
  return { verdict: "ask", request, ask: { words: useWords && words, approved: useWords && approved, rule: rule !== undefined }, ...(rule ? { rule } : {}), offer: !ctx.auto };
}

/** Le verdict, d'après la réponse de Jev (null : il n'a pas répondu à temps, ou en erreur). */
export function judge(pre: Asking, decision: SendsDecision | null): Verdict {
  const last = pre.request.lines.at(-1)!;
  const request = { at: last.at, excerpt: last.text.replace(/\s+/g, " ").trim().slice(0, 200) };
  if (!decision || decision.by === null) return decision?.stop ? card("draft") : card();
  if (decision.by === "rule" && pre.rule) return { verdict: "send", by: "rule", reason: "rule", rule: pre.rule, request };
  // L'interrupteur est coupé : la fenêtre propose de l'allumer, une fois.
  if (pre.offer) return { verdict: "card", offer: true };
  return { verdict: "send", by: "jev", reason: decision.by === "approved" ? "approved" : "asked", request };
}

/**
 * Ta demande : tes messages juste avant la réponse en cours (et ceux écrits pendant qu'elle travaillait, `steered`),
 * 3 au plus, 1 500 caractères chacun. Sinon, la raison de la fenêtre (rien à dire quand ce n'est qu'un doute).
 */
export function requestOf(messages: Line[], replyId: string, now: number): { request: Request } | { reason?: Reason } {
  const at = messages.findIndex((m) => m.id === replyId);
  if (at === -1) return {};
  const reply = messages[at];
  // Une réponse que le service a relancée seul : personne ne vient de la demander.
  if (reply.relaunch) return { reason: reply.relaunch === "wait" ? "wait" : reply.relaunch === "mission" ? "agent" : "followup" };
  let first = at;
  while (first > 0 && messages[first - 1].role === "user") first--;
  const before = messages.slice(first, at);
  const steered = messages.slice(at + 1).filter((m) => m.role === "user" && m.delivery === "steered" && m.createdAt <= now);
  const mine = [...before, ...steered];
  const previous = first > 0 ? messages[first - 1] : undefined;
  // La bulle d'un autre agent en tête d'une mission : la demande vient de lui.
  if (previous?.handoff || mine.some((m) => m.handoff)) return { reason: "agent" };
  if (before.length === 0) return {};
  if (now - Math.max(...mine.map((m) => m.createdAt)) > FRESH_MS) return {};
  const lines = mine
    .filter((m) => m.text.trim() !== "")
    .slice(-3)
    .map((m) => ({ at: m.createdAt, text: m.text.slice(0, 1500) }));
  if (!lines.length) return {};
  const shown = previous?.role === "assistant" && previous.status === "done" && previous.text.trim() !== "";
  if (!shown) return { request: { lines } };
  // Ta demande d'avant le texte montré (« Prépare un message pour Paul »), pour savoir à qui il s'adressait.
  let start = first - 1;
  while (start > 0 && messages[start - 1].role === "user") start--;
  const earlier = messages.slice(start, first - 1).slice(-3).map((m) => m.text.slice(0, 1500));
  return { request: { lines, previous: previous!.text, ...(earlier.length ? { earlier } : {}) } };
}

/** La raison de la fenêtre tenant à la forme de l'envoi ; null : rien n'empêche de le laisser partir. */
export function shapeOf(previews: Preview[]): { reason?: Reason; detail?: string } | null {
  if (previews.length !== 1) return { reason: "several" };
  const p = previews[0];
  if (p.action === "forward") return { reason: "forward" };
  if (p.action === "post") return { reason: "post" };
  if (p.action === "other") return {};
  if (p.attachments.length) return { reason: "attachment" };
  if (p.cc.length) return { reason: "copy", detail: p.cc[0] };
  if (p.to.length === 0 || !p.body?.trim()) return {};
  if (p.to.length > (p.action === "message" ? 1 : 3)) return { reason: "recipients" };
  return null;
}

/** Sans accents, en minuscules, les apostrophes droites. */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[’‘`´]/g, "'");
}

/** « Seulement préparer » : les mots qui demandent de voir avant que ça parte. */
const DRAFT = [
  /\bbrouillons?\b/,
  /\bprepar/,
  /\bpropos/,
  /\bmontre[- ]?(le|la|les)?[- ]?(moi|nous)\b/,
  /\bfais[- ](moi|nous)[- ]voir\b/,
  /\bavant (d'|de )(l'|le |la |les )?envoyer\b/,
  /\bavant que (ca|il|elle) (ne )?parte\b/,
  /\battends?\b/,
  /\battendre\b/,
  /\bn'(l')?envoie (pas|rien)\b/,
  /\bne (le |la |les |l')?envoie pas\b/,
  /\brelis\b/,
  /\brelire\b/,
  /\bdraft\b/,
  /\bshow (it |them )?(to )?(me|us)\b/,
  /\blet (me|us) (see|read|check)\b/,
  /\bbefore (you )?send/,
  /\bwait\b/,
  /\bdon'?t send\b/,
  /\breread\b/,
];

export function draftAsked(text: string): boolean {
  const folded = fold(text);
  return DRAFT.some((re) => re.test(folded));
}

// ---------------------------------------------------------------- Les chiffres et les liens

/** Ce qui ne se devine pas : un lien, une adresse, un numéro, une heure, un nombre (une date, un montant). */
export type Fact = { kind: "link" | "email" | "phone" | "time" | "number"; shown: string; key: string; at: number };

const TLD = "fr|com|net|org|io|app|ai|eu|be|ch|ca|co|uk|de|es|it|me|info|dev|ly|gl|gg|tv";
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"«»]+/gi;
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const DOMAIN = new RegExp(`\\b[a-z0-9][a-z0-9-]*(?:\\.[a-z0-9-]+)*\\.(?:${TLD})\\b(?:/[^\\s<>"«»]*)?`, "gi");
const PHONE = /(?:\+|\b0)\d(?:[\s.\-  ]?\d){7,13}\b/g;
const HOUR = /\b([01]?\d|2[0-3])\s?(?:h|heures?)\s?([0-5]\d)?(?![\p{L}\d])/giu;
const CLOCK = /\b([01]?\d|2[0-3]):([0-5]\d)\b/g;
const THOUSANDS = /\b\d{1,3}(?:[   ]\d{3})+\b/g;
const NUMBER = /\d+(?:[.,]\d+)?/g;

const linkKey = (s: string) =>
  s
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[.,;:!?)»]+$/, "")
    .replace(/\/+$/, "");
const phoneKey = (s: string) => s.replace(/\D/g, "").slice(-9);
const numberKey = (s: string) => {
  const n = Number(s.replace(/[\s  ]/g, "").replace(",", "."));
  return Number.isFinite(n) ? String(n) : s;
};

/** Les faits d'un texte, dans l'ordre où ils viennent. */
export function factsOf(text: string): Fact[] {
  const facts: Fact[] = [];
  let rest = text;
  const take = (re: RegExp, kind: Fact["kind"], key: (m: RegExpMatchArray) => string) => {
    for (const m of rest.matchAll(re)) facts.push({ kind, shown: m[0].trim(), key: key(m), at: m.index ?? 0 });
    rest = rest.replace(re, (s) => " ".repeat(s.length));
  };
  take(LINK, "link", (m) => linkKey(m[0]));
  take(EMAIL, "email", (m) => m[0].toLowerCase());
  take(DOMAIN, "link", (m) => linkKey(m[0]));
  take(PHONE, "phone", (m) => phoneKey(m[0]));
  take(HOUR, "time", (m) => `${Number(m[1])}:${m[2] ?? "00"}`);
  take(CLOCK, "time", (m) => `${Number(m[1])}:${m[2]}`);
  take(THOUSANDS, "number", (m) => numberKey(m[0]));
  take(NUMBER, "number", (m) => numberKey(m[0]));
  return facts.sort((a, b) => a.at - b.at);
}

/** Le premier fait de `text` qui n'est pas dans `source` (« 21 h »), ou undefined. « 20 h » = « 20h » = « 20:00 ». */
export function missingFact(text: string, source: string): string | undefined {
  const known = factsOf(source);
  const keys = new Set(known.map((f) => `${f.kind}:${f.key}`));
  // Chaque nombre écrit, même dans une heure ou une date : « à 8 » vaut « 8 h ».
  const numbers = new Set([...source.replace(THOUSANDS, (s) => s.replace(/[\s  ]/g, "")).matchAll(NUMBER)].map((m) => numberKey(m[0])));
  for (const f of factsOf(text)) {
    if (keys.has(`${f.kind}:${f.key}`)) continue;
    if (f.kind === "number" && numbers.has(f.key)) continue;
    if (f.kind === "time" && f.key.endsWith(":00") && numbers.has(f.key.slice(0, -3))) continue;
    // Une adresse donnée en lien (mailto:), ou l'inverse ; un lien cité plus court (sans sa fin) ; le site d'une
    // adresse donnée. Jamais un simple morceau : « ligne.fr » n'est pas « client.banque-en-ligne.fr ».
    if ((f.kind === "email" || f.kind === "link") && known.some((k) => sameFact(k, f))) continue;
    return f.shown;
  }
  return undefined;
}

function sameFact(known: Fact, written: Fact): boolean {
  if (known.kind !== "email" && known.kind !== "link") return false;
  const a = known.key.replace(/^mailto:/, "");
  const b = written.key.replace(/^mailto:/, "");
  if (a === b) return true;
  if (known.kind === "link" && written.kind === "link") return a.startsWith(b) && /^[/?#]/.test(a.slice(b.length));
  return known.kind === "email" && written.kind === "link" && a.split("@")[1] === b;
}

// ---------------------------------------------------------------- Le destinataire

/** Des mots trop courants pour nommer quelqu'un. */
const COMMON = new Set(["les", "des", "une", "aux", "pour", "avec", "dans", "sur", "par", "que", "qui", "mon", "mes", "ton", "tes", "son", "ses", "notre", "votre", "leur", "contact", "info", "infos", "hello", "bonjour", "noreply", "team", "support", "mail", "email"]);

/** Ce qui désigne un destinataire : son adresse, son numéro, les mots de son nom. */
function partsOf(display: string): { emails: string[]; phones: string[]; words: string[] } {
  const emails = [...display.matchAll(EMAIL)].map((m) => m[0].toLowerCase());
  const phones = [...display.matchAll(PHONE)].map((m) => phoneKey(m[0])).filter((k) => k.length >= 8);
  // « Paul Martin (+33 6 12 34 56 78) » : le nom avant la parenthèse ; « paul.martin@exemple.fr » : le début de l'adresse.
  const name = display.replace(/\([^)]*\)/g, " ").replace(EMAIL, (e) => e.split("@")[0].replace(/[._+-]/g, " "));
  const words = fold(name)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && !COMMON.has(w) && !/^\d+$/.test(w));
  return { emails, phones, words };
}

/** Chaque destinataire est nommé dans `source` : un mot de son nom, son adresse ou son numéro. */
export function recipientNamed(to: string[], source: string): boolean {
  if (to.length === 0) return false;
  const src = partsOf(source);
  const words = new Set(fold(source).split(/[^\p{L}\p{N}]+/u));
  return to.every((display) => {
    const p = partsOf(display);
    return p.emails.some((e) => src.emails.includes(e)) || p.phones.some((k) => src.phones.includes(k)) || p.words.some((w) => words.has(w));
  });
}

/** La même personne : par l'adresse ou le numéro s'il y en a un ; sinon par le nom (`strict` : le nom entier). */
export function sameRecipient(wanted: string, display: string, strict: boolean): boolean {
  const a = partsOf(wanted);
  const b = partsOf(display);
  if (a.emails.length) return a.emails.some((e) => b.emails.includes(e));
  if (a.phones.length) return a.phones.some((k) => b.phones.includes(k));
  if (!a.words.length) return false;
  if (strict) return a.words.join(" ") === b.words.join(" ");
  return a.words.every((w) => b.words.includes(w));
}

/** La clé d'un ou plusieurs destinataires, pour reconnaître un nouvel essai à la même personne. */
export function recipientKey(to: string[]): string {
  return to
    .map((d) => {
      const p = partsOf(d);
      return p.emails[0] ?? p.phones[0] ?? p.words.join(" ");
    })
    .sort()
    .join("|");
}

// ---------------------------------------------------------------- Les règles

/** Une fiche `sendRule` lisible, ou null. `allow` : agent, application, une personne et une sorte de message. */
export function ruleOf(id: string, data: unknown): SendRule | null {
  const d = (data ?? {}) as Record<string, unknown>;
  if (d.effect !== "ask" && d.effect !== "allow") return null;
  const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
  const rule: SendRule = {
    id,
    effect: d.effect,
    ...(text(d.agentId, 100) ? { agentId: text(d.agentId, 100) } : {}),
    ...(text(d.app, 50) ? { app: text(d.app, 50)!.toLowerCase() } : {}),
    ...(text(d.account, 200) ? { account: text(d.account, 200) } : {}),
    ...(text(d.to, 200) ? { to: text(d.to, 200) } : {}),
    ...(text(d.content, 300) ? { content: text(d.content, 300) } : {}),
    label: text(d.label, 300) ?? "",
    createdAt: typeof d.createdAt === "number" ? d.createdAt : 0,
  };
  if (rule.effect === "allow" && (!rule.agentId || !rule.app || !rule.to || !rule.content || /[,;]/.test(rule.to))) return null;
  if (rule.effect === "ask" && !rule.agentId && !rule.app && !rule.account && !rule.to) return null;
  return rule;
}

/** Les règles gardées : toutes les « Toujours me demander », les 20 « Laisser partir » les plus récentes. */
export function rulesOf(records: { id: string; data: unknown }[]): SendRule[] {
  const rules = records.flatMap((r) => ruleOf(r.id, r.data) ?? []);
  const allow = rules
    .filter((r) => r.effect === "allow")
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX_ALLOW);
  return [...rules.filter((r) => r.effect === "ask"), ...allow];
}

/** La règle s'applique-t-elle à cet envoi ? `strict` : une règle qui laisse partir (une seule personne, son nom entier). */
export function ruleMatches(rule: SendRule, preview: Preview, agentId: string | undefined, strict: boolean): boolean {
  if (rule.agentId && rule.agentId !== agentId) return false;
  if (rule.app && rule.app !== preview.app) return false;
  if (rule.account && !fold(preview.account ?? "").includes(fold(rule.account))) return false;
  if (strict && preview.to.length !== 1) return false;
  if (rule.to && !preview.to.some((t) => sameRecipient(rule.to!, t, strict))) return false;
  return true;
}

/** La date du dernier message de l'utilisateur (celle de son appareil). */
export function lastUserAt(messages: Line[]): number {
  return Math.max(0, ...messages.filter((m) => m.role === "user").map((m) => m.createdAt));
}

// ---------------------------------------------------------------- Le service

/**
 * Le niveau de l'agent pour les envois (ticket 7, trust.ts) : « Me laisser faire » les laisse partir (avec la ligne et
 * les 10 secondes pour annuler) ; les autres niveaux les vérifient (la suite de l'ordre, puis la fenêtre). Plusieurs
 * auteurs possibles : chacun doit être à « Me laisser faire ». Aucun : vérifier.
 */
export async function levelOf(callers: Caller[]): Promise<Level> {
  if (!trustAvailable() || callers.length === 0) return "check";
  const levels = await Promise.all(callers.map((c) => levelFor(c)));
  return levels.every((l) => l === "full") ? "allow" : "check";
}

/** L'auteur d'un envoi, quand une seule réponse est en cours (ticket 7). */
export function replyCaller(reply: { id: string; conversationId: string; agentId?: string } | undefined): Caller[] {
  return reply ? [{ agentId: reply.agentId ?? TRUST_MASTER, conversationId: reply.conversationId, messageId: reply.id, via: "reply" }] : [];
}

export function lineOf(m: { id: string; data: Record<string, unknown> }): Line {
  const d = m.data;
  return {
    id: m.id,
    role: typeof d.role === "string" ? d.role : "",
    text: typeof d.text === "string" ? d.text : "",
    createdAt: typeof d.createdAt === "number" ? d.createdAt : 0,
    ...(typeof d.status === "string" ? { status: d.status } : {}),
    ...(typeof d.delivery === "string" ? { delivery: d.delivery } : {}),
    ...(d.handoff ? { handoff: true } : {}),
    ...(typeof d.relaunch === "string" ? { relaunch: d.relaunch } : {}),
    ...(typeof d.agentId === "string" ? { agentId: d.agentId } : {}),
  };
}

export type Reviewed = {
  verdict: Verdict;
  /** Ce que Jev a répondu, ou son erreur ; absent : le code a décidé seul. */
  jev?: { asked?: Asked; error?: string };
  ms: number;
};

export type ReviewInput = {
  previews: Preview[];
  running: { id: string; conversationId: string; agentId?: string }[];
  agentName?: string;
  now: number;
  /** La mesure (`JEV_SENDS=shadow`) : juger comme si l'interrupteur de l'utilisateur était allumé. */
  measure?: boolean;
  /** Le niveau déjà lu (ticket 7, sends.ts) ; absent : celui de la seule réponse en cours. */
  level?: Level;
};

/** La vérification d'un envoi : le code, puis Jev s'il le faut. Ne rejette jamais : une erreur mène à la fenêtre. */
export async function review(input: ReviewInput): Promise<Reviewed> {
  const started = Date.now();
  try {
    const reply = input.running.length === 1 ? input.running[0] : undefined;
    const [messages, records, profile, refusals, level] = await Promise.all([
      reply ? lastMessages(reply.conversationId, 20) : Promise.resolve([]),
      recordsOf("sendRule"),
      record("profile", "me"),
      reply ? refusalsIn(reply.conversationId, input.now - REFUSAL_MS) : Promise.resolve([]),
      input.level ?? levelOf(replyCaller(reply)),
    ]);
    const sends = ((profile?.data ?? {}) as { sends?: { auto?: unknown; offeredAt?: unknown } }).sends;
    const ctx: Context = {
      now: input.now,
      previews: input.previews,
      running: input.running.length,
      ...(reply ? { reply: { id: reply.id, ...(reply.agentId ? { agentId: reply.agentId } : {}) } } : {}),
      messages: messages.map(lineOf),
      rules: rulesOf(records),
      refusals,
      level,
      auto: input.measure === true || sends?.auto === true,
      offer: sends?.auto !== true && typeof sends?.offeredAt !== "number",
    };
    const pre = precheck(ctx);
    if (pre.verdict !== "ask") return { verdict: pre, ms: Date.now() - started };
    const state = stateOf(ctx.previews[0], pre, input.agentName, zoneOf(profile?.data) ?? "Europe/Paris");
    try {
      const { decision, asked } = await jevSends(state, pre.ask);
      return { verdict: judge(pre, decision), jev: { asked }, ms: Date.now() - started };
    } catch (e) {
      return { verdict: judge(pre, null), jev: { error: e instanceof Error ? e.message : String(e) }, ms: Date.now() - started };
    }
  } catch (e) {
    console.error("Sends, review:", e);
    return { verdict: card(), jev: { error: e instanceof Error ? e.message : String(e) }, ms: Date.now() - started };
  }
}

/** Ce que Jev lit : ta demande (avec l'heure, dans ton fuseau), l'envoi, et la règle qui pourrait s'appliquer. */
export function stateOf(preview: Preview, pre: Asking, agentName: string | undefined, zone: string): SendsState {
  const hour = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "2-digit", minute: "2-digit" });
  return {
    user_request: pre.request.lines.map((l) => ({ at: hour.format(l.at), text: l.text })),
    agent: agentName ?? "Orion",
    ...(pre.ask.approved && pre.request.previous ? { assistant_previous: pre.request.previous.slice(-1500) } : {}),
    action: { channel: channelOf(preview), to: preview.to, subject: preview.subject ?? null, body: preview.body ?? "" },
    ...(pre.rule?.content ? { rule: { content: pre.rule.content } } : {}),
  };
}

/** Par où part l'envoi, en mots simples (anglais, comme les questions). */
function channelOf(p: Preview): string {
  if (p.app === "messages") return `${(p.account ?? "iMessage").split(",")[0]}, from the user's Mac`;
  const app = p.app.charAt(0).toUpperCase() + p.app.slice(1);
  const what = p.action === "mail" ? "e-mail" : p.action === "reply" ? "e-mail reply" : "message";
  return `${app} ${what}${p.account ? ` from ${p.account}` : ""}`;
}
