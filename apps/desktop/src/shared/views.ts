/**
 * Les vues dans la conversation (ticket 27) : des fiches vivantes que les agents écrivent dans leurs réponses, en blocs
 * ```orion-list```, ```orion-agenda```, ```orion-ui```… L'app les lit, les range dans deux sortes de fiches
 * synchronisées, puis les dessine (renderer/src/components/views/) :
 *
 * - `view` : une vue, rattachée à sa conversation (`parent`). Ce que l'agent a décrit (`spec`, sa dernière version) et ce
 *   qui sert partout (le titre, le résumé, l'épingle).
 * - `viewItem` : un élément qui change au toucher (une chose de la liste, une fiche retenue, les valeurs d'un
 *   formulaire), rattaché à sa vue (`parent`). Une fiche par élément : le plus récent l'emporte élément par élément
 *   (apps/sync/src/db.ts), donc deux coches faites en même temps sur le Mac et l'iPhone sont gardées toutes les deux.
 *
 * Les identifiants viennent de la conversation et de la `key` choisie par l'agent : chaque appareil qui lit le même bloc
 * calcule les mêmes fiches. Un changement venu d'un bloc porte l'heure de son message : relu plus tard, ou sur un autre
 * appareil, il ne remplace jamais une coche plus récente de l'utilisateur.
 *
 * Aucun code ni HTML ne vient de l'agent : seulement ces champs, vérifiés ici, des textes plafonnés et des liens https.
 */

export type ViewType =
  | "list"
  | "form"
  | "cards"
  | "ui"
  | "mail"
  | "draft"
  | "agenda"
  | "reminders"
  | "research"
  | "places"
  | "trip"
  | "order"
  | "person"
  | "files"
  | "images"
  | "app";

/** Le langage du bloc de chaque vue. ```orion-cards``` ne devient une vue que s'il a une `key` (ticket 40). */
export const VIEW_LANGUAGES: Record<string, ViewType> = {
  "orion-list": "list",
  "orion-form": "form",
  "orion-cards": "cards",
  "orion-ui": "ui",
  "orion-mail": "mail",
  "orion-draft": "draft",
  "orion-agenda": "agenda",
  "orion-reminders": "reminders",
  "orion-research": "research",
  "orion-places": "places",
  "orion-trip": "trip",
  "orion-order": "order",
  "orion-person": "person",
  "orion-files": "files",
  "orion-images": "images",
  "orion-show": "app",
};

/** Une vue (fiche `view`, `parent` = la conversation). */
export type View = {
  type: ViewType;
  key: string;
  conversationId: string;
  /** Le message qui l'a créée, et celui de sa dernière version. */
  messageId: string;
  lastMessageId: string;
  /** L'agent qui l'a écrite (absent pour une vue faite par le service, ticket 34). */
  agentId?: string;
  title: string;
  /** La description de l'agent, vérifiée (voir les types `…Spec` plus bas). */
  spec: Record<string, unknown>;
  /** Les versions d'avant (une recherche refaite avec une contrainte de plus), de la plus ancienne à la plus récente. */
  history?: Record<string, unknown>[];
  pinned?: boolean;
  createdAt: number;
  updatedAt: number;
  /** Le dernier changement d'un agent sur cette vue, pour le surligner et l'annuler (voir plus bas, `undoChange`). */
  agentChange?: AgentChange;
};

/**
 * Le dernier changement d'un agent sur une vue qu'une réponse d'avant avait écrite (un bloc de plus avec la même
 * `key`). Rangé dans la fiche de la vue, donc synchronisé : annulé sur l'iPhone, il l'est partout.
 */
export type AgentChange = {
  /** La réponse qui l'a fait, son agent, et son heure : celle des éléments qu'il a écrits. */
  messageId: string;
  by: string;
  at: number;
  /** Les éléments qu'il a changés, tels qu'ils étaient juste avant la réponse (null : il les a ajoutés). */
  before: Record<string, ViewItem | null>;
  /** La vue d'avant, quand il l'a réécrite (une recherche refaite, une vue composée mise à jour). */
  view?: { title: string; spec: Record<string, unknown>; history?: Record<string, unknown>[] };
  /** Annulé, à cette heure (sur un des appareils de l'utilisateur). */
  undoneAt?: number;
};

/** Un élément de vue (fiche `viewItem`, `parent` = la vue). Ses champs dépendent du type de la vue. */
export type ViewItem = {
  viewId: string;
  /** Qui l'a changé en dernier : `user`, ou l'identifiant de l'agent. */
  by: string;
  at: number;
  [field: string]: unknown;
};

/** Ce que l'app écrit : les mêmes changements que la synchronisation (apps/sync/src/db.ts, Change). */
export type ViewChange = { kind: "view" | "viewItem"; id: string; parent: string; data: View | ViewItem | null; at: number };

// ---------------------------------------------------------------- Identifiants stables

/** Un petit hachage stable (cyrb53), en base 36 : le même sur le Mac, l'iPhone et dans le service. */
export function stableHash(text: string): string {
  let h1 = 0xdeadbeef ^ text.length;
  let h2 = 0x41c6ce57 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export const viewId = (conversationId: string, key: string) => `v_${stableHash(`${conversationId}\n${key}`)}`;
export const itemId = (id: string, itemKey: string) => `i_${stableHash(`${id}\n${itemKey}`)}`;
/** La clé d'un élément de liste tiré de son texte : sans casse, accents ni espaces en trop. */
export const textKey = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

// ---------------------------------------------------------------- Vérifier ce que l'agent écrit

const MAX_TEXT = 2000;
const MAX_ITEMS = 200;

export const str = (v: unknown, max = MAX_TEXT): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
export const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
/** Un lien qu'on peut ouvrir sans crainte : https, sans identifiant dans l'adresse. */
export function httpsUrl(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  try {
    const u = new URL(v.trim());
    return u.protocol === "https:" && !u.username && !u.password ? u.href : undefined;
  } catch {
    return undefined;
  }
}
export const arr = (v: unknown, max = MAX_ITEMS): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
export const strs = (v: unknown, max = 50, len = 300): string[] => arr(v, max).flatMap((x) => (str(x, len) ? [str(x, len)!] : []));
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Une date ou une heure : `2026-11-08`, `2026-11-08T20:30`, avec ou sans fuseau. */
export function when(v: unknown): string | undefined {
  const s = str(v, 40);
  return s && /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(s) ? s.replace(" ", "T") : undefined;
}

export type Tone = "good" | "warn" | "bad" | "info" | "accent";
const TONES = new Set(["good", "warn", "bad", "info", "accent"]);
export const tone = (v: unknown): Tone | undefined => (typeof v === "string" && TONES.has(v) ? (v as Tone) : undefined);
export type Badge = { text: string; tone?: Tone };
export const badges = (v: unknown): Badge[] =>
  arr(v, 8).flatMap((b) => {
    const text = typeof b === "string" ? str(b, 60) : str(obj(b).text, 60);
    return text ? [{ text, ...(tone(obj(b).tone) ? { tone: tone(obj(b).tone) } : {}) }] : [];
  });

// ---------------------------------------------------------------- Les descriptions, type par type

export type ListItemSpec = { text: string; group?: string; due?: string; note?: string; who?: string; done?: boolean };
export type ListSpec = { groups?: string[] };
export type ListEdit = {
  add?: ListItemSpec[];
  check?: string[];
  uncheck?: string[];
  remove?: string[];
  rename?: Record<string, string>;
};

function listItem(v: unknown): ListItemSpec | null {
  const o = typeof v === "string" ? { text: v } : obj(v);
  const text = str(o.text, 500);
  if (!text) return null;
  return {
    text,
    ...(str(o.group, 80) ? { group: str(o.group, 80) } : {}),
    ...(when(o.due) ? { due: when(o.due) } : {}),
    ...(str(o.note, 500) ? { note: str(o.note, 500) } : {}),
    ...(str(o.who, 60) ? { who: str(o.who, 60) } : {}),
    ...(o.done === true ? { done: true } : {}),
  };
}

export type FormField = {
  id: string;
  kind: "text" | "longtext" | "number" | "date" | "time" | "choice" | "toggle" | "email" | "phone" | "address" | "document";
  label: string;
  value?: unknown;
  options?: string[];
  multiple?: boolean;
  required?: boolean;
  known?: boolean;
  min?: number;
  max?: number;
  placeholder?: string;
};
const FIELD_KINDS = new Set(["text", "longtext", "number", "date", "time", "choice", "toggle", "email", "phone", "address", "document"]);
/** Un champ qui demande un secret : jamais dans un formulaire, il passe par le coffre (```orion-secret```). */
// Des mots entiers : « passe » seul attrapait « dépasser » ou « passengers », et le champ disparaissait sans un mot.
const SECRET = /mots? de passe|\b(password|passcode|passwd|mdp)\b|code (secret|pin|de s[ée]curit[ée]|d'acc[eè]s)|\bpin\b|\bcvv\b|cryptogramme|num[ée]ro de carte|\biban\b|carte bancaire/i;

function formField(v: unknown): FormField | null {
  const o = obj(v);
  const id = str(o.id, 60);
  const label = str(o.label, 120);
  const kind = typeof o.kind === "string" && FIELD_KINDS.has(o.kind) ? (o.kind as FormField["kind"]) : "text";
  if (!id || !label || SECRET.test(label) || SECRET.test(id)) return null;
  return {
    id,
    kind,
    label,
    ...(o.value !== undefined && (typeof o.value === "string" || typeof o.value === "number" || typeof o.value === "boolean" || Array.isArray(o.value)) ? { value: Array.isArray(o.value) ? strs(o.value) : typeof o.value === "string" ? o.value.slice(0, 2000) : o.value } : {}),
    ...(kind === "choice" ? { options: strs(o.options, 20, 120) } : {}),
    ...(o.multiple === true ? { multiple: true } : {}),
    ...(o.required === true ? { required: true } : {}),
    ...(o.known === true ? { known: true } : {}),
    ...(num(o.min) !== undefined ? { min: num(o.min) } : {}),
    ...(num(o.max) !== undefined ? { max: num(o.max) } : {}),
    ...(str(o.placeholder, 120) ? { placeholder: str(o.placeholder, 120) } : {}),
  };
}

/** Une fiche (```orion-cards```, Cards.tsx), vérifiée. */
export type CardSpec = {
  id: string;
  title: string;
  subtitle?: string;
  price?: string;
  image?: string;
  url?: string;
  badges: Badge[];
  details: string[];
  note?: string;
};
function card(v: unknown, i: number): CardSpec | null {
  const o = obj(v);
  const title = str(o.title, 200);
  if (!title) return null;
  return {
    id: str(o.id, 60) ?? textKey(`${title} ${i}`),
    title,
    ...(str(o.subtitle, 200) ? { subtitle: str(o.subtitle, 200) } : {}),
    ...(str(o.price, 60) ? { price: str(o.price, 60) } : {}),
    ...(httpsUrl(o.image) ? { image: httpsUrl(o.image) } : {}),
    ...(httpsUrl(o.url) ? { url: httpsUrl(o.url) } : {}),
    badges: badges(o.badges),
    details: strs(o.details, 8, 200),
    ...(str(o.note, 400) ? { note: str(o.note, 400) } : {}),
  };
}

/** Les briques d'une vue composée (ticket 33), vérifiées récursivement. */
export type Brick = Record<string, unknown> & { kind: string; id?: string };
const BRICKS = new Set([
  "stack", "row", "grid", "section", "tabs", "disclosure", "divider",
  "text", "stat", "badge", "icon", "image", "progress", "list", "table", "chart", "timeline", "quote", "code",
  "button", "choice", "toggle", "checkbox", "field", "slider", "rating",
]);
const MAX_BRICKS = 400;
const MAX_DEPTH = 8;

/**
 * Une brique : `{ "stat": { … } }` ou `{ "kind": "stat", … }`. Ce qui est inconnu ou mal formé est écarté, le reste
 * s'affiche. `count` compte les briques pour le plafond.
 */
export function brick(v: unknown, depth = 0, count = { n: 0 }): Brick | null {
  if (depth > MAX_DEPTH || ++count.n > MAX_BRICKS) return null;
  const o = obj(v);
  let kind = typeof o.kind === "string" ? o.kind : "";
  let body: Record<string, unknown> = o;
  if (!kind) {
    const keys = Object.keys(o).filter((k) => BRICKS.has(k));
    if (keys.length !== 1) return null;
    kind = keys[0];
    const inner = o[kind];
    body = Array.isArray(inner) ? { children: inner } : typeof inner === "string" ? { text: inner } : obj(inner);
  }
  if (!BRICKS.has(kind)) return null;
  const out: Brick = { kind };
  const id = str(body.id, 60);
  if (id) out.id = id;
  // Une seule lecture par enfant : la lire deux fois comptait ses briques deux fois (le plafond venait trop tôt) et
  // pouvait rendre `null` la seconde fois, qui cassait l'affichage.
  const kids = (v: unknown) =>
    arr(v, 60).flatMap((c) => {
      const b = brick(c, depth + 1, count);
      return b ? [b] : [];
    });
  switch (kind) {
    case "stack":
    case "row":
    case "grid":
      out.children = kids(body.children ?? body.items);
      if (kind === "grid") out.columns = Math.min(6, Math.max(1, Math.round(num(body.columns) ?? 2)));
      break;
    case "section":
    case "disclosure":
      out.title = str(body.title, 160);
      out.children = kids(body.children ?? body.items);
      if (kind === "disclosure") out.open = body.open === true;
      break;
    case "tabs":
      out.tabs = arr(body.tabs, 8).flatMap((t) => {
        const label = str(obj(t).label, 40);
        return label ? [{ label, children: kids(obj(t).children ?? obj(t).items) }] : [];
      });
      break;
    case "divider":
      break;
    case "text":
    case "quote":
      out.text = str(body.text, 4000) ?? "";
      if (kind === "text" && tone(body.tone)) out.tone = tone(body.tone);
      if (kind === "quote" && str(body.source, 200)) out.source = str(body.source, 200);
      break;
    case "code":
      out.text = str(body.text ?? body.code, 8000) ?? "";
      break;
    case "stat":
      out.value = str(body.value, 60) ?? (num(body.value) !== undefined ? String(num(body.value)) : "");
      out.label = str(body.label, 80);
      out.change = str(body.change, 40);
      out.tone = tone(body.tone);
      break;
    case "badge":
      out.text = str(body.text, 60) ?? "";
      out.tone = tone(body.tone);
      break;
    case "icon":
      out.name = str(body.name, 40) ?? "sparkles";
      out.label = str(body.label, 80);
      break;
    case "image": {
      const src = httpsUrl(body.src ?? body.url);
      if (!src) return null;
      out.src = src;
      out.alt = str(body.alt, 200) ?? "";
      out.link = httpsUrl(body.link);
      break;
    }
    case "progress":
      out.value = Math.min(1, Math.max(0, (num(body.value) ?? 0) > 1 ? (num(body.value) ?? 0) / 100 : (num(body.value) ?? 0)));
      out.label = str(body.label, 80);
      out.tone = tone(body.tone);
      break;
    case "list":
      out.items = strs(body.items, 50, 500);
      out.ordered = body.ordered === true;
      break;
    case "table":
      out.columns = strs(body.columns, 12, 60);
      out.rows = arr(body.rows, 100).map((r) => arr(r, 12).map((c) => (typeof c === "number" ? String(c) : str(c, 200) ?? "")));
      break;
    case "chart": {
      // `{"chart": {"kind": "line"}}` ou `{"kind": "chart", "type": "line"}` : la forme du graphique.
      const variant = [body.type, body.style, body.variant, body.chart, body.kind].find((x) => typeof x === "string" && ["bar", "line", "area", "pie"].includes(x));
      out.chart = typeof variant === "string" ? variant : "bar";
      out.x = strs(body.x ?? body.labels, 60, 40);
      out.series = arr(body.series, 6).flatMap((s) => {
        const values = arr(obj(s).values, 60).map((x) => num(x) ?? 0);
        return values.length ? [{ name: str(obj(s).name, 40) ?? "", values }] : [];
      });
      out.unit = str(body.unit, 12);
      if (!(out.series as unknown[]).length) return null;
      break;
    }
    case "timeline":
      out.items = arr(body.items, 40).flatMap((t) => {
        const title = str(obj(t).title, 200);
        return title ? [{ title, when: str(obj(t).when, 60), text: str(obj(t).text, 500), done: obj(t).done === true }] : [];
      });
      break;
    case "button":
      out.label = str(body.label, 60) ?? "OK";
      out.say = str(body.say, 1000);
      out.open = httpsUrl(body.open);
      out.copy = str(body.copy, 4000);
      out.style = body.style === "primary" ? "primary" : "secondary";
      if (!out.say && !out.open && !out.copy) return null;
      break;
    case "choice":
      out.label = str(body.label, 120);
      out.options = strs(body.options, 12, 80);
      out.multiple = body.multiple === true;
      out.value = body.value;
      break;
    case "toggle":
    case "checkbox":
      out.label = str(body.label, 160) ?? "";
      out.value = body.value === true;
      break;
    case "field":
      out.label = str(body.label, 120) ?? "";
      out.type = ["text", "number", "date", "time"].includes(String(body.type)) ? String(body.type) : "text";
      out.value = typeof body.value === "string" || typeof body.value === "number" ? body.value : undefined;
      out.placeholder = str(body.placeholder, 120);
      if (SECRET.test(String(out.label))) return null;
      break;
    case "slider":
      out.label = str(body.label, 120);
      out.min = num(body.min) ?? 0;
      out.max = num(body.max) ?? 100;
      out.step = num(body.step) ?? 1;
      out.value = num(body.value) ?? out.min;
      out.unit = str(body.unit, 12);
      break;
    case "rating":
      out.label = str(body.label, 120);
      out.max = Math.min(10, Math.max(3, Math.round(num(body.max) ?? 5)));
      out.value = num(body.value);
      break;
  }
  return out;
}

/** Les sortes de lieux et d'étapes : l'icône qu'on leur donne. */
export const STEP_KINDS = ["vol", "train", "bus", "voiture", "bateau", "hotel", "repas", "visite", "rendez-vous", "lieu"] as const;

/**
 * La description vérifiée d'un bloc de vue, ou null s'il ne peut pas devenir une vue. Pour une liste, un bloc qui ne
 * fait que la modifier (`add`, `check`…) donne `edit`.
 */
export type Parsed = { type: ViewType; key: string; title: string; spec: Record<string, unknown>; edit?: ListEdit; showId?: string };

export function parseView(language: string, json: string): Parsed | null {
  const type = VIEW_LANGUAGES[language];
  if (!type) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null; // encore en cours d'écriture
  }
  const o = obj(raw);
  if (type === "app") {
    const id = str(o.id, 80);
    return id && /^v_[a-z0-9]+$/.test(id) ? { type, key: id, title: "", spec: {}, showId: id } : null;
  }
  const key = str(o.key, 80)?.replace(/[^\p{L}\p{N}_-]+/gu, "-").toLowerCase();
  // Des fiches sans `key` restent les fiches d'avant (Cards.tsx), figées.
  if (!key) return type === "cards" ? null : { type, key: textKey(str(o.title, 80) ?? type).replace(/\s+/g, "-"), title: str(o.title, 160) ?? "", spec: specOf(type, o) };
  const title = str(o.title, 160) ?? "";
  if (type === "list") {
    const items = arr(o.items).flatMap((x) => (listItem(x) ? [listItem(x)!] : []));
    const edit: ListEdit = {
      ...(arr(o.add).length ? { add: arr(o.add).flatMap((x) => (listItem(x) ? [listItem(x)!] : [])) } : {}),
      ...(strs(o.check).length ? { check: strs(o.check) } : {}),
      ...(strs(o.uncheck).length ? { uncheck: strs(o.uncheck) } : {}),
      ...(strs(o.remove).length ? { remove: strs(o.remove) } : {}),
      ...(Object.keys(obj(o.rename)).length ? { rename: Object.fromEntries(Object.entries(obj(o.rename)).flatMap(([a, b]) => (str(a, 500) && str(b, 500) ? [[a, str(b, 500)!]] : []))) } : {}),
    };
    const editing = Object.keys(edit).length > 0;
    if (!items.length && !editing && !title) return null;
    return { type, key, title, spec: { ...specOf(type, o), items }, ...(editing || !items.length ? { edit } : {}) };
  }
  return { type, key, title, spec: specOf(type, o) };
}

/** Ce que la vue garde de la description, type par type. */
function specOf(type: ViewType, o: Record<string, unknown>): Record<string, unknown> {
  switch (type) {
    case "list":
      return { groups: strs(o.groups, 20, 80), readonly: o.readonly === true };
    case "form":
      return { fields: arr(o.fields, 30).flatMap((f) => (formField(f) ? [formField(f)!] : [])), submit: str(o.submit, 60) ?? "Envoyer", intro: str(o.intro, 600) };
    case "cards":
      return { cards: arr(o.cards, 30).flatMap((c, i) => (card(c, i) ? [card(c, i)!] : [])), compare: strs(o.compare, 8, 40) };
    case "ui": {
      // Le corps : une brique, ou une suite de briques (alors en colonne).
      const raw = o.body ?? o.ui ?? (o.stack ? { stack: o.stack } : undefined);
      const body = brick(Array.isArray(raw) ? { stack: raw } : raw);
      return { icon: str(o.icon, 40), summary: str(o.summary, 600) ?? "", body: body ?? { kind: "stack", children: [] } };
    }
    case "mail":
      return {
        mails: arr(o.mails, 30).flatMap((m) => {
          const x = obj(m);
          const from = str(x.from, 200);
          const subject = str(x.subject, 300);
          if (!from && !subject) return [];
          return [{
            id: str(x.id, 200),
            thread: str(x.thread ?? x.threadId, 200),
            account: str(x.account, 120),
            from: from ?? "",
            subject: subject ?? "",
            preview: str(x.preview, 600),
            at: when(x.at ?? x.date),
            why: str(x.why, 200),
            unread: x.unread === true,
            url: httpsUrl(x.url),
            attachments: strs(x.attachments, 10, 200),
          }];
        }),
      };
    case "draft":
      return {
        account: str(o.account, 120),
        from: str(o.from, 200),
        to: strs(o.to, 20, 200),
        cc: strs(o.cc, 20, 200),
        subject: str(o.subject, 300) ?? "",
        body: str(o.body, 20000) ?? "",
        replyTo: str(o.replyTo ?? o.reply_to, 200),
      };
    case "agenda": {
      const slot = (x: unknown) => {
        const s = obj(x);
        const start = when(s.start);
        return start ? [{ start, end: when(s.end), title: str(s.title, 200) ?? "", where: str(s.where, 200), why: str(s.why, 300), people: strs(s.people, 20, 120), allDay: s.allDay === true || s.all_day === true }] : [];
      };
      return {
        from: when(o.from),
        to: when(o.to),
        events: arr(o.events, 80).flatMap(slot),
        proposals: arr(o.proposals, 12).flatMap(slot),
        ...(Object.keys(obj(o.event)).length ? { event: slot(o.event)[0] } : {}),
        ...(Object.keys(obj(o.move)).length ? { move: { ...slot(obj(o.move).from ?? o.move)[0], to: slot(obj(o.move).to)[0] } } : {}),
      };
    }
    case "reminders":
      return { routines: strs(o.routines ?? o.ids, 50, 80) };
    case "research":
      return {
        question: str(o.question, 400),
        summary: str(o.summary, 4000) ?? "",
        points: arr(o.points, 30).flatMap((p) => (str(obj(p).text, 2000) ? [{ text: str(obj(p).text, 2000)!, title: str(obj(p).title, 160), sources: arr(obj(p).sources, 10).flatMap((n) => (num(n) !== undefined ? [num(n)!] : [])) }] : [])),
        table: Object.keys(obj(o.table)).length ? { columns: strs(obj(o.table).columns, 10, 60), rows: arr(obj(o.table).rows, 40).map((r) => arr(r, 10).map((c) => (typeof c === "number" ? String(c) : str(c, 200) ?? ""))) } : undefined,
        sources: arr(o.sources, 40).flatMap((s, i) => {
          const x = obj(s);
          const url = httpsUrl(x.url);
          return url ? [{ n: num(x.n) ?? i + 1, url, title: str(x.title, 300) ?? url, quote: str(x.quote, 800) }] : [];
        }),
      };
    case "places": {
      const place = (x: unknown) => {
        const p = obj(x);
        const name = str(p.name, 160);
        if (!name) return [];
        const lat = num(p.lat);
        const lng = num(p.lng ?? p.lon);
        return [{
          name,
          ...(lat !== undefined && lng !== undefined && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : {}),
          address: str(p.address, 300),
          note: str(p.note, 300),
          url: httpsUrl(p.url),
          kind: str(p.kind, 30),
          badges: badges(p.badges),
        }];
      };
      return { center: place(o.center)[0], places: arr(o.places, 30).flatMap(place) };
    }
    case "trip":
      return {
        from: when(o.from),
        to: when(o.to),
        days: arr(o.days, 21).flatMap((d) => {
          const x = obj(d);
          const steps = arr(x.steps, 20).flatMap((s) => {
            const y = obj(s);
            const title = str(y.title, 200);
            return title ? [{ title, time: str(y.time, 20), kind: str(y.kind, 30), place: str(y.place, 200), note: str(y.note, 300), url: httpsUrl(y.url), lat: num(y.lat), lng: num(y.lng ?? y.lon), duration: str(y.duration, 40) }] : [];
          });
          return steps.length ? [{ date: when(x.date), label: str(x.label, 80), steps }] : [];
        }),
      };
    case "order":
      return {
        kind: ["order", "booking", "cancellation"].includes(String(o.kind)) ? o.kind : "order",
        merchant: str(o.merchant, 120),
        url: httpsUrl(o.url),
        reference: str(o.reference, 80),
        lines: arr(o.lines, 40).flatMap((l) => (str(obj(l).label, 200) ? [{ label: str(obj(l).label, 200)!, price: num(obj(l).price), quantity: num(obj(l).quantity) }] : [])),
        shipping: num(o.shipping),
        total: num(o.total),
        currency: str(o.currency, 6) ?? "EUR",
        state: str(o.state, 30) ?? "cart",
        tracking: Object.keys(obj(o.tracking)).length ? { carrier: str(obj(o.tracking).carrier, 60), url: httpsUrl(obj(o.tracking).url), number: str(obj(o.tracking).number, 80) } : undefined,
        expected: when(o.expected),
        date: when(o.date),
        place: str(o.place, 200),
        details: strs(o.details, 12, 200),
        attachment: str(o.attachment, 400),
      };
    case "person":
      return {
        name: str(o.name, 160) ?? "",
        relation: str(o.relation, 120),
        phones: strs(o.phones, 5, 40),
        emails: strs(o.emails, 5, 200),
        address: str(o.address, 300),
        birthday: when(o.birthday),
        company: str(o.company, 160),
        notes: strs(o.notes, 10, 300),
        url: httpsUrl(o.url),
      };
    case "files":
      return {
        files: arr(o.files, 40).flatMap((f) => {
          const x = obj(f);
          const name = str(x.name, 200);
          const doc = str(x.document, 120);
          const path = str(x.path, 500);
          const url = httpsUrl(x.url);
          if (!name && !doc && !path && !url) return [];
          return [{ name: name ?? (path ? path.split("/").pop() : undefined), document: doc, path, url, source: str(x.source, 60), size: str(x.size, 30), note: str(x.note, 200) }];
        }),
        missing: strs(o.missing, 20, 200),
      };
    case "images":
      return {
        generated: o.generated === true,
        images: arr(o.images, 24).flatMap((im) => {
          const x = obj(im);
          const src = httpsUrl(x.src ?? x.url);
          const path = str(x.path, 500);
          if (!src && !path) return [];
          return [{ src, path, alt: str(x.alt, 200), page: httpsUrl(x.page), site: str(x.site, 80) }];
        }),
      };
    default:
      return {};
  }
}

// ---------------------------------------------------------------- Les changements d'un bloc

/** Les éléments déjà là, pour retrouver une chose de la liste par son texte. */
export type Lookup = {
  view: (id: string) => View | undefined;
  items: (viewId: string) => { id: string; data: ViewItem }[];
};

/**
 * Les fiches que donne un bloc de vue d'une réponse finie. `at` est l'heure du message : relu plus tard, le bloc ne
 * remplace rien de plus récent.
 */
export function changesFor(
  parsed: Parsed,
  ctx: { conversationId: string; messageId: string; agentId?: string; at: number },
  lookup: Lookup,
): ViewChange[] {
  if (parsed.type === "app") return [];
  const id = viewId(ctx.conversationId, parsed.key);
  const old = lookup.view(id);
  const by = ctx.agentId ?? "agent";
  // Le même message relu (un autre appareil, ou un deuxième bloc de la même liste) : l'état d'avant la réponse est
  // déjà gardé, on le complète sans le remplacer.
  const sameMessage = old?.agentChange?.messageId === ctx.messageId;
  const items = parsed.type === "list" ? listChanges(parsed, id, ctx, by, lookup, sameMessage ? { ...old!.agentChange!.before } : {}) : { changes: [], before: {} };
  const isEditOnly = parsed.type === "list" && !!parsed.edit && !(parsed.spec.items as unknown[])?.length;
  const spec = isEditOnly ? (old?.spec ?? { groups: [] }) : stripItems(parsed.spec);
  const history = parsed.type === "research" && old && !isEditOnly && JSON.stringify(old.spec) !== JSON.stringify(spec) ? [...(old.history ?? []), old.spec].slice(-5) : old?.history;
  const view: View = {
    type: parsed.type,
    key: parsed.key,
    conversationId: ctx.conversationId,
    messageId: old?.messageId ?? ctx.messageId,
    lastMessageId: ctx.messageId,
    ...(old?.agentId || ctx.agentId ? { agentId: old?.agentId ?? ctx.agentId } : {}),
    title: parsed.title || old?.title || "",
    spec,
    ...(history?.length ? { history } : {}),
    ...(old?.pinned ? { pinned: true } : {}),
    createdAt: old?.createdAt ?? ctx.at,
    updatedAt: ctx.at,
  };
  const change = agentChangeFor(old, view, ctx, by, items.before, sameMessage);
  if (change) view.agentChange = change;
  return [{ kind: "view", id, parent: ctx.conversationId, data: view, at: ctx.at }, ...items.changes];
}

/**
 * Les éléments qu'un bloc de liste écrit : seulement ceux qu'il change vraiment, et jamais par-dessus un geste plus
 * récent. `before` reçoit l'état d'avant de chacun (null : ajouté par le bloc), pour Annuler.
 */
function listChanges(
  parsed: Parsed,
  id: string,
  ctx: { at: number },
  by: string,
  lookup: Lookup,
  before: Record<string, ViewItem | null>,
): { changes: ViewChange[]; before: Record<string, ViewItem | null> } {
  const changes: ViewChange[] = [];
  const all = lookup.items(id);
  const current = new Map(all.map((x) => [x.id, x.data]));
  const existing = all.filter((x) => x.data && !x.data.removed);
  const byText = new Map(existing.map((x) => [textKey(String(x.data.text ?? "")), x.id]));
  let order = existing.reduce((m, x) => Math.max(m, Number(x.data.order ?? 0)), 0);
  const write = (itemKey: string, data: Record<string, unknown>) => {
    const was = current.get(itemKey);
    if (was && (Number(was.at ?? 0) > ctx.at || sameContent(was, data))) return;
    if (!(itemKey in before)) before[itemKey] = was ?? null;
    const next = { ...data, viewId: id, by, at: ctx.at } as ViewItem;
    current.set(itemKey, next);
    changes.push({ kind: "viewItem", id: itemKey, parent: id, data: next, at: ctx.at });
  };
  const add = (it: ListItemSpec) => {
    const key = textKey(it.text);
    const same = byText.get(key);
    // La même chose (ajoutée par l'utilisateur, ou renommée) : elle est complétée là où elle est, sans doublon.
    if (same) {
      const data = current.get(same)!;
      return write(same, { ...data, ...it, done: it.done ?? data.done ?? false, order: data.order });
    }
    order += 1;
    const newId = itemId(id, key);
    write(newId, { text: it.text, done: it.done === true, order, ...(it.group ? { group: it.group } : {}), ...(it.due ? { due: it.due } : {}), ...(it.note ? { note: it.note } : {}), ...(it.who ? { who: it.who } : {}) });
    byText.set(key, newId);
  };
  for (const it of (parsed.spec.items as ListItemSpec[] | undefined) ?? []) add(it);
  const edit = parsed.edit ?? {};
  for (const it of edit.add ?? []) add(it);
  const find = (text: string) => {
    const found = byText.get(textKey(text)) ?? existing.find((x) => x.id === text)?.id;
    return found && current.get(found) ? { id: found, data: current.get(found)! } : undefined;
  };
  for (const t of edit.check ?? []) {
    const it = find(t);
    if (it && it.data.done !== true) write(it.id, { ...it.data, done: true, doneBy: by, doneAt: ctx.at });
  }
  for (const t of edit.uncheck ?? []) {
    const it = find(t);
    if (it) write(it.id, { ...it.data, done: false });
  }
  for (const t of edit.remove ?? []) {
    const it = find(t);
    if (it) write(it.id, { ...it.data, removed: true });
  }
  for (const [from, to] of Object.entries(edit.rename ?? {})) {
    const it = find(from);
    if (it) write(it.id, { ...it.data, text: to });
  }
  return { changes, before };
}

/** Ce qu'on garde de l'auteur d'un élément : comparé sans, deux éléments disent la même chose. */
const BOOKKEEPING = new Set(["viewId", "by", "at", "doneBy", "doneAt"]);
function sameContent(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)].filter((k) => !BOOKKEEPING.has(k)));
  for (const k of keys) {
    // Absent, faux ou vide disent la même chose (une chose pas faite, pas retirée).
    const x = a[k] === false || a[k] === undefined ? undefined : a[k];
    const y = b[k] === false || b[k] === undefined ? undefined : b[k];
    if (JSON.stringify(x) !== JSON.stringify(y)) return false;
  }
  return true;
}

/**
 * Le changement d'agent que garde la vue après ce bloc. Une vue créée par cette réponse n'a rien à annuler ; un bloc
 * qui ne change rien laisse le changement d'avant ; le même message relu garde ce qui était déjà su (et son annulation).
 */
function agentChangeFor(
  old: View | undefined,
  view: View,
  ctx: { messageId: string; at: number },
  by: string,
  before: Record<string, ViewItem | null>,
  sameMessage: boolean,
): AgentChange | undefined {
  if (!old || old.messageId === ctx.messageId) return old?.agentChange;
  if (sameMessage && old.agentChange?.undoneAt) return old.agentChange;
  const rewritten = old.title !== view.title || JSON.stringify(old.spec) !== JSON.stringify(view.spec);
  // Déjà gardée par un bloc du même message ; sinon la vue telle qu'elle était, si ce bloc la réécrit.
  const viewBefore =
    (sameMessage ? old.agentChange?.view : undefined) ??
    (rewritten ? { title: old.title, spec: old.spec, ...(old.history?.length ? { history: old.history } : {}) } : undefined);
  if (!Object.keys(before).length && !viewBefore) return old.agentChange;
  return { messageId: ctx.messageId, by, at: ctx.at, before, ...(viewBefore ? { view: viewBefore } : {}) };
}

const stripItems = (spec: Record<string, unknown>) => {
  const { items: _items, ...rest } = spec;
  return rest;
};

// ---------------------------------------------------------------- Le dernier changement de l'agent : le voir, l'annuler

/** Un élément tel que l'agent l'a laissé : personne n'y a touché depuis (ni l'utilisateur, ni un autre bloc). */
const untouched = (it: ViewItem | undefined, change: AgentChange): it is ViewItem => !!it && it.at === change.at && it.by === change.by;

/** Ce que l'agent a fait à un élément, pour la ligne surlignée (« Ajouté par Orion »). */
export type ChangeKind = "added" | "checked" | "unchecked" | "removed" | "changed";

export type ChangeState = {
  messageId: string;
  by: string;
  at: number;
  /** Les éléments encore tels que l'agent les a laissés, et ce qu'il leur a fait. */
  kinds: Record<string, ChangeKind>;
  /** Il a réécrit la vue elle-même (titre, description), et elle n'a pas changé depuis. */
  rewritten: boolean;
  /** Il reste quelque chose à annuler. */
  canUndo: boolean;
  undone: boolean;
};

/** Le dernier changement de l'agent sur une vue, vu d'aujourd'hui. Null : aucun (vue jamais changée après coup). */
export function changeState(view: View, items: { id: string; data: ViewItem }[]): ChangeState | null {
  const change = view.agentChange;
  if (!change) return null;
  const current = new Map(items.map((x) => [x.id, x.data]));
  const kinds: Record<string, ChangeKind> = {};
  if (!change.undoneAt) {
    for (const [id, was] of Object.entries(change.before)) {
      const it = current.get(id);
      if (!untouched(it, change) || (was && sameContent(was, it))) continue;
      const wasThere = !!was && !was.removed;
      if (!wasThere && it.removed) continue; // ajouté puis retiré dans la même réponse : rien à montrer
      kinds[id] = !wasThere ? "added" : it.removed ? "removed" : (was.done === true) !== (it.done === true) ? (it.done ? "checked" : "unchecked") : "changed";
    }
  }
  const rewritten = !change.undoneAt && !!change.view && view.lastMessageId === change.messageId;
  return { messageId: change.messageId, by: change.by, at: change.at, kinds, rewritten, canUndo: Object.keys(kinds).length > 0 || rewritten, undone: !!change.undoneAt };
}

/**
 * Annuler le dernier changement de l'agent : chaque élément qu'il a changé revient à ce qu'il était, sauf ceux que
 * l'utilisateur a touchés depuis (jamais défaits) ; la vue revient à sa version d'avant s'il l'avait réécrite. Un
 * changement de plus, daté de `now` : le plus récent l'emporte élément par élément, sur tous les appareils, et le bloc
 * relu plus tard ne le défait pas. Vide s'il n'y a plus rien à annuler.
 */
export function undoChange(id: string, parent: string, view: View, items: { id: string; data: ViewItem }[], now: number): ViewChange[] {
  const state = changeState(view, items);
  const change = view.agentChange;
  if (!state?.canUndo || !change) return [];
  const at = Math.max(now, change.at + 1);
  const current = new Map(items.map((x) => [x.id, x.data]));
  const out: ViewChange[] = [];
  for (const itemKey of Object.keys(state.kinds)) {
    const it = current.get(itemKey)!;
    const was = change.before[itemKey];
    // Ajouté par l'agent : retiré (et gardé marqué, pour qu'un bloc relu ne le fasse pas revenir).
    const data = was ? { ...was, viewId: id, by: "user", at } : { ...it, removed: true, by: "user", at };
    out.push({ kind: "viewItem", id: itemKey, parent: id, data, at });
  }
  const back = state.rewritten && change.view ? change.view : undefined;
  const { history: _history, ...rest } = view;
  const next: View = {
    ...(back ? rest : view),
    ...(back ? { title: back.title, spec: back.spec, ...(back.history?.length ? { history: back.history } : {}) } : {}),
    updatedAt: at,
    agentChange: { messageId: change.messageId, by: change.by, at: change.at, before: {}, undoneAt: at },
  };
  return [{ kind: "view", id, parent, data: next, at }, ...out];
}

/** « 2 ajoutées, 1 cochée » : ce que l'agent a fait aux choses d'une liste. Vide s'il n'a touché qu'à la vue. */
export function changeText(state: ChangeState): string {
  const count = (kind: ChangeKind) => Object.values(state.kinds).filter((k) => k === kind).length;
  const words: [ChangeKind, string][] = [["added", "ajoutée"], ["checked", "cochée"], ["unchecked", "décochée"], ["changed", "modifiée"], ["removed", "retirée"]];
  return words.flatMap(([kind, word]) => (count(kind) ? [`${count(kind)} ${word}${count(kind) > 1 ? "s" : ""}`] : [])).join(", ");
}

/** « Ajouté par Orion », « Coché par Jules » : la ligne d'un élément que l'agent vient de changer. */
export function changeLabel(kind: ChangeKind, name: string): string {
  return `${{ added: "Ajouté", checked: "Coché", unchecked: "Décoché", removed: "Retiré", changed: "Changé" }[kind]} par ${name}`;
}

/** « d'Orion », « de Jules ». */
export const ofName = (name: string) => (/^[aeiouyhàâäéèêëîïôöûüœ]/i.test(name) ? `d'${name}` : `de ${name}`);

// ---------------------------------------------------------------- Ce que l'agent apprend, et ce qu'on lit à voix haute

/**
 * Un élément de liste, tel que la vue le montre. `remind` : « Me le rappeler » (ticket 28), le rappel créé pour lui
 * dans les routines du service et son heure.
 */
export type ListEntry = { id: string; text: string; done: boolean; group?: string; due?: string; note?: string; who?: string; order: number; by?: string; doneBy?: string; remind?: { key: string; at: number } };

export function listEntries(items: { id: string; data: ViewItem }[]): ListEntry[] {
  return items
    .filter((x) => x.data && !x.data.removed && typeof x.data.text === "string")
    .map((x) => ({
      id: x.id,
      text: String(x.data.text),
      done: x.data.done === true,
      group: typeof x.data.group === "string" ? x.data.group : undefined,
      due: typeof x.data.due === "string" ? x.data.due : undefined,
      note: typeof x.data.note === "string" ? x.data.note : undefined,
      who: typeof x.data.who === "string" ? x.data.who : undefined,
      order: Number(x.data.order ?? 0),
      by: x.data.by,
      doneBy: typeof x.data.doneBy === "string" ? x.data.doneBy : undefined,
      remind: remindOf(x.data.remind),
    }))
    .sort((a, b) => a.order - b.order);
}

const remindOf = (v: unknown): ListEntry["remind"] => {
  const r = obj(v);
  return typeof r.key === "string" && num(r.at) !== undefined ? { key: r.key, at: num(r.at)! } : undefined;
};

/** Un mail d'une vue Mail, tel que l'agent l'a décrit (`specOf`). */
export type MailSpec = { id?: string; thread?: string; account?: string; from: string; subject: string; preview?: string; at?: string; why?: string; unread?: boolean; url?: string; attachments?: string[] };

/** L'identifiant d'un mail dans sa vue : celui de Gmail, sinon une empreinte de l'expéditeur, du sujet et de l'heure. */
export const mailKey = (m: Pick<MailSpec, "id" | "from" | "subject" | "at">) => m.id ?? stableHash(`${m.from}\n${m.subject}\n${m.at ?? ""}`);

/** Le résumé court d'une vue, pour son en-tête (« 3 sur 9 »). */
export function shortSummary(view: View, items: { id: string; data: ViewItem }[]): string {
  if (view.type === "list") {
    const all = listEntries(items);
    const done = all.filter((x) => x.done).length;
    return all.length && done === all.length ? "Tout est fait" : `${done} sur ${all.length}`;
  }
  if (view.type === "cards") {
    const kept = items.filter((x) => x.data?.kept === true).length;
    return kept ? `${kept} retenu${kept > 1 ? "s" : ""}` : `${(view.spec.cards as unknown[] | undefined)?.length ?? 0} fiches`;
  }
  if (view.type === "mail") return `${(view.spec.mails as unknown[] | undefined)?.length ?? 0} mails`;
  if (view.type === "research") return `${(view.spec.sources as unknown[] | undefined)?.length ?? 0} sources`;
  if (view.type === "files") return `${(view.spec.files as unknown[] | undefined)?.length ?? 0} fichiers`;
  if (view.type === "images") return `${(view.spec.images as unknown[] | undefined)?.length ?? 0} images`;
  return "";
}

/**
 * L'état d'une vue en une ou deux phrases, pour l'agent (une note ajoutée au message suivant) et pour « Écouter ».
 * `forAgent` met les identifiants des choses, pour qu'il puisse les désigner.
 */
export function describe(view: View, items: { id: string; data: ViewItem }[], forAgent = false): string {
  const title = view.title || "sans titre";
  const s = view.spec;
  switch (view.type) {
    case "list": {
      const all = listEntries(items);
      const done = all.filter((x) => x.done).map((x) => x.text);
      const left = all.filter((x) => !x.done).map((x) => `${x.text}${x.due ? ` (${x.due})` : ""}`);
      return `Liste « ${title} » (key ${view.key}) : ${done.length ? `faites : ${done.join(", ")}` : "rien de fait"} ; ${left.length ? `à faire : ${left.join(", ")}` : "plus rien à faire"}.`;
    }
    case "cards": {
      const cards = (s.cards as CardSpec[] | undefined) ?? [];
      const state = new Map(items.map((x) => [String(x.data?.card ?? ""), x.data]));
      const kept = cards.filter((c) => state.get(c.id)?.kept === true).map((c) => c.title + (typeof state.get(c.id)?.note === "string" ? ` (note : ${state.get(c.id)!.note})` : ""));
      const dropped = cards.filter((c) => state.get(c.id)?.dropped === true).map((c) => c.title);
      return `Fiches « ${title} » (key ${view.key}) : ${kept.length ? `retenues : ${kept.join(", ")}` : "aucune retenue"}${dropped.length ? ` ; écartées : ${dropped.join(", ")}` : ""}.`;
    }
    case "form": {
      const v = items.find((x) => x.data?.values)?.data;
      return v?.submittedAt ? `Formulaire « ${title} » envoyé.` : `Formulaire « ${title} » pas encore envoyé.`;
    }
    case "ui": {
      const values = items.find((x) => x.data?.values)?.data?.values as Record<string, unknown> | undefined;
      const set = values ? Object.entries(values).map(([k, v]) => `${k} = ${Array.isArray(v) ? v.join(", ") : String(v)}`) : [];
      return forAgent ? `Vue « ${title} » (key ${view.key})${set.length ? ` : ${set.join(" ; ")}` : ""}.` : String(s.summary ?? title);
    }
    case "draft": {
      const d = items.find((x) => x.data?.draft)?.data?.draft as Record<string, unknown> | undefined;
      return `Brouillon « ${String(d?.subject ?? s.subject ?? title)} »${d ? " (modifié par l'utilisateur)" : ""}.`;
    }
    case "mail": {
      const mails = (s.mails as MailSpec[] | undefined) ?? [];
      const state = new Map(items.map((x) => [String(x.data?.mail ?? ""), x.data]));
      const named = (m: MailSpec) => `${m.from.replace(/<[^>]*>/g, "").trim()}, ${m.subject}`;
      // Ce que l'utilisateur a fait lui-même dans Gmail depuis la vue (ticket 29) : l'agent ne le refait pas.
      const archived = mails.filter((m) => state.get(mailKey(m))?.archived === true).map(named);
      const read = mails.filter((m) => state.get(mailKey(m))?.gmailRead === true && state.get(mailKey(m))?.archived !== true).map(named);
      return `${mails.length} mails : ${mails.slice(0, 5).map(named).join(" ; ")}.${archived.length ? ` Archivés dans Gmail par l'utilisateur : ${archived.join(" ; ")}.` : ""}${read.length ? ` Marqués comme lus dans Gmail par l'utilisateur : ${read.join(" ; ")}.` : ""}`;
    }
    case "agenda": {
      const p = (s.proposals as { start: string; title: string }[] | undefined) ?? [];
      return p.length ? `${p.length} créneau${p.length > 1 ? "x" : ""} proposé${p.length > 1 ? "s" : ""} : ${p.map((x) => x.start.replace("T", " à ")).join(", ")}.` : `Agenda « ${title} ».`;
    }
    case "research":
      return String(s.summary ?? title).replace(/\[\d+\]/g, "");
    case "person":
      return `Fiche de ${String(s.name ?? title)}${s.relation ? `, ${String(s.relation)}` : ""}.`;
    case "order":
      return `${title || String(s.merchant ?? "Commande")} : ${String(s.state ?? "")}.`;
    default:
      return title;
  }
}

// ---------------------------------------------------------------- « Écouter » (shared/speech.ts)

const DAYS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

/** « jeudi 13 novembre à 14 heures 30 » : une date à dire, à l'heure écrite par l'agent (sans fuseau). */
export function spokenDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(iso);
  if (!m) return iso;
  const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const date = `${DAYS[day.getDay()]} ${Number(m[3]) === 1 ? "premier" : Number(m[3])} ${MONTHS[Number(m[2]) - 1]}`;
  if (!m[4]) return date;
  const h = Number(m[4]);
  const min = Number(m[5]);
  return `${date} à ${h} heure${h > 1 ? "s" : ""}${min ? ` ${min}` : ""}`;
}

const few = (names: string[], n = 5) => (names.length > n ? `${names.slice(0, n).join(", ")}, et ${names.length - n} autres` : names.join(", "));
const STATES: Record<string, string> = { cart: "dans le panier", pending: "en attente de ton accord", confirmed: "validée", shipped: "expédiée", delivered: "livrée", cancelled: "annulée", refunded: "remboursée" };

/** La phrase d'un bloc de vue, pour « Écouter ». Jamais d'adresse, de numéro ni de lien. */
export function spokenView(language: string, body: string): string {
  const parsed = parseView(language, body);
  if (!parsed) return "";
  const s = parsed.spec as Record<string, unknown>;
  const t = parsed.title ? ` : ${parsed.title}` : "";
  const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
  switch (parsed.type) {
    case "list": {
      const items = list(s.items).map((i) => String(i.text));
      if (!items.length) return "J'ai mis la liste à jour.";
      return `Une liste${t}, ${items.length} chose${items.length > 1 ? "s" : ""} : ${few(items)}.`;
    }
    case "form":
      return `Il me faut quelques informations${t} : ${few(list(s.fields).map((f) => String(f.label)))}. Le formulaire est juste en dessous.`;
    case "ui":
      return String(s.summary || parsed.title || "");
    case "cards":
      return `${list(s.cards).length} fiches${t}.`;
    case "mail": {
      const mails = list(s.mails).map((m) => `${String(m.from).replace(/<[^>]*>|\S+@\S+/g, "").trim() || "un expéditeur"}, ${String(m.subject)}`);
      return `${mails.length} mail${mails.length > 1 ? "s" : ""} : ${few(mails, 4)}.`;
    }
    case "draft":
      return `Je t'ai préparé un mail${s.subject ? ` : ${String(s.subject)}` : ""}. Tu peux le retoucher avant de l'envoyer.`;
    case "agenda": {
      const p = list(s.proposals);
      if (p.length) return `Je te propose ${p.length} créneau${p.length > 1 ? "x" : ""} : ${p.map((x) => spokenDate(String(x.start))).join(", ")}.`;
      const ev = s.event as Record<string, unknown> | undefined;
      return ev ? `${String(ev.title || "Un rendez-vous")}, ${spokenDate(String(ev.start))}.` : `Ton agenda${t}.`;
    }
    case "reminders":
      return "Tes rappels sont juste en dessous.";
    case "research":
      return String(s.summary ?? "").replace(/\s*\[\d+\]/g, "");
    case "places":
      return `${list(s.places).length} lieu${list(s.places).length > 1 ? "x" : ""}${t} : ${few(list(s.places).map((p) => String(p.name)))}.`;
    case "trip":
      return `Le programme${t}, sur ${list(s.days).length} jour${list(s.days).length > 1 ? "s" : ""}.`;
    case "order": {
      const what = s.kind === "booking" ? "La réservation" : s.kind === "cancellation" ? "La résiliation" : "La commande";
      const total = typeof s.total === "number" ? `, ${String(s.total).replace(".", ",")} euros` : "";
      return `${what}${s.merchant ? ` ${String(s.merchant)}` : ""}${total}, ${STATES[String(s.state)] ?? String(s.state ?? "")}.`;
    }
    case "person":
      return `La fiche de ${String(s.name || "cette personne")}${s.relation ? `, ${String(s.relation)}` : ""}.`;
    case "files": {
      const n = list(s.files).length;
      const missing = Array.isArray(s.missing) ? (s.missing as string[]) : [];
      return `${n} fichier${n > 1 ? "s" : ""}${t}.${missing.length ? ` Il manque : ${few(missing)}.` : ""}`;
    }
    case "images":
      return `${list(s.images).length} image${list(s.images).length > 1 ? "s" : ""}${t}.`;
    case "app":
      return "Le résultat est juste en dessous.";
  }
}
