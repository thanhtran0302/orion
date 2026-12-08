/**
 * Répondre depuis une notification (ticket 8, étape 1) : « Autoriser une fois » et « Refuser » sur un feu vert, « Ne pas
 * envoyer » sur un envoi retenu, depuis l'écran verrouillé de l'iPhone, sans ouvrir l'app.
 *
 * - **Le registre** : chaque demande annoncée avec des boutons (watch.ts, groups.ts, sends.ts) reçoit une référence
 *   opaque (`act_` + 16 octets au hasard), qui part dans la notification (`action.ref`). Elle ne donne aucun droit
 *   seule : l'iPhone l'envoie avec sa clé d'appareil (`POST /orion/v1/push/action`), copiée dans son Trousseau à la
 *   connexion. En mémoire, 2 000 au plus, 10 minutes (moins si Hermes donne un délai plus court) ; un redémarrage du
 *   service les oublie (« Cette demande n'attend plus de réponse. »).
 * - **On n'approuve que ce qu'on voit** : « Autoriser une fois » seulement quand la notification décrit l'action en
 *   entier, en mots simples (`readable`) ; sinon « Refuser » seul. Un envoi retenu n'a que « Ne pas envoyer » : pour
 *   envoyer, il faut avoir lu l'aperçu dans l'app.
 * - **Une seule réponse** : la première gagne ; ensuite 409 (« Déjà réglé depuis ton Mac. »). Expirée ou inconnue : 410.
 * - **Après la réponse** : un enregistrement `answer` (écrit par le service seul, synchronisé : l'appareil qui mène la
 *   réponse règle sa carte, « Feu vert donné depuis l'iPhone »), et la notification remplacée, sans son, sur les
 *   appareils qui l'avaient reçue (push.ts, `notifySettled`).
 */
import { randomBytes } from "node:crypto";
import { activeDevices, force, record, type Device } from "./db.ts";
import { HttpError } from "./errors.ts";
import { notifySettled, plain } from "./push.ts";

const SERVICE_DEVICE = "orion-sync";
/** Le temps de vie d'une référence (10 minutes), ou moins si Hermes donne un délai. */
const TTL_MS = Number(process.env.PUSH_ACTION_TTL_MS ?? 10 * 60_000);
const MAX = 2000;
const TEXT_MAX = 4000;

/** Les catégories de notification que l'app iOS enregistre au lancement (OrionNotifications.swift). */
export const CATEGORY = { approval: "ORION_APPROVAL", denyOnly: "ORION_APPROVAL_DENY_ONLY", hold: "ORION_HOLD" } as const;

export type ActionKind = "approval" | "question" | "hold";
/** Ce qu'a touché l'utilisateur. `choice` : le libellé brut de Hermes (« Samedi (Recommended) »), pas son index. */
export type Reply = { action: "approve" } | { action: "deny" } | { action: "choice"; label: string } | { action: "reply"; text: string };
/** Qui a répondu, pour la carte (« depuis l'iPhone ») : écrit sur l'approbation ou la question. */
export type AnsweredBy = { via: "lockscreen"; deviceName: string };
/**
 * Ce qu'a donné la réponse : `done` ; `elsewhere` : déjà réglée (sur le Mac, ou par un autre bouton) ; `gone` : elle
 * n'attend plus (délai passé, réponse finie). Une erreur levée : la réponse n'est pas passée, on peut réessayer.
 */
export type Outcome = "done" | "elsewhere" | "gone";

export type ActionEntry = {
  kind: ActionKind;
  /** L'identifiant de la notification (`apns-collapse-id`) : une seule référence par demande. */
  alertId: string;
  conversationId: string;
  /** Le titre et le sous-titre de la notification de remplacement : le nom de l'agent, celui du groupe. */
  title: string;
  subtitle?: string;
  /** Jusqu'à quand on peut répondre (au plus 10 minutes). */
  expiresAt?: number;
  /** Une approbation que la notification décrit en entier : « Autoriser une fois » est permis. */
  approvable?: boolean;
  /** Une question : les libellés bruts de Hermes, 3 au plus ; l'ordre sert d'index. */
  choices?: string[];
  /** La demande de Hermes que règle ce bouton : l'enregistrement `answer` la nomme. */
  target?: { messageId: string; requestId: string; generation: number };
  /** Transmet la réponse (à Hermes, au tour du groupe, à l'envoi retenu). */
  answer: (reply: Reply, by: AnsweredBy) => Promise<Outcome>;
};

/** Ce que la notification porte (`action`) : la référence, la sorte, la date limite, et les choix tels qu'affichés. */
export type PushAction = { ref: string; kind: ActionKind; expiresAt: number; choices?: string[] };

type Slot = ActionEntry & { ref: string; expiresAt: number; state: "pending" | "sending" | "done"; settled?: string };

const slots = new Map<string, Slot>();
const byAlert = new Map<string, string>();

type Deps = { serialize: <T>(task: () => Promise<T>) => Promise<T>; broadcast: (rev: number) => void };
let deps: Deps | undefined;

export function startActions(next: Deps): void {
  deps = next;
}

/**
 * Une demande à laquelle on peut répondre depuis la notification : sa référence, et la catégorie qui donne les boutons
 * (aucune pour une question : ses boutons viennent à l'étape 2). Une même demande annoncée deux fois garde la sienne.
 */
export function register(entry: ActionEntry): { category?: string; action: PushAction } {
  const now = Date.now();
  for (const [ref, slot] of slots) if (slot.expiresAt <= now) forget(ref);
  const known = byAlert.get(entry.alertId);
  let slot = known ? slots.get(known) : undefined;
  if (!slot) {
    const ref = `act_${randomBytes(16).toString("hex")}`;
    const ceiling = now + TTL_MS;
    slot = { ...entry, ref, expiresAt: Math.min(entry.expiresAt ?? ceiling, ceiling), state: "pending" };
    slots.set(ref, slot);
    byAlert.set(entry.alertId, ref);
    while (slots.size > MAX) forget(slots.keys().next().value!);
  }
  const shown = slot.choices?.map(choiceLabel);
  const action: PushAction = { ref: slot.ref, kind: slot.kind, expiresAt: slot.expiresAt, ...(shown?.length ? { choices: shown } : {}) };
  const category = slot.kind === "hold" ? CATEGORY.hold : slot.kind === "approval" ? (slot.approvable ? CATEGORY.approval : CATEGORY.denyOnly) : undefined;
  return { ...(category ? { category } : {}), action };
}

function forget(ref: string): void {
  const slot = slots.get(ref);
  slots.delete(ref);
  if (slot && byAlert.get(slot.alertId) === ref) byAlert.delete(slot.alertId);
}

/**
 * Ce qu'envoie l'iPhone (`POST /orion/v1/push/action`). `done` et `later` (avec `at`, ms) : un rappel (reminders.ts,
 * catégorie `ORION_REMINDER`), dont la référence est l'id de son message.
 */
export type ActionInput = { device: string; ref: string; action: "approve" | "deny" | "choice" | "reply" | "done" | "later"; choice?: number; text?: string; at?: number };

export function validAction(raw: unknown): ActionInput {
  const r = (raw ?? {}) as Record<string, unknown>;
  const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
  // Un rappel : l'id de son message, un peu plus long qu'une référence (« cron-profil-tâche-passage »).
  if (r.action === "done" || r.action === "later") {
    if (!text(r.device, 100) || !text(r.ref, 200) || (r.action === "later" && !Number.isSafeInteger(r.at))) throw new HttpError(400, "Réponse invalide.");
    return { device: r.device, ref: r.ref, action: r.action, ...(r.action === "later" ? { at: r.at as number } : {}) };
  }
  const ok =
    text(r.device, 100) &&
    text(r.ref, 100) &&
    (r.action === "approve" ||
      r.action === "deny" ||
      (r.action === "choice" && Number.isInteger(r.choice) && (r.choice as number) >= 0 && (r.choice as number) <= 2) ||
      (r.action === "reply" && text(r.text, TEXT_MAX) && r.text.trim() !== ""));
  if (!ok) throw new HttpError(400, "Réponse invalide.");
  return {
    device: r.device as string,
    ref: r.ref as string,
    action: r.action as ActionInput["action"],
    ...(r.action === "choice" ? { choice: r.choice as number } : {}),
    ...(r.action === "reply" ? { text: (r.text as string).trim() } : {}),
  };
}

/**
 * Le bouton touché sur un appareil (`caller`, celui de la clé). 200 : `{ state: "done", text, label? }` (`text` : ce
 * que dit la notification de remplacement) ; 409 `settled` : déjà réglée ; 410 `expired` : elle n'attend plus.
 */
export async function perform(caller: Device, input: ActionInput): Promise<{ state: "done"; text: string; label?: string }> {
  const slot = slots.get(input.ref);
  if (!slot || slot.expiresAt <= Date.now()) {
    if (slot) forget(input.ref);
    throw new HttpError(410, GONE, "expired");
  }
  if (slot.state !== "pending") throw new HttpError(409, slot.settled ?? (await elsewhere(caller)), "settled");
  const reply = replyOf(slot, input);
  const by: AnsweredBy = { via: "lockscreen", deviceName: caller.name };
  slot.state = "sending";
  let outcome: Outcome;
  try {
    outcome = await slot.answer(reply, by);
  } catch (e) {
    // Pas passée (Hermes injoignable, erreur) : le bouton reste possible.
    slot.state = "pending";
    console.error(`Réponse depuis une notification (${slot.kind}) :`, e instanceof Error ? e.message : e);
    throw new HttpError(502, FAILED, "not_sent");
  }
  slot.state = "done";
  if (outcome !== "done") {
    slot.settled = outcome === "gone" ? GONE : await elsewhere(caller);
    throw outcome === "gone" ? new HttpError(410, GONE, "expired") : new HttpError(409, slot.settled, "settled");
  }
  slot.settled = `Déjà réglé depuis ${deviceWord(caller)}.`;
  const text = doneText(slot, reply);
  if (slot.target) await writeAnswer(slot, reply, caller).catch((e: unknown) => console.error("Réponse depuis une notification, enregistrement :", e));
  void notifySettled({ id: slot.alertId, conversationId: slot.conversationId || undefined, title: slot.title, subtitle: slot.subtitle, body: text });
  return { state: "done", text, ...(reply.action === "choice" ? { label: choiceLabel(reply.label) } : {}) };
}

const GONE = "Cette demande n'attend plus de réponse.";
const FAILED = "Ta réponse n'est pas passée. Ouvre Orion pour réessayer.";

/** Ce que demande le bouton, s'il convient à cette demande. */
function replyOf(slot: Slot, input: ActionInput): Reply {
  const wrong = () => new HttpError(400, "Cette réponse ne convient pas à cette demande.");
  if (slot.kind === "hold") {
    if (input.action !== "deny") throw wrong();
    return { action: "deny" };
  }
  if (slot.kind === "approval") {
    if (input.action === "deny") return { action: "deny" };
    if (input.action !== "approve") throw wrong();
    // La notification ne montrait pas l'action en entier : on l'autorise dans l'app, après l'avoir vue.
    if (!slot.approvable) throw new HttpError(403, "Ouvre Orion pour voir ce qu'il veut faire avant de l'autoriser.", "open_app");
    return { action: "approve" };
  }
  if (input.action === "choice") {
    const label = slot.choices?.[input.choice!];
    if (label === undefined) throw wrong();
    return { action: "choice", label };
  }
  if (input.action === "reply") return { action: "reply", text: input.text! };
  throw wrong();
}

function doneText(slot: Slot, reply: Reply): string {
  if (slot.kind === "hold") return "Tu as refusé : rien n'est parti.";
  if (reply.action === "approve") return "Feu vert donné";
  if (reply.action === "deny") return "Tu as refusé";
  return `Réponse envoyée : ${plain(reply.action === "choice" ? choiceLabel(reply.label) : reply.text)}`;
}

/**
 * L'enregistrement `answer` (le même que celui du ticket 7, les niveaux de confiance) : `id` = `<messageId>:<requestId>:
 * <génération>`, `parent` = la conversation. Les apps qui ne le connaissent pas l'ignorent.
 */
async function writeAnswer(slot: Slot, reply: Reply, caller: Device): Promise<void> {
  if (!deps || !slot.target) return;
  const { messageId, requestId, generation } = slot.target;
  const choice = reply.action === "approve" ? "once" : reply.action === "deny" ? "deny" : reply.action === "choice" ? reply.label : reply.text;
  const at = Date.now();
  const data = { messageId, requestId, generation, choice, by: "device", device: caller.id, deviceName: caller.name, via: "lockscreen", at };
  const rev = await deps.serialize(() => force(SERVICE_DEVICE, [{ kind: "answer", id: `${messageId}:${requestId}:${generation}`, parent: slot.conversationId, data, at }]));
  deps.broadcast(rev);
}

/**
 * Réglée ailleurs que par ce bouton : depuis le Mac quand les autres appareils connectés sont des Mac (le cas courant :
 * on a répondu dans l'app du Mac), sinon depuis « un autre appareil ».
 */
async function elsewhere(caller: Device): Promise<string> {
  const others = (await activeDevices().catch(() => [] as Device[])).filter((d) => d.id !== caller.id);
  const macs = others.filter((d) => d.platform === "mac").length;
  return macs > 0 && macs === others.length ? "Déjà réglé depuis ton Mac." : "Déjà réglé depuis un autre appareil.";
}

function deviceWord(device: Device): string {
  return /ipad/i.test(device.name) ? "ton iPad" : "ton iPhone";
}

/** Libellé d'un choix, sans la marque « (Recommended) » que Hermes ajoute au premier (comme groups.ts). */
function choiceLabel(choice: string): string {
  return choice.replace(/\s*\(Recommended\)\s*$/i, "").trim();
}

// ---------------------------------------------------------------- Ce que dit la notification d'un feu vert

/** Les champs techniques d'une demande : s'il y en a un, la description n'est que sa raison, pas l'action entière. */
const TECHNICAL = ["command", "preview", "arguments", "args", "input", "code", "diff", "patch"];

/**
 * Ce que l'agent veut faire, en mots simples, quand Hermes le décrit en entier : une description (`description`,
 * `summary`) d'une demande sans commande ni aperçu technique, sans chemin ni code, assez courte pour tenir entière dans
 * la notification. Sinon undefined : la notification ne propose que « Refuser », et l'app montre le détail.
 * (Hermes 0.22 décrit une commande dangereuse par sa commande et une raison, « recursive delete » : pas assez.)
 */
export function readable(control: Record<string, unknown>): string | undefined {
  if (TECHNICAL.some((key) => control[key] !== undefined && control[key] !== null && control[key] !== "")) return undefined;
  const raw = [control.description, control.summary].find((v): v is string => typeof v === "string" && v.trim() !== "");
  if (!raw || raw.includes("\n")) return undefined;
  const text = raw.replace(/\s+/g, " ").trim();
  // Du code, une option, un chemin, une adresse : pas des mots simples.
  if (/[`$|;&<>{}[\]\\=*]|(^|\s)--?[A-Za-z]|\/|~/.test(text)) return undefined;
  if (text.length < 8 || text.length > 160 || text.split(" ").length < 3) return undefined;
  return text;
}

/** La date limite d'une demande : 10 minutes, ou le délai de Hermes s'il en donne un plus court. */
export function deadline(control: Record<string, unknown>): number {
  const now = Date.now();
  const ceiling = now + TTL_MS;
  let at = ceiling;
  const expires = control.expires_at ?? control.expiresAt ?? control.deadline;
  if (typeof expires === "number" && Number.isFinite(expires)) at = expires > 1e12 ? expires : expires * 1000;
  else if (typeof expires === "string" && !Number.isNaN(Date.parse(expires))) at = Date.parse(expires);
  else {
    const seconds = control.timeout_seconds ?? control.timeout;
    if (typeof seconds === "number" && seconds > 0) at = now + seconds * 1000;
  }
  return at > now ? Math.min(at, ceiling) : ceiling;
}

/** La demande de Hermes a-t-elle été réglée dans la réponse (une approbation ou une question répondue ailleurs) ? */
export async function answeredIn(messageId: string, requestId: string): Promise<boolean> {
  const m = (await record("message", messageId))?.data as { approvals?: { requestId?: string; state?: string }[]; questions?: { requestId?: string; state?: string }[] } | null | undefined;
  return [...(m?.approvals ?? []), ...(m?.questions ?? [])].some((x) => x.requestId === requestId && x.state === "answered");
}
