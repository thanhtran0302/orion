/**
 * « Écouter » une réponse (src/shared/speech.ts, ticket 23) : ce que la voix dit, et en quels morceaux. Lancer avec
 * `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cleanVoice, defaultVoice, followUp, frenchVoices, matchVoice, speakOptions, spokenText, utterances, voiceLabel, voiceQuality } from "../src/shared/speech.ts";
import type { SpeechVoice } from "../src/shared/types.ts";

const fence = (language: string, body: unknown) => `\`\`\`${language}\n${typeof body === "string" ? body : JSON.stringify(body)}\n\`\`\``;

describe("ce que la voix dit d'une réponse", () => {
  it("un tableau : l'en-tête une fois, puis chaque ligne", () => {
    const text = [
      "Voici les trois offres :",
      "",
      "| Offre | Prix | Remarque |",
      "|---|---:|---|",
      "| **Harmonie** | 42 €/mois | dentaire bien remboursé |",
      "| MAAF | 38 € | moins bien pour les lunettes |",
      "",
      "Mon conseil : Harmonie.",
    ].join("\n");
    assert.equal(
      spokenText(text),
      "Voici les trois offres : Offre, Prix, Remarque. Harmonie : 42 € par mois, dentaire bien remboursé. MAAF : 38 €, moins bien pour les lunettes. Mon conseil : Harmonie.",
    );
  });

  it("des fiches : leur nombre, les deux premières, et ce qui reste", () => {
    const cards = [
      { title: "Harmonie", price: "42 €" },
      { title: "MAAF", price: "38 €", url: "https://www.maaf.fr" },
      { title: "Alan" },
    ];
    assert.equal(spokenText(fence("orion-cards", { cards })), "J'ai mis trois fiches dans la conversation : Harmonie, 42 € ; MAAF, 38 € ; et une autre.");
    assert.equal(spokenText(fence("orion-cards", [...cards, { title: "Luko" }])), "J'ai mis quatre fiches dans la conversation : Harmonie, 42 € ; MAAF, 38 € ; et deux autres.");
    assert.equal(spokenText(fence("orion-cards", [{ title: "Harmonie" }])), "J'ai mis une fiche dans la conversation : Harmonie.");
  });

  it("les liens se disent par leur texte, une adresse nue devient « un lien »", () => {
    assert.equal(spokenText("Réserve sur [SNCF Connect](https://www.sncf-connect.com/billet). Sinon : https://www.ouigo.com/fr"), "Réserve sur SNCF Connect. Sinon : un lien.");
  });

  it("un bloc de code n'est pas lu", () => {
    assert.equal(spokenText(`Lance ceci :\n${fence("bash", "rm -rf ~/Téléchargements/*.tmp")}\nC'est tout.`), "Lance ceci : Je t'ai mis un passage à copier. C'est tout.");
  });

  it("un emoji seul ne dit rien, ni les symboles de Markdown", () => {
    assert.equal(spokenText("🎉"), "");
    assert.equal(spokenText("## Bilan 🎉\n\n- **Fait** : le mail à Paul ✅\n- *Reste* : la facture"), "Bilan. Fait : le mail à Paul. Reste : la facture.");
  });

  it("une mention se dit par le prénom", () => {
    assert.equal(spokenText("@Léa, tu prends la suite ? Merci @Paul."), "Léa, tu prends la suite ? Merci Paul.");
  });

  it("les blocs d'Orion : une phrase, ou rien", () => {
    assert.equal(spokenText(fence("orion-file", { path: "/srv/orion-travail/CV Thanh Tran.pdf", name: "CV Thanh Tran.pdf" })), "Le document « CV Thanh Tran » est prêt.");
    assert.equal(spokenText(fence("orion-screen", { task: "Connecte-toi à ton compte Leboncoin." })), "À toi de jouer : Connecte-toi à ton compte Leboncoin.");
    assert.equal(spokenText(fence("orion-secret", { kind: "login", origin: "https://cfspart.impots.gouv.fr", label: "Impôts" })), "Range tes identifiants d'Impôts dans ton coffre, juste en dessous.");
    assert.equal(spokenText(fence("orion-mission", { to: "Marc", mission: "Compare les devis." })), "Je confie une mission à Marc.");
    assert.equal(spokenText(fence("orion-lesson", { erreur: "J'ai donné le TTC.", pourquoi: "Tu factures en HT.", lecon: "Pour un devis, je donne d'abord le HT." })), "Je te propose de retenir une leçon : Pour un devis, je donne d'abord le HT.");
    assert.equal(spokenText(fence("orion-secret", { kind: "login", origin: "https://particulier.edf.fr", label: "EDF" })), "Range tes identifiants d'EDF dans ton coffre, juste en dessous.");
    assert.equal(spokenText(fence("orion-secret", { kind: "login", origin: "https://www.ameli.fr", label: "Ameli" })), "Range tes identifiants d'Ameli dans ton coffre, juste en dessous.");
    assert.equal(spokenText(fence("orion-secret", { kind: "login", origin: "https://www.leboncoin.fr", label: "Leboncoin" })), "Range tes identifiants de Leboncoin dans ton coffre, juste en dessous.");
    assert.equal(spokenText(fence("orion-secret", { kind: "address", origin: "https://www.fnac.com", label: "Fnac" })), "Range ton adresse pour Fnac dans ton coffre, juste en dessous.");
    // Une clé d'accès : le coffre ne la garde pas, la carte le dit ; rien à dire à voix haute.
    assert.equal(spokenText(fence("orion-secret", { kind: "api_key", service: "Semrush" })), "");
    assert.equal(spokenText(fence("orion-agent", { name: "Léa", role: "Assistante" })), "Je te propose un nouvel agent, Léa.");
    assert.equal(spokenText(fence("orion-group", { name: "Vacances", members: [] })), "Je te propose un groupe, Vacances.");
    assert.equal(spokenText(fence("orion-agent-remove", { name: "Léa" })), "Je te propose de supprimer l'agent Léa.");
    assert.equal(spokenText(`C'est noté.\n${fence("orion-memory", { add: "Aime le thé" })}`), "C'est noté.");
    assert.equal(spokenText(fence("orion-document", { id: "37ef", summary: "Notes" })), "");
  });

  it("un bloc encore en cours d'écriture ne dit rien", () => {
    assert.equal(spokenText('Je prépare les fiches.\n```orion-cards\n{"cards": [{"title": "Harm'), "Je prépare les fiches.");
  });
});

describe("les morceaux à dire", () => {
  it("le premier est court, les suivants plus longs", () => {
    const long = "Voici ce que j'ai trouvé pour ton voyage à Lyon la semaine prochaine, en train comme en voiture, avec les prix du jour. ";
    const chunks = utterances(`${long}${long}${long}`);
    assert.ok(chunks[0]!.length <= 90, chunks[0]);
    assert.ok(chunks.every((chunk) => chunk.length <= 280));
    assert.equal(chunks.join(" ").replace(/\s+/g, " "), `${long}${long}${long}`.trim());
  });

  it("une phrase par morceau, sans couper après une abréviation", () => {
    assert.deepEqual(utterances("J'ai appelé M. Martin pour le rendez-vous. Il confirme pour jeudi à 10 h, p. ex. avant le déjeuner. Bonne journée !"), [
      "J'ai appelé M. Martin pour le rendez-vous.",
      "Il confirme pour jeudi à 10 h, p. ex. avant le déjeuner.",
      "Bonne journée !",
    ]);
  });

  it("une phrase très courte va avec la suivante, et rien sans lettre ni chiffre", () => {
    assert.deepEqual(utterances("Oui. C'est fait, le mail est parti."), ["Oui. C'est fait, le mail est parti."]);
    assert.deepEqual(utterances(""), []);
  });
});

/** Ce que la voix dit d'une réponse qui arrive morceau par morceau (`step` caractères à la fois), puis du texte final. */
function streamed(text: string, step: number, final = text): { read: string[][]; firstAt: number; said: string[] } {
  const read: string[][] = [];
  let said: string[] = [];
  let firstAt = -1;
  for (let at = step; at < text.length; at += step) {
    const update = followUp(said, utterances(spokenText(text.slice(0, at))), false);
    said = update.said;
    if (update.next.length) {
      read.push(update.next);
      if (firstAt < 0) firstAt = at;
    }
  }
  const end = followUp(said, utterances(spokenText(final)), true);
  if (end.next.length) read.push(end.next);
  return { read, firstAt, said: end.said };
}

describe("lire une réponse pendant qu'elle s'écrit", () => {
  const reply = [
    "Voici les trois offres que j'ai comparées pour toi, avec leurs prix du mois.",
    "",
    "| Offre | Prix | Remarque |",
    "|---|---:|---|",
    "| **Harmonie** | 42 €/mois | dentaire bien remboursé |",
    "| MAAF | 38 € | moins bien pour les lunettes |",
    "",
    fence("orion-cards", { cards: [{ title: "Harmonie", price: "42 €" }, { title: "MAAF", price: "38 €" }, { title: "Alan" }] }),
    "",
    "Pour souscrire, passe par [le site d'Harmonie](https://www.harmonie-mutuelle.fr/devis). Mon conseil : Harmonie.",
  ].join("\n");

  it("la première phrase part avant la fin, et la fin lue est le texte final, sans rien répéter", () => {
    const final = utterances(spokenText(reply));
    for (const step of [1, 3, 7, 20, 64]) {
      const { read, firstAt, said } = streamed(reply, step);
      assert.ok(firstAt > 0 && firstAt < reply.length / 3, `première lecture à ${firstAt} (${step} par ${step})`);
      assert.deepEqual(said, final);
      assert.deepEqual(read.flat(), final, `${step} par ${step}`);
    }
  });

  it("le dernier morceau attend la suite, sauf à la fin", () => {
    assert.deepEqual(followUp([], utterances("Je regarde ton agenda pour jeudi"), false).next, []);
    assert.deepEqual(followUp([], utterances("Je regarde ton agenda. Tu es libre à"), false).next, ["Je regarde ton agenda."]);
    assert.deepEqual(followUp(["Je regarde ton agenda."], utterances("Je regarde ton agenda. Tu es libre à 10 h."), true).next, ["Tu es libre à 10 h."]);
    assert.deepEqual(followUp(["Je regarde ton agenda."], utterances("Je regarde ton agenda."), true), { said: ["Je regarde ton agenda."], next: [] });
  });

  it("un morceau déjà dit qui a changé dans le texte final : la lecture reprend à partir de lui", () => {
    const said = ["Voici les offres.", "Harmonie est la moins chère."];
    const final = ["Voici les offres.", "MAAF est la moins chère.", "Mon conseil : MAAF."];
    assert.deepEqual(followUp(said, final, true), { said: final, next: ["MAAF est la moins chère.", "Mon conseil : MAAF."] });
  });

  it("un texte final plus court que ce qui est dit ne relit rien", () => {
    assert.deepEqual(followUp(["Un.", "Deux."], ["Un."], true), { said: ["Un.", "Deux."], next: [] });
  });
});

const voice = (name: string, language = "fr-FR", quality: SpeechVoice["quality"] = voiceQuality(name)): SpeechVoice => ({ id: `${language}.${name}`, name, language, quality });

describe("la voix de chaque agent", () => {
  // Les voix d'un Mac en français (la fenêtre les nomme ainsi), et celles d'un iPhone.
  const mac = [
    voice("Eddy (Français (France))"),
    voice("Eddy (Français (Canada))", "fr-CA"),
    voice("Thomas"),
    voice("Amélie", "fr-CA"),
    voice("Grandma (Français (France))"),
    voice("Audrey (Enhanced)"),
    voice("Samantha", "en-US"),
  ];
  const iphone = [voice("Thomas"), voice("Audrey (améliorée)", "fr-FR", "enhanced"), voice("Amélie", "fr-CA"), voice("Eddy (français (France))")];

  it("la liste : la France d'abord, les plus belles en tête, les voix de fantaisie à la fin, rien d'autre que le français", () => {
    assert.deepEqual(
      frenchVoices([...mac, voice("Thomas")]).map(voiceLabel),
      ["Audrey (améliorée)", "Thomas", "Eddy", "Grandma", "Amélie (Canada)", "Eddy (Canada)"],
    );
  });

  it("la même voix sur un autre appareil, sinon la même d'une autre qualité, dans sa langue d'abord", () => {
    assert.equal(matchVoice(mac, { name: "Thomas", language: "fr-FR" })?.name, "Thomas");
    assert.equal(matchVoice(mac, { name: "Audrey (améliorée)", language: "fr-FR" })?.name, "Audrey (Enhanced)");
    assert.equal(matchVoice(iphone, { name: "Audrey (Enhanced)", language: "fr-FR" })?.name, "Audrey (améliorée)");
    assert.equal(matchVoice(mac, { name: "Eddy (français (Canada))", language: "fr-CA" })?.language, "fr-CA");
    assert.equal(matchVoice(mac, { name: "Eddy (French (France))", language: "fr_FR" })?.language, "fr-FR");
    assert.equal(matchVoice(iphone, { name: "Grandma (Français (France))", language: "fr-FR" }), undefined);
    assert.equal(matchVoice(mac, { name: "Samantha", language: "en-US" }), undefined);
    assert.equal(matchVoice(mac, undefined), undefined);
  });

  it("la voix par défaut : une voix améliorée de France si elle est là, sinon une voix ordinaire, jamais de fantaisie", () => {
    assert.equal(defaultVoice(mac)?.name, "Audrey (Enhanced)");
    assert.equal(defaultVoice(mac.filter((v) => !v.name.startsWith("Audrey")))?.name, "Thomas");
    assert.equal(defaultVoice([voice("Grandma (Français (France))"), voice("Jacques (Français (France))")])?.name, "Jacques (Français (France))");
    assert.equal(defaultVoice([voice("Amélie", "fr-CA")])?.name, "Amélie");
    assert.equal(defaultVoice([voice("Samantha", "en-US")]), undefined);
  });

  it("la fiche ne garde qu'une voix propre", () => {
    assert.deepEqual(cleanVoice({ name: "  Audrey  (améliorée) ", language: "fr-FR", speakReplies: true, extra: 1 }), { name: "Audrey (améliorée)", language: "fr-FR", speakReplies: true });
    assert.deepEqual(cleanVoice({ speakReplies: "oui", language: "fr-FR" }), undefined);
    assert.deepEqual(cleanVoice({ name: "Thomas", language: "<script>" }), { name: "Thomas" });
    assert.deepEqual(cleanVoice({ speakReplies: true }), { speakReplies: true });
    assert.equal(cleanVoice(null), undefined);
    assert.equal(cleanVoice("Thomas"), undefined);
  });

  it("ce qui part à la voix d'iOS : un identifiant court, une vitesse raisonnable", () => {
    assert.deepEqual(speakOptions({ voice: "com.apple.voice.enhanced.fr-FR.Audrey", rate: 1.2, append: true }), { voice: "com.apple.voice.enhanced.fr-FR.Audrey", rate: 1.2, append: true });
    assert.deepEqual(speakOptions({ voice: "", rate: 40, append: "oui" }), { rate: 2 });
    assert.deepEqual(speakOptions({ rate: Number.NaN }), {});
    assert.deepEqual(speakOptions(undefined), {});
  });
});
