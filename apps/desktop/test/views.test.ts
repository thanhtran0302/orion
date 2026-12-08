/** Les vues dans la conversation (`src/shared/views.ts`, ticket 27) : lire les blocs, et les fiches qu'ils donnent. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  brick, changeLabel, changesFor, changeState, changeText, describe as describeView, listEntries, ofName, parseView, spokenView, undoChange, viewId, type Lookup, type View, type ViewChange, type ViewItem,
} from "../src/shared/views.ts";

/** Un petit magasin, comme src/main/views.ts : le plus récent gagne, élément par élément. */
function store() {
  const views = new Map<string, { data: View; at: number }>();
  const items = new Map<string, { parent: string; data: ViewItem; at: number }>();
  const apply = (changes: ViewChange[]) => {
    for (const c of changes) {
      const table = c.kind === "view" ? views : items;
      const mine = table.get(c.id);
      if (mine && mine.at > c.at) continue;
      if (c.kind === "view") views.set(c.id, { data: c.data as View, at: c.at });
      else items.set(c.id, { parent: c.parent, data: c.data as ViewItem, at: c.at });
    }
  };
  const lookup: Lookup = {
    view: (id) => views.get(id)?.data,
    items: (vid) => [...items.entries()].filter(([, it]) => it.parent === vid).map(([id, it]) => ({ id, data: it.data })),
  };
  return { views, items, apply, lookup };
}
const ctx = (at: number, messageId = "m1") => ({ conversationId: "c1", messageId, agentId: "orion", at });
const block = (language: string, body: unknown) => {
  const parsed = parseView(language, JSON.stringify(body));
  assert.ok(parsed, `${language} devrait se lire`);
  return parsed;
};

describe("les vues : les blocs", () => {
  it("une liste donne une vue et un élément par chose, avec des identifiants stables", () => {
    const s = store();
    const list = block("orion-list", { key: "Courses Samedi", title: "Courses", groups: ["Frais"], items: [{ text: "Burrata ×2", group: "Frais" }, "Basilic", { text: "Pâtes", due: "2026-11-08" }] });
    assert.equal(list.key, "courses-samedi");
    s.apply(changesFor(list, ctx(1000), s.lookup));
    const id = viewId("c1", "courses-samedi");
    assert.equal(s.views.get(id)?.data.title, "Courses");
    const entries = listEntries(s.lookup.items(id));
    assert.deepEqual(entries.map((e) => [e.text, e.done, e.group ?? null, e.due ?? null]), [
      ["Burrata ×2", false, "Frais", null],
      ["Basilic", false, null, null],
      ["Pâtes", false, null, "2026-11-08"],
    ]);
    // Le même bloc, relu sur un autre appareil : rien ne change.
    const before = JSON.stringify([...s.items.entries()]);
    s.apply(changesFor(list, ctx(1000), s.lookup));
    assert.equal(JSON.stringify([...s.items.entries()]), before);
  });

  it("un bloc qui modifie la liste ajoute, coche, retire et renomme par le texte, sans casse ni accents", () => {
    const s = store();
    s.apply(changesFor(block("orion-list", { key: "vacances", title: "Départ", items: ["Passeports", "Chargeurs", "Crème solaire"] }), ctx(1000), s.lookup));
    s.apply(changesFor(block("orion-list", { key: "vacances", add: [{ text: "Maillots" }], check: ["passeports"], remove: ["CREME SOLAIRE"], rename: { Chargeurs: "Chargeurs USB-C" } }), ctx(2000, "m2"), s.lookup));
    const id = viewId("c1", "vacances");
    const entries = listEntries(s.lookup.items(id));
    assert.deepEqual(entries.map((e) => `${e.done ? "x" : " "} ${e.text}`), ["x Passeports", "  Chargeurs USB-C", "  Maillots"]);
    assert.equal(s.views.get(id)?.data.title, "Départ", "un bloc de modification garde le titre");
  });

  it("une coche de l'utilisateur, plus récente, l'emporte sur un bloc relu plus tard", () => {
    const s = store();
    const list = block("orion-list", { key: "papiers", title: "Papiers", items: ["RIB"] });
    s.apply(changesFor(list, ctx(1000), s.lookup));
    const [rib] = s.lookup.items(viewId("c1", "papiers"));
    // L'utilisateur coche à 5000 ; un appareil relit le bloc de 1000 ensuite.
    s.apply([{ kind: "viewItem", id: rib.id, parent: rib.data.viewId, data: { ...rib.data, done: true, by: "user", at: 5000 }, at: 5000 }]);
    s.apply(changesFor(list, ctx(1000), s.lookup));
    assert.equal(s.lookup.items(viewId("c1", "papiers"))[0].data.done, true);
  });

  it("une recherche réécrite garde l'ancienne version", () => {
    const s = store();
    const one = { key: "box", title: "Box", summary: "Free est la moins chère [1].", sources: [{ n: 1, url: "https://free.fr", title: "Free" }] };
    s.apply(changesFor(block("orion-research", one), ctx(1000), s.lookup));
    s.apply(changesFor(block("orion-research", { ...one, summary: "Sans engagement : Sosh [1]." }), ctx(2000, "m2"), s.lookup));
    const v = s.views.get(viewId("c1", "box"))!.data;
    assert.equal(v.history?.length, 1);
    assert.match(String(v.spec.summary), /Sosh/);
    assert.equal(v.messageId, "m1");
    assert.equal(v.lastMessageId, "m2");
  });

  it("des fiches sans key restent des fiches figées ; avec une key, une vue", () => {
    assert.equal(parseView("orion-cards", JSON.stringify({ title: "Appartements", cards: [{ title: "T2" }] })), null);
    const cards = block("orion-cards", { key: "apparts", title: "Appartements", cards: [{ title: "T2 lumineux", price: "890 €", image: "http://pas-https.fr/a.jpg", url: "https://site.fr/a" }] });
    const [card] = cards.spec.cards as { image?: string; url?: string }[];
    assert.equal(card.image, undefined, "une image hors https est écartée");
    assert.equal(card.url, "https://site.fr/a");
  });

  it("un formulaire n'a jamais de champ de mot de passe, de code ou de carte", () => {
    const form = block("orion-form", {
      key: "resa",
      title: "Réserver",
      fields: [
        { id: "date", kind: "date", label: "Date", required: true },
        { id: "pw", kind: "text", label: "Mot de passe du site" },
        { id: "card", kind: "text", label: "Numéro de carte" },
        { id: "people", kind: "number", label: "Personnes", value: 4, min: 1 },
      ],
    });
    assert.deepEqual((form.spec.fields as { id: string }[]).map((f) => f.id), ["date", "people"]);
  });

  it("orion-show ne prend qu'un identifiant de vue", () => {
    assert.equal(parseView("orion-show", '{"id": "v_8f3a"}')?.showId, "v_8f3a");
    assert.equal(parseView("orion-show", '{"id": "../../etc"}'), null);
  });

  it("un bloc encore en cours d'écriture ne se lit pas", () => {
    assert.equal(parseView("orion-list", '{"key": "a", "items": ["x"'), null);
  });
});

describe("les vues composées : les briques", () => {
  it("les deux écritures d'une brique se lisent ; l'inconnu et les liens non https sont écartés", () => {
    const b = brick({
      stack: [
        { stat: { value: "8 °C", label: "Min" } },
        { kind: "chart", type: "line", x: ["6h", "9h"], series: [{ name: "°C", values: [8, 10] }] },
        { chart: { kind: "pie", x: ["A"], series: [{ values: [3] }] } },
        { script: { code: "alert(1)" } },
        { image: { src: "javascript:alert(1)" } },
        { button: { label: "Ouvrir", open: "http://pas-https.fr" } },
        { button: { label: "Préviens-moi", say: "Préviens-moi si ça change" } },
        { field: { id: "pw", label: "Mot de passe" } },
      ],
    });
    assert.ok(b);
    const kids = b.children as { kind: string; chart?: string }[];
    assert.deepEqual(kids.map((k) => k.kind), ["stat", "chart", "chart", "button"]);
    assert.equal(kids[1].chart, "line");
    assert.equal(kids[2].chart, "pie");
  });

  it("un plafond de briques et de profondeur", () => {
    let deep: unknown = { text: "fond" };
    for (let i = 0; i < 20; i++) deep = { stack: [deep] };
    const b = brick(deep);
    let depth = 0;
    let node = b as { children?: unknown[] } | null;
    while (node?.children?.length) {
      node = node.children[0] as { children?: unknown[] };
      depth++;
    }
    assert.ok(depth <= 9);
  });

  it("une vue composée garde son résumé, pour Écouter et les apps anciennes", () => {
    const ui = block("orion-ui", { key: "meteo", title: "Samedi", summary: "Beau temps samedi.", body: { stack: [{ text: "**Soleil**" }] } });
    assert.equal(ui.spec.summary, "Beau temps samedi.");
    assert.equal((ui.spec.body as { kind: string }).kind, "stack");
  });
});

describe("les vues : ce que l'agent apprend et ce qu'on entend", () => {
  it("l'état d'une liste, pour l'agent", () => {
    const s = store();
    s.apply(changesFor(block("orion-list", { key: "l", title: "Courses", items: ["Pain", { text: "Lait", due: "2026-11-08" }] }), ctx(1000), s.lookup));
    const id = viewId("c1", "l");
    const [pain] = s.lookup.items(id);
    s.apply([{ kind: "viewItem", id: pain.id, parent: id, data: { ...pain.data, done: true, by: "user", at: 2000 }, at: 2000 }]);
    assert.equal(describeView(s.views.get(id)!.data, s.lookup.items(id), true), "Liste « Courses » (key l) : faites : Pain ; à faire : Lait (2026-11-08).");
  });

  it("chaque vue a sa phrase, sans adresse ni numéro", () => {
    assert.equal(spokenView("orion-list", JSON.stringify({ key: "a", title: "Courses", items: ["Pain", "Lait"] })), "Une liste : Courses, 2 choses : Pain, Lait.");
    assert.equal(spokenView("orion-agenda", JSON.stringify({ key: "d", proposals: [{ start: "2026-11-13T14:00" }] })), "Je te propose 1 créneau : vendredi 13 novembre à 14 heures.");
    assert.equal(spokenView("orion-person", JSON.stringify({ key: "p", name: "Jean-Pierre", phones: ["0612345678"], relation: "ton propriétaire" })), "La fiche de Jean-Pierre, ton propriétaire.");
    assert.match(spokenView("orion-mail", JSON.stringify({ key: "m", mails: [{ from: "Free <factures@free.fr>", subject: "Votre facture" }] })), /^1 mail : Free, Votre facture\.$/);
  });
});

describe("les vues : le dernier changement de l'agent, surligné puis annulé (ticket 27)", () => {
  const ID = viewId("c1", "vacances");
  const texts = (s: ReturnType<typeof store>) => listEntries(s.lookup.items(ID)).map((e) => `${e.done ? "x" : " "} ${e.text}`);
  /** La liste du message m1 (à 1000), puis ce que la réponse m2 (à 2000) y change. */
  function changed() {
    const s = store();
    s.apply(changesFor(block("orion-list", { key: "vacances", title: "Départ", items: ["Passeports", "Chargeurs", "Crème solaire", "Lunettes"] }), ctx(1000), s.lookup));
    s.apply(changesFor(block("orion-list", { key: "vacances", add: ["Maillots"], check: ["passeports"], remove: ["Crème solaire"], rename: { Chargeurs: "Chargeurs USB-C" } }), ctx(2000, "m2"), s.lookup));
    return s;
  }
  const view = (s: ReturnType<typeof store>) => s.views.get(ID)!.data;
  const undo = (s: ReturnType<typeof store>, now: number) => undoChange(ID, "c1", view(s), s.lookup.items(ID), now);
  const BEFORE = ["  Passeports", "  Chargeurs", "  Crème solaire", "  Lunettes"];

  it("une vue créée par la réponse n'a rien à annuler", () => {
    const s = store();
    s.apply(changesFor(block("orion-list", { key: "vacances", title: "Départ", items: ["Passeports"] }), ctx(1000), s.lookup));
    assert.equal(view(s).agentChange, undefined);
    assert.equal(changeState(view(s), s.lookup.items(ID)), null);
  });

  it("chaque élément changé est marqué avec ce que l'agent lui a fait, pour la ligne surlignée", () => {
    const s = changed();
    const state = changeState(view(s), s.lookup.items(ID))!;
    assert.equal(state.messageId, "m2");
    assert.equal(state.canUndo, true);
    const kindOf = (text: string) => state.kinds[s.lookup.items(ID).find((x) => x.data.text === text)!.id];
    assert.equal(kindOf("Maillots"), "added");
    assert.equal(kindOf("Passeports"), "checked");
    assert.equal(kindOf("Crème solaire"), "removed");
    assert.equal(kindOf("Chargeurs USB-C"), "changed");
    assert.equal(kindOf("Lunettes"), undefined, "une chose à laquelle l'agent n'a pas touché n'est pas surlignée");
    assert.equal(changeText(state), "1 ajoutée, 1 cochée, 1 modifiée, 1 retirée");
    assert.equal(changeLabel("added", "Orion"), "Ajouté par Orion");
    assert.equal(ofName("Orion"), "d'Orion");
    assert.equal(ofName("Jules"), "de Jules");
  });

  it("annuler ramène la liste d'avant, par un changement daté de maintenant, une seule fois", () => {
    const s = changed();
    const changes = undo(s, 5000);
    assert.ok(changes.length > 0);
    assert.ok(changes.every((c) => c.at === 5000));
    s.apply(changes);
    assert.deepEqual(texts(s), BEFORE);
    assert.equal(view(s).agentChange?.undoneAt, 5000);
    const after = changeState(view(s), s.lookup.items(ID))!;
    assert.equal(after.canUndo, false);
    assert.equal(after.undone, true);
    assert.deepEqual(undo(s, 6000), [], "un seul niveau : rien de plus à annuler");
  });

  it("annuler ne défait jamais ce que l'utilisateur a changé ensuite", () => {
    const s = changed();
    const passeports = s.lookup.items(ID).find((x) => x.data.text === "Passeports")!;
    const maillots = s.lookup.items(ID).find((x) => x.data.text === "Maillots")!;
    // L'utilisateur décoche les passeports, et précise les maillots, après la réponse.
    s.apply([
      { kind: "viewItem", id: passeports.id, parent: ID, data: { ...passeports.data, done: false, by: "user", at: 3000 }, at: 3000 },
      { kind: "viewItem", id: maillots.id, parent: ID, data: { ...maillots.data, text: "Maillots (2)", by: "user", at: 3000 }, at: 3000 },
    ]);
    const state = changeState(view(s), s.lookup.items(ID))!;
    assert.equal(state.kinds[passeports.id], undefined);
    assert.equal(state.kinds[maillots.id], undefined, "plus surligné : l'utilisateur y a touché");
    s.apply(undo(s, 5000));
    assert.deepEqual(texts(s), [...BEFORE, "  Maillots (2)"]);
  });

  it("le bloc relu (un autre appareil, plus tard) ne change ni l'état d'avant ni l'annulation", () => {
    const s = changed();
    const before = JSON.stringify(view(s).agentChange);
    const edit = block("orion-list", { key: "vacances", add: ["Maillots"], check: ["passeports"], remove: ["Crème solaire"], rename: { Chargeurs: "Chargeurs USB-C" } });
    assert.deepEqual(changesFor(edit, ctx(2000, "m2"), s.lookup).filter((c) => c.kind === "viewItem"), [], "rien à réécrire");
    s.apply(changesFor(edit, ctx(2000, "m2"), s.lookup));
    assert.equal(JSON.stringify(view(s).agentChange), before);
    // Annulé sur l'iPhone, reçu ici ; puis ce Mac relit la réponse : l'annulation tient.
    s.apply(undo(s, 5000));
    s.apply(changesFor(edit, ctx(2000, "m2"), s.lookup));
    assert.deepEqual(texts(s), BEFORE);
    assert.equal(view(s).agentChange?.undoneAt, 5000);
  });

  it("deux appareils qui annulent : le plus récent l'emporte, et le résultat est le même", () => {
    const mac = changed();
    const phone = changed();
    const fromMac = undo(mac, 5000);
    const fromPhone = undo(phone, 5200);
    mac.apply(fromMac);
    phone.apply(fromPhone);
    // Chacun reçoit l'annulation de l'autre.
    mac.apply(fromPhone);
    phone.apply(fromMac);
    assert.deepEqual(texts(mac), texts(phone));
    assert.deepEqual(texts(mac), BEFORE);
    assert.equal(view(mac).agentChange?.undoneAt, 5200);
  });

  it("deux blocs dans la même réponse : l'état d'avant est celui d'avant la réponse", () => {
    const s = store();
    s.apply(changesFor(block("orion-list", { key: "vacances", title: "Départ", items: ["Passeports"] }), ctx(1000), s.lookup));
    s.apply(changesFor(block("orion-list", { key: "vacances", add: ["Tongs"] }), ctx(2000, "m2"), s.lookup));
    s.apply(changesFor(block("orion-list", { key: "vacances", check: ["Tongs", "Passeports"] }), ctx(2000, "m2"), s.lookup));
    const state = changeState(view(s), s.lookup.items(ID))!;
    assert.deepEqual(Object.values(state.kinds).sort(), ["added", "checked"], "les tongs restent « ajoutées », même cochées ensuite");
    s.apply(undo(s, 5000));
    assert.deepEqual(texts(s), ["  Passeports"]);
  });

  it("une réponse qui ne change rien garde le changement d'avant, à annuler", () => {
    const s = changed();
    s.apply(changesFor(block("orion-list", { key: "vacances", check: ["Passeports"] }), ctx(4000, "m3"), s.lookup));
    assert.equal(view(s).agentChange?.messageId, "m2");
  });

  it("une chose ajoutée par l'utilisateur, que l'agent ajoute aussi, n'est pas en double", () => {
    const s = store();
    s.apply(changesFor(block("orion-list", { key: "vacances", title: "Départ", items: ["Passeports"] }), ctx(1000), s.lookup));
    s.apply([{ kind: "viewItem", id: "i_umine", parent: ID, data: { viewId: ID, text: "Pain", done: false, order: 2, by: "user", at: 1500 }, at: 1500 }]);
    s.apply(changesFor(block("orion-list", { key: "vacances", add: [{ text: "pain", note: "complet" }] }), ctx(2000, "m2"), s.lookup));
    const entries = listEntries(s.lookup.items(ID));
    assert.deepEqual(entries.map((e) => e.text), ["Passeports", "pain"]);
    assert.equal(entries[1].id, "i_umine");
    assert.equal(entries[1].note, "complet");
    s.apply(undo(s, 5000));
    assert.deepEqual(listEntries(s.lookup.items(ID)).map((e) => [e.text, e.note ?? null]), [["Passeports", null], ["Pain", null]], "annuler rend la chose de l'utilisateur telle qu'il l'avait écrite");
  });

  it("une vue réécrite (une recherche refaite) revient à sa version d'avant", () => {
    const s = store();
    const one = { key: "box", title: "Box", summary: "Free est la moins chère [1].", sources: [{ n: 1, url: "https://free.fr", title: "Free" }] };
    s.apply(changesFor(block("orion-research", one), ctx(1000), s.lookup));
    s.apply(changesFor(block("orion-research", { ...one, summary: "Sans engagement : Sosh [1]." }), ctx(2000, "m2"), s.lookup));
    const id = viewId("c1", "box");
    const state = changeState(s.views.get(id)!.data, [])!;
    assert.equal(state.rewritten, true);
    assert.equal(changeText(state), "");
    s.apply(undoChange(id, "c1", s.views.get(id)!.data, [], 5000));
    const back = s.views.get(id)!.data;
    assert.match(String(back.spec.summary), /Free/);
    assert.equal(back.history, undefined);
    assert.equal(back.agentChange?.undoneAt, 5000);
  });

  it("l'annulation passe après le changement même si l'horloge de l'appareil retarde", () => {
    const s = changed();
    const changes = undo(s, 1500);
    assert.ok(changes.every((c) => c.at > 2000));
    s.apply(changes);
    assert.deepEqual(texts(s), BEFORE);
  });

  it("le rappel d'une chose (« Me le rappeler ») reste sur elle quand l'agent la coche", () => {
    const s = store();
    s.apply(changesFor(block("orion-list", { key: "vacances", title: "Départ", items: ["Passeports"] }), ctx(1000), s.lookup));
    const [p] = s.lookup.items(ID);
    s.apply([{ kind: "viewItem", id: p.id, parent: ID, data: { ...p.data, remind: { key: "default:j9", at: 9000 }, by: "user", at: 1500 }, at: 1500 }]);
    s.apply(changesFor(block("orion-list", { key: "vacances", check: ["Passeports"] }), ctx(2000, "m2"), s.lookup));
    assert.deepEqual(listEntries(s.lookup.items(ID))[0].remind, { key: "default:j9", at: 9000 });
  });
});
