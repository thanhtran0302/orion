/**
 * Les données des appareils (device.ts) : les outils device_* servis sur /mcp/mac, et le relais vers les appareils
 * (/orion/v1/device/channel, /orion/v1/device/result). De faux appareils lisent le flux et répondent comme l'app.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { bench, everything, KEY, until, type Bench } from "./bench.ts";

const MCP_TOKEN = "jeton-mcp-de-test-assez-long-0123456789";

let b: Bench;
before(async () => (b = await bench({ ORION_MCP_TOKEN: MCP_TOKEN, DEVICE_WAIT_MS: "1500", DEVICE_GRACE_MS: "100", DEVICE_REACH_MS: "400", SENDS_HOLD_MS: "3000", ACCESS_HOLD_MS: "3000" })));
after(() => b.close());

async function mcp(body: unknown) {
  const res = await fetch(b.url.replace("/orion/v1", "/mcp/mac"), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${MCP_TOKEN}` },
    body: JSON.stringify(body),
  });
  return (await res.json()) as any;
}

const call = (name: string, args: Record<string, unknown> = {}) => mcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
const text = (data: any) => data.result.content[0].text as string;

type Ask = { id: string; kind: string; args: Record<string, unknown> };

/** Un faux appareil : il s'abonne avec ce qu'il permet, et `answer` répond à chaque demande (null : se tait). */
async function fakeDevice(device: string, model: string, kinds: string[], answer: (ask: Ask) => Record<string, unknown> | null) {
  const abort = new AbortController();
  const received: Ask[] = [];
  const query = new URLSearchParams({ device, name: `${model} de test`, model, kinds: kinds.join(",") });
  const res = await fetch(`${b.url}/device/channel?${query}`, { headers: { Authorization: `Bearer ${KEY}` }, signal: abort.signal });
  assert.equal(res.status, 200);
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      for (const m of decoder.decode(chunk).matchAll(/data: (\{.*\})/g)) {
        const ask = JSON.parse(m[1]) as Ask;
        received.push(ask);
        const reply = answer(ask);
        if (reply) await b.call("/device/result", { id: ask.id, device, ...reply });
      }
    }
  })().catch(() => {});
  return { received, close: () => abort.abort() };
}

describe("les outils des appareils", () => {
  it("/health annonce les données des appareils", async () => {
    const { data } = await b.call("/health", undefined, null);
    assert.ok(data.features.includes("device"));
    assert.ok(data.features.includes("device-write"), "les niveaux de confiance sont là : les agents peuvent aussi changer");
  });

  it("tools/list les donne avec le terminal du Mac", async () => {
    const list = await mcp({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const names = list.result.tools.map((t: { name: string }) => t.name);
    assert.deepEqual(names, [
      "mac_terminal",
      "device_location",
      "device_contacts",
      "device_calendar",
      "device_reminders",
      "device_calendar_add",
      "device_calendar_update",
      "device_calendar_delete",
      "device_reminder_add",
      "device_reminder_update",
      "device_reminder_delete",
      "device_contact_add",
      "device_photos",
      "device_files",
      "device_notes",
      "device_messages",
      "device_send_message",
      "device_calls",
      "device_login_code",
    ]);
    // Le schéma de chaque outil propose l'appareil, et rien de ce qui ne regarde que le service.
    for (const tool of list.result.tools.slice(1)) {
      assert.deepEqual(tool.inputSchema.properties.device.enum, ["iphone", "ipad", "mac"]);
      assert.equal(tool.kind, undefined);
    }
  });

  it("sans appareil à l'écoute, le dit tout de suite", async () => {
    const data = await call("device_location");
    assert.equal(data.result.isError, true);
    assert.match(text(data), /None of the user's devices can be reached: Orion must be open on their iPhone or Mac\. Tell them to open it, then try again\./);
  });

  it("une recherche de contacts sans rien à chercher", async () => {
    const phone = await fakeDevice("ios-0", "iphone", ["contacts"], () => ({ ok: true, text: "rien" }));
    assert.match(text(await call("device_contacts", {})), /It needs what you're looking for \(the “query” parameter\)\./);
    assert.equal(phone.received.length, 0);
    phone.close();
  });
});

describe("le relais vers les appareils", () => {
  it("la position vient de l'iPhone plutôt que du Mac, avec les arguments nettoyés", async () => {
    const mac = await fakeDevice("mac-1", "mac", ["location", "contacts", "files", "notes"], () => ({ ok: true, text: "Position du Mac" }));
    const phone = await fakeDevice("ios-1", "iphone", ["location", "photos", "contacts"], (ask) => ({ ok: true, text: `Position de l'iPhone (${ask.kind})` }));
    const data = await call("device_location", { inconnu: "x" });
    assert.equal(data.result.isError, undefined);
    assert.equal(text(data), "Position de l'iPhone (location)");
    assert.deepEqual(phone.received[0].args, {});
    // Les contacts : le Mac d'abord (il reste ouvert).
    assert.equal(text(await call("device_contacts", { query: "  Marie ", limit: 3.4, autre: true })), "Position du Mac");
    assert.deepEqual(mac.received.at(-1)!.args, { query: "Marie", limit: 3 });
    // L'agent nomme l'appareil.
    assert.equal(text(await call("device_contacts", { query: "Marie", device: "iphone" })), "Position de l'iPhone (contacts)");
    mac.close();
    phone.close();
    await until(async () => (await call("device_location")).result.content[0].text.startsWith("None of"));
  });

  it("une donnée que l'utilisateur n'a pas autorisée, ou un appareil absent", async () => {
    const phone = await fakeDevice("ios-2", "iphone", ["location"], () => ({ ok: true, text: "ok" }));
    const contacts = await call("device_contacts", { query: "Marie" });
    assert.equal(contacts.result.isError, true);
    assert.match(text(contacts), /The user hasn't allowed their agents to read their contacts on their iPhone\. Don't work around it: tell them they can allow it in Orion, Settings, “What your agents can read”\./);
    assert.match(text(await call("device_location", { device: "mac" })), /Their Mac can't be reached \(Orion isn't open on it\)\. Reachable now: their iPhone\./);
    assert.match(text(await call("device_notes", { query: "x" })), /Notes can only be read on the user's Mac, with Orion open: iOS doesn't open them to any app\./);
    assert.equal(phone.received.length, 0);
    phone.close();
  });

  it("une photo revient avec son image ; une erreur de l'appareil passe telle quelle", async () => {
    const phone = await fakeDevice("ios-3", "iphone", ["photos"], (ask) =>
      ask.args.id ? { ok: true, text: "Photo du 2 nov.", image: { data: "AAAA", mime: "image/jpeg" } } : { ok: false, error: "iOS ne permet pas encore à Orion de lire tes photos." },
    );
    const photo = await call("device_photos", { id: "ABC/L0/001", type: "selfie", favorites: "oui" });
    assert.deepEqual(phone.received[0].args, { id: "ABC/L0/001" });
    assert.deepEqual(photo.result.content, [
      { type: "text", text: "Photo du 2 nov." },
      { type: "image", data: "AAAA", mimeType: "image/jpeg" },
    ]);
    const refused = await call("device_photos", { from: "2026-11-01" });
    assert.equal(refused.result.isError, true);
    assert.equal(text(refused), "iOS ne permet pas encore à Orion de lire tes photos.");
    phone.close();
  });

  it("un appareil qui ne répond pas, ou qui part : le suivant prend le relais", async () => {
    const silent = await fakeDevice("ios-4", "iphone", ["contacts"], () => null);
    assert.match(text(await call("device_contacts", { query: "a" })), /Their iPhone didn't answer in time\./);
    // L'iPhone (préféré pour la position) part en pleine demande : le Mac répond.
    const leaving = await fakeDevice("ios-5", "iphone", ["location"], () => null);
    const mac = await fakeDevice("mac-5", "mac", ["location"], () => ({ ok: true, text: "Position du Mac" }));
    const pending = call("device_location");
    await until(() => leaving.received.length === 1);
    leaving.close();
    assert.equal(text(await pending), "Position du Mac");
    silent.close();
    mac.close();
  });

  it("refuse un abonnement ou un résultat mal formé", async () => {
    assert.equal((await b.call("/device/channel")).status, 400);
    assert.equal((await fetch(`${b.url}/device/channel?device=x&model=watch`, { headers: { Authorization: `Bearer ${KEY}` } })).status, 400);
    assert.equal((await fetch(`${b.url}/device/channel?device=x&model=mac`)).status, 401);
    assert.equal((await b.call("/device/result", { id: "x", device: "d", ok: true })).status, 400);
    assert.equal((await b.call("/device/result", { id: "x", device: "d", ok: true, text: "t", image: { data: "A", mime: "image/gif" } })).status, 400);
    assert.equal((await b.call("/device/result", { id: "inconnu", device: "d", ok: false, error: "non" })).status, 409);
  });
});

describe("les messages du Mac", () => {
  /** Les fiches « Avant que ça parte », dans leur dernier état. */
  const sends = async () => {
    const last = new Map<string, any>();
    for (const c of (await everything(b)).filter((c) => c.kind === "send")) last.set(c.id, c.data);
    return [...last].map(([id, d]) => ({ id, ...d }));
  };
  const pending = async () => (await sends()).filter((s) => s.state === "pending");

  const allSent: Record<string, unknown>[] = [];
  /** Un faux Mac qui sait préparer et envoyer un message, et qui note ce qu'il a envoyé. */
  async function fakeMessagesMac(device: string) {
    const sent: Record<string, unknown>[] = [];
    const mac = await fakeDevice(device, "mac", ["messages", "calls"], (ask) => {
      if (ask.args.action === "prepare") {
        return ask.args.to === "Personne"
          ? { ok: false, error: "Aucun contact ne s'appelle « Personne »." }
          : { ok: true, text: JSON.stringify({ display: "Marie Dupont (+33 6 12 34 56 78)", target: "iMessage;-;+33612345678", via: "chat", service: "iMessage" }) };
      }
      if (ask.args.action === "send") {
        sent.push(ask.args);
        allSent.push({ device, ...ask.args });
        return { ok: true, text: "Message envoyé à Marie Dupont." };
      }
      return { ok: true, text: `lu : ${ask.kind}` };
    });
    return { ...mac, sent };
  }

  it("les messages et les appels ne se lisent que sur le Mac", async () => {
    const phone = await fakeDevice("ios-m", "iphone", ["location"], () => ({ ok: true, text: "x" }));
    assert.match(text(await call("device_messages")), /Messages \(iMessage, SMS\) can only be read and sent from the user's Mac, with Orion open: iOS doesn't open them to any app\./);
    assert.match(text(await call("device_calls", { missed: true })), /Calls can only be read and placed from the user's Mac, with Orion open: iOS doesn't open them to any app\./);
    assert.match(text(await call("device_send_message", { to: "Marie", text: "Coucou" })), /Their Mac can't be reached \(Orion isn't open on it\)\. Reachable now: their iPhone\./);
    phone.close();
  });

  it("le code de connexion : seulement le Mac, avec le site de la page", async () => {
    const phone = await fakeDevice("ios-c", "iphone", ["location"], () => ({ ok: true, text: "x" }));
    assert.match(text(await call("device_login_code", { site: "lumen-demo.fr" })), /Their Mac can't be reached \(Orion isn't open on it\)\. Reachable now: their iPhone\./);
    const asks: { kind: string; args: Record<string, unknown> }[] = [];
    const mac = await fakeDevice("mac-c", "mac", ["codes"], (ask) => {
      asks.push({ kind: ask.kind, args: ask.args });
      return { ok: true, text: "Le code (SMS de LUMEN, reçu à 14:02) est tapé dans la page par le Mac." };
    });
    // Même si l'agent demande l'iPhone : un code ne se lit que sur le Mac.
    assert.match(text(await call("device_login_code", { site: "lumen-demo.fr", device: "iphone" })), /tapé dans la page par le Mac/);
    assert.deepEqual(asks, [{ kind: "codes", args: { site: "lumen-demo.fr" } }]);
    mac.close();
    phone.close();
  });

  it("« Envoyer » : le Mac prépare, l'utilisateur voit le message exact, puis le Mac l'envoie, une seule fois", async () => {
    const mac = await fakeMessagesMac("mac-m1");
    const long = `Coucou Marie, ${"on se voit demain ? ".repeat(80)}`;
    const answer = call("device_send_message", { to: "Marie", text: long });
    await until(async () => (await pending()).length === 1, 5000);
    const [held] = await pending();
    assert.deepEqual(held.previews, [
      { app: "messages", action: "message", account: "iMessage, from your Mac", to: ["Marie Dupont (+33 6 12 34 56 78)"], cc: [], body: long.trim(), attachments: [] },
    ]);
    assert.equal(mac.sent.length, 0, "rien n'est parti avant le feu vert");
    assert.equal((await b.call(`/sends/${held.id}`, { decision: "send" })).status, 200);
    assert.equal(text(await answer), "Message envoyé à Marie Dupont.");
    assert.deepEqual(mac.sent, [{ action: "send", target: "iMessage;-;+33612345678", via: "chat", text: long.trim(), display: "Marie Dupont (+33 6 12 34 56 78)" }]);
    await until(async () => (await sends()).find((s) => s.id === held.id)?.state === "sent", 5000);
    assert.equal((await b.call(`/sends/${held.id}`, { decision: "send" })).status, 409, "pas deux fois");
    assert.equal(mac.sent.length, 1);
    mac.close();
  });

  it("« Ne pas envoyer », un destinataire introuvable, ou pas de réponse à temps puis « Envoyer quand même »", async () => {
    const mac = await fakeMessagesMac("mac-m2");
    const refused = call("device_send_message", { to: "Marie", text: "Non" });
    await until(async () => (await pending()).length === 1, 5000);
    await b.call(`/sends/${(await pending())[0].id}`, { decision: "cancel" });
    assert.match(text(await refused), /Nothing went out: the user declined this send after seeing its preview\. Don't send it again as is; ask them what they want to change\./);
    assert.match(text(await call("device_send_message", { to: "Personne", text: "?" })), /Aucun contact ne s'appelle/);
    assert.equal((await pending()).length, 0);

    const late = await call("device_send_message", { to: "Marie", text: "Plus tard" });
    assert.match(text(late), /Nothing went out: the user didn't give their go-ahead in time\. The preview stays on their devices, they can send it themselves; don't send it again, just tell them it's waiting for them\./);
    const held = (await sends()).find((s) => s.state === "late" && s.previews[0].body === "Plus tard");
    assert.ok(held);
    assert.equal(mac.sent.length, 0);
    const { data } = await b.call(`/sends/${held.id}`, { decision: "send" });
    assert.equal(data.send.state, "sent", JSON.stringify(data));
    assert.equal(mac.sent.at(-1)?.text, "Plus tard", JSON.stringify(allSent));
    mac.close();
  });
});

describe("ajouter, modifier, supprimer sur les appareils (ticket 13)", () => {
  const device = "mac-de-sophie";
  const write = (changes: unknown[]) => b.call("/changes", { device, changes });
  const latest = async (kind: string) => {
    const last = new Map<string, any>();
    for (const c of (await everything(b)).filter((c) => c.kind === kind)) {
      if (c.data) last.set(c.id, c.data);
      else last.delete(c.id);
    }
    return [...last].map(([id, d]) => ({ id, ...d }));
  };
  const pendingAccess = async () => {
    let found: any;
    await until(async () => (found = (await latest("access")).find((a) => a.state === "pending")) !== undefined, 5000);
    return found;
  };
  const journal = async () => (await b.call<{ entries: any[] }>("/journal")).data.entries.filter((e) => e.area === "device" && e.action === "write");

  /** Une conversation directe avec l'agent, sa réponse en cours (l'appelant des outils). */
  async function conversation(agentId: string) {
    const id = randomUUID();
    const replyId = randomUUID();
    const now = Date.now();
    await write([
      { kind: "conversation", id, data: { kind: "direct", title: `Avec ${agentId}`, agentIds: [agentId], sessionId: `s-${id.slice(0, 8)}`, createdAt: now, updatedAt: now }, at: now },
      { kind: "message", id: randomUUID(), parent: id, data: { role: "user", text: "Rappelle-moi d'appeler la CAF", createdAt: now - 2000 }, at: now },
      { kind: "message", id: replyId, parent: id, data: { role: "assistant", agentId, text: "", createdAt: now - 1000, status: "running" }, at: now },
    ]);
    return { id, replyId, done: () => write([{ kind: "message", id: replyId, parent: id, data: { role: "assistant", agentId, text: "Fait.", createdAt: now - 1000, status: "done" }, at: Date.now() }]) };
  }

  /** Un faux appareil qui relit (`lookup`) et change ce qu'on lui demande, et note tout. */
  const changer = (name: string, model: string, kinds: string[]) =>
    fakeDevice(name, model, kinds, (ask) => {
      if (ask.args.action === "lookup") return ask.args.id === "perdu" ? { ok: false, error: "Cet événement n'existe plus." } : { ok: true, text: JSON.stringify({ title: "Dentiste", when: "jeu. 6 nov., 14:00–14:30", list: "Perso" }) };
      return { ok: true, text: `Fait sur ${model} : ${ask.args.action}` };
    });

  before(async () => {
    const now = Date.now();
    await write([
      { kind: "agent", id: "orion", data: { name: "Orion", role: "", instructions: "", color: "violet", master: true, createdAt: 1, updatedAt: 1 }, at: 1 },
      { kind: "agent", id: "lea", data: { name: "Léa", role: "Assistante", instructions: "", color: "blue", createdAt: now, updatedAt: now }, at: now },
      { kind: "agent", id: "marc", data: { name: "Marc", role: "Voyages", instructions: "", color: "green", trust: "sends", createdAt: now, updatedAt: now }, at: now },
    ]);
  });

  it("des arguments qui ne vont pas : rien n'est demandé à personne", async () => {
    const phone = await changer("ios-w0", "iphone", ["reminders", "calendar", "contacts"]);
    assert.match(text(await call("device_reminder_add", {})), /It needs a title \(“title”\)\./);
    assert.match(text(await call("device_calendar_add", { title: "Dentiste" })), /It needs the start \(“start”\)\./);
    assert.match(text(await call("device_calendar_add", { title: "Dentiste", start: "jeudi 14h" })), /“start” is written 2026-11-06T14:00 \(in the user's time\), or 2026-11-06 for the day only\./);
    assert.match(text(await call("device_reminder_update", { id: "iphone:R1" })), /Nothing to change: give what changes \(the title, the time, …\)\./);
    assert.match(text(await call("device_calendar_delete", {})), /It needs the identifier \(“id”\) given by device_calendar\./);
    assert.match(text(await call("device_contact_add", { phones: ["06 12 34 56 78"] })), /It needs at least a first name, a last name or a company\./);
    assert.match(text(await call("device_contact_add", { given_name: "Paul", emails: ["paul"] })), /An email address isn't in the right format\./);
    assert.equal(phone.received.length, 0);
    assert.equal((await latest("access")).length, 0);
    phone.close();
  });

  it("Léa (« Lire sans demander ») ajoute un rappel : la carte d'abord, puis l'iPhone ; « Toujours » : le suivant passe seul", async () => {
    const c = await conversation("lea");
    const phone = await changer("ios-w1", "iphone", ["reminders"]);
    const first = call("device_reminder_add", { title: " Appeler la CAF ", due: "2026-11-07T09:00", list: "Perso", priority: "none", autre: 1 });
    const card = await pendingAccess();
    assert.equal(card.kind, "write");
    assert.equal(card.agentName, "Léa");
    assert.equal(card.messageId, c.replyId);
    assert.equal(card.summary, "add a reminder");
    assert.equal(card.appName, "Reminders on your iPhone");
    assert.deepEqual(card.choices, ["once", "conversation", "always", "deny"]);
    assert.deepEqual(card.actions, [
      {
        tool: "device_reminder_add",
        kind: "write",
        label: "Add a reminder",
        fields: [
          { label: "Title", value: "Appeler la CAF" },
          { label: "Due", value: "2026-11-07T09:00" },
          { label: "List", value: "Perso" },
        ],
      },
    ]);
    assert.equal(phone.received.length, 0, "rien n'est fait avant la réponse");
    assert.equal((await b.call(`/access/${card.id}`, { decision: "always" })).status, 200);
    assert.equal(text(await first), "Fait sur iphone : add");
    assert.deepEqual(phone.received[0].args, { action: "add", due: "2026-11-07T09:00", title: "Appeler la CAF", list: "Perso" });
    const grant = (await latest("grant")).find((g) => g.agentId === "lea");
    assert.equal(grant.toolkit, "device");
    assert.equal(grant.tool, "DEVICE_REMINDER_ADD");
    assert.equal(grant.label, "Add a reminder on your devices");
    await until(async () => (await journal()).length > 0, 3000);
    const [entry] = await journal();
    assert.equal(entry.summary, "added a reminder “Appeler la CAF” (Reminders on your iPhone)");
    assert.equal(entry.decision, "approved");
    assert.equal(entry.rule, "card");

    // Le suivant passe seul, et laisse sa ligne sous la réponse.
    assert.equal(text(await call("device_reminder_add", { title: "Acheter du pain" })), "Fait sur iphone : add");
    let line: any;
    await until(async () => (line = (await latest("access")).find((a) => a.auto)) !== undefined, 3000);
    assert.equal(line.state, "allowed");
    assert.equal(line.messageId, c.replyId);
    assert.equal(line.auto, "your permission “Add a reminder on your devices”");
    // Un autre outil (supprimer) demande encore.
    const removal = call("device_reminder_delete", { id: "iphone:R9" });
    const again = await pendingAccess();
    assert.equal(again.summary, "delete a reminder");
    await b.call(`/access/${again.id}`, { decision: "deny" });
    assert.match(text(await removal), /Nothing was done: the user declined\. Don't try again; tell them, and ask them how they want to proceed\./);
    await c.done();
    phone.close();
  });

  it("supprimer : l'appareil de l'identifiant relit l'élément pour la carte ; refusé, il n'est pas touché", async () => {
    const c = await conversation("lea");
    const mac = await changer("mac-w2", "mac", ["calendar"]);
    const phone = await changer("ios-w2", "iphone", ["calendar"]);
    const pending = call("device_calendar_delete", { id: "iphone:EK-42:abc" });
    const card = await pendingAccess();
    assert.equal(card.appName, "Calendar on your iPhone");
    assert.deepEqual(card.actions[0].fields, [
      { label: "Event", value: "Dentiste" },
      { label: "Date", value: "jeu. 6 nov., 14:00–14:30" },
      { label: "Calendar", value: "Perso" },
    ]);
    assert.deepEqual(phone.received.map((a) => a.args), [{ action: "lookup", id: "EK-42:abc" }]);
    assert.equal(mac.received.length, 0, "le Mac, préféré d'habitude, n'est pas celui de l'identifiant");
    await b.call(`/access/${card.id}`, { decision: "deny" });
    assert.match(text(await pending), /Nothing was done: the user declined\. Don't try again; tell them, and ask them how they want to proceed\./);
    assert.equal(phone.received.length, 1);
    // Introuvable : pas de carte.
    const lost = await call("device_calendar_delete", { id: "iphone:perdu" });
    assert.equal(lost.result.isError, true);
    assert.equal(text(lost), "Cet événement n'existe plus.");
    await c.done();
    mac.close();
    phone.close();
  });

  it("Marc (« Me demander seulement pour les envois ») coche un rappel sans carte ; sa ligne le dit", async () => {
    const c = await conversation("marc");
    const mac = await changer("mac-w3", "mac", ["reminders"]);
    assert.equal(text(await call("device_reminder_update", { id: "mac:R1", completed: true })), "Fait sur mac : update");
    assert.deepEqual(mac.received.map((a) => a.args), [{ action: "lookup", id: "R1" }, { action: "update", id: "R1", completed: true }]);
    let line: any;
    await until(async () => (line = (await latest("access")).find((a) => a.messageId === c.replyId)) !== undefined, 3000);
    assert.equal(line.summary, "check off a reminder");
    assert.equal(line.auto, "Ask me only before sending");
    assert.deepEqual(line.actions[0].fields, [
      { label: "Reminder", value: "Dentiste" },
      { label: "Due", value: "jeu. 6 nov., 14:00–14:30" },
      { label: "List", value: "Perso" },
    ]);
    await c.done();
    mac.close();
  });

  it("sans réponse en cours (une tâche planifiée de Hermes) : la carte demande quand même, sans « Toujours »", async () => {
    const phone = await changer("ios-w4", "iphone", ["contacts"]);
    const pending = call("device_contact_add", { given_name: "Paul", family_name: "Martin", phones: ["06 12 34 56 78"], emails: ["paul@exemple.fr"] });
    const card = await pendingAccess();
    assert.equal(card.messageId, undefined);
    assert.deepEqual(card.choices, ["once", "deny"]);
    assert.equal(card.summary, "add a contact");
    assert.deepEqual(card.actions[0].fields, [
      { label: "Name", value: "Paul Martin" },
      { label: "Phone", value: "06 12 34 56 78" },
      { label: "Email", value: "paul@exemple.fr" },
    ]);
    await b.call(`/access/${card.id}`, { decision: "once" });
    assert.equal(text(await pending), "Fait sur iphone : add");
    assert.deepEqual(phone.received[0].args, { action: "add", givenName: "Paul", familyName: "Martin", phones: ["06 12 34 56 78"], emails: ["paul@exemple.fr"] });
    phone.close();
  });

  it("sans réponse à temps : rien n'est fait", async () => {
    const phone = await changer("ios-w5", "iphone", ["reminders"]);
    const data = await call("device_reminder_add", { title: "Rien" });
    assert.match(text(data), /didn't answer in time/);
    assert.equal(phone.received.length, 0);
    phone.close();
  });

  it("l'iPhone fermé pendant la carte : un ajout passe par le Mac, une suppression non", async () => {
    const mac = await changer("mac-w6", "mac", ["reminders"]);
    const phone = await changer("ios-w6", "iphone", ["reminders"]);
    const add = call("device_reminder_add", { title: "Pain", device: "iphone" });
    const card = await pendingAccess();
    assert.equal(card.appName, "Reminders on your iPhone");
    phone.close();
    await new Promise((r) => setTimeout(r, 200));
    await b.call(`/access/${card.id}`, { decision: "once" });
    assert.equal(text(await add), "Fait sur mac : add");
    const phone2 = await changer("ios-w6b", "iphone", ["reminders"]);
    const removal = call("device_reminder_delete", { id: "iphone:R2" });
    const second = await pendingAccess();
    phone2.close();
    await new Promise((r) => setTimeout(r, 200));
    await b.call(`/access/${second.id}`, { decision: "once" });
    assert.match(text(await removal), /Their iPhone can no longer be reached \(Orion closed or the device asleep\): nothing was done\. Tell them to open Orion on it, then try again\./);
    mac.close();
  });
});
