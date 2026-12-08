/**
 * « Copier » une réponse (ticket 47) : ce qui part dans le presse-papiers. Une réponse s'écrit pour l'écran d'Orion
 * (Markdown, blocs ```orion-…``` en JSON) ; copiée, elle se colle ailleurs (Gmail, Notes, Pages, un SMS, un tableur)
 * sans accolades, sans emplacement de fichier, sans rien qui n'ait de sens que dans Orion.
 *
 * - `copyMarkdown` : la réponse en Markdown, ses blocs réécrits (des fiches deviennent une liste, un fichier son nom,
 *   une vue son contenu, une carte d'action rien). C'est « Copier en Markdown », et la source du HTML de « Copier »
 *   (renderer/src/lib/copy.tsx).
 * - `plainText` : la même en texte simple, pour ce qui ne prend que du texte (un SMS, le Terminal, un champ).
 * - `tableTsv`, `tableHtml` : « Copier le tableau », pour un tableur ou un mail.
 * - `viewMarkdown` : une vue dans la conversation (shared/views.ts) dans son état du moment, en Markdown.
 *
 * Comme speech.ts : rien n'est importé à l'exécution, les tests lisent ce fichier tel quel. Les chemins de fichiers sont
 * retirés avant, par l'appelant (`hidePaths`).
 */
import type { ViewItem } from "./views";

/**
 * Le Markdown d'un bloc de vue (```orion-list```, ```orion-ui```…), dans son état du moment : branché par l'interface,
 * qui connaît les vues vivantes. `null` : pas une vue (des fiches sans `key`), le bloc est réécrit ici.
 */
export type ViewCopy = (language: string, body: string) => string | null;

type Json = Record<string, unknown>;

const FENCE = /```([\w-]*)[^\n]*\n([\s\S]*?)(?:```|$)/g;

function json(text: string): Json | unknown[] | null {
  try {
    const data = JSON.parse(text) as unknown;
    return data && typeof data === "object" ? (data as Json | unknown[]) : null;
  } catch {
    return null; // encore en cours d'écriture
  }
}

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : typeof value === "number" && Number.isFinite(value) ? String(value) : "");
const obj = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const strs = (value: unknown): string[] => arr(value).map(str).filter(Boolean);
const https = (value: unknown): string => (typeof value === "string" && /^https:\/\/\S+$/i.test(value.trim()) ? value.trim() : "");

/** Un texte venu d'un bloc, dans du Markdown : ses signes ne mettent rien en forme, et il tient sur une ligne. */
export function escape(text: string): string {
  return text
    .replace(/\s*\n\s*/g, " ")
    .replace(/[\\`*[\]<>|]/g, "\\$&")
    .replace(/(^|\s)_|_(?=\s|$)/g, (m) => m.replace("_", "\\_"))
    .replace(/~~/g, "\\~\\~");
}

/** Une ligne de texte libre (le corps d'un brouillon) : en plus, ce qui ferait d'elle un titre, une liste ou une citation. */
function escapeLine(line: string): string {
  return escape(line)
    .replace(/^(\s*)([#>+-])(?=\s|$)/, "$1\\$2")
    .replace(/^(\s*\d+)([.)])(?=\s|$)/, "$1\\$2");
}

/** Des lignes qui restent des lignes une fois mises en forme (un saut de ligne simple). */
const lines = (list: string[]) => list.filter(Boolean).join("\\\n");

/** Une adresse dans un lien Markdown : sans espace ni parenthèse qui la couperait. */
const href = (url: string) => url.replace(/\s/g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
const link = (text: string, url: string) => `[${escape(text)}](${href(url)})`;

function host(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Le nom d'un fichier tiré de son chemin (ou de ce qu'en a laissé `hidePaths`) ; rien s'il n'a pas l'air d'un fichier. */
function baseName(path: string): string {
  const name = path.split("/").pop()?.trim() ?? "";
  return /\.[a-z0-9]{1,8}$/i.test(name) ? name : "";
}

const tidy = (markdown: string) => markdown.replace(/\n{3,}/g, "\n\n").trim();

// ---------------------------------------------------------------- La réponse en Markdown

/** Les vues dans la conversation (shared/views.ts) : leur langage de bloc. */
const VIEW = /^orion-(list|form|ui|mail|draft|agenda|reminders|research|places|trip|order|person|files|images|show)$/;

/**
 * La réponse en Markdown, ses blocs réécrits : des fiches deviennent une liste, un fichier son nom (jamais son
 * emplacement), une vue son contenu (`views`), les changements de l'agent Dev leurs fichiers (`views` aussi, qui connaît
 * l'état des projets), et les cartes d'action (créer un agent, connecter une application, le
 * coffre, « À toi de jouer », la mémoire…) ou un bloc `orion-…` inconnu disparaissent. Les autres blocs de code restent.
 */
export function copyMarkdown(markdown: string, views?: ViewCopy): string {
  const parts: { text: string; block?: true }[] = [];
  let last = 0;
  for (const match of markdown.matchAll(FENCE)) {
    const [whole, language = "", body = ""] = match;
    parts.push({ text: markdown.slice(last, match.index) });
    last = match.index + whole.length;
    if (!language.startsWith("orion-")) {
      parts.push({ text: /```\s*$/.test(whole) ? whole : `${whole.replace(/\n?$/, "\n")}\`\`\`` });
      continue;
    }
    const block =
      language === "orion-cards"
        ? (views?.(language, body) ?? cardsMarkdown(body))
        : language === "orion-file"
          ? fileMarkdown(body)
          : language === "orion-changes"
            ? (views?.(language, body) ?? changesMarkdown(body))
            : VIEW.test(language)
              ? (views?.(language, body) ?? "")
              : "";
    parts.push({ text: `\n\n${block.trim()}\n\n`, block: true });
  }
  parts.push({ text: markdown.slice(last) });
  // Une liste réécrite juste après (ou avant) une autre liste s'y fondrait : un commentaire les sépare, comme le prévoit
  // CommonMark. Invisible une fois mis en forme, retiré du texte simple.
  const listLine = /^\s*([-*+]|\d+[.)])\s/;
  let out = "";
  parts.forEach((part, i) => {
    const before = out.trimEnd().split("\n").at(-1) ?? "";
    const first = part.text.trimStart().split("\n")[0] ?? "";
    if ((part.block || parts[i - 1]?.block) && listLine.test(before) && listLine.test(first)) out += "\n\n<!-- -->\n\n";
    out += part.text;
  });
  return tidy(out);
}

/** Un fichier préparé par l'agent : son nom. */
function fileMarkdown(body: string): string {
  const data = obj(json(body));
  const name = str(data.name) || baseName(str(data.path));
  return name ? `Fichier dans Orion : ${escape(name)}` : "";
}

/**
 * Les changements de l'agent Dev dans un projet (bloc ```orion-changes```, shared/projects.ts), d'après l'état lu par
 * l'interface : « Changements dans Buy House : src/a.ts, src/b.ts ». Rien quand plus rien n'attend.
 */
export function changesCopy(name: string, files: readonly { path: string }[]): string {
  if (files.length === 0) return "";
  const shown = files.slice(0, 8).map((f) => escape(f.path));
  const more = files.length - shown.length;
  return `Changements dans ${escape(name)} : ${shown.join(", ")}${more > 0 ? `, et ${more} autre${more > 1 ? "s" : ""}` : ""}`;
}

/** Le même bloc, sans rien savoir du projet : son identifiant seul. */
function changesMarkdown(body: string): string {
  const data = obj(json(body));
  const id = str(data.projet) || str(data.project);
  return id ? `Changements dans le projet ${escape(id)}` : "";
}

/** Des fiches (```orion-cards```) : une liste, une fiche par ligne. */
function cardsMarkdown(body: string): string {
  const data = json(body);
  const cards = Array.isArray(data) ? data : arr((data as Json | null)?.cards);
  const title = Array.isArray(data) ? "" : str((data as Json | null)?.title);
  return [title && `**${escape(title)}**`, cardsList(cards)].filter(Boolean).join("\n\n");
}

/** « **Harmonie Mutuelle** — 42 €/mois · Dentaire bien remboursé · [Voir sur harmonie-mutuelle.fr](…) », puis ses détails. */
function cardsList(cards: unknown[]): string {
  return cards
    .map(obj)
    .filter((c) => str(c.title))
    .map((c) => {
      const badges = arr(c.badges).map((b) => (typeof b === "string" ? b.trim() : str(obj(b).text))).filter(Boolean);
      const url = https(c.url);
      const tail = [str(c.subtitle), str(c.price), ...badges].filter(Boolean).map(escape);
      if (url) tail.push(link(`Voir sur ${host(url)}`, url));
      const more = [...strs(c.details), str(c.note)].filter(Boolean).map((d) => `  - ${escape(d)}`);
      return [`- **${escape(str(c.title))}**${tail.length ? ` — ${tail.join(" · ")}` : ""}`, ...more].join("\n");
    })
    .join("\n");
}

// ---------------------------------------------------------------- Les vues, dans leur état du moment

/** Une vue (shared/views.ts, `View`), ou ce qu'en donne son bloc quand elle n'est pas encore rangée. */
export type ViewLike = { type: string; title: string; spec: Record<string, unknown>; updatedAt?: number };
export type ViewItems = { id: string; data: ViewItem }[];

const DAYS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

/** « 14 h », « 14 h 30 ». */
const hour = (h: string, m: string | undefined) => `${Number(h)} h${m && m !== "00" ? ` ${m}` : ""}`;

/**
 * Une date écrite par l'agent (`2026-11-13`, `2026-11-13T14:30`), en toutes lettres et sans « demain » : la copie se
 * relit plus tard, ailleurs. « jeudi 13 novembre, 14 h 30 » ; l'année quand ce n'est pas celle-ci.
 */
export function dateText(iso: string, now = new Date()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(iso);
  if (!m) return iso;
  const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const date = `${DAYS[day.getDay()]} ${Number(m[3]) === 1 ? "1er" : Number(m[3])} ${MONTHS[Number(m[2]) - 1]}${Number(m[1]) !== now.getFullYear() ? ` ${m[1]}` : ""}`;
  return m[4] ? `${date}, ${hour(m[4], m[5])}` : date;
}

/** Un créneau : « jeudi 13 novembre, 14 h – 15 h ». */
function slotText(start: string, end?: string, allDay?: boolean): string {
  const from = dateText(allDay ? start.slice(0, 10) : start);
  const e = end ? /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}))?/.exec(end) : null;
  if (!e || allDay) return from;
  return e[1] === start.slice(0, 10) && e[2] ? `${from} – ${hour(e[2], e[3])}` : `${from} – ${dateText(e[0])}`;
}

function money(n: unknown, currency: unknown): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "";
  const code = typeof currency === "string" && /^[A-Z]{3}$/.test(currency) ? currency : "EUR";
  return new Intl.NumberFormat("fr-FR", { style: "currency", currency: code }).format(n).replace(/[  ]/g, " ");
}

/** Une ligne de tableau Markdown : ses cases, sans barre ni retour à la ligne qui la couperaient. */
const tableRow = (cells: string[]) => `| ${cells.map((c) => escape(c) || " ").join(" | ")} |`;

/** Un tableau en Markdown (une vue composée, une recherche) ; les colonnes de nombres alignées à droite. */
export function markdownTable(columns: string[], rows: string[][]): string {
  const width = Math.max(columns.length, ...rows.map((r) => r.length));
  if (!width) return "";
  const pad = (r: string[]) => Array.from({ length: width }, (_, i) => r[i] ?? "");
  const numeric = numericColumns(rows.map(pad));
  return [tableRow(pad(columns)), `|${numeric.map((n) => (n ? " ---: " : " --- ")).join("|")}|`, ...rows.map((r) => tableRow(pad(r)))].join("\n");
}

/** Le dernier état d'un élément de la vue (`…_values`, `…_draft`). */
const stored = (items: ViewItems, suffix: string): Json | undefined => items.find((x) => x.id.endsWith(suffix))?.data as Json | undefined;

/** Une vue en Markdown, dans son état du moment (les cases cochées, le brouillon retouché, les valeurs choisies). */
export function viewMarkdown(view: ViewLike, items: ViewItems): string {
  const s = view.spec;
  const title = view.title ? `**${escape(view.title)}**` : "";
  const join = (...blocks: string[]) => blocks.filter(Boolean).join("\n\n");
  const bullets = (list: string[]) =>
    list
      .filter(Boolean)
      .map((x) => `- ${x}`)
      .join("\n");
  switch (view.type) {
    case "list":
      return join(title, listMarkdown(items, arr(s.items), strs(s.groups)));
    case "cards":
      return join(title, cardsList(arr(s.cards)));
    case "draft": {
      const mine = stored(items, "_draft");
      const draft = mine && Number(mine.at ?? 0) > (view.updatedAt ?? 0) && mine.draft ? obj(mine.draft) : null;
      const to = draft ? str(draft.to) : strs(s.to).join(", ");
      const cc = draft ? str(draft.cc) : strs(s.cc).join(", ");
      const subject = draft ? str(draft.subject) : str(s.subject);
      const body = draft ? String(draft.body ?? "") : String(s.body ?? "");
      const head = lines([`À : ${escape(to)}`, cc && `Cc : ${escape(cc)}`, `Objet : ${escape(subject)}`]);
      const paragraphs = body
        .trim()
        .split(/\n\s*\n/)
        .map((p) => lines(p.split("\n").map((l) => escapeLine(l.trimEnd()))));
      return join(head, ...paragraphs);
    }
    case "ui": {
      const values = obj(stored(items, "_values")?.values);
      const out: string[] = [];
      brickMarkdown(obj(s.body), values, out);
      return join(title, out.length ? mergeLists(out) : escape(str(s.summary)));
    }
    case "research": {
      const points = arr(s.points)
        .map(obj)
        .map((p) => {
          const refs = arr(p.sources)
            .filter((n) => typeof n === "number")
            .map((n) => `[${n}]`)
            .join("");
          return `${str(p.title) ? `**${escape(str(p.title))}** : ` : ""}${escape(str(p.text))}${refs ? ` ${refs}` : ""}`;
        });
      const table = obj(s.table);
      const sources = arr(s.sources)
        .map(obj)
        .filter((x) => https(x.url))
        .map((x, i) => `${typeof x.n === "number" ? x.n : i + 1}. ${link(str(x.title) || host(https(x.url)), https(x.url))}`);
      return join(
        title || (str(s.question) ? `**${escape(str(s.question))}**` : ""),
        escape(str(s.summary)),
        bullets(points),
        strs(table.columns).length ? markdownTable(strs(table.columns), arr(table.rows).map((r) => arr(r).map(str))) : "",
        sources.length ? `Sources :\n\n${sources.join("\n")}` : "",
      );
    }
    case "agenda": {
      const slot = (x: unknown) => {
        const e = obj(x);
        const what = [str(e.title) && `**${escape(str(e.title))}**`, str(e.where) && escape(str(e.where)), escape(strs(e.people).join(", "))].filter(Boolean).join(" · ");
        return str(e.start) ? `${slotText(str(e.start), str(e.end) || undefined, e.allDay === true)}${what ? ` : ${what}` : ""}` : "";
      };
      const move = obj(s.move);
      const proposals = arr(s.proposals).map(slot);
      const events = arr(s.events).map(slot);
      return join(
        title,
        s.event ? slot(s.event) : "",
        str(move.start) && str(obj(move.to).start) ? `Déplacer ${slot(move)} → ${slotText(str(obj(move.to).start), str(obj(move.to).end) || undefined)}` : "",
        proposals.length ? `${events.length ? "Créneaux proposés :\n\n" : ""}${bullets(proposals)}` : "",
        bullets(events),
      );
    }
    case "places": {
      const places = arr(s.places)
        .map(obj)
        .map((p) => {
          const badges = arr(p.badges)
            .map((b) => str(obj(b).text))
            .filter(Boolean);
          const tail = [str(p.address), str(p.note), ...badges].filter(Boolean).map(escape);
          if (https(p.url)) tail.push(link(`Voir sur ${host(https(p.url))}`, https(p.url)));
          return str(p.name) ? `**${escape(str(p.name))}**${tail.length ? ` — ${tail.join(" · ")}` : ""}` : "";
        });
      return join(title, bullets(places));
    }
    case "trip": {
      const days = arr(s.days)
        .map(obj)
        .map((d) => {
          const steps = arr(d.steps)
            .map(obj)
            .map((x) => {
              const tail = [str(x.place), str(x.duration), str(x.note)].filter(Boolean).map(escape);
              if (https(x.url)) tail.push(link(host(https(x.url)), https(x.url)));
              return `${str(x.time) ? `${escape(str(x.time))} — ` : ""}**${escape(str(x.title))}**${tail.length ? ` · ${tail.join(" · ")}` : ""}`;
            });
          const day = [str(d.label), str(d.date) && dateText(str(d.date))].filter(Boolean).map(escape).join(", ");
          return join(day && `**${day}**`, bullets(steps));
        });
      return join(title, ...days);
    }
    case "order": {
      const what = s.kind === "booking" ? "Réservation" : s.kind === "cancellation" ? "Résiliation" : "Commande";
      const states: Record<string, string> = { cart: "dans le panier", pending: "en attente de ton accord", confirmed: "validée", shipped: "expédiée", delivered: "livrée", cancelled: "annulée", refunded: "remboursée" };
      const state = states[str(s.state)];
      const tracking = obj(s.tracking);
      const order = arr(s.lines)
        .map(obj)
        .map((l) => {
          const q = typeof l.quantity === "number" && l.quantity !== 1 ? `${l.quantity} × ` : "";
          const price = money(l.price, s.currency);
          return `${q}${escape(str(l.label))}${price ? ` — ${price}` : ""}`;
        });
      if (typeof s.shipping === "number") order.push(`Livraison : ${s.shipping === 0 ? "offerte" : money(s.shipping, s.currency)}`);
      if (typeof s.total === "number") order.push(`**Total : ${money(s.total, s.currency)}**`);
      const followed = [str(tracking.carrier), str(tracking.number)].filter(Boolean).map(escape).join(" ");
      const facts = lines([
        `${what}${str(s.merchant) ? ` ${escape(str(s.merchant))}` : ""}${state ? ` : ${state}` : ""}`,
        str(s.date) && `Date : ${dateText(str(s.date))}`,
        str(s.place) && `Lieu : ${escape(str(s.place))}`,
        str(s.reference) && `Référence : ${escape(str(s.reference))}`,
        str(s.expected) && `${s.kind === "order" || !s.kind ? "Livraison prévue" : "Prévu"} : ${dateText(str(s.expected))}`,
        (followed || https(tracking.url)) && `Suivi : ${[followed, https(tracking.url) && link("suivre le colis", https(tracking.url))].filter(Boolean).join(" ")}`,
      ]);
      return join(title, facts, bullets(order), bullets(strs(s.details).map(escape)), https(s.url) ? link(`Voir sur ${host(https(s.url))}`, https(s.url)) : "");
    }
    case "person": {
      const emails = strs(s.emails).map((e) => (/^[^\s@<>()[\]]+@[^\s@<>()[\]]+$/.test(e) ? `[${escape(e)}](mailto:${e})` : escape(e)));
      return join(
        lines([
          `**${escape(str(s.name) || view.title)}**${str(s.relation) ? ` — ${escape(str(s.relation))}` : ""}`,
          str(s.company) && escape(str(s.company)),
          strs(s.phones).length ? `Téléphone : ${escape(strs(s.phones).join(", "))}` : "",
          emails.length ? `Mail : ${emails.join(", ")}` : "",
          str(s.address) && `Adresse : ${escape(str(s.address))}`,
          str(s.birthday) && `Anniversaire : ${dateText(str(s.birthday)).replace(/ \d{4}$/, "")}`,
          https(s.url) ? link(host(https(s.url)), https(s.url)) : "",
        ]),
        bullets(strs(s.notes).map(escape)),
      );
    }
    case "files": {
      const files = arr(s.files)
        .map(obj)
        .map((f) => {
          const name = str(f.name) || baseName(str(f.path)) || str(f.source);
          const note = [str(f.size), str(f.note)].filter(Boolean).map(escape).join(" · ");
          const url = https(f.url);
          const shown = url ? link(name || host(url), url) : name ? `Fichier dans Orion : ${escape(name)}` : "";
          return shown && `${shown}${note ? ` · ${note}` : ""}`;
        });
      const missing = strs(s.missing);
      return join(title, bullets(files), missing.length ? `Il manque : ${escape(missing.join(", "))}` : "");
    }
    case "images": {
      const images = arr(s.images)
        .map(obj)
        .map((im) => {
          const src = https(im.src);
          if (src) return `![${escape(str(im.alt))}](${href(src)})`;
          const name = baseName(str(im.path));
          return name ? `Image dans Orion : ${escape(name)}` : "";
        });
      return join(title, ...images);
    }
    case "mail": {
      const mails = arr(s.mails)
        .map(obj)
        .map((m) => {
          const subject = https(m.url) ? link(str(m.subject) || "(sans objet)", https(m.url)) : escape(str(m.subject) || "(sans objet)");
          return `**${escape(str(m.from))}** — ${subject}${str(m.at) ? ` (${dateText(str(m.at))})` : ""}`;
        });
      return join(title, bullets(mails));
    }
    case "form": {
      // Un formulaire ne se copie qu'une fois rempli : avant, ce n'est qu'une demande, qui n'a de sens que dans Orion.
      const v = stored(items, "_values");
      if (!v?.submittedAt) return "";
      const values = obj(v.values);
      const filled = arr(s.fields)
        .map(obj)
        .flatMap((f) => {
          const value = values[str(f.id)];
          const shown = Array.isArray(value) ? value.map(str).filter(Boolean).join(", ") : value === true ? "oui" : value === false ? "non" : str(value);
          return shown ? [`${escape(str(f.label))} : ${escape(shown)}`] : [];
        });
      return join(title, bullets(filled));
    }
    default:
      // Les rappels (ils ne vivent que dans Orion), un résultat d'application déjà résolu par l'appelant.
      return "";
  }
}

/** Une liste à cocher : les cases dans leur état du moment, groupe par groupe. */
function listMarkdown(items: ViewItems, fallback: unknown[], groups: string[]): string {
  const live = items
    .filter((x) => x.data && !x.data.removed && typeof x.data.text === "string")
    .map((x) => x.data as Json)
    .sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0));
  const entries = (live.length ? live : fallback.map(obj)).filter((e) => str(e.text));
  const line = (e: Json) => {
    const tail = [str(e.due) && dateText(str(e.due)), str(e.who), str(e.note)].filter(Boolean).map(escape);
    return `- [${e.done === true ? "x" : " "}] ${escape(str(e.text))}${tail.length ? ` (${tail.join(", ")})` : ""}`;
  };
  const named = [...groups, ...new Set(entries.map((e) => str(e.group)).filter((g) => g && !groups.includes(g)))];
  const loose = entries.filter((e) => !named.includes(str(e.group)));
  const blocks = [loose.map(line).join("\n")];
  for (const group of named) {
    const inGroup = entries.filter((e) => str(e.group) === group);
    if (inGroup.length) blocks.push(`**${escape(group)}**\n\n${inGroup.map(line).join("\n")}`);
  }
  return blocks.filter(Boolean).join("\n\n");
}

/** Les briques d'une vue composée (ticket 33) : ses chiffres, son texte, ses tableaux, ses listes et ce qui a été choisi. */
function brickMarkdown(b: Json, values: Json, out: string[]): void {
  const children = (list: unknown) => arr(list).forEach((c) => brickMarkdown(obj(c), values, out));
  const id = str(b.id);
  const value = id && id in values ? values[id] : b.value;
  const label = escape(str(b.label));
  const named = (text: string) => `- ${label ? `${label} : ` : ""}${text}`;
  switch (b.kind) {
    case "stack":
    case "row":
    case "grid":
      return children(b.children);
    case "section":
    case "disclosure":
      if (str(b.title)) out.push(`**${escape(str(b.title))}**`);
      return children(b.children);
    case "tabs":
      for (const tab of arr(b.tabs).map(obj)) {
        if (str(tab.label)) out.push(`**${escape(str(tab.label))}**`);
        children(tab.children);
      }
      return;
    case "text":
      // Le texte d'une vue est déjà du Markdown (Compose.tsx l'affiche ainsi).
      if (str(b.text)) out.push(str(b.text));
      return;
    case "quote":
      if (str(b.text)) out.push(`> ${escape(str(b.text))}${str(b.source) ? `\\\n> — ${escape(str(b.source))}` : ""}`);
      return;
    case "code":
      if (str(b.text)) out.push(`\`\`\`\n${String(b.text).replace(/```/g, "ˋˋˋ")}\n\`\`\``);
      return;
    case "stat":
      if (str(b.value)) out.push(named(`**${escape(str(b.value))}**${str(b.change) ? ` (${escape(str(b.change))})` : ""}`));
      return;
    case "badge":
      if (str(b.text)) out.push(escape(str(b.text)));
      return;
    case "icon":
      if (label) out.push(label);
      return;
    case "image":
      if (https(b.src)) out.push(`![${escape(str(b.alt))}](${href(https(b.src))})`);
      return;
    case "progress":
      out.push(named(`${Math.round(Number(b.value ?? 0) * 100)} %`));
      return;
    case "list": {
      const list = strs(b.items).map(escape);
      if (list.length) out.push(list.map((x, i) => (b.ordered === true ? `${i + 1}. ${x}` : `- ${x}`)).join("\n"));
      return;
    }
    case "table": {
      if (strs(b.columns).length || arr(b.rows).length) out.push(markdownTable(strs(b.columns), arr(b.rows).map((r) => arr(r).map(str))));
      return;
    }
    case "chart": {
      const x = strs(b.x);
      const series = arr(b.series).map(obj);
      const unit = str(b.unit) ? ` ${str(b.unit)}` : "";
      const n = Math.max(0, ...series.map((sr) => arr(sr.values).length));
      const value = (sr: Json, i: number) => {
        const v = arr(sr.values)[i];
        return typeof v === "number" ? `${String(v).replace(".", ",")}${unit}` : "";
      };
      const rows = Array.from({ length: n }, (_, i) => [x[i] ?? String(i + 1), ...series.map((sr) => value(sr, i))]);
      if (n) out.push(markdownTable(["", ...series.map((sr, k) => str(sr.name) || (series.length > 1 ? `Série ${k + 1}` : "Valeur"))], rows));
      return;
    }
    case "timeline": {
      const steps = arr(b.items)
        .map(obj)
        .filter((t) => str(t.title));
      if (steps.length) out.push(steps.map((t) => `- ${str(t.when) ? `${escape(str(t.when))} — ` : ""}**${escape(str(t.title))}**${str(t.text) ? ` : ${escape(str(t.text))}` : ""}`).join("\n"));
      return;
    }
    case "button":
      // Seul un bouton qui ouvre un lien garde un sens hors d'Orion.
      if (https(b.open)) out.push(link(str(b.label) || host(https(b.open)), https(b.open)));
      return;
    case "choice": {
      const chosen = Array.isArray(value) ? value.map(str).filter(Boolean) : str(value) ? [str(value)] : [];
      if (chosen.length) out.push(named(escape(chosen.join(", "))));
      return;
    }
    case "checkbox":
      if (label) out.push(`- [${value === true ? "x" : " "}] ${label}`);
      return;
    case "toggle":
      if (label) out.push(named(value === true ? "oui" : "non"));
      return;
    case "field":
    case "slider":
      if (str(value)) out.push(named(`${escape(str(value))}${b.kind === "slider" && str(b.unit) ? ` ${escape(str(b.unit))}` : ""}`));
      return;
    case "rating":
      if (typeof value === "number" && value > 0) out.push(named(`${value} sur ${Number(b.max ?? 5)}`));
      return;
  }
}

/** Des lignes de liste qui se suivent forment une seule liste (sans ligne vide entre elles). */
function mergeLists(blocks: string[]): string {
  const isList = (b: string | undefined) => !!b && /^(- |\d+\. )/.test(b) && !b.includes("\n\n");
  return blocks.reduce((all, b, i) => all + (i === 0 ? "" : isList(b) && isList(blocks[i - 1]) ? "\n" : "\n\n") + b, "");
}

// ---------------------------------------------------------------- Le texte simple

const ESCAPED = /\\([!-/:-@[-`{-~])/g;
/** Un signe échappé (`\*`) reste tel quel jusqu'au bout : on le range hors de portée des règles, puis on le rend. */
const hold = (c: string) => String.fromCharCode(0xe000 + c.charCodeAt(0));
const release = (text: string) => text.replace(/[-]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xe000));

function emphasis(text: string): string {
  return text
    .replace(/(\*\*|__)(?=\S)([^]*?\S)\1/g, "$2")
    .replace(/\*(?=\S)([^*]*?\S)\*/g, "$1")
    .replace(/(^|[^\p{L}\p{N}_])_(?=\S)([^_]*?\S)_(?![\p{L}\p{N}_])/gu, "$1$2")
    .replace(/~~(?=\S)([^]*?\S)~~/g, "$1");
}

/** Un lien en texte simple : « texte (adresse) », ou l'adresse seule quand le texte la répète. */
function linkPlain(label: string, url: string, image = false): string {
  const text = release(emphasis(label.trim()));
  if (/^mailto:/i.test(url)) {
    const address = url.slice(7);
    return !text || text === address ? address : `${text} (${address})`;
  }
  if (!/^https?:\/\//i.test(url) || (image && !/^https:/i.test(url))) return text;
  const bare = url.replace(/^https?:\/\//i, "").replace(/\/$/, "");
  return !text || text === url || text.replace(/\/$/, "") === bare || text === host(url) ? url : `${text} (${url})`;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Un lien réduit à son texte (l'aperçu dans la liste) : l'adresse, ou son site, seulement quand il n'a pas de texte. */
function linkLabel(label: string, url: string): string {
  const text = release(emphasis(label.trim()));
  if (text) return text;
  if (/^mailto:/i.test(url)) return url.slice(7);
  return /^https?:\/\//i.test(url) ? host(url) : "";
}

/** Une ligne en texte simple : sans signes de mise en forme, chaque lien écrit en entier (`labels` : son texte seul). */
function inlinePlain(text: string, labels = false): string {
  const kept: string[] = [];
  const keep = (value: string) => `${kept.push(value) - 1}`;
  const s = text
    .replace(ESCAPED, (_, c: string) => hold(c))
    .replace(/(`+)(?!`)([^]*?[^`])\1(?!`)/g, (_, _ticks: string, code: string) => keep(release(code.trim())))
    .replace(/!\[([^\]]*)\]\(\s*<?([^)\s>]*)>?(?:\s+"[^"]*")?\s*\)/g, (_, alt: string, src: string) => keep(labels ? release(emphasis(alt.trim())) : linkPlain(alt, src, true)))
    .replace(/\[([^\]]*)\]\(\s*<?([^)\s>]*)>?(?:\s+"[^"]*")?\s*\)/g, (_, label: string, url: string) => keep(labels ? linkLabel(label, url) : linkPlain(label, url)))
    .replace(/<((?:https?:\/\/|mailto:)[^>\s]+)>/gi, (_, url: string) => keep(url.replace(/^mailto:/i, "")))
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<!--[^]*?-->/g, "")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, name: string) => ENTITIES[name] ?? "");
  return release(emphasis(s).replace(/(\d+)/g, (_, i: string) => kept[Number(i)] ?? ""));
}

const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** Les cases d'une ligne de tableau Markdown (une barre échappée reste dans sa case). */
function tableCells(line: string, labels = false): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => inlinePlain(cell, labels).trim());
}

/**
 * La réponse (déjà passée par `copyMarkdown`) en texte simple : les titres en lignes, sans `**` ni `#`, les listes en
 * « • », les cases à cocher en ☑ et ☐, chaque lien « texte (adresse) », une ligne de tableau = ses cases séparées par
 * des tabulations (le collage dans un tableur marche aussi). Le code reste tel quel.
 */
export function plainText(markdown: string): string {
  const out: string[] = [];
  const text = (part: string) => {
    for (const raw of part.split("\n")) {
      if (TABLE_ROW.test(raw)) {
        if (!TABLE_RULE.test(raw)) out.push(tableCells(raw).join("\t"));
        continue;
      }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(raw) || /^\s*=+\s*$/.test(raw)) {
        out.push("");
        continue;
      }
      const line = raw
        .replace(/^(\s*>\s?)+/, "")
        .replace(/^\s{0,3}#{1,6}\s+/, "")
        .replace(/\s+#+\s*$/, "")
        .replace(/^(\s*)[-*+]\s+\[([ xX])\]\s+/, (_, indent: string, mark: string) => `${indent}${mark === " " ? "☐" : "☑"} `)
        .replace(/^(\s*)[-*+]\s+/, "$1• ")
        .replace(/(\\| {2,})$/, "");
      out.push(inlinePlain(line));
    }
  };
  let last = 0;
  for (const match of markdown.matchAll(FENCE)) {
    text(markdown.slice(last, match.index));
    out.push((match[2] ?? "").replace(/\n$/, ""));
    last = match.index + match[0].length;
  }
  text(markdown.slice(last));
  return out
    .join("\n")
    .replace(/ +$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * L'aperçu d'un message dans la liste des conversations : une ligne de texte simple, `max` caractères au plus. Sans les
 * blocs (cartes, vues, code : ils s'affichent en cartes), sans signes de mise en forme (`**`, `#`, `>`, puces), chaque
 * lien réduit à son texte, les cases d'un tableau séparées par « · ».
 */
export function previewText(markdown: string, max = 90): string {
  const parts: string[] = [];
  for (const raw of markdown.replace(FENCE, "\n").split("\n")) {
    if (TABLE_ROW.test(raw)) {
      if (!TABLE_RULE.test(raw)) parts.push(tableCells(raw, true).join(" · "));
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(raw)) continue;
    const line = raw
      .replace(/^(\s*>\s?)+/, "")
      .replace(/^\s{0,3}#{1,6}\s+/, "")
      .replace(/\s+#+\s*$/, "")
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "");
    parts.push(inlinePlain(line, true));
  }
  return [...parts.join(" ").replace(/\s+/g, " ").trim()].slice(0, max).join("");
}

// ---------------------------------------------------------------- « Copier le tableau »

/** Une case d'un tableau tel qu'il est affiché : son texte, et son lien s'il en a un. */
export type TableCell = { text: string; href?: string };

/** Un nombre, un montant, un pourcentage : « -12,5 », « 1 200 € », « 42 €/mois », « 12 % ». */
const NUMBER = /^[+\-−]?\s?[€$£]?\s?\d[\d\s  .,]*(\s?(%|€|\$|£|[kKM]€))?(\s?\/\s?\p{L}{1,6})?$/u;
/** Un numéro de téléphone écrit à l'international : « +33 6 12 34 56 78 ». */
const PHONE = /^\+\d[\d\s ().-]{5,}$/;
/** Une case vide, ou presque : elle ne dit pas si sa colonne est faite de nombres. */
const BLANK = /^(|[-–—?]|n\/a)$/i;

export const isNumber = (text: string) => NUMBER.test(text.trim()) || PHONE.test(text.trim());

/** Une case qui commence comme une formule de tableur (`=`, `+`, `-`, `@`) sans être un nombre ni un numéro. */
export const looksLikeFormula = (text: string) => /^[=+\-@]/.test(text.trim()) && !isNumber(text);

/** Les colonnes faites de nombres (au moins un, et rien d'autre qu'une case vide ou un tiret) : alignées à droite. */
export function numericColumns(rows: string[][]): boolean[] {
  const width = Math.max(0, ...rows.map((r) => r.length));
  return Array.from({ length: width }, (_, i) => {
    const column = rows.map((r) => (r[i] ?? "").trim()).filter((c) => !BLANK.test(c));
    return column.length > 0 && column.every(isNumber);
  });
}

/**
 * Le tableau pour un tableur : une ligne par ligne, des tabulations entre les cases. Une tabulation ou un retour à la
 * ligne dans une case devient une espace. Une case qui ressemble à une formule (`=1+1`, `=HYPERLINK(…)`) reçoit une
 * apostrophe devant : le tableur la garde en texte, rien ne s'y calcule sans toi. Un nombre (« -12,5 ») ou un numéro
 * (« +33 6 12 34 56 78 ») reste tel quel.
 */
export function tableTsv(rows: string[][]): string {
  return rows
    .map((r) =>
      r
        .map((cell) => cell.replace(/[\t\r\n]+/g, " ").trim())
        .map((cell) => (looksLikeFormula(cell) ? `'${cell}` : cell))
        .join("\t"),
    )
    .join("\n");
}

const html = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const CELL = "border:1px solid #d5d8de;padding:6px 10px;vertical-align:top;";

/**
 * Le tableau en HTML, pour un mail, Notes ou un tableur : échappé, avec ses styles en ligne (Gmail retire les `<style>`),
 * des liens http(s) seulement. Une case qui ressemble à une formule commence par une espace sans largeur : invisible
 * dans un mail, elle reste du texte dans un tableur qui préfère le HTML au texte.
 */
export function tableHtml(head: string[], rows: TableCell[][]): string {
  const numeric = numericColumns(rows.map((r) => r.map((c) => c.text)));
  const cell = (tag: "th" | "td", c: TableCell, i: number) => {
    const text = html(c.text.replace(/\s+/g, " ").trim());
    const safe = looksLikeFormula(c.text) ? `​${text}` : text;
    const content = c.href && /^https?:\/\/[^\s"<>]+$/i.test(c.href) ? `<a href="${html(c.href)}">${safe}</a>` : safe;
    const style = `${CELL}text-align:${numeric[i] ? "right" : "left"};${tag === "th" ? "background:#f1f3f6;font-weight:600;" : ""}`;
    return `<${tag} style="${style}">${content}</${tag}>`;
  };
  const header = head.length ? `<thead><tr>${head.map((h, i) => cell("th", { text: h }, i)).join("")}</tr></thead>` : "";
  return `<table style="border-collapse:collapse;font-size:14px;">${header}<tbody>${rows.map((r) => `<tr>${r.map((c, i) => cell("td", c, i)).join("")}</tr>`).join("")}</tbody></table>`;
}
