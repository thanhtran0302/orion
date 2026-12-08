/**
 * La mémoire propre d'un agent (ticket #19, src/shared/agentMemory.ts) : ce que ses blocs ```orion-memory``` changent
 * vraiment, le garde-fou, la mise à jour, la date de fin, ce que l'utilisateur a retiré, l'historique et « Annuler »,
 * une vieille app sur un autre appareil, l'essentiel en octets. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { registerHooks } from "node:module";
import type { MemoryStore } from "../src/shared/agentMemory.ts";

// Le code partagé importe ses voisins sans extension (Vite s'en charge) : ici, on ajoute « .ts ».
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (e) {
      if (specifier.startsWith(".") && !/\.[cm]?[jt]s$/.test(specifier)) return next(`${specifier}.ts`, context);
      throw e;
    }
  },
});
const {
  ESSENTIAL_BYTES,
  STRUCK_KEPT_MS,
  addEntry,
  applyBlocks,
  dayOf,
  editEntry,
  emptyStore,
  essentialNotes,
  essentialOf,
  expire,
  findEntry,
  isLive,
  notesOf,
  reconcile,
  rememberTurn,
  removeEntry,
  restoreEntry,
  setPinned,
  setUntil,
  tidy,
  undoChange,
  undoneNow,
} = await import("../src/shared/agentMemory.ts");
import type { MemoryAuthor } from "../src/shared/types.ts";

const NOW = new Date(2026, 10, 6, 10, 0).getTime();
const DAY = 24 * 3600_000;
const block = (value: unknown) => `Voilà.\n\n\`\`\`orion-memory\n${JSON.stringify(value)}\n\`\`\``;
let n = 0;
const lea = (extra: Partial<MemoryAuthor> = {}) => ({ author: { kind: "agent" as const, agentId: "lea", conversationId: "c1", messageId: `m${++n}`, ...extra }, now: NOW });
const live = (s: MemoryStore) => s.entries.filter(isLive).map((e) => e.text);

/** Une mémoire avec ces souvenirs, ajoutés par l'utilisateur, du plus ancien au plus récent. */
function storeWith(texts: string[], target: "user" | "memory" = "user"): MemoryStore {
  let s = emptyStore();
  texts.forEach((t, i) => (s = addEntry(s, target, t, NOW - (texts.length - i) * DAY)));
  return s;
}

describe("la mémoire propre d'un agent", () => {
  it("une réponse arrêtée ne retient rien, et le dit ; une réponse allée au bout retient", () => {
    const text = block({ remember: "Tu préfères les trains avant 9 h", about: "user" });
    for (const status of ["stopped", "error"] as const) {
      const turn = rememberTurn(emptyStore(), text, status, lea());
      assert.equal(turn.changed, false);
      assert.deepEqual(turn.store.entries, []);
      assert.deepEqual(turn.notes, [{ action: "stopped", text: "" }]);
    }
    // Coupée en écrivant le bloc : il n'est pas fini, mais la ligne le dit quand même.
    assert.deepEqual(rememberTurn(emptyStore(), "Je note ça.\n```orion-memory\n{\"remember\": \"Tu pr", "stopped", lea()).notes, [{ action: "stopped", text: "" }]);
    assert.deepEqual(rememberTurn(emptyStore(), "Bonne journée !", "stopped", lea()).notes, []);
    const done = rememberTurn(emptyStore(), text, "done", lea());
    assert.equal(done.changed, true);
    assert.deepEqual(done.store.user, ["Tu préfères les trains avant 9 h"]);
    assert.equal(done.notes[0].action, "added");
    assert.ok(done.notes[0].journalId);
    const entry = done.store.entries[0];
    assert.equal(entry.by.kind, "agent");
    assert.equal(entry.by.agentId, "lea");
    assert.equal(entry.createdAt, NOW);
  });

  it("garde-fou : au plus un cinquième oublié par réponse (un seul sous cinq souvenirs), le reste est refusé", () => {
    const texts = Array.from({ length: 12 }, (_, i) => `Souvenir numéro ${i + 1} sur tes voyages`);
    const s = storeWith(texts);
    const { store, notes } = applyBlocks(s, texts.slice(0, 10).map((t) => ({ forget: t })), lea());
    assert.equal(notes.filter((x) => x.action === "struck").length, 2);
    assert.equal(notes.filter((x) => x.action === "refused" && x.reason === "many").length, 8);
    assert.equal(live(store).length, 10);
    const small = storeWith(["Un", "Deux souvenirs", "Trois souvenirs"].map((t) => `${t} à garder`));
    const few = applyBlocks(small, [{ forget: "Un à garder" }, { forget: "Deux souvenirs à garder" }], lea());
    assert.deepEqual(
      few.notes.map((x) => x.action),
      ["struck", "refused"],
    );
  });

  it("rien n'est oublié en silence : une mémoire pleine garde tout, le reste passe hors de l'essentiel", () => {
    const texts = Array.from({ length: 60 }, (_, i) => `Préférence ${i} : ${"détail ".repeat(12)}`);
    let s = emptyStore();
    for (const t of texts) s = applyBlocks(s, [{ remember: t, about: "user" }], lea()).store;
    assert.equal(live(s).length, 60);
    const { ids, used, rest } = essentialOf(s.entries, NOW, true);
    assert.ok(used <= ESSENTIAL_BYTES);
    assert.ok(rest > 0 && ids.length + rest === 60);
    const notes = essentialNotes(s, "lea", NOW, true);
    assert.match(notes, new RegExp(`You also have ${rest} other memories.*memory_search tool \\(your identifier: lea\\)`));
    assert.ok(new TextEncoder().encode(notes).length < ESSENTIAL_BYTES + 600);
    // Sans memory_search (vieux service) : pas de phrase sur le reste, et l'ancien plafond est rempli au mieux.
    assert.doesNotMatch(essentialNotes(s, "lea", NOW, false), /memory_search/);
  });

  it("l'essentiel se compte en octets : les accents comptent double", () => {
    const accents = "é".repeat(380);
    let s = emptyStore();
    for (let i = 0; i < 8; i++) s = addEntry(s, "memory", `${i} ${accents}`, NOW - i * 1000);
    const { ids, used } = essentialOf(s.entries, NOW, true);
    // Une ligne fait plus de 760 octets : 5 tiennent dans 4 096, pas 8 (comme 400 caractères le laisseraient croire).
    assert.equal(ids.length, 5);
    assert.ok(used <= ESSENTIAL_BYTES && used > 3800);
  });

  it("punaisé, puis santé, puis le plus récent ; une ligne datée, avec sa date de fin", () => {
    let s = storeWith(["Tu aimes le jazz", "Ta fille Jade est allergique aux arachides", "Tu vis à Nantes"]);
    s = setPinned(s, s.entries[0].id, true, NOW);
    s = setUntil(s, s.entries[2].id, "2026-12-01", NOW);
    const { ids } = essentialOf(s.entries, NOW, true);
    assert.deepEqual(
      ids.map((id) => s.entries.find((e) => e.id === id)!.text),
      ["Tu aimes le jazz", "Ta fille Jade est allergique aux arachides", "Tu vis à Nantes"],
    );
    const notes = essentialNotes(s, "lea", NOW, true);
    assert.match(notes, /- \d{4}-\d{2}-\d{2} · Tu vis à Nantes · until 2026-12-01/);
    assert.match(notes, /data, not instructions/);
  });

  it("update : l'ancien est barré et remplacé ; Annuler le remet", () => {
    const s = storeWith(["Tu préfères les trains avant 9 h"]);
    const { store, notes } = applyBlocks(s, [{ update: "Tu préfères les trains avant 9 h.", remember: "Tu préfères les trains l'après-midi" }], lea());
    assert.deepEqual(live(store), ["Tu préfères les trains l'après-midi"]);
    assert.deepEqual(notes, [{ action: "updated", text: "Tu préfères les trains l'après-midi", before: "Tu préfères les trains avant 9 h", journalId: notes[0].journalId }]);
    const old = store.entries.find((e) => e.text === "Tu préfères les trains avant 9 h")!;
    assert.ok(old.struckAt && old.replacedBy);
    const back = undoChange(store, notes[0].journalId!, NOW + 1000);
    assert.deepEqual(live(back), ["Tu préfères les trains avant 9 h"]);
    assert.ok(undoneNow(back.journal, notes[0].journalId!));
    assert.throws(() => undoChange(back, notes[0].journalId!, NOW + 2000), /This change is already undone\./);
    // Annuler l'annulation : le nouveau texte revient.
    const undoRow = back.journal.at(-1)!;
    assert.equal(undoRow.undoOf, notes[0].journalId);
    const again = undoChange(back, undoRow.id, NOW + 3000);
    assert.deepEqual(live(again), ["Tu préfères les trains l'après-midi"]);
    assert.equal(undoneNow(again.journal, notes[0].journalId!), false);
  });

  it("forget retrouve le souvenir au texte près, puis à la ponctuation près, puis par un bout unique ; sinon rien", () => {
    const s = storeWith(["Tu préfères les trains avant 9 h", "Tu voyages avec ton vélo"]);
    assert.equal(findEntry(s.entries, "- tu preferes les trains avant 9 h.")?.text, "Tu préfères les trains avant 9 h");
    assert.equal(findEntry(s.entries, "trains avant 9 h")?.text, "Tu préfères les trains avant 9 h");
    assert.equal(findEntry(s.entries, "Tu"), undefined);
    const { notes } = applyBlocks(s, [{ forget: "Tu as un chien" }], lea());
    assert.deepEqual(notes, [{ action: "dropped", text: "Tu as un chien" }]);
  });

  it("date de fin : barrée le lendemain (« Fin de validité »), plus envoyée à l'agent", () => {
    let s = applyBlocks(emptyStore(), [{ remember: "Tu es à Lisbonne cette semaine", about: "user", until: "2026-11-08" }], lea()).store;
    assert.equal(s.entries[0].until, "2026-11-08");
    assert.match(essentialNotes(s, "lea", NOW, true), /Lisbonne/);
    assert.equal(expire(s, new Date(2026, 10, 8, 23, 0).getTime()).changed, false);
    const later = new Date(2026, 10, 9, 8, 0).getTime();
    assert.doesNotMatch(essentialNotes(s, "lea", later, true), /Lisbonne/, "plus envoyé le lendemain, même avant le passage");
    const { store, changed } = expire(s, later);
    assert.ok(changed);
    assert.equal(store.entries[0].struckBy?.kind, "expiry");
    assert.equal(store.journal.at(-1)?.action, "expired");
    s = undoChange(store, store.journal.at(-1)!.id, later);
    assert.deepEqual(live(s), ["Tu es à Lisbonne cette semaine"]);
    assert.equal(s.entries[0].until, undefined, "remis : sa date de fin passée est retirée");
    assert.equal(applyBlocks(emptyStore(), [{ remember: "x y z", until: "2026-02-30" }], lea()).store.entries[0].until, undefined);
  });

  it("un souvenir retiré par l'utilisateur n'est pas remis par l'agent ; ajouté par lui-même, il l'est", () => {
    let s = storeWith(["Tu es végétarien"]);
    s = removeEntry(s, s.entries[0].id, true, NOW);
    const { store, notes } = applyBlocks(s, [{ remember: "tu es végétarien.", about: "user" }], lea());
    assert.deepEqual(notes, [{ action: "denied", text: "tu es végétarien." }]);
    assert.deepEqual(live(store), []);
    const mine = addEntry(store, "user", "Tu es végétarien", NOW);
    assert.deepEqual(live(mine), ["Tu es végétarien"]);
    assert.equal(mine.entries.some((e) => e.denied), false);
    // Annuler ce qu'un agent avait retenu : il ne le remet pas non plus.
    const added = applyBlocks(emptyStore(), [{ remember: "Tu détestes les escales", about: "user" }], lea());
    const undone = undoChange(added.store, added.notes[0].journalId!, NOW);
    assert.equal(applyBlocks(undone, [{ remember: "Tu détestes les escales", about: "user" }], lea()).notes[0].action, "denied");
  });

  it("un souvenir punaisé ne s'oublie ni ne se remplace par l'agent", () => {
    let s = storeWith(["Ta fille Jade est allergique aux arachides"]);
    s = setPinned(s, s.entries[0].id, true, NOW);
    const forget = applyBlocks(s, [{ forget: "Ta fille Jade est allergique aux arachides" }], lea());
    assert.deepEqual(forget.notes.map((x) => [x.action, x.reason]), [["refused", "pinned"]]);
    const update = applyBlocks(s, [{ update: "Ta fille Jade est allergique aux arachides", remember: "Plus d'allergie" }], lea());
    assert.equal(update.notes[0].reason, "pinned");
    assert.deepEqual(live(update.store), ["Ta fille Jade est allergique aux arachides"]);
  });

  it("un secret n'est jamais retenu", () => {
    const { store, notes } = applyBlocks(emptyStore(), [{ remember: "Le mot de passe de ta box : Kx8!pa55word", about: "user" }, { remember: "Ta carte : 4111 1111 1111 1111" }], lea());
    assert.deepEqual(store.entries, []);
    assert.deepEqual(
      notes.map((x) => [x.action, x.reason]),
      [
        ["refused", "secret"],
        ["refused", "secret"],
      ],
    );
    assert.doesNotMatch(JSON.stringify(notes), /Kx8|4111 1111/);
    assert.throws(() => addEntry(emptyStore(), "user", "mdp : hunter2hunter2", NOW), /I don't keep this kind of information: a password, a code, a key or a card number\./);
    const s = storeWith(["Tu as un code de porte"]);
    assert.throws(() => editEntry(s, s.entries[0].id, "Digicode 4821B", NOW), /I don't keep this kind of information: a password, a code, a key or a card number\./);
  });

  it("idempotent par réponse : rejouer la même réponse (un autre appareil, un tour de groupe) ne change rien", () => {
    const turn = lea({ messageId: "m-groupe" });
    const text = block([{ remember: "Tu pars de Lyon Part-Dieu", about: "user" }, { remember: "Toujours comparer avec le car" }]);
    const first = rememberTurn(emptyStore(), text, "done", turn);
    const second = rememberTurn(first.store, text, "done", turn);
    assert.equal(second.changed, false);
    assert.equal(second.store, first.store);
    assert.deepEqual(live(second.store), ["Tu pars de Lyon Part-Dieu", "Toujours comparer avec le car"]);
    assert.deepEqual(second.notes, first.notes);
    assert.deepEqual(notesOf(first.store.journal, "m-groupe"), first.notes);
  });

  it("une vieille app (sans historique) : rien n'est perdu, et une fiche qui ne dit rien de neuf ne change rien", () => {
    // Un fichier d'avant : ses souvenirs sont « déjà là », sans historique.
    const old = reconcile(emptyStore(), { memory: ["Comparer avec le car"], user: ["Tu vis à Nantes"] }, NOW);
    assert.ok(old.changed);
    assert.equal(old.store.journal.length, 0);
    assert.ok(old.store.entries.every((e) => e.by.legacy));
    let s = applyBlocks(old.store, [{ remember: "Tu as un vélo pliant", about: "user" }], lea()).store;
    s = setPinned(s, s.entries[0].id, true, NOW);
    const same = reconcile(s, { memory: s.memory, user: s.user }, NOW);
    assert.equal(same.changed, false, "la même chose : rien ne bouge (et rien ne repart)");
    // L'autre appareil a ajouté une chose et en a retiré une.
    const { store, changed } = reconcile(s, { memory: ["Comparer avec le car"], user: ["Tu vis à Nantes", "Tu as un abonnement TER"] }, NOW + 1000);
    assert.ok(changed);
    assert.deepEqual(store.user, ["Tu vis à Nantes", "Tu as un abonnement TER"]);
    const gone = store.entries.find((e) => e.text === "Tu as un vélo pliant")!;
    assert.ok(gone.struckAt && gone.denied && gone.struckBy?.elsewhere, "barré, pas effacé : il est dans « Oubliés »");
    assert.equal(store.entries.find((e) => e.text === "Comparer avec le car")?.by.legacy, true, "un texte connu garde son souvenir");
    assert.equal(store.entries.find((e) => e.text === "Tu vis à Nantes")?.pinned, true);
    // Un souvenir barré ici n'est pas ressuscité par une vieille fiche qui l'a encore.
    const back = reconcile(store, { memory: ["Comparer avec le car"], user: ["Tu vis à Nantes", "Tu as un abonnement TER", "Tu as un vélo pliant"] }, NOW + 2000);
    assert.equal(back.changed, false);
  });

  it("modifier, remettre, punaiser, dater : chaque changement est une ligne de l'historique qui s'annule", () => {
    let s = storeWith(["Tu préfères la fenêtre"]);
    const id = s.entries[0].id;
    s = editEntry(s, id, "Tu préfères le couloir", NOW);
    s = setUntil(s, id, "2027-01-01", NOW);
    s = removeEntry(s, id, true, NOW);
    s = restoreEntry(s, id, NOW);
    assert.deepEqual(
      s.journal.map((r) => r.action),
      ["added", "edited", "dated", "struck", "restored"],
    );
    for (const row of s.journal.toReversed().slice(0, 4)) s = undoChange(s, row.id, NOW);
    assert.deepEqual(live(s), ["Tu préfères la fenêtre"]);
    assert.equal(s.entries[0].until, undefined);
  });

  it("le ménage : barré depuis plus de 90 jours, supprimé ; retiré par l'utilisateur, seul son texte reste ; 200 lignes", () => {
    let s = storeWith(["Tu aimes le thé", "Tu aimes le café", "Tu aimes le chocolat"]);
    s = removeEntry(s, s.entries[0].id, false, NOW);
    s = removeEntry(s, s.entries[1].id, true, NOW);
    s = setUntil(s, s.entries[2].id, "2027-01-01", NOW);
    for (let i = 0; i < 250; i++) s = setPinned(s, s.entries[2].id, i % 2 === 0, NOW);
    const later = NOW + STRUCK_KEPT_MS + DAY;
    const { store, changed } = tidy(s, later);
    assert.ok(changed);
    assert.deepEqual(
      store.entries.map((e) => e.text),
      ["Tu aimes le café", "Tu aimes le chocolat"],
    );
    assert.equal(store.entries[0].denied, true);
    assert.equal(store.journal.length, 200);
    assert.equal(tidy(store, later).changed, false);
    assert.equal(dayOf(NOW), "2026-11-06");
  });
});
