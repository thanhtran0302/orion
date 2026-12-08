/**
 * « Copier » une réponse (src/shared/copy.ts, ticket 47) : le Markdown, le texte simple et le tableau qui partent dans le
 * presse-papiers. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { copyMarkdown, dateText, markdownTable, numericColumns, plainText, previewText, tableHtml, tableTsv, viewMarkdown } from "../src/shared/copy.ts";

const fence = (language: string, body: unknown) => `\`\`\`${language}\n${typeof body === "string" ? body : JSON.stringify(body)}\n\`\`\``;

describe("la réponse en Markdown", () => {
  it("des fiches deviennent une liste, avec leurs liens", () => {
    const cards = {
      title: "Les mutuelles",
      cards: [
        { title: "Harmonie Mutuelle", price: "42 €/mois", badges: ["Dentaire bien remboursé", { text: "Sans délai", tone: "good" }], url: "https://www.harmonie-mutuelle.fr/offres", image: "https://x.fr/a.png" },
        { title: "MAAF", subtitle: "Formule Équilibre", details: ["Optique : 150 €"], note: "Moins bien pour les lunettes" },
      ],
    };
    assert.equal(
      copyMarkdown(`Voici :\n\n${fence("orion-cards", cards)}\n\nMon conseil : Harmonie.`),
      [
        "Voici :",
        "",
        "**Les mutuelles**",
        "",
        "- **Harmonie Mutuelle** — 42 €/mois · Dentaire bien remboursé · Sans délai · [Voir sur harmonie-mutuelle.fr](https://www.harmonie-mutuelle.fr/offres)",
        "- **MAAF** — Formule Équilibre",
        "  - Optique : 150 €",
        "  - Moins bien pour les lunettes",
        "",
        "Mon conseil : Harmonie.",
      ].join("\n"),
    );
  });

  it("un fichier donne son nom, jamais son emplacement", () => {
    const out = copyMarkdown(`C'est prêt.\n${fence("orion-file", { path: "/workspace/out/Comparatif mutuelles.pdf", name: "Comparatif mutuelles.pdf" })}`);
    assert.equal(out, "C'est prêt.\n\nFichier dans Orion : Comparatif mutuelles.pdf");
    assert.doesNotMatch(out, /workspace/);
    assert.equal(copyMarkdown(fence("orion-file", { path: "/srv/orion-travail/CV.pdf" })), "Fichier dans Orion : CV.pdf");
  });

  it("les cartes d'action disparaissent, et un bloc orion-… inconnu aussi", () => {
    const blocks = [
      fence("orion-agent", { name: "Léa", role: "Assistante" }),
      fence("orion-group", { name: "Vacances", members: [] }),
      fence("orion-agent-remove", { name: "Léa" }),
      fence("orion-connect", { app: "Gmail" }),
      fence("orion-screen", { task: "Connecte-toi." }),
      fence("orion-secret", { kind: "login", origin: "https://impots.gouv.fr", label: "Impôts" }),
      fence("orion-memory", { add: "Aime le thé" }),
      fence("orion-document", { id: "37ef", summary: "Notes" }),
      fence("orion-wait", { what: "la réponse de Paul" }),
      fence("orion-mission", { to: "Marc", mission: "Compare les devis." }),
      fence("orion-skill", { name: "Devis" }),
      fence("orion-lesson", { lecon: "HT d'abord" }),
      fence("orion-nouveau", { a: 1 }),
    ];
    assert.equal(copyMarkdown(`Début.\n${blocks.join("\n")}\nFin.`), "Début.\n\nFin.");
  });

  it("un bloc de code ordinaire reste tel quel", () => {
    const code = fence("bash", "ls -la ~/Téléchargements");
    assert.equal(copyMarkdown(`Lance ceci :\n\n${code}`), `Lance ceci :\n\n${code}`);
    assert.equal(copyMarkdown("```\nnon fermé"), "```\nnon fermé\n```");
  });

  it("plus aucun bloc d'Orion, ni accolade, dans le résultat", () => {
    const text = [
      "## Comparatif",
      fence("orion-cards", [{ title: "A", url: "https://a.fr" }]),
      fence("orion-list", { key: "valise", title: "Valise", items: [{ text: "Passeports", done: true }, { text: "Chargeurs" }] }),
      fence("orion-file", { path: "/workspace/a.pdf", name: "a.pdf" }),
      fence("orion-connect", { app: "Gmail" }),
    ].join("\n\n");
    const out = copyMarkdown(text, (language, body) => (language === "orion-list" ? viewMarkdown({ type: "list", title: "Valise", spec: JSON.parse(body) }, []) : null));
    assert.doesNotMatch(out, /```orion|[{}]/);
    assert.match(out, /- \[x\] Passeports\n- \[ \] Chargeurs/);
  });

  it("une liste réécrite ne se fond pas dans la liste qui la précède", () => {
    const out = copyMarkdown(`- Les prix sont pour deux adultes\n\n${fence("orion-cards", [{ title: "MAAF" }])}\n\n- Et ceci`);
    assert.equal(out, "- Les prix sont pour deux adultes\n\n<!-- -->\n\n- **MAAF**\n\n<!-- -->\n\n- Et ceci");
    assert.equal(plainText(out), "• Les prix sont pour deux adultes\n\n• MAAF\n\n• Et ceci");
  });

  it("une vue sans interface pour la lire disparaît plutôt que de montrer son JSON", () => {
    assert.equal(copyMarkdown(`Ta liste :\n${fence("orion-list", { key: "a", items: [{ text: "Pain" }] })}`), "Ta liste :");
  });
});

describe("les vues dans la copie", () => {
  it("une liste : les cases dans leur état du moment, groupe par groupe", () => {
    const items = [
      { id: "i1", data: { viewId: "v", by: "user", at: 2, text: "Chargeurs", done: false, order: 2, group: "Sac" } },
      { id: "i2", data: { viewId: "v", by: "user", at: 2, text: "Passeports", done: true, order: 1 } },
      { id: "i3", data: { viewId: "v", by: "user", at: 2, text: "Vieux", done: false, order: 3, removed: true } },
    ];
    assert.equal(viewMarkdown({ type: "list", title: "Valise", spec: { groups: ["Sac"] } }, items), "**Valise**\n\n- [x] Passeports\n\n**Sac**\n\n- [ ] Chargeurs");
  });

  it("un brouillon : À, Objet, puis le texte, retouché s'il l'a été", () => {
    const spec = { to: ["paul@exemple.fr"], subject: "Facture", body: "Bonjour Paul,\n\nVoici la facture.\nBien à toi,\nThanh" };
    assert.equal(viewMarkdown({ type: "draft", title: "Brouillon", spec, updatedAt: 1 }, []), "À : paul@exemple.fr\\\nObjet : Facture\n\nBonjour Paul,\n\nVoici la facture.\\\nBien à toi,\\\nThanh");
    const edited = [{ id: "v_draft", data: { viewId: "v", by: "user", at: 5, draft: { to: "marie@exemple.fr", cc: "", subject: "Re", body: "- Merci" } } }];
    assert.equal(viewMarkdown({ type: "draft", title: "", spec, updatedAt: 1 }, edited), "À : marie@exemple.fr\\\nObjet : Re\n\n\\- Merci");
  });

  it("une vue composée : ses chiffres, son texte et son tableau", () => {
    const spec = {
      summary: "Il fera beau.",
      body: {
        kind: "stack",
        children: [
          { kind: "row", children: [{ kind: "stat", label: "Maxi", value: "18 °C" }, { kind: "stat", label: "Pluie", value: "10 %" }] },
          { kind: "text", text: "Prends **une veste** le soir." },
          { kind: "table", columns: ["Jour", "Temp."], rows: [["Lundi", "18"], ["Mardi", "16"]] },
          { kind: "button", label: "Météo-France", open: "https://meteofrance.com" },
          { kind: "button", label: "Rappelle-moi", say: "Rappelle-moi" },
        ],
      },
    };
    assert.equal(
      viewMarkdown({ type: "ui", title: "Météo", spec }, []),
      "**Météo**\n\n- Maxi : **18 °C**\n- Pluie : **10 %**\n\nPrends **une veste** le soir.\n\n| Jour | Temp. |\n| --- | ---: |\n| Lundi | 18 |\n| Mardi | 16 |\n\n[Météo-France](https://meteofrance.com)",
    );
  });

  it("une recherche : son résumé et ses sources en liens", () => {
    const spec = { summary: "Le délai est de 3 mois [1].", points: [], sources: [{ n: 1, url: "https://www.service-public.fr/x", title: "Service public" }] };
    assert.equal(viewMarkdown({ type: "research", title: "Délai", spec }, []), "**Délai**\n\nLe délai est de 3 mois \\[1\\].\n\nSources :\n\n1. [Service public](https://www.service-public.fr/x)");
  });

  it("un créneau, une date : en toutes lettres", () => {
    const now = new Date(2026, 10, 6);
    assert.equal(dateText("2026-11-13T14:30", now), "vendredi 13 novembre, 14 h 30");
    assert.equal(dateText("2027-01-01", now), "vendredi 1er janvier 2027");
    assert.match(viewMarkdown({ type: "agenda", title: "", spec: { proposals: [{ start: "2026-11-13T14:00", end: "2026-11-13T15:00", title: "Dentiste" }] } }, []), /^- vendredi 13 novembre, 14 h – 15 h : \*\*Dentiste\*\*$/);
  });
});

describe("le texte simple", () => {
  it("ni ** ni #, les listes en « • », les liens écrits en entier", () => {
    const md = [
      "## Les mutuelles",
      "",
      "Le **moins cher** est *MAAF* : voir [Harmonie Mutuelle](https://www.harmonie-mutuelle.fr/offres) ou https://www.maaf.fr.",
      "",
      "- Dentaire : [harmonie-mutuelle.fr](https://harmonie-mutuelle.fr)",
      "- Écrire à [Paul](mailto:paul@exemple.fr)",
      "  - un détail",
      "1. Premier",
      "",
      "> **Mon conseil** : Harmonie.",
      "",
      "- [x] Passeports",
      "- [ ] Chargeurs",
    ].join("\n");
    const out = plainText(md);
    assert.doesNotMatch(out, /\*\*|#/);
    assert.equal(
      out,
      [
        "Les mutuelles",
        "",
        "Le moins cher est MAAF : voir Harmonie Mutuelle (https://www.harmonie-mutuelle.fr/offres) ou https://www.maaf.fr.",
        "",
        "• Dentaire : https://harmonie-mutuelle.fr",
        "• Écrire à Paul (paul@exemple.fr)",
        "  • un détail",
        "1. Premier",
        "",
        "Mon conseil : Harmonie.",
        "",
        "☑ Passeports",
        "☐ Chargeurs",
      ].join("\n"),
    );
  });

  it("un tableau : des tabulations entre les cases", () => {
    assert.equal(plainText("| Offre | Prix |\n|---|---:|\n| **Harmonie** | 42 € |\n| a \\| b | 38 € |"), "Offre\tPrix\nHarmonie\t42 €\na | b\t38 €");
  });

  it("le code reste tel quel, un signe échappé aussi", () => {
    assert.equal(plainText("Tape `**rien**` puis :\n\n```\nrm -rf *.tmp\n```\n\n1\\. pas une liste, 5 \\* 3"), "Tape **rien** puis :\n\nrm -rf *.tmp\n\n1. pas une liste, 5 * 3");
  });

  it("un nom de fichier avec des soulignés n'est pas mis en italique", () => {
    assert.equal(plainText("Fichier dans Orion : mon_fichier_final.pdf"), "Fichier dans Orion : mon_fichier_final.pdf");
  });
});

describe("copier un tableau", () => {
  it("tabulation et retour à la ligne dans une case deviennent une espace", () => {
    assert.equal(tableTsv([["Nom", "Note"], ["Harmonie\tMutuelle", "bien\nremboursé"]]), "Nom\tNote\nHarmonie Mutuelle\tbien remboursé");
  });

  it("une formule reste du texte ; un nombre et un numéro restent tels quels", () => {
    assert.equal(tableTsv([['=HYPERLINK("https://pirate.example")', "=1+1", "@SUM(A1)", "-chose", "+fort"]]), `'=HYPERLINK("https://pirate.example")\t'=1+1\t'@SUM(A1)\t'-chose\t'+fort`);
    assert.equal(tableTsv([["-12,5", "+33 6 12 34 56 78", "-5 %", "+12 €"]]), "-12,5\t+33 6 12 34 56 78\t-5 %\t+12 €");
  });

  it("le HTML est échappé, avec ses styles en ligne et ses liens https", () => {
    const out = tableHtml(["Nom", "Prix"], [[{ text: "<script>alert(1)</script>", href: "javascript:alert(1)" }, { text: "42 €" }], [{ text: "MAAF", href: "https://www.maaf.fr" }, { text: "=1+1" }]]);
    assert.doesNotMatch(out, /<script|javascript:/);
    assert.match(out, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(out, /<a href="https:\/\/www.maaf.fr">MAAF<\/a>/);
    assert.match(out, /<td style="[^"]*border:1px solid[^"]*">​=1\+1<\/td>/);
    assert.doesNotMatch(out, /<style/);
  });

  it("les colonnes de nombres", () => {
    assert.deepEqual(numericColumns([["Harmonie", "42 €/mois", "12,5 %", "oui"], ["MAAF", "1 200 €", "—", "non"]]), [false, true, true, false]);
    assert.equal(markdownTable(["Offre", "Prix"], [["A | B", "3"]]), "| Offre | Prix |\n| --- | ---: |\n| A \\| B | 3 |");
  });
});

describe("l'aperçu dans la liste des conversations", () => {
  it("sans gras, titres, puces ni citations", () => {
    assert.equal(previewText("## Rendez-vous\n\nJ'ai trouvé **mardi 17 à 16 h 30** chez le pédiatre.\n\n- Jules\n> à confirmer"), "Rendez-vous J'ai trouvé mardi 17 à 16 h 30 chez le pédiatre. Jules à confirmer");
  });
  it("un lien garde son texte, sans son adresse", () => {
    assert.equal(previewText("Les photos : [Gîte Les Marmottes](https://gite.fr/photos) et <https://gite.fr>"), "Les photos : Gîte Les Marmottes et https://gite.fr");
    assert.equal(previewText("[](https://www.gite.fr/a)"), "gite.fr");
  });
  it("sans les blocs, et un tableau en une ligne", () => {
    assert.equal(previewText(`Voici :\n${fence("orion-cards", { cards: [] })}\n| Assureur | Par an |\n|---|--:|\n| MAIF | 356 € |`), "Voici : Assureur · Par an MAIF · 356 €");
  });
  it("coupé à la longueur voulue, sans casser un émoji", () => {
    assert.equal(previewText("👍".repeat(5), 3), "👍👍👍");
    assert.equal(previewText("a ".repeat(100)).length, 90);
  });
});
