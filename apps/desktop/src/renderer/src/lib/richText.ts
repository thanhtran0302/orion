import type { JSONContent } from "@tiptap/core";

/**
 * Le champ de saisie (TipTap) en Markdown : c'est ce texte qui part à l'agent et qui s'affiche dans ta bulle.
 * Deux paragraphes qui se suivent (Maj + Entrée) sont séparés par un simple retour à la ligne : la bulle l'affiche
 * comme tel (voir `remarkBreaks`). Les @mentions redeviennent « @Prénom ».
 */
export function toMarkdown(doc: JSONContent): string {
  return blocks(doc.content ?? []).trim();
}

function blocks(nodes: JSONContent[]): string {
  return nodes
    .map((node, i) => {
      const previous = nodes[i - 1];
      const separator = !previous ? "" : previous.type === "paragraph" && node.type === "paragraph" ? "\n" : "\n\n";
      return separator + block(node);
    })
    .join("");
}

function block(node: JSONContent): string {
  const children = node.content ?? [];
  switch (node.type) {
    case "bulletList":
      return children.map((item) => indent(blocks(item.content ?? []), "- ", "  ")).join("\n");
    case "orderedList": {
      const start = typeof node.attrs?.start === "number" ? node.attrs.start : 1;
      return children.map((item, i) => indent(blocks(item.content ?? []), `${start + i}. `, "   ")).join("\n");
    }
    case "blockquote":
      return blocks(children)
        .split("\n")
        .map((line) => (line ? `> ${line}` : ">"))
        .join("\n");
    case "codeBlock":
      return "```" + (node.attrs?.language ?? "") + "\n" + children.map((c) => c.text ?? "").join("") + "\n```";
    default:
      return inline(children);
  }
}

/** Un passage cité trop long est coupé : la citation sert à dire de quoi on parle, l'agent a le reste dans sa session. */
const QUOTE_MAX = 1200;

/**
 * Un passage cité (« Citer »), pour le champ de saisie : une citation, une ligne par paragraphe, le nom de son auteur
 * en gras devant la première (dans un groupe). Elle part en `> **Léa** : …`.
 */
export function quoteBlock(text: string, author?: string): JSONContent {
  const clean = text.replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const cut = clean.length > QUOTE_MAX ? `${clean.slice(0, QUOTE_MAX).trimEnd()}…` : clean;
  const paragraphs: JSONContent[] = cut.split("\n").map((line) => ({ type: "paragraph", content: line ? [{ type: "text", text: line }] : [] }));
  if (author) paragraphs[0].content = [{ type: "text", text: author, marks: [{ type: "bold" }] }, { type: "text", text: " : " }, ...(paragraphs[0].content ?? [])];
  return { type: "blockquote", content: paragraphs };
}

/** Première ligne après le préfixe (« - », « 1. »), les suivantes en retrait. */
function indent(text: string, first: string, rest: string): string {
  return text
    .split("\n")
    .map((line, i) => (i === 0 ? first + line : line ? rest + line : ""))
    .join("\n");
}

function inline(nodes: JSONContent[]): string {
  return nodes
    .map((node) => {
      if (node.type === "hardBreak") return "\n";
      if (node.type === "mention") return `@${node.attrs?.label ?? node.attrs?.id ?? ""}`;
      return node.type === "text" ? marked(node.text ?? "", node.marks ?? []) : "";
    })
    .join("");
}

/** Marques Markdown, de l'intérieur vers l'extérieur. */
const WRAP: [string, string][] = [
  ["strike", "~~"],
  ["italic", "*"],
  ["bold", "**"],
];

function marked(text: string, marks: NonNullable<JSONContent["marks"]>): string {
  const has = (type: string) => marks.some((m) => m.type === type);
  let out = has("code") ? wrap(text, text.includes("`") ? "`` " : "`", text.includes("`") ? " ``" : "`") : text;
  if (!has("code")) for (const [mark, sign] of WRAP) if (has(mark)) out = wrap(out, sign, sign);
  // Lien : [texte](adresse), ou l'adresse seule si c'est aussi le texte.
  const href = marks.find((m) => m.type === "link")?.attrs?.href;
  if (typeof href === "string" && href) out = text.trim() === href ? href : `[${out}](${href})`;
  return out;
}

/** Entoure le texte en laissant ses espaces de bord à l'extérieur : « **gras** », jamais « **gras ** ». */
function wrap(text: string, open: string, close: string): string {
  const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text) ?? ["", "", text, ""];
  return core ? `${lead}${open}${core}${close}${trail}` : text;
}
