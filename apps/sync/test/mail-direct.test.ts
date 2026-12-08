/**
 * La vue Mail sans passer par l'agent (src/mailDirect.ts, src/mailThread.ts, ticket 29) : un faux Mac lit un fil,
 * l'archive, le marque comme lu et annule, avec sa clé d'appareil ; le service appelle une fausse boîte Gmail (le
 * serveur MCP des applications, GMAIL_FETCH_MESSAGE_BY_THREAD_ID, GMAIL_MODIFY_THREAD_LABELS…) et écrit au journal.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { bench, KEY, until, type Bench } from "./bench.ts";
import { bodyParts, threadOf } from "../src/mailThread.ts";
import { gmailError, mailWords, refOf } from "../src/mailDirect.ts";

const APP = fileURLToPath(new URL("..", import.meta.url));
const SERVER_KEY = "ors_cle_du_serveur_de_test_0123456789";

type Message = Record<string, unknown> & { messageId: string; threadId: string; labelIds: string[] };
/** Les boîtes, par nom de compte : leurs messages. */
const boxes: Record<string, Message[]> = { Perso: [], Travail: [] };
let accounts: { id: string; toolkit: string; alias: string; status: string }[] = [];
const calls: { box: string; slug: string; args: Record<string, unknown> }[] = [];
let failNext = "";
let compte: ReturnType<typeof createServer>;
let b: Bench;
let macKey = "";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function json(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : null;
}

/** Un outil Gmail sur une boîte : ses données, ou l'erreur que renverrait Composio. */
function run(box: string, slug: string, args: Record<string, unknown>): { data?: unknown; error?: string } {
  const mails = boxes[box] ?? [];
  const label = (m: Message) => {
    const add = (args.add_label_ids as string[] | undefined) ?? [];
    const remove = (args.remove_label_ids as string[] | undefined) ?? [];
    m.labelIds = [...new Set([...m.labelIds.filter((l) => !remove.includes(l)), ...add])];
  };
  if (slug === "GMAIL_FETCH_MESSAGE_BY_THREAD_ID") {
    const found = mails.filter((m) => m.threadId === args.thread_id);
    return found.length ? { data: { messages: found.map((m) => structuredClone(m)) } } : { error: "Requested entity was not found." };
  }
  if (slug === "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID") {
    const m = mails.find((x) => x.messageId === args.message_id);
    return m ? { data: structuredClone(m) } : { error: "404 Not Found" };
  }
  if (slug === "GMAIL_MODIFY_THREAD_LABELS") {
    const found = mails.filter((m) => m.threadId === args.thread_id);
    if (!found.length) return { error: "Requested entity was not found." };
    found.forEach(label);
    return { data: { id: args.thread_id } };
  }
  if (slug === "GMAIL_ADD_LABEL_TO_EMAIL") {
    const m = mails.find((x) => x.messageId === args.message_id);
    if (!m) return { error: "Requested entity was not found." };
    label(m);
    return { data: { id: m.messageId, labelIds: m.labelIds } };
  }
  return { error: `outil inconnu ${slug}` };
}

before(async () => {
  compte = createServer(async (req, res) => {
    const reply = (data: unknown, headers: Record<string, string> = {}) => void res.writeHead(200, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(data));
    if (req.headers.authorization !== `Bearer ${SERVER_KEY}`) return void res.writeHead(401).end();
    if (req.url === "/api/connect/accounts") return reply({ accounts });
    if (req.url === "/api/connect/mcp") {
      const body = await json(req);
      if (body.method === "initialize") return reply({ jsonrpc: "2.0", id: body.id, result: { serverInfo: { name: "faux" } } }, { "Mcp-Session-Id": "s1" });
      if (body.method === "notifications/initialized") return void res.writeHead(202).end();
      const results = (body.params.arguments.tools as { tool_slug: string; arguments: Record<string, unknown>; account: string }[]).map((t) => {
        calls.push({ box: t.account, slug: t.tool_slug, args: t.arguments });
        if (failNext) {
          const error = failNext;
          failNext = "";
          return { error };
        }
        const { data, error } = run(t.account, t.tool_slug, t.arguments);
        return error ? { error } : { response: { successful: true, data } };
      });
      return reply({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ successful: true, data: { results } }) }] } });
    }
    res.writeHead(204).end();
  });
  await new Promise<void>((resolve) => compte.listen(0, "127.0.0.1", resolve));
  const issuer = `http://127.0.0.1:${(compte.address() as AddressInfo).port}`;
  b = await bench({ ACCOUNT_ISSUER: issuer, ACCOUNT_SERVER_KEY: SERVER_KEY, MAIL_UNDO_MS: "2000" });
  const out = execFileSync(process.execPath, ["scripts/device-key.ts", "add", "Mac de test"], { cwd: APP, env: { ...process.env, DATABASE_URL: b.database }, encoding: "utf8" });
  macKey = out.trim().split("\n").pop()!;
});
after(async () => {
  await b?.close();
  compte.close();
});

const at = (minutes: number) => new Date(Date.UTC(2026, 10, 9, 8, minutes)).toISOString();
const ALL_ACCOUNTS = [
  { id: "ca_1", toolkit: "gmail", alias: "Perso", status: "active" },
  { id: "ca_2", toolkit: "gmail", alias: "Travail", status: "active" },
  { id: "ca_3", toolkit: "outlook", alias: "Pro", status: "active" },
];

function fill(): void {
  accounts = structuredClone(ALL_ACCOUNTS);
  calls.length = 0;
  boxes.Perso = [];
  // Le fil du devis, dans la boîte Travail : la demande de Jean (non lue), la réponse de l'utilisateur, la relance (non lue).
  boxes.Travail = [
    {
      messageId: "m1",
      threadId: "t1",
      labelIds: ["INBOX", "IMPORTANT"],
      sender: "Jean Dupont <jean@hexa.fr>",
      to: "moi@exemple.fr",
      subject: "Devis cuisine",
      messageTimestamp: at(0),
      messageText: "Bonjour,\n\nVoici le devis : https://hexa.fr/devis/42\n\nJean",
      attachmentList: [{ filename: "devis.pdf", mimeType: "application/pdf", attachmentId: "a1" }],
    },
    {
      messageId: "m2",
      threadId: "t1",
      labelIds: ["SENT"],
      sender: "Moi <moi@exemple.fr>",
      to: "jean@hexa.fr",
      subject: "Re: Devis cuisine",
      messageTimestamp: at(10),
      messageText: "Merci, je regarde.\n\nLe lun. 9 nov. 2026, Jean Dupont a écrit :\n> Voici le devis",
    },
    {
      // Comme l'API de Gmail : les en-têtes et le corps en parties MIME.
      id: "m3",
      messageId: "m3",
      threadId: "t1",
      labelIds: ["INBOX", "UNREAD"],
      internalDate: String(Date.parse(at(20))),
      payload: {
        mimeType: "multipart/alternative",
        headers: [
          { name: "From", value: "Jean Dupont <jean@hexa.fr>" },
          { name: "To", value: "moi@exemple.fr, Léa <lea@exemple.fr>" },
          { name: "Subject", value: "Re: Devis cuisine" },
        ],
        parts: [
          { mimeType: "text/plain", body: { data: b64("Tu as pu regarder ?") } },
          {
            mimeType: "text/html",
            body: {
              data: b64(
                '<html><head><style>p{color:red}</style></head><body><div style="display:none">Texte caché</div><p>Tu as pu <b>regarder</b> ?</p><p><a href="https://hexa.fr/rdv">Prendre rendez-vous</a> ou <a href="javascript:alert(1)">ici</a></p><script>alert(2)</script><img src="https://pixel.fr/x.gif"><div class="gmail_quote">Le lun. 9 nov., Moi a écrit :<blockquote>Merci, je regarde.</blockquote></div></body></html>',
              ),
            },
          },
          { mimeType: "image/png", filename: "plan.png", body: { attachmentId: "a2", size: 2048 } },
        ],
      },
    },
    // Un autre fil, lu par personne avant le geste.
    { messageId: "m4", threadId: "t2", labelIds: ["INBOX", "UNREAD"], sender: "Banque <info@banque.fr>", subject: "Votre relevé", messageTimestamp: at(30), messageText: "Votre relevé est disponible." },
    { messageId: "m5", threadId: "t2", labelIds: ["INBOX", "UNREAD"], sender: "Banque <info@banque.fr>", subject: "Votre relevé", messageTimestamp: at(31), messageText: "Rappel." },
    // Un fil que le service n'a jamais lu.
    { messageId: "m6", threadId: "t3", labelIds: ["INBOX", "UNREAD"], sender: "Club <club@tennis.fr>", subject: "Tournoi", messageTimestamp: at(40), messageText: "Inscriptions ouvertes." },
    { messageId: "m7", threadId: "t3", labelIds: ["INBOX", "UNREAD"], sender: "Club <club@tennis.fr>", subject: "Tournoi", messageTimestamp: at(41), messageText: "Dernier jour." },
  ];
}

const labelsOf = (box: string, id: string) => boxes[box].find((m) => m.messageId === id)!.labelIds;
const journal = async () => (await b.call<{ entries: any[] }>("/journal", undefined, macKey)).data.entries;
const thread = (query: string, key = macKey) => b.call(`/mail/thread?${query}`, undefined, key);
const act = (body: Record<string, unknown>, key = macKey) => b.call("/mail/actions", body, key);

describe("la vue Mail : le texte d'un mail (mailThread.ts)", () => {
  it("le HTML devient des paragraphes : liens https seulement, sans script, style, image ni texte caché ; ce qui est cité à part", () => {
    const { parts, quote } = bodyParts({
      html: '<style>x</style><div style="display: none;">aperçu</div><p>Bonjour&nbsp;<b>Julie</b>,</p><p>Voir <a href="https://exemple.fr/a?b=1&amp;c=2">la page</a>, <a href="http://exemple.fr">sans https</a>, <a href="https://moi:mdp@exemple.fr">avec identifiant</a>.</p><script>alert(1)</script><div class="gmail_quote">Le 3 nov., Jean a écrit :<br>Ancien</div>',
    });
    assert.deepEqual(parts, [
      [{ text: "Bonjour Julie," }],
      [{ text: "Voir " }, { text: "la page", url: "https://exemple.fr/a?b=1&c=2" }, { text: ", sans https, avec identifiant." }],
    ]);
    assert.deepEqual(quote, [[{ text: "Le 3 nov., Jean a écrit :" }], [{ text: "Ancien" }]]);
    assert.ok(!JSON.stringify(parts).includes("alert"));
  });

  it("le texte brut : ses paragraphes, ses adresses https en liens courts, et ce qu'il cite à part", () => {
    const { parts, quote } = bodyParts({ text: "Salut,\nça va ?\n\nLe lien : https://www.exemple.fr/un/chemin/tres/long/qui/ne/tient/pas/sur/une/ligne?x=1.\n\nOn Mon, Nov 9, 2026 Jean wrote:\n> avant\n> encore" });
    assert.deepEqual(parts, [
      [{ text: "Salut,\nça va ?" }],
      [{ text: "Le lien : " }, { text: "exemple.fr/…", url: "https://www.exemple.fr/un/chemin/tres/long/qui/ne/tient/pas/sur/une/ligne?x=1" }, { text: "." }],
    ]);
    assert.deepEqual(quote, [[{ text: "On Mon, Nov 9, 2026 Jean wrote:" }], [{ text: "avant" }], [{ text: "encore" }]]);
  });

  it("un transfert qui n'est qu'une citation reste lisible", () => {
    const { parts, quote } = bodyParts({ html: "<blockquote><p>Le texte transféré</p></blockquote>" });
    assert.deepEqual(parts, [[{ text: "Le texte transféré" }]]);
    assert.deepEqual(quote, []);
  });

  it("le fil : les plus anciens d'abord, les pièces jointes par leur nom, non lu et boîte de réception", () => {
    fill();
    const { thread: t, labels } = threadOf({ messages: [...boxes.Travail.slice(0, 3)].reverse() }, "Travail", "t1");
    assert.equal(t.subject, "Devis cuisine");
    assert.deepEqual(t.messages.map((m) => m.id), ["m1", "m2", "m3"]);
    assert.deepEqual(t.messages[0].attachments, [{ name: "devis.pdf", mime: "application/pdf" }]);
    assert.deepEqual(t.messages[2].attachments, [{ name: "plan.png", mime: "image/png", size: 2048 }]);
    assert.deepEqual(t.messages[2].to, ["moi@exemple.fr", "Léa <lea@exemple.fr>"]);
    assert.equal(t.messages[2].from, "Jean Dupont <jean@hexa.fr>");
    assert.ok(t.unread && t.inbox);
    assert.deepEqual(labels.map((m) => m.id), ["m1", "m2", "m3"]);
  });

  it("une requête : un identifiant de Gmail ; ceux d'Outlook n'en sont pas", () => {
    assert.deepEqual(refOf({ thread: "18c2f", account: "Perso" }), { account: "Perso", thread: "18c2f" });
    assert.throws(() => refOf({}), /Quel mail/);
    assert.throws(() => refOf({ message: "AAMkAGI2T=/x+" }), (e: { code?: string }) => e.code === "not_gmail");
    assert.equal(gmailError("Requested entity was not found.").code, "not_found");
    assert.equal(gmailError("401 Unauthorized: token expired").code, "reconnect");
    assert.equal(gmailError("500 Backend Error").code, "gmail");
    assert.equal(mailWords({ from: '"Jean Dupont" <jean@hexa.fr>', subject: "Devis" }, "Perso"), "le mail de Jean Dupont « Devis » (Gmail « Perso »)");
    assert.equal(mailWords({}, "Perso"), "un mail (Gmail « Perso »)");
  });
});

describe("la vue Mail : le service, sans l'agent", () => {
  it("/health annonce « mail-direct »", async () => {
    const { data } = await b.call("/health", undefined, null);
    assert.ok(data.features.includes("mail-direct"));
  });

  it("une clé d'appareil seulement ; un mail d'Outlook ou sans identifiant ne se lit pas ici", async () => {
    fill();
    assert.equal((await thread("thread=t1", KEY)).status, 403, "la clé de Hermes (un agent) ne passe pas par ici");
    assert.equal((await thread("thread=t1", KEY)).data.error.code, "device_only");
    assert.equal((await act({ kind: "archive", thread: "t1" }, KEY)).status, 403);
    assert.equal((await thread("")).status, 400);
    assert.equal((await act({ kind: "supprimer", thread: "t1" })).status, 400);
    assert.equal((await thread("message=AAMkAD%3D%2Fx")).data.error.code, "not_gmail");
    assert.equal((await thread("thread=t1&account=Pro")).data.error.code, "not_gmail");
    assert.equal(calls.length, 0, "aucun appel à Gmail");
  });

  it("lire un fil : le service le cherche dans les boîtes, le rend en texte, et ne touche à rien", async () => {
    fill();
    const { status, data } = await thread("thread=t1");
    assert.equal(status, 200, JSON.stringify(data));
    const t = data.thread;
    assert.equal(t.account, "Travail", "trouvé dans la deuxième boîte");
    assert.deepEqual(calls.map((c) => `${c.box} ${c.slug}`), ["Perso GMAIL_FETCH_MESSAGE_BY_THREAD_ID", "Travail GMAIL_FETCH_MESSAGE_BY_THREAD_ID"]);
    assert.deepEqual(t.messages.map((m: any) => m.id), ["m1", "m2", "m3"]);
    assert.deepEqual(t.messages[0].parts, [[{ text: "Bonjour," }], [{ text: "Voici le devis : " }, { text: "hexa.fr/devis/42", url: "https://hexa.fr/devis/42" }], [{ text: "Jean" }]]);
    assert.deepEqual(t.messages[1].parts, [[{ text: "Merci, je regarde." }]]);
    assert.equal(t.messages[1].quote.length, 2);
    assert.deepEqual(t.messages[2].parts, [[{ text: "Tu as pu regarder ?" }], [{ text: "Prendre rendez-vous", url: "https://hexa.fr/rdv" }, { text: " ou ici" }]]);
    const raw = JSON.stringify(t.messages.map((m: any) => [m.parts, m.quote]));
    for (const bad of ["<", "javascript", "alert", "Texte caché", "pixel.fr", "color"]) assert.ok(!raw.includes(bad), `rien de « ${bad} »`);
    assert.ok(labelsOf("Travail", "m3").includes("UNREAD"), "lire ne marque pas comme lu");
    // Le fil est connu : un de ses messages y mène droit, dans la bonne boîte.
    calls.length = 0;
    assert.equal((await thread("message=m3")).data.thread.id, "t1");
    assert.deepEqual(calls.map((c) => `${c.box} ${c.slug}`), ["Travail GMAIL_FETCH_MESSAGE_BY_THREAD_ID"]);
    // Un message seul, jamais vu : il donne son fil.
    calls.length = 0;
    assert.deepEqual((await thread("message=m5&account=Travail")).data.thread.messages.map((m: any) => m.id), ["m4", "m5"]);
    assert.deepEqual(calls.map((c) => `${c.box} ${c.slug}`), ["Travail GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID", "Travail GMAIL_FETCH_MESSAGE_BY_THREAD_ID"]);
  });

  it("archiver, puis Annuler : seuls les messages qui étaient dans la boîte de réception y reviennent ; le journal le dit", async () => {
    fill();
    await thread("thread=t1&account=Travail");
    calls.length = 0;
    const { status, data } = await act({ kind: "archive", thread: "t1", message: "m3", account: "Travail", from: "Jean Dupont <jean@hexa.fr>", subject: "Re: Devis cuisine" });
    assert.equal(status, 200, JSON.stringify(data));
    assert.match(data.action.id, /^[0-9a-f-]{36}$/);
    assert.equal(data.action.kind, "archive");
    assert.ok(data.action.until > Date.now());
    assert.deepEqual(calls.map((c) => [c.slug, c.args]), [["GMAIL_MODIFY_THREAD_LABELS", { thread_id: "t1", remove_label_ids: ["INBOX"] }]]);
    for (const id of ["m1", "m2", "m3"]) assert.ok(!labelsOf("Travail", id).includes("INBOX"));
    calls.length = 0;
    const undo = await b.call(`/mail/actions/${data.action.id}/undo`, {}, macKey);
    assert.equal(undo.status, 200, JSON.stringify(undo.data));
    assert.deepEqual(undo.data, { undone: true });
    assert.deepEqual(calls.map((c) => c.args.message_id), ["m1", "m3"], "message par message");
    assert.ok(labelsOf("Travail", "m1").includes("INBOX") && labelsOf("Travail", "m3").includes("INBOX"));
    assert.ok(!labelsOf("Travail", "m2").includes("INBOX"), "le message envoyé ne va pas dans la boîte de réception");
    const again = await b.call(`/mail/actions/${data.action.id}/undo`, {}, macKey);
    assert.equal(again.status, 409);
    assert.equal(again.data.error.code, "too_late");
    await until(async () => (await journal()).filter((e) => e.area === "apps").length >= 2, 3000);
    const lines = (await journal()).filter((e) => e.area === "apps").map((e) => [e.summary, e.decision, e.device, e.agentId ?? null, e.detail.app]);
    assert.deepEqual(lines, [
      ["Tu as remis dans la boîte de réception le mail de Jean Dupont « Re: Devis cuisine » (Gmail « Travail »)", "changed", "Mac de test", null, "Gmail"],
      ["Tu as archivé le mail de Jean Dupont « Re: Devis cuisine » (Gmail « Travail »)", "changed", "Mac de test", null, "Gmail"],
    ]);
  });

  it("marquer comme lu un fil jamais lu, puis Annuler : le mail montré redevient non lu", async () => {
    fill();
    const { data } = await act({ kind: "read", thread: "t3", message: "m7", account: "Travail", from: "Club <club@tennis.fr>", subject: "Tournoi" });
    assert.deepEqual(calls.map((c) => c.slug), ["GMAIL_MODIFY_THREAD_LABELS"], "pas de lecture en plus : une seule boîte nommée");
    assert.ok(!labelsOf("Travail", "m6").includes("UNREAD") && !labelsOf("Travail", "m7").includes("UNREAD"));
    assert.equal((await b.call(`/mail/actions/${data.action.id}/undo`, {}, macKey)).status, 200);
    assert.ok(labelsOf("Travail", "m7").includes("UNREAD"));
    assert.ok(!labelsOf("Travail", "m6").includes("UNREAD"));
    await until(async () => (await journal()).some((e) => e.summary === "Tu as remis en non lu le mail de Club « Tournoi » (Gmail « Travail »)"), 3000);
  });

  it("Annuler trop tard : refusé, rien ne change", async () => {
    fill();
    const { data } = await act({ kind: "archive", thread: "t2", account: "Travail" });
    await new Promise((r) => setTimeout(r, 2200));
    const late = await b.call(`/mail/actions/${data.action.id}/undo`, {}, macKey);
    assert.equal(late.status, 409);
    assert.equal(late.data.error.code, "too_late");
    assert.ok(!labelsOf("Travail", "m4").includes("INBOX"));
  });

  it("les erreurs de Gmail : en mots, au journal pour un geste, et Annuler se réessaie", async () => {
    fill();
    failNext = "500 Backend Error";
    const failed = await act({ kind: "archive", thread: "t2", account: "Travail", from: "Banque <info@banque.fr>", subject: "Votre relevé" });
    assert.equal(failed.status, 502);
    assert.equal(failed.data.error.code, "gmail");
    assert.equal(failed.data.error.message, "Gmail ne répond pas pour le moment. Réessaie dans un instant.");
    assert.ok(labelsOf("Travail", "m4").includes("INBOX"));
    await until(async () => (await journal()).some((e) => e.decision === "failed" && e.summary === "Tu as voulu archiver le mail de Banque « Votre relevé » (Gmail « Travail »)"), 3000);

    const { data } = await act({ kind: "archive", thread: "t2", account: "Travail" });
    failNext = "500 Backend Error";
    assert.equal((await b.call(`/mail/actions/${data.action.id}/undo`, {}, macKey)).status, 502);
    assert.equal((await b.call(`/mail/actions/${data.action.id}/undo`, {}, macKey)).status, 200, "la deuxième fois passe");
    assert.ok(labelsOf("Travail", "m4").includes("INBOX"));

    const missing = await thread("thread=inconnu&account=Travail");
    assert.equal(missing.status, 404);
    assert.equal(missing.data.error.code, "not_found");
  });

  it("une boîte à reconnecter, ou aucune boîte Gmail : l'app retombe sur l'agent", async () => {
    fill();
    accounts = [{ id: "ca_1", toolkit: "gmail", alias: "Perso", status: "expired" }, ALL_ACCOUNTS[2]];
    assert.equal((await thread("thread=t1")).data.error.code, "reconnect");
    assert.equal((await thread("thread=t1&account=Perso")).data.error.message, "Ta boîte Gmail « Perso » est à reconnecter, dans Applications.");
    accounts = [ALL_ACCOUNTS[2]];
    const none = await act({ kind: "read", thread: "t1" });
    assert.equal(none.status, 409);
    assert.equal(none.data.error.code, "no_gmail");
    assert.equal(calls.length, 0);
  });
});
