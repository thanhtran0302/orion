/**
 * « Copier » une réponse (ticket 47), côté interface : le presse-papiers reçoit la réponse mise en forme (HTML, pour
 * Gmail, Mail, Notes, Pages, Docs, Notion, Slack) et en texte propre (pour un SMS, le Terminal, un champ). Le Markdown et
 * le texte viennent de shared/copy.ts ; ici, le HTML, et les vues dans leur état du moment.
 *
 * Le HTML est fabriqué par l'app à partir du Markdown, jamais repris de l'agent : `react-markdown` n'interprète pas le
 * HTML qu'il écrit, les liens sont en http(s) ou mailto, les images en https, aucune classe ni bouton de l'app. Il est
 * dessiné par React dans un élément détaché (`createRoot`), plutôt que par `react-dom/server`, qui ajouterait environ
 * 200 Ko au build pour la même chose.
 */
import { useContext, useMemo, type CSSProperties, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { copyMarkdown, looksLikeFormula, plainText, viewMarkdown, type ViewCopy, type ViewItems } from "@shared/copy";
import { hidePaths } from "@shared/paths";
import type { ViewsSnapshot } from "@shared/types";
import { parseView, viewId } from "@shared/views";
import { useConversationId, ViewsContext } from "./views";
import { changesCopier } from "./projects";

/** Ce qui part dans le presse-papiers : le texte, et la même chose mise en forme si on l'a. */
export type Clip = { text: string; html?: string };

/** Par le processus principal : le presse-papiers du navigateur peut refuser (fenêtre sans focus, permissions). */
export async function copy(content: string | Clip): Promise<boolean> {
  const clip = typeof content === "string" ? { text: content } : content;
  if (!clip.text.trim()) return false;
  try {
    if (typeof window.orion?.copy === "function") await window.orion.copy(clip.html ? clip : clip.text);
    else if (clip.html && typeof ClipboardItem !== "undefined")
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob([clip.text], { type: "text/plain" }), "text/html": new Blob([clip.html], { type: "text/html" }) })]);
    else await navigator.clipboard.writeText(clip.text);
    return true;
  } catch {
    return false;
  }
}

/** Les vues d'une conversation, dans leur état du moment : les cases cochées, le brouillon retouché, les valeurs choisies. */
export function viewsCopier(snapshot: ViewsSnapshot, conversationId: string | null): ViewCopy {
  const itemsOf = (id: string): ViewItems => (snapshot.items[id] ?? []).filter((x) => !x.data.removed);
  return (language, body) => {
    // Les changements de l'agent Dev : ses fichiers, d'après le dernier état des projets (lib/projects.ts).
    if (language === "orion-changes") return changesCopier(body);
    const parsed = parseView(language, body);
    // Des fiches sans `key` (pas une vue) : shared/copy.ts les réécrit ; un bloc illisible : rien.
    if (!parsed) return language === "orion-cards" ? null : "";
    if (parsed.type === "app") {
      const live = parsed.showId ? snapshot.views[parsed.showId] : undefined;
      return live ? hidePaths(viewMarkdown(live, itemsOf(live.id))) : "";
    }
    // Un bloc qui ne fait que modifier une liste : une ligne discrète à l'écran (« Liste mise à jour »), rien à copier.
    if (parsed.type === "list" && parsed.edit && !((parsed.spec.items as unknown[] | undefined) ?? []).length) return "";
    const id = conversationId ? viewId(conversationId, parsed.key) : undefined;
    const live = id ? snapshot.views[id] : undefined;
    return hidePaths(live && id ? viewMarkdown(live, itemsOf(id)) : viewMarkdown(parsed, []));
  };
}

/** La réponse à copier : en Markdown (blocs réécrits, sans chemin de fichier), en HTML et en texte simple. */
export function contentToCopy(text: string, views?: ViewCopy): { text: string; html: string; markdown: string } {
  const markdown = copyMarkdown(hidePaths(text), views);
  return { markdown, html: markdown ? htmlOf(markdown) : "", text: plainText(markdown) };
}

/** Le Markdown en HTML, dessiné par React hors de l'écran. */
function htmlOf(markdown: string): string {
  const box = document.createElement("div");
  const root = createRoot(box);
  try {
    flushSync(() =>
      root.render(
        <Markdown remarkPlugins={[remarkGfm]} components={COPY}>
          {markdown}
        </Markdown>,
      ),
    );
    return box.innerHTML;
  } finally {
    root.unmount();
  }
}

const CELL: CSSProperties = { border: "1px solid #d5d8de", padding: "6px 10px", verticalAlign: "top", textAlign: "left" };
const MONO = "ui-monospace, Menlo, Consolas, monospace";

/** Une case qui ressemble à une formule : une espace sans largeur devant, pour qu'un tableur la garde en texte. */
function cellText(children: ReactNode): ReactNode {
  const list = Array.isArray(children) ? children : [children];
  return typeof list[0] === "string" && looksLikeFormula(list[0]) ? ["​", ...list] : children;
}

/** Les éléments du HTML copié : des styles en ligne (Gmail retire les `<style>`), aucune classe de l'app. */
const COPY: Components = {
  a: ({ href, children }) => (href && /^(https?:|mailto:)/i.test(href) ? <a href={href}>{children}</a> : <>{children}</>),
  img: ({ src, alt }) => (typeof src === "string" && /^https:\/\//i.test(src) ? <img src={src} alt={alt ?? ""} style={{ maxWidth: "100%" }} /> : null),
  table: ({ children }) => <table style={{ borderCollapse: "collapse", margin: "8px 0" }}>{children}</table>,
  th: ({ children, style }) => <th style={{ ...CELL, background: "#f1f3f6", fontWeight: 600, ...style }}>{cellText(children)}</th>,
  td: ({ children, style }) => <td style={{ ...CELL, ...style }}>{cellText(children)}</td>,
  blockquote: ({ children }) => <blockquote style={{ margin: "8px 0", padding: "4px 12px", borderLeft: "3px solid #8ea6ea", background: "#f2f5fd" }}>{children}</blockquote>,
  pre: ({ children }) => <pre style={{ background: "#f4f5f7", padding: "8px 12px", borderRadius: 6, whiteSpace: "pre-wrap", fontFamily: MONO, fontSize: 13 }}>{children}</pre>,
  code: ({ children }) => <code style={{ fontFamily: MONO }}>{children}</code>,
  // Une liste à cocher : ☑ et ☐, plutôt que des cases que Gmail retire.
  ul: ({ children, className }) => <ul style={className?.includes("contains-task-list") ? { listStyle: "none", paddingLeft: 0 } : undefined}>{children}</ul>,
  ol: ({ children, start }) => <ol start={start}>{children}</ol>,
  li: ({ children }) => <li>{children}</li>,
  input: ({ checked }) => <>{checked ? "☑" : "☐"}</>,
};

/** Pour les boutons et les menus : copier une réponse mise en forme, ou en Markdown, avec les vues de la conversation. */
export function useCopy(): { rich: (text: string) => Promise<boolean>; markdown: (text: string) => Promise<boolean> } {
  const snapshot = useContext(ViewsContext);
  const conversationId = useConversationId();
  return useMemo(() => {
    const views = viewsCopier(snapshot, conversationId);
    return {
      rich: (text) => {
        const content = contentToCopy(text, views);
        return copy({ text: content.text, html: content.html });
      },
      markdown: (text) => copy(copyMarkdown(hidePaths(text), views)),
    };
  }, [snapshot, conversationId]);
}
