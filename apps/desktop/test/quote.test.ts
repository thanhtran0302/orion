/**
 * « Citer » (src/renderer/src/lib/richText.ts) : plusieurs passages cités dans un même message, chacun suivi de ta
 * réponse, partent en Markdown, tels que l'agent les lit et que ta bulle les montre. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { quoteBlock, toMarkdown } from "../src/renderer/src/lib/richText.ts";

const line = (text: string) => ({ type: "paragraph", content: text ? [{ type: "text", text }] : [] });

describe("citer des passages", () => {
  it("deux passages, une réponse sous chacun, en un seul message", () => {
    const doc = {
      type: "doc",
      content: [quoteBlock("Le train coûte 35 €."), line("Et en première ?"), quoteBlock("Départ à 8 h 12."), line("Plus tard, c'est possible ?")],
    };
    assert.equal(toMarkdown(doc), "> Le train coûte 35 €.\n\nEt en première ?\n\n> Départ à 8 h 12.\n\nPlus tard, c'est possible ?");
  });

  it("dans un groupe, le nom de l'auteur devant le passage", () => {
    assert.equal(toMarkdown({ type: "doc", content: [quoteBlock("Je m'en occupe.", "Léa"), line("Merci !")] }), "> **Léa** : Je m'en occupe.\n\nMerci !");
  });

  it("un passage sur plusieurs paragraphes reste une seule citation, sans lignes vides en trop", () => {
    const block = quoteBlock("Premier point.  \n\n\n\nSecond point.\n");
    assert.equal(toMarkdown({ type: "doc", content: [block] }), "> Premier point.\n>\n> Second point.");
  });

  it("un passage très long est coupé", () => {
    const text = toMarkdown({ type: "doc", content: [quoteBlock("a".repeat(2000))] });
    assert.ok(text.length < 1210);
    assert.ok(text.endsWith("…"));
  });
});
