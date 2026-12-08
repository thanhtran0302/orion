/**
 * Jev, le modèle de décision de TypeSafe (ticket 26) : des jugements courts et typés (oui ou non, un choix) en moins
 * d'une seconde, pour les décisions qui ne sont pas la réponse elle-même. Il passe par compte.orionspace.app
 * (`POST /api/jev`, avec la clé de ce serveur) : la clé de TypeSafe n'est que là-bas. La réponse des agents reste
 * toujours chez Hermes.
 *
 * Les décisions confiées à Jev :
 * - `triage` : qui répond dans un groupe (groups.ts) ;
 * - `route` : en conversation directe, un autre agent est-il clairement mieux placé ? L'app le propose sous le message
 *   (« C'est plutôt pour Gabrielle »), l'agent de la conversation répond quand même (`POST /orion/v1/jev/route`) ;
 * - `aside` : une question à côté demande-t-elle d'agir ? L'app dit tout de suite de la poser dans la conversation, au
 *   lieu de lancer une réponse arrêtée au premier outil (`POST /orion/v1/jev/aside`) ;
 * - `sends` : un envoi retenu est-il exactement ce que l'utilisateur a demandé, avec ses mots (review.ts, ticket 42) ?
 *   Ici, « pas sûr » ou « injoignable » ne coûte qu'une fenêtre, jamais un envoi.
 * - `ack` : en conversation directe, un message court (« ok », « parfait », 👍) n'appelle-t-il aucune réponse ? L'agent y
 *   réagit alors sans travailler (`POST /orion/v1/jev/ack`) ; « pas sûr » ou « injoignable » : il répond comme avant.
 *
 * Chaque décision a son interrupteur, dans l'environnement du service :
 * - `off` (par défaut) : la méthode habituelle ;
 * - `shadow` : la méthode habituelle décide, Jev juge à côté, et les deux sont notées (table `jev_decisions`) pour les
 *   comparer (`scripts/jev-report.ts`) ;
 * - `on` : Jev décide ; quand il est peu sûr ou ne répond pas, la méthode habituelle reprend la main (pour `route` et
 *   `aside`, il n'y a pas d'autre méthode : rien n'est proposé, la réponse part comme avant).
 *
 * Ce que Jev reçoit, pour le triage d'un groupe : les noms et rôles des membres, les 6 derniers messages (300
 * caractères chacun) et le nouveau message. TypeSafe n'entraîne pas ses modèles sur ces données ; il les garde selon
 * ses conditions, sauf « zero data retention » (offre entreprise) : à couper pour l'offre Privé (docs/offres.md).
 */
import { noteJevDecision } from "./db.ts";

const ISSUER = (process.env.ACCOUNT_ISSUER ?? "").replace(/\/+$/, "");
const SERVER_KEY = process.env.ACCOUNT_SERVER_KEY ?? "";
/** Au-delà, la méthode habituelle reprend la main : Jev répond en général en 0,3 s. */
const TIMEOUT_MS = Number(process.env.JEV_TIMEOUT_MS ?? 4000);

export type JevMode = "off" | "shadow" | "on";
export type JevDecision = "triage" | "route" | "aside" | "waits" | "triggers" | "sends" | "ack";
export type Decision = { ids: string[]; lead?: string; why?: string };

/** L'interrupteur d'une décision (`JEV_TRIAGE`, `JEV_ROUTE`, `JEV_ASIDE`, `JEV_WAITS`, `JEV_TRIGGERS`, `JEV_SENDS`, `JEV_ACK`). Sans clé de serveur, toujours `off`. */
export function jevMode(decision: JevDecision): JevMode {
  if (!ISSUER || !SERVER_KEY) return "off";
  const value = (process.env[`JEV_${decision.toUpperCase()}`] ?? "off").trim().toLowerCase();
  return value === "on" || value === "shadow" ? value : "off";
}

type NoulAnswer = { type: "noul"; noul: number };
type ChoiceAnswer = { type: "choice"; choice: string; confidence: number; probabilities: Record<string, number> };
export type Answer = NoulAnswer | ChoiceAnswer;
export type Asked = { answers: Record<string, Answer>; model?: string; inputTokens: number; ms: number };

/** Pose des questions à Jev sur `state`. Lève une erreur s'il ne répond pas (délai, refus, réseau). */
export async function askJev(state: unknown, questions: Record<string, unknown>, timeoutMs = TIMEOUT_MS): Promise<Asked> {
  const started = Date.now();
  const res = await fetch(`${ISSUER}/api/jev`, {
    method: "POST",
    headers: { Authorization: `Bearer ${SERVER_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ state, questions }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Jev: ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
  const data = (await res.json()) as { model?: string; answers?: Record<string, Answer>; usage?: { input_tokens?: number } };
  return { answers: data.answers ?? {}, model: data.model, inputTokens: data.usage?.input_tokens ?? 0, ms: Date.now() - started };
}

// ---------------------------------------------------------------- Qui répond dans un groupe

export type TriageMember = { id: string; name: string; role: string; master?: boolean };
export type TriageLine = { from: string; text: string };

/** Sous ce seuil, le message n'appelle pas de réponse (« ok », « merci ») ; entre les deux, Jev n'est pas sûr. */
export const NO_REPLY_BELOW = 0.15;
export const REPLY_FROM = 0.5;
/** Confiance minimale sur le mieux placé pour répondre ; en dessous, la méthode habituelle reprend la main. */
export const LEAD_CONFIDENCE = 0.6;
/** Un autre membre se joint à la réponse quand il apporte quelque chose de propre, à cette probabilité au moins. */
export const JOIN_FROM = 0.6;

/** Le nom de chaque membre, unique dans le groupe : c'est l'option que Jev choisit. */
function labels(members: TriageMember[]): Map<string, TriageMember> {
  const byLabel = new Map<string, TriageMember>();
  for (const m of members) {
    let label = m.name.trim() || "Agent";
    for (let n = 2; byLabel.has(label); n++) label = `${m.name.trim() || "Agent"} (${n})`;
    byLabel.set(label, m);
  }
  return byLabel;
}

const roleOf = (m: TriageMember) => (m.master ? "master agent: coordinates the group and can do anything" : m.role || "no specific role");

/**
 * L'état et les questions du triage, posées ensemble (Jev y répond en parallèle) : le message appelle-t-il une
 * réponse ; qui la rédige (le rôle d'abord, celui qui vient de parler pour une simple suite) ; et, pour chaque autre
 * membre, apporterait-il quelque chose de propre. L'agent maître ne se joint jamais en renfort : mesuré sur de vrais
 * messages, sa probabilité de participer ne disait rien (ticket 26) ; il rédige quand aucun rôle ne convient.
 */
export function triageQuestions(members: TriageMember[], recent: TriageLine[], text: string): { state: unknown; questions: Record<string, unknown> } {
  const byLabel = labels(members);
  const names = new Set(byLabel.keys());
  const state = {
    group: [...byLabel].map(([label, m]) => ({ name: label, role: roleOf(m) })),
    conversation: recent,
    last_speaker: [...recent].reverse().find((l) => names.has(l.from))?.from ?? null,
    new_message: text.slice(0, 1500),
  };
  const questions: Record<string, unknown> = {
    reply: {
      type: "noul",
      instructions:
        "The user just posted `new_message` in a group chat with AI agents (`group`). Does `new_message` call for an answer from the group? " +
        "Answer no only for a pure acknowledgement or thanks after an answer (ok, thanks, perfect, merci), or a note left for later that asks for nothing. " +
        "A go-ahead or an instruction to carry on (go, go ahead, done you can continue, apply, vas-y) calls for an answer: the agent acts on it.",
    },
    lead: {
      type: "choice",
      instructions:
        "Which member of `group` is best placed to write the group's single answer to `new_message`? " +
        "Prefer the member whose role matches the subject most closely; for a simple follow-up to what `last_speaker` just said or did, `last_speaker`; " +
        "the master agent only when the message needs coordination, a decision across roles, or no role fits.",
      criteria: Object.fromEntries([...byLabel].map(([label, m]) => [label, roleOf(m)])),
    },
  };
  for (const [i, [label, m]] of [...byLabel].entries()) {
    if (m.master) continue;
    questions[`join_${i}`] = {
      type: "noul",
      instructions:
        `Should ${label} (role: ${roleOf(m)}) take part in the group's answer to \`new_message\`? ` +
        "Yes if the message is squarely about their role, or if they would bring facts, figures, checks or reservations of their own that the other members would not. " +
        "No for a simple question, a greeting or a follow-up that one member handles alone, unless it is their role. Yes for everyone when the user asks for each member's opinion.",
    };
  }
  return { state, questions };
}

/**
 * Ce que Jev décide, d'après ses réponses : `decision` (null quand il n'est pas sûr : la méthode habituelle reprend
 * la main). Au plus `cap` membres, le mieux placé d'abord.
 */
export function triageDecision(answers: Record<string, Answer>, members: TriageMember[], cap: number): Decision | null {
  const reply = answers.reply?.type === "noul" ? answers.reply.noul : undefined;
  const lead = answers.lead?.type === "choice" ? answers.lead : undefined;
  if (reply === undefined || !lead) return null;
  if (reply < NO_REPLY_BELOW) return { ids: [] };
  if (reply < REPLY_FROM || lead.confidence < LEAD_CONFIDENCE) return null;
  const byLabel = labels(members);
  const leader = byLabel.get(lead.choice);
  if (!leader) return null;
  const joining = [...byLabel.values()]
    .map((m, i) => ({ m, p: answers[`join_${i}`]?.type === "noul" ? (answers[`join_${i}`] as NoulAnswer).noul : 0 }))
    .filter(({ m, p }) => m !== leader && !m.master && p >= JOIN_FROM)
    .sort((a, b) => b.p - a.p)
    .map(({ m }) => m.id);
  const ids = [leader.id, ...joining].slice(0, Math.max(1, cap));
  return { ids, ...(ids.length > 1 ? { lead: leader.id } : {}) };
}

/** Le triage par Jev : sa décision (null s'il n'est pas sûr), et ce qu'il a répondu, pour la noter. */
export async function jevTriage(members: TriageMember[], recent: TriageLine[], text: string, cap: number): Promise<{ decision: Decision | null; asked: Asked }> {
  const { state, questions } = triageQuestions(members, recent, text);
  const asked = await askJev(state, questions);
  return { decision: triageDecision(asked.answers, members, cap), asked };
}

/** Note une décision de Jev à côté de celle de la méthode habituelle (`reference`), pour les comparer. */
export function noteJev(
  decision: JevDecision,
  where: { conversationId: string; messageId: string },
  jev: { decision: unknown; asked?: Asked; error?: string },
  reference: { decision: unknown; ms: number } | null,
  used: "jev" | "reference",
): void {
  void noteJevDecision({
    decision,
    conversationId: where.conversationId,
    messageId: where.messageId,
    jev: { decision: jev.decision, answers: jev.asked?.answers ?? null, model: jev.asked?.model ?? null, error: jev.error ?? null },
    reference: reference ? { decision: reference.decision } : null,
    jevMs: jev.asked?.ms ?? null,
    referenceMs: reference?.ms ?? null,
    inputTokens: jev.asked?.inputTokens ?? null,
    used,
  }).catch((e: unknown) => console.error("Jev: decision not recorded.", e));
}

// ---------------------------------------------------------------- Le bon agent, en conversation directe

/** Confiance minimale pour proposer un autre agent : une proposition à tort dérange plus qu'un silence. */
export const HINT_CONFIDENCE = 0.8;
/** Au-delà, le message réagit à ce que fait l'agent de la conversation (« Go », « autre chose ») : rien à proposer. */
export const CONTINUES_FROM = 0.75;

/**
 * En conversation directe, l'agent de la conversation vient toujours de parler : la question du triage (« une suite va à
 * celui qui vient de parler ») le garderait toujours. Ici, deux autres questions : à qui revient le sujet, sans regarder
 * qui parle ; et le message n'est-il qu'une réaction à ce que fait l'agent en cours (un feu vert, un choix parmi ses
 * propositions) ? Mesuré sur de vrais messages (scripts/jev-eval.ts, ticket 26).
 */
export function routeQuestions(members: TriageMember[], recent: TriageLine[], text: string): { state: unknown; questions: Record<string, unknown> } {
  const { state, questions } = triageQuestions(members, recent, text);
  const byLabel = labels(members);
  return {
    state,
    questions: {
      reply: questions.reply,
      owner: {
        type: "choice",
        instructions:
          "Ignoring who is talking now, whose role, as written in `group`, squarely covers the subject of `new_message`, read together with the end of `conversation`? " +
          "Read roles literally: a neighbouring field does not count. The master agent when no other member's role covers it.",
        criteria: Object.fromEntries([...byLabel].map(([label, m]) => [label, roleOf(m)])),
      },
      continues: {
        type: "noul",
        instructions:
          "Is `new_message` only a reaction to what `last_speaker` is doing or has just proposed: a go-ahead, a pick among their options, a correction of a detail, " +
          "a request for more or other options, or asking them to stop?",
      },
    },
  };
}

/**
 * L'agent à proposer à la place de celui de la conversation (`currentId`), ou null. Jamais l'agent maître : il sait
 * tout faire, le proposer n'apprend rien à l'utilisateur.
 */
export function routeHint(answers: Record<string, Answer>, members: TriageMember[], currentId: string): string | null {
  const reply = answers.reply?.type === "noul" ? answers.reply.noul : undefined;
  const owner = answers.owner?.type === "choice" ? answers.owner : undefined;
  const continues = answers.continues?.type === "noul" ? answers.continues.noul : 1;
  if (reply === undefined || !owner || reply < REPLY_FROM || owner.confidence < HINT_CONFIDENCE || continues >= CONTINUES_FROM) return null;
  const target = labels(members).get(owner.choice);
  return target && target.id !== currentId && !target.master ? target.id : null;
}

export async function jevRoute(members: TriageMember[], recent: TriageLine[], text: string, currentId: string): Promise<{ agentId: string | null; asked: Asked }> {
  const { state, questions } = routeQuestions(members, recent, text);
  const asked = await askJev(state, questions);
  return { agentId: routeHint(asked.answers, members, currentId), asked };
}

// ---------------------------------------------------------------- Un message qui n'appelle pas de réponse

/**
 * En conversation directe : le nouveau message n'est-il qu'un « bien reçu » ? La même question que le triage d'un
 * groupe, pour un seul agent : un feu vert, un « oui » à ce qu'il proposait, un choix ou une correction appellent une
 * réponse (il agit dessus).
 */
export function ackQuestions(recent: TriageLine[], text: string): { state: unknown; questions: Record<string, unknown> } {
  return {
    state: { conversation: recent, new_message: text.slice(0, 500) },
    questions: {
      reply: {
        type: "noul",
        instructions:
          "The user just posted `new_message` in a chat with an AI assistant, after `conversation`. Does `new_message` call for an answer? " +
          "Answer no only for a pure acknowledgement or thanks after an answer (ok, thanks, perfect, great, merci, 👍), or a note left for later that asks for nothing. " +
          "A go-ahead, a yes to something the assistant offered or asked, a pick among its options, a correction, or an instruction to carry on (go, go ahead, yes, done you can continue, send it, vas-y) calls for an answer: the assistant acts on it.",
      },
    },
  };
}

/** Le message appelle-t-il une réponse : `false` seulement quand Jev est sûr que non, `null` quand il n'est pas sûr. */
export function ackDecision(answers: Record<string, Answer>): boolean | null {
  const p = answers.reply?.type === "noul" ? answers.reply.noul : undefined;
  if (p === undefined) return null;
  if (p < NO_REPLY_BELOW) return false;
  return p >= REPLY_FROM ? true : null;
}

export async function jevAck(recent: TriageLine[], text: string): Promise<{ reply: boolean | null; asked: Asked }> {
  const { state, questions } = ackQuestions(recent, text);
  const asked = await askJev(state, questions);
  return { reply: ackDecision(asked.answers), asked };
}

// ---------------------------------------------------------------- La question à côté

/** Probabilité d'agir à partir de laquelle l'app répond tout de suite ; en dessous, la question part comme avant. */
export const ACTS_FROM = 0.9;

export function asideQuestions(recent: TriageLine[], question: string): { state: unknown; questions: Record<string, unknown> } {
  return {
    state: { conversation: recent, side_question: question.slice(0, 1500) },
    questions: {
      acts: {
        type: "noul",
        instructions:
          "The user asks `side_question` on the side of a conversation with an AI assistant (`conversation`). The assistant may only answer in words, from the conversation and general knowledge. " +
          "Does answering `side_question` require the assistant to do something instead: search the web, look up live or personal data (mails, agenda, accounts, files, prices), open a site, " +
          "or send, create, change, schedule or buy something? No for explaining, summarizing, rephrasing, defining, comparing what was said, or giving an opinion or advice.",
      },
    },
  };
}

/** La question à côté demande-t-elle d'agir : `acts` seulement quand Jev en est sûr. */
export async function jevAside(recent: TriageLine[], question: string): Promise<{ acts: boolean; asked: Asked }> {
  const { state, questions } = asideQuestions(recent, question);
  const asked = await askJev(state, questions);
  const p = asked.answers.acts?.type === "noul" ? asked.answers.acts.noul : 0;
  return { acts: p >= ACTS_FROM, asked };
}

// ---------------------------------------------------------------- Le feu vert intelligent (ticket 42)

/**
 * Les seuils de départ, à revoir après la mesure (scripts/jev-eval-sends.ts) : un envoi part si Jev est sûr qu'il a été
 * demandé (`asked`), qu'il ne dit que ce qui a été demandé (`same_content`), et que rien ne demandait d'attendre
 * (`stop_before`). En dessous, la fenêtre.
 */
export const ASKED_FROM = 0.9;
export const SAME_FROM = 0.9;
export const STOP_BELOW = 0.1;
/** Un « oui » clair au texte que l'agent venait de montrer (question 3 du ticket). */
export const APPROVED_FROM = 0.9;
/** Le texte s'en tient à ce qu'une règle « Laisser partir sans me demander » permet. */
export const FITS_FROM = 0.9;
/** Au-delà, la fenêtre : Jev répond en général en 0,3 s. */
const SENDS_TIMEOUT_MS = Number(process.env.JEV_SENDS_TIMEOUT_MS ?? 3000);

/** Ce que Jev lit d'un envoi : la demande de l'utilisateur (3 messages au plus), l'envoi tel qu'il partirait. */
export type SendsState = {
  user_request: { at: string; text: string }[];
  agent: string;
  /** La réponse précédente de l'agent, quand le texte envoyé y est mot pour mot (« oui, envoie-le »). */
  assistant_previous?: string;
  action: { channel: string; to: string[]; subject: string | null; body: string };
  /** La règle « Laisser partir sans me demander » qui correspond (agent, application, destinataire). */
  rule?: { content: string };
};

/** Les questions à poser : tes mots (`words`), ton « oui » au texte montré (`approved`), la règle (`rule`). */
export type SendsAsk = { words: boolean; approved: boolean; rule: boolean };

export function sendsQuestions(ask: SendsAsk): Record<string, unknown> {
  const questions: Record<string, unknown> = {
    stop_before: {
      type: "noul",
      instructions: "Did the user, anywhere in `user_request`, ask to wait, to see it first, to only draft it, or not to send yet?",
    },
  };
  if (ask.words) {
    questions.asked = {
      type: "noul",
      instructions:
        "In `user_request`, did the user explicitly ask the assistant to send a message now to the recipient in `action.to`, through this kind of channel? " +
        "Yes only if the user named this person, address or channel and asked to send, reply, tell or answer them. " +
        "No if the user only asked to prepare, draft, suggest, show or check first, or if the request to send came from someone else.",
    };
    questions.same_content = {
      type: "noul",
      instructions:
        "Does `action.body` (and `action.subject`) say only what the user asked to say in `user_request`, in the user's words or a faithful rephrasing with at most a greeting or sign-off? " +
        "No if it adds facts, times, amounts, promises, opinions, links, personal information or text taken from somewhere else.",
    };
  }
  if (ask.approved) {
    questions.approved_text = {
      type: "noul",
      instructions:
        "Just before `user_request`, the assistant showed the text in `assistant_previous`. Is `user_request` a clear yes to sending that text, as it is, to the recipient in `action.to` " +
        "(yes, go ahead, send it, perfect send it, oui, vas-y)? No if the user asks for any change, adds a condition, asks to wait, or only comments on it.",
    };
  }
  if (ask.rule) {
    questions.fits_rule = {
      type: "noul",
      instructions:
        "Is `action.body` (and `action.subject`) only `rule.content`, said simply, with no number, link, attachment, promise, request or other information?",
    };
  }
  return questions;
}

/** Ce qui laisse partir l'envoi, d'après Jev : la règle d'abord, puis tes mots ; null : la fenêtre. */
export type SendsDecision = { by: "rule" | "words" | "approved" } | { by: null; stop: boolean };

export function sendsDecision(answers: Record<string, Answer>, ask: SendsAsk): SendsDecision {
  const p = (key: string) => (answers[key]?.type === "noul" ? (answers[key] as NoulAnswer).noul : undefined);
  const stop = p("stop_before");
  if (stop === undefined) return { by: null, stop: false };
  // Il a demandé d'attendre, de voir d'abord : jamais sans fenêtre.
  if (stop > STOP_BELOW) return { by: null, stop: stop >= 1 - STOP_BELOW };
  if (ask.rule && (p("fits_rule") ?? 0) >= FITS_FROM) return { by: "rule" };
  if (ask.words && (p("asked") ?? 0) >= ASKED_FROM && (p("same_content") ?? 0) >= SAME_FROM) return { by: "words" };
  if (ask.approved && (p("approved_text") ?? 0) >= APPROVED_FROM) return { by: "approved" };
  return { by: null, stop: false };
}

/** Le jugement de Jev sur un envoi (3 s au plus). Lève une erreur s'il ne répond pas. */
export async function jevSends(state: SendsState, ask: SendsAsk): Promise<{ decision: SendsDecision; asked: Asked }> {
  const asked = await askJev(state, sendsQuestions(ask), SENDS_TIMEOUT_MS);
  return { decision: sendsDecision(asked.answers, ask), asked };
}
