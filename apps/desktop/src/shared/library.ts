/**
 * La bibliothèque d'un agent ou d'un groupe (ticket 48) : tout ce qu'il t'a donné dans ses conversations, au même
 * endroit. Les fichiers qu'il a préparés ou téléchargés, les images, les liens (une fois chacun), tes documents passés
 * par ses conversations, et les vues épinglées.
 *
 * Tout se calcule sur l'appareil, à partir de ce qui y est déjà (les messages, les vues, la liste des documents), même
 * hors ligne. Seules les épingles voyagent : une fiche `libraryPin` par épingle (main/library.ts).
 *
 * Ce fichier n'importe rien à l'exécution, les tests le lisent tel quel : `splitPaths` et `isShareable`
 * (shared/paths.ts), `parseView` et `stableHash` (shared/views.ts) sont passés par l'appelant (`LibraryTools`).
 */
import type { PathPart } from "./paths";
import type { ChatMessage, Conversation, UserDocument } from "./types";
import type { Parsed, View } from "./views";

export type LibraryKind = "file" | "image" | "link" | "document" | "view";

/** Qui possède la bibliothèque : un agent (toutes ses réponses), ou un groupe (toute la conversation). */
export type LibraryOwner = { agentId: string } | { groupId: string };

export type LibraryItem = {
  /** stableHash(genre + "\n" + chemin, adresse, id du document ou de la vue) : la même sur tous les appareils. */
  key: string;
  kind: LibraryKind;
  /** Le nom du fichier, le texte du lien, le nom du document, le titre de la vue. Jamais un chemin. */
  title: string;
  /** Un lien, une image trouvée : le site (« caf.fr »). */
  site?: string;
  /** Un fichier de l'agent : pour le télécharger, jamais affiché. */
  path?: string;
  /** Le profil dédié de l'agent qui l'a donné (`ChatMessage.profile`), pour le télécharger chez lui. */
  profile?: string;
  url?: string;
  documentId?: string;
  viewId?: string;
  /** Une vue : sa sorte (`list`, `research`…), pour la dire (« Liste »). */
  viewType?: string;
  /** L'agent qui l'a donné ; absent : toi (un document envoyé). */
  by?: string;
  /** La dernière fois qu'il est apparu : la conversation (et son titre, pour la ligne et la recherche), le message. */
  conversationId: string;
  conversationTitle?: string;
  messageId: string;
  at: number;
  /** Combien de réponses l'ont donné. */
  count: number;
};

/** Une épingle (fiche `libraryPin`, `parent` = l'agent ou le groupe). Une épingle vaut pour une seule bibliothèque. */
export type LibraryPin = { owner: LibraryOwner; key: string; kind: LibraryKind; title: string; pinnedAt: number };

/** Ce que la bibliothèque renvoie à l'interface : les éléments, et les clés épinglées (seulement celles qui y sont). */
export type Library = { items: LibraryItem[]; pins: string[] };

export type LibraryTools = {
  splitPaths: (text: string) => PathPart[];
  isShareable: (path: string) => boolean;
  parseView: (language: string, json: string) => Parsed | null;
  stableHash: (text: string) => string;
};

/** L'agent maître (`MASTER_ID`, shared/types.ts) : il répond aussi dans les conversations libres, sans agent. */
const MASTER = "orion";
const MAX_ITEMS = 2000;
const MAX_TITLE = 200;

export const ownerIdOf = (owner: LibraryOwner): string => ("agentId" in owner ? owner.agentId : owner.groupId);

/** L'identifiant de la fiche d'une épingle : le même sur le Mac, l'iPhone et l'iPad. */
export const pinIdOf = (owner: LibraryOwner, key: string, stableHash: (text: string) => string): string => `lp_${stableHash(`${ownerIdOf(owner)}\n${key}`)}`;

/**
 * Les épingles qui peuvent partir au service : aucune s'il n'annonce pas `library` dans ses `features`. Il refuserait
 * tout l'envoi pour une sorte qu'il ne connaît pas (apps/sync/src/server.ts, validChanges) ; elles restent sur l'appareil.
 */
export const pinsToSend = <T>(pins: T[], features: string[]): T[] => (features.includes("library") ? pins : []);

// ---------------------------------------------------------------- Petits outils

/** Un titre sur une ligne, 200 caractères au plus. */
function clip(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > MAX_TITLE ? `${one.slice(0, MAX_TITLE - 1)}…` : one;
}

const baseName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;
const IMAGE = /\.(png|jpe?g|gif|webp|heic|svg)$/i;
/** Le texte d'un lien, sans la mise en forme Markdown. */
const plainText = (text: string) => text.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/[*_`~]+/g, "").trim();

/** Une adresse qu'on peut ouvrir dans le navigateur : http(s) (https seulement pour une image), sans identifiant. */
function webUrl(raw: unknown, httpsOnly = false): URL | null {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "https:" && (httpsOnly || url.protocol !== "http:")) return null;
    return url.username || url.password || !url.hostname ? null : url;
  } catch {
    return null;
  }
}

const siteOf = (url: URL) => url.hostname.replace(/^www\./, "");

/** La même page, d'une réponse à l'autre : sans le protocole, l'ancre, la barre finale ni les traceurs. */
function pageOf(url: URL): string {
  const copy = new URL(url.href);
  for (const name of [...copy.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$|mc_eid$)/i.test(name)) copy.searchParams.delete(name);
  return `${siteOf(copy)}${copy.pathname.replace(/\/+$/, "")}${copy.search}`;
}

/** Une adresse nue s'arrête avant la ponctuation qui la suit (et avant une parenthèse fermante qu'elle n'a pas ouverte). */
function trimUrl(raw: string): string {
  let url = raw;
  for (;;) {
    const next = url.replace(/[.,;:!?»…'"]+$/, "");
    const closing = /[)\]]$/.test(next) && (next.split("(").length < next.split(")").length || next.split("[").length < next.split("]").length);
    url = closing ? next.slice(0, -1) : next;
    if (!closing) return url;
  }
}

function json(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null; // bloc encore en cours d'écriture, ou mal formé
  }
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

// ---------------------------------------------------------------- Les éléments d'un message

type Found = Omit<LibraryItem, "key" | "conversationId" | "messageId" | "at" | "count">;

/** Un bloc de code jusqu'à sa fin (ou la fin du message, s'il n'est pas fermé) ; le texte autour, à part. */
const FENCE = /```([\w-]*)[^\n]*\n([\s\S]*?)(?:```|$)/g;
const IMAGE_MD = /!\[([^\]]*)\]\(\s*<?((?:[^()\s<>]|\([^()\s]*\))+)>?(?:\s+"[^"]*")?\s*\)/g;
const LINK_MD = /\[([^\]]+)\]\(\s*<?((?:[^()\s<>]|\([^()\s]*\))+)>?(?:\s+"[^"]*")?\s*\)/g;
const AUTOLINK = /<(https?:\/\/[^\s<>]+)>/gi;
const BARE = /\bhttps?:\/\/[^\s<>"'`]+/gi;
const INLINE_CODE = /`([^`\n]+)`/g;

/**
 * Ce qu'un message donne : pour une réponse finie, les fichiers (bloc ```orion-file```, ```orion-files```, chemins
 * écrits dans le texte), les images, les liens (texte, fiches, sources d'une recherche) et les documents dont elle
 * parle ; pour un message de l'utilisateur, ses pièces jointes gardées dans ses documents. Un élément au plus une fois
 * par message. Rien dans un bloc de code ordinaire, ni de lien qui ne soit pas http(s).
 */
export function itemsOf(conversationId: string, message: ChatMessage, tools: LibraryTools): LibraryItem[] {
  const found: Found[] = [];
  if (message.role === "user") {
    for (const a of message.attachments ?? []) if (a.documentId) found.push({ kind: "document", documentId: a.documentId, title: clip(a.name) });
  } else if ((message.status === undefined || message.status === "done" || message.status === "stopped") && message.text.trim()) {
    const own = { ...(message.agentId ? { by: message.agentId } : {}), ...(message.profile ? { profile: message.profile } : {}) };
    const file = (path: string, name?: string) => {
      if (!tools.isShareable(path)) return;
      found.push({ kind: IMAGE.test(path) ? "image" : "file", path, title: clip(baseName(name || path)), ...own });
    };
    const link = (raw: unknown, title?: string) => {
      const url = webUrl(raw);
      if (url) found.push({ kind: "link", url: url.href, site: siteOf(url), title: clip(title || "") || siteOf(url), ...own });
    };
    const image = (raw: unknown, alt?: string, site?: string) => {
      const url = webUrl(raw, true);
      if (!url) return;
      let name = baseName(url.pathname);
      try {
        name = decodeURIComponent(name);
      } catch {
        /* nom illisible : tel quel */
      }
      found.push({ kind: "image", url: url.href, site: site || siteOf(url), title: clip(alt || name || "") || siteOf(url), ...own });
    };
    const document = (id: unknown) => {
      if (typeof id === "string" && /^[\w-]{1,120}$/.test(id)) found.push({ kind: "document", documentId: id, title: "", ...own });
    };

    let last = 0;
    const text: string[] = [];
    for (const match of message.text.matchAll(FENCE)) {
      text.push(message.text.slice(last, match.index));
      last = match.index + match[0].length;
      const [, language, body] = match;
      switch (language) {
        case "orion-file": {
          const f = obj(json(body));
          if (str(f.path)) file(str(f.path), str(f.name));
          break;
        }
        case "orion-files":
          for (const f of (tools.parseView(language, body)?.spec.files as Record<string, unknown>[] | undefined) ?? []) {
            if (str(f.document)) document(str(f.document));
            else if (str(f.path)) file(str(f.path), str(f.name));
            else if (f.url) link(f.url, str(f.name));
          }
          break;
        case "orion-images":
          for (const im of (tools.parseView(language, body)?.spec.images as Record<string, unknown>[] | undefined) ?? []) {
            const page = webUrl(im.page);
            if (im.src) image(im.src, str(im.alt), str(im.site) || (page ? siteOf(page) : undefined));
            else if (str(im.path)) file(str(im.path));
          }
          break;
        case "orion-cards": {
          // Des fiches avec ou sans `key` (celles d'avant restent un bloc figé, Cards.tsx) : leurs liens https.
          const data = json(body);
          const cards = Array.isArray(data) ? data : Array.isArray(obj(data).cards) ? (obj(data).cards as unknown[]) : [];
          for (const c of cards.slice(0, 60)) if (webUrl(obj(c).url, true)) link(obj(c).url, str(obj(c).title));
          break;
        }
        case "orion-research":
          for (const s of (tools.parseView(language, body)?.spec.sources as Record<string, unknown>[] | undefined) ?? []) link(s.url, str(s.title));
          break;
        case "orion-document": {
          const data = json(body);
          for (const d of (Array.isArray(data) ? data : [data]).slice(0, 20)) document(obj(d).id);
          break;
        }
      }
    }
    text.push(message.text.slice(last));

    for (const part of text) {
      const paths: string[] = [];
      // Un chemin seul entre accents graves devient une pastille, comme dans la réponse (remarkFiles, lib/markdown.ts) ;
      // un passage de code n'a pas de lien.
      let rest = part.replace(INLINE_CODE, (_all, code: string) => {
        const parts = tools.splitPaths(code.trim());
        if (parts.length === 1 && typeof parts[0] !== "string") paths.push(parts[0].path);
        return " ";
      });
      rest = rest.replace(IMAGE_MD, (_all, alt: string, src: string) => {
        image(src, plainText(alt));
        return " ";
      });
      rest = rest.replace(LINK_MD, (_all, label: string, href: string) => {
        // Un lien vers un fichier de l'agent : la pastille de téléchargement (Link, MessageItem.tsx).
        if (/^(\/|~\/)/.test(href)) paths.push(href);
        else {
          const shown = plainText(label);
          // Une adresse écrite en entier s'affiche comme le nom du site.
          link(href, shown === href || shown === href.replace(/^https?:\/\//, "") ? undefined : shown);
        }
        return ` ${label} `;
      });
      rest = rest.replace(AUTOLINK, (_all, href: string) => {
        link(href);
        return " ";
      });
      rest = rest.replace(BARE, (raw) => {
        const href = trimUrl(raw);
        link(href);
        return ` ${raw.slice(href.length)}`;
      });
      for (const p of tools.splitPaths(rest)) if (typeof p !== "string") paths.push(p.path);
      for (const path of paths) file(path);
    }
  }

  const out = new Map<string, LibraryItem>();
  for (const f of found) {
    const id = f.kind === "document" ? f.documentId : (f.path ?? (f.url ? pageOf(new URL(f.url)) : ""));
    if (!id) continue;
    const key = tools.stableHash(`${f.kind}\n${id}`);
    const seen = out.get(key);
    if (!seen) out.set(key, { ...f, key, conversationId, messageId: message.id, at: message.createdAt, count: 1 });
    else if (plain(seen) && !plain(f)) seen.title = f.title;
  }
  return [...out.values()];
}

/** Un titre tiré de l'adresse ou du chemin (le nom du fichier, le site) : un nom donné par l'agent l'emporte. */
const plain = (item: Pick<LibraryItem, "title" | "path" | "site">) =>
  !item.title || (item.path !== undefined && item.title === baseName(item.path)) || (item.site !== undefined && item.title === item.site);

// ---------------------------------------------------------------- La bibliothèque

/**
 * La bibliothèque d'un agent : ses réponses dans toutes les conversations (directes, groupes et fils de mission), et
 * les documents passés par ses conversations directes. Orion y a aussi les conversations libres. Celle d'un groupe :
 * toute sa conversation, chaque élément avec l'agent qui l'a donné (`by`).
 *
 * Un élément revenu plusieurs fois n'y est qu'une fois (`count`), à sa dernière apparition. Un document n'y est que
 * s'il existe encore ; une vue, seulement épinglée dans sa conversation. Le plus récent d'abord, 2 000 au plus.
 * `read` : `itemsOf`, ou sa version gardée en mémoire (main/library.ts).
 */
export function libraryOf(
  owner: LibraryOwner,
  conversations: Conversation[],
  views: (View & { id: string })[],
  documents: Pick<UserDocument, "id" | "name" | "addedAt" | "source">[],
  tools: LibraryTools,
  read: (conversationId: string, message: ChatMessage) => LibraryItem[] = (id, message) => itemsOf(id, message, tools),
): LibraryItem[] {
  const agentId = "agentId" in owner ? owner.agentId : null;
  const groupId = "groupId" in owner ? owner.groupId : null;
  const docs = new Map(documents.map((d) => [d.id, d]));
  const byId = new Map(conversations.map((c) => [c.id, c]));
  const merged = new Map<string, LibraryItem>();
  const counted = new Set<string>();

  const add = (item: LibraryItem) => {
    const once = `${item.key}\n${item.messageId}`;
    const old = merged.get(item.key);
    if (!old) {
      merged.set(item.key, { ...item, count: 1 });
      counted.add(once);
      return;
    }
    if (!counted.has(once)) {
      old.count += 1;
      counted.add(once);
    }
    if (item.at >= old.at) Object.assign(old, { ...item, title: plain(item) && !plain(old) ? old.title : item.title, count: old.count });
    else if (plain(old) && !plain(item)) old.title = item.title;
  };

  /** Qui a écrit une réponse : l'agent du message ; sans lui, celui de la conversation directe, ou Orion (conversation libre). */
  const speaker = (c: Conversation, agent?: string) => agent ?? (c.kind === "direct" ? (c.agentIds[0] ?? MASTER) : undefined);
  /** Les conversations directes de l'agent (et les conversations libres, pour Orion), ou le groupe. */
  const mine = (c: Conversation) => (groupId !== null ? c.id === groupId : c.kind === "direct" && speaker(c) === agentId);

  for (const c of conversations) {
    const own = mine(c);
    if (groupId !== null && !own) continue;
    for (const m of c.messages) {
      const by = m.role === "assistant" ? speaker(c, m.agentId) : undefined;
      if (m.role === "assistant" ? agentId !== null && by !== agentId : !own) continue;
      for (const found of read(c.id, m)) {
        const item: LibraryItem = { ...found, conversationTitle: c.title, ...(by ? { by } : {}) };
        if (item.kind === "document") {
          const doc = item.documentId ? docs.get(item.documentId) : undefined;
          if (!doc) continue;
          item.title = clip(doc.name);
        }
        add(item);
      }
    }
  }

  // Un document arrivé avec un message de ces conversations (`source`), même sans pièce jointe dans ce message.
  for (const d of documents) {
    const c = d.source ? byId.get(d.source.conversationId) : undefined;
    if (!c || !d.source || !mine(c)) continue;
    add({ key: tools.stableHash(`document\n${d.id}`), kind: "document", documentId: d.id, title: clip(d.name), conversationId: c.id, conversationTitle: c.title, messageId: d.source.messageId, at: d.addedAt, count: 1 });
  }

  // Les vues épinglées dans ces conversations : la sienne, pour un agent ; toutes celles du groupe.
  for (const v of views) {
    const c = byId.get(v.conversationId);
    if (!v.pinned || !c) continue;
    const by = speaker(c, v.agentId);
    if (groupId !== null ? c.id !== groupId : by !== agentId) continue;
    add({
      key: tools.stableHash(`view\n${v.id}`),
      kind: "view",
      title: clip(v.title),
      viewId: v.id,
      viewType: v.type,
      ...(by ? { by } : {}),
      conversationId: c.id,
      conversationTitle: c.title,
      messageId: v.lastMessageId,
      at: v.updatedAt,
      count: 1,
    });
  }

  return [...merged.values()].sort((a, b) => b.at - a.at).slice(0, MAX_ITEMS);
}
