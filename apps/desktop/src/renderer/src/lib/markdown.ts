import type { Options } from "react-markdown";
import { fileName, hideEngine, splitPaths } from "@shared/paths";

type MdNode = { type: string; value?: string; children?: MdNode[] };
type Plugin = NonNullable<Options["remarkPlugins"]>[number];

/**
 * Extension Markdown pour tes messages : un retour à la ligne simple (Maj + Entrée) reste un retour à la ligne,
 * comme dans une messagerie, au lieu de se fondre dans le paragraphe.
 */
export const remarkBreaks: Plugin = () => (tree: MdNode) => {
  const walk = (node: MdNode): void => {
    if (!node.children) return;
    node.children = node.children.flatMap((child) => {
      if (child.type !== "text" || !child.value?.includes("\n")) {
        walk(child);
        return [child];
      }
      return child.value.split("\n").flatMap((line, i) => [...(i > 0 ? [{ type: "break" }] : []), ...(line ? [{ type: "text", value: line }] : [])]);
    });
  };
  walk(tree);
};

type DataNode = MdNode & { data?: Record<string, unknown> };

/**
 * Extension Markdown pour les réponses des agents : un chemin de fichier de leur ordinateur (dans le texte ou entre
 * accents graves) devient un `<span data-file="chemin">`, que la réponse affiche en pastille de téléchargement
 * (`FileChip`), au nom du fichier. Le chemin lui-même ne s'affiche jamais, ni le nom du moteur (`hideEngine`). À placer
 * après `remarkMentions`.
 */
export const remarkFiles: Plugin = () => (tree: MdNode) => {
  const chip = (path: string): DataNode => ({ type: "text", value: fileName(path), data: { hName: "span", hProperties: { dataFile: path } } });
  const walk = (node: DataNode): void => {
    if (!node.children || node.type === "link" || node.type === "linkReference") return;
    node.children = node.children.flatMap((child: DataNode) => {
      if (child.type === "inlineCode" && child.value) {
        child.value = hideEngine(child.value);
        const parts = splitPaths(child.value);
        return parts.length === 1 && typeof parts[0] !== "string" ? [chip(parts[0].path)] : [child];
      }
      if (child.type !== "text" || child.data || !child.value) {
        walk(child);
        return [child];
      }
      child.value = hideEngine(child.value);
      const parts = splitPaths(child.value);
      if (parts.every((part) => typeof part === "string")) return [child];
      return parts.map((part) => (typeof part === "string" ? { type: "text", value: part } : chip(part.path)));
    });
  };
  walk(tree);
};
