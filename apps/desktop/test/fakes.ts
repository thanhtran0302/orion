/**
 * Un faux orionspace.ai et un faux Orion Sync, écrits d'après le contrat des comptes (docs/comptes.md, « Le contrat ») :
 * les tests de la connexion (account.test.ts) les font tourner, et l'app Mac peut s'y connecter pour de vrai.
 *
 * - orionspace.ai : `/api/app/code` et `/api/app/verify` (le code à 6 chiffres, sans WorkOS : il est rangé dans
 *   `outbox`, ou affiché dans le terminal), `/.well-known/jwks.json`. Les attestations sont de vrais JWT ES256.
 * - Orion Sync : `/orion/v1/health`, `/orion/v1/auth/device` (qui vérifie l'attestation avec la JWKS du faux
 *   orionspace.ai), `/orion/v1/auth/key` (la clé de Hermes, `hermesKey`, avec `features` « key-signin »), `/orion/v1/devices`, `/orion/v1/profiles`, les refus de clé, les applications connectées
 *   (`/orion/v1/apps/…`, docs/connecteurs.md, avec une page `/autoriser/<id>` qui joue l'écran du fournisseur), et
 *   juste assez du reste (synchro vide, `/v1/health`, `/v1/toolsets`) pour que l'app tourne.
 *
 * Seul, pour lancer l'app Mac contre eux (ORION_FAKE_CATALOG=<fichier> : le catalogue d'un vrai serveur ;
 * ORION_FAKE_PROJECTS=1 : la page Projets avec deux projets d'exemple ; ORION_FAKE_MAIL=1 : le courrier des agents,
 * avec des mails d'exemple) :
 *   node test/fakes.ts
 *   ORION_ACCOUNT_URL=http://127.0.0.1:4810 pnpm dev
 * « Utiliser ton propre serveur » marche aussi : l'adresse du faux Orion Sync, et la clé de Hermes affichée au lancement.
 */
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Brief, Lesson, ProjectDiff, ProjectsState } from "../src/shared/types.ts";
import { fakeHermes, hermesRoute, type FakeHermes } from "./fakeHermes.ts";

const b64url = (data: Buffer | string) => Buffer.from(data).toString("base64url");
const secret = (prefix: string) => `${prefix}_${randomBytes(32).toString("base64url")}`;
const sha256 = (text: string) => createHash("sha256").update(text).digest();

type Reply = { status: number; body?: unknown; headers?: Record<string, string> };

function send(res: ServerResponse, { status, body, headers = {} }: Reply): void {
  if (body === undefined) res.writeHead(status, headers).end();
  else if (typeof body === "string") res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", ...headers }).end(body);
  else res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(body));
}

const fail = (status: number, code: string, message: string, headers?: Record<string, string>): Reply => ({ status, body: { error: { code, message } }, headers });

async function readJson(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function listen(server: Server, port = 0): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

async function stop(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

// ---------------------------------------------------------------- orionspace.ai

export type FakeUser = { id: string; email: string; server?: { id: string; url: string } };

export type FakeAccount = {
  url: string;
  /** Les comptes, par e-mail. Une adresse inconnue devient un compte sans serveur à la première vérification. */
  users: Map<string, FakeUser>;
  /** Les e-mails partis (WorkOS simulé) : à qui, et quel code. */
  outbox: { email: string; code: string }[];
  /** true : WorkOS ne répond pas (503 `unavailable`). */
  down: boolean;
  /** Ce que le faux a reçu, dans l'ordre : `POST /api/app/code`… */
  calls: string[];
  /** Le dernier code envoyé à cette adresse. */
  lastCode(email: string): string | undefined;
  /** Oublie les codes, les limites et les appels (entre deux tests). */
  reset(): void;
  close(): Promise<void>;
};

const KID = "2026-10";
const TEN_MINUTES = 10 * 60_000;

export async function startFakeAccount(users: FakeUser[], port = 0): Promise<FakeAccount> {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const codes = new Map<string, { code: string; expires: number; used: boolean }>();
  /** Les dates des envois de code par adresse et par IP, et des essais de vérification par adresse. */
  const sent = new Map<string, number[]>();
  const tries = new Map<string, number[]>();
  const fake = { users: new Map(users.map((u) => [u.email, u])), outbox: [], down: false, calls: [] } as unknown as FakeAccount;

  /** Au plus `max` fois en 10 minutes : sinon, dans combien de secondes réessayer. */
  const limit = (log: Map<string, number[]>, key: string, max: number): number | null => {
    const now = Date.now();
    const recent = (log.get(key) ?? []).filter((at) => at > now - TEN_MINUTES);
    if (recent.length >= max) return Math.ceil((recent[0] + TEN_MINUTES - now) / 1000);
    log.set(key, [...recent, now]);
    return null;
  };

  const assertion = (who: FakeUser, aud: string) => {
    const iat = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: "ES256", typ: "JWT", kid: KID }));
    const payload = b64url(JSON.stringify({ iss: fake.url, aud, sub: who.id, email: who.email, jti: b64url(randomBytes(16)), iat, exp: iat + 120 }));
    const signature = sign("sha256", Buffer.from(`${header}.${payload}`), { key: privateKey, dsaEncoding: "ieee-p1363" });
    return `${header}.${payload}.${b64url(signature)}`;
  };

  const handle = async (req: IncomingMessage): Promise<Reply> => {
    const url = new URL(req.url ?? "/", fake.url);
    fake.calls.push(`${req.method} ${url.pathname}`);

    if (req.method === "POST" && url.pathname === "/api/app/code") {
      const email = (await readJson(req))?.email;
      if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(400, "invalid_request", "Cette adresse e-mail n'a pas l'air bonne.");
      const address = email.trim().toLowerCase();
      const wait = limit(sent, `email:${address}`, 3) ?? limit(sent, `ip:${req.socket.remoteAddress}`, 10);
      if (wait) return fail(429, "rate_limited", "Trop de codes demandés. Réessaie dans quelques minutes.", { "Retry-After": String(wait) });
      if (fake.down) return fail(503, "unavailable", "Le service de connexion ne répond pas pour le moment.");
      const code = String(randomBytes(4).readUInt32BE() % 1_000_000).padStart(6, "0");
      const expires = Date.now() + TEN_MINUTES;
      codes.set(address, { code, expires, used: false });
      fake.outbox.push({ email: address, code });
      return { status: 202, body: { expiresAt: expires } };
    }

    if (req.method === "POST" && url.pathname === "/api/app/verify") {
      const { email, code } = (await readJson(req)) ?? {};
      if (typeof email !== "string" || !email || typeof code !== "string" || !/^\d{6}$/.test(code)) return fail(400, "invalid_request", "Il manque l'e-mail, ou le code n'a pas 6 chiffres.");
      const address = email.trim().toLowerCase();
      if (limit(tries, address, 5)) return fail(429, "rate_limited", "Trop d'essais. Demande un nouveau code.");
      if (fake.down) return fail(503, "unavailable", "Le service de connexion ne répond pas pour le moment.");
      const sentCode = codes.get(address);
      if (!sentCode || sentCode.used || sentCode.expires < Date.now() || sentCode.code !== code) {
        return fail(401, "invalid_code", "Ce code ne marche pas. Vérifie-le, ou demande-en un nouveau.");
      }
      sentCode.used = true;
      let user = fake.users.get(address);
      if (!user) fake.users.set(address, (user = { id: `user_${randomBytes(8).toString("hex")}`, email: address }));
      if (!user.server) return fail(409, "server_pending", "On prépare ton serveur.");
      return {
        status: 200,
        body: { user: { id: user.id, email: user.email }, server: user.server, assertion: assertion(user, user.server.id), expiresAt: Date.now() + 120_000 },
      };
    }

    if (req.method === "GET" && url.pathname === "/.well-known/jwks.json") {
      const jwk = publicKey.export({ format: "jwk" });
      return { status: 200, body: { keys: [{ ...jwk, kid: KID, alg: "ES256", use: "sig" }] }, headers: { "Cache-Control": "max-age=3600" } };
    }
    return fail(404, "not_found", "Introuvable.");
  };

  const server = createServer((req, res) => void handle(req).then((reply) => send(res, reply)));
  fake.url = await listen(server, port);
  fake.lastCode = (email) => fake.outbox.findLast((m) => m.email === email.trim().toLowerCase())?.code;
  fake.reset = () => {
    codes.clear();
    sent.clear();
    tries.clear();
    fake.outbox.length = 0;
    fake.calls.length = 0;
    fake.down = false;
  };
  fake.close = () => stop(server);
  return fake;
}

// ---------------------------------------------------------------- Orion Sync

export type FakeCatalogApp = { toolkit: string; name: string; hint: string; category: string; logo: string; auth: "oauth" | "key" };
export type FakeAppAccount = { id: string; toolkit: string; alias: string | null; identity: string | null; status: "active" | "pending" | "failed" | "expired"; createdAt: number };

/** Ce que propose le faux serveur : Gmail et Agenda (logos dessinés dans l'app), Slack, et une application à clé API. */
const CATALOG: FakeCatalogApp[] = [
  { toolkit: "gmail", name: "Gmail", hint: "Lire, trier et envoyer tes e-mails", category: "Communication", logo: "https://logos.composio.dev/api/gmail", auth: "oauth" },
  { toolkit: "slack", name: "Slack", hint: "Lire, chercher et envoyer des messages", category: "Communication", logo: "https://logos.composio.dev/api/slack", auth: "oauth" },
  { toolkit: "sendgrid", name: "SendGrid", hint: "Envoyer des e-mails et gérer tes listes", category: "Communication", logo: "https://logos.composio.dev/api/sendgrid", auth: "key" },
  { toolkit: "googlecalendar", name: "Google Agenda", hint: "Tes rendez-vous et tes rappels", category: "Agenda", logo: "https://logos.composio.dev/api/googlecalendar", auth: "oauth" },
  { toolkit: "notion", name: "Notion", hint: "Tes pages et tes bases", category: "Documents", logo: "https://logos.composio.dev/api/notion", auth: "oauth" },
  { toolkit: "linear", name: "Linear", hint: "Tes tickets et tes projets", category: "Projets et tâches", logo: "https://logos.composio.dev/api/linear", auth: "oauth" },
];

type DeviceRecord = { id: string; device: string; name: string; platform: "mac" | "ios" | null; keyHash: string; createdAt: number; lastSeenAt: number; revokedAt?: number };

export type FakeSync = {
  url: string;
  /** Ce que le service annonce dans `features` (sans `accounts` : un service pas à jour). */
  features: string[];
  /** Les variables ACCOUNT_* : null, elles ne sont pas réglées. */
  account: { issuer: string; serverId: string; owner: string } | null;
  /** HERMES_API_KEY : la clé qu'accepte `/orion/v1/auth/key` (avec `features` « key-signin »). */
  hermesKey: string;
  devices: DeviceRecord[];
  /** Les clés que le faux Hermes accepte pour chaque profil dédié. */
  hermesProfiles: Map<string, string>;
  /** Les clés des profils gardées par le service. */
  profiles: Map<string, { key: string; updatedAt: number }>;
  /** Les applications connectées ; null : un service d'avant les connecteurs (pas de route, pas de `apps`). */
  apps: { catalog: FakeCatalogApp[]; accounts: FakeAppAccount[] } | null;
  /**
   * Les liens ouverts depuis une carte « Connecter » (apps/sync/src/appLinks.ts) : ce que l'app a donné avec le lien
   * (`resume`), et qui a relancé l'agent. Seulement si `features` a `apps-resume`.
   */
  appLinks: Map<string, { resume: Record<string, unknown>; state: "waiting" | "app" | "service" | "cancelled" }>;
  /** Les routines créées (apps/sync/src/routines.ts), comme le service les rend. Seulement si `features` a `routines`. */
  routines: Record<string, unknown>[];
  /** Le coffre (apps/sync/src/vault.ts) : les connexions et leur mot de passe, que le service ne rend jamais. Seulement si `features` a `vault`. */
  vault: { id: string; label: string; origin: string; username: string; password: string; addedAt: number }[];
  /** Les adresses du coffre, avec leur contenu, que le service ne rend jamais. Seulement si `features` a `vault-addresses`. */
  vaultAddresses: { id: string; label: string; origin: string; addedAt: number; fields: Record<string, string> }[];
  /** La bibliothèque de savoir-faire (apps/sync/src/skills.ts) : ses fiches `skill`, avec leur méthode. Seulement si `features` a `skills`. */
  skills: FakeSkill[];
  /** Les catalogues de savoir-faire, à installer. */
  hub: FakeHubSkill[];
  /** Range une fiche `skill` (null : supprimée) dans la synchro, et prévient les appareils. */
  putSkill(name: string, skill: FakeSkill | null): void;
  /** Le carnet d'erreurs (apps/sync/src/lessons.ts) : ses fiches `lesson`. Seulement si `features` a `lessons`. */
  lessons: Lesson[];
  /** Range une fiche `lesson` (null : supprimée) dans la synchro, et prévient les appareils. */
  putLesson(id: string, lesson: Lesson | null): void;
  /** Le brief du jour (apps/sync/src/brief.ts), avec ses promesses et ce qui est en cours. Seulement si `features` a `brief`. */
  brief: Brief | null;
  /** Range une fiche écrite par le service (`brief`, `profile`…) dans la synchro, et prévient les appareils. */
  putRecord(kind: string, id: string, data: unknown, parent?: string): void;
  /**
   * Le journal des niveaux de confiance (apps/sync/src/journal.ts, ticket 7), le plus récent d'abord ; et les réponses
   * aux cartes de lecture et de modification (`POST /access/:id`). Seulement si `features` a `trust`.
   */
  journal: Record<string, unknown>[];
  calls: string[];
  /**
   * Les changements que les appareils ont envoyés (`POST /changes`). Comme le vrai service, un lot qui contient une
   * sorte inconnue est refusé en entier : `libraryPin` n'est connue que si `features` a `library`, `sendRule` que s'il a
   * `sends-review`.
   */
  received: { kind: string; id: string; parent?: string | null; data: unknown; at: number }[];
  /** Le faux Hermes derrière le service (fakeHermes.ts) : `/v1/runs`, les sessions, la mémoire et les documents. */
  hermes: FakeHermes;
  /**
   * Le navigateur du Mac (apps/sync/src/browser.ts) : ce que l'app a rendu pour chaque commande (`POST /browser/result`).
   * Seulement si `features` a `browser`.
   */
  browserResults: Record<string, unknown>[];
  /** Envoie une trame (`bind`, `command`, `cancel`, `unbind`) au Mac qui écoute le navigateur ; false s'il n'écoute pas. */
  browserSend(frame: Record<string, unknown>): boolean;
  /**
   * Les projets et l'agent Dev (fonction `projects`) : l'état que rend `GET /projects`, le diff de chaque copie de
   * travail et le journal de chaque processus. Commit, envoi, annulation et processus changent l'état comme le vrai
   * service. Seulement si `features` a `projects` (`demoProjects()` en donne un exemple).
   */
  projects: FakeProjects | null;
  /**
   * Le courrier des agents (ticket #50, phase 1, fonction `agent-mail`) : ce qu'orionspace.ai sait (le domaine, la fin
   * des adresses, sa proposition, les adresses), et les mails rangés par le service, avec leur texte. `calls` : les
   * routes appelées, dans l'ordre. Seulement si `features` a `agent-mail`.
   */
  mail: FakeMail;
  /** Un mail arrive à cette adresse (`lea.exemple`) : rangé, et sa fiche `agentMail` part aux appareils. */
  deliverMail(address: string, mail: Partial<FakeAgentMail> & Pick<FakeAgentMail, "from" | "subject" | "text">): FakeAgentMail;
  /** Crée un appareil et sa clé, comme `device-key.ts add`. */
  addDevice(name: string, platform: "mac" | "ios" | null, lastSeenAt?: number, key?: string): { id: string; key: string };
  close(): Promise<void>;
};

/** Une adresse d'agent, comme orionspace.ai la rend (`Address` du contrat), avec ses étiquettes vues. */
export type FakeMailAddress = { address: string; email: string; agentId: string; display: string; state: "open" | "closed"; createdAt: number; closedAt: number | null; blocked: string[]; tags: string[] };
/** Un mail rangé par le service : tout ce que rend `GET /agent-mail/:id`, plus lu et épinglé. */
export type FakeAgentMail = {
  id: string;
  agentId: string;
  address: string;
  tag: string | null;
  from: string;
  fromName: string;
  to: string;
  subject: string;
  at: number;
  text: string;
  links: { url: string; text: string; foreign: boolean }[];
  attachments: { n: number; name: string; size: number; mime: string; documentId?: string }[];
  verified: boolean;
  code: string | null;
  read: boolean;
  pinned: boolean;
};
export type FakeMail = {
  domain: string;
  handle: string | null;
  suggestion: string | null;
  /** Les fins d'adresse déjà prises par d'autres serveurs. */
  taken: string[];
  max: number;
  addresses: FakeMailAddress[];
  mails: FakeAgentMail[];
  /** Les mails refusés ce mois-ci (bloqués, adresse coupée). */
  refused: number;
  calls: string[];
  /** Une adresse vient d'être créée (l'app de dev y fait arriver des mails d'exemple). */
  created?: (address: FakeMailAddress) => void;
};

/** Des mails d'exemple pour une adresse (`ORION_FAKE_MAIL=1`) : un code vérifié, un devis étiqueté, un mail lu, un faux. */
export function demoMails(fake: FakeSync, address: string): void {
  const minutes = (n: number) => Date.now() - n * 60_000;
  fake.deliverMail(address, {
    from: "sncf@email.sncf-connect.com",
    fromName: "SNCF Connect",
    subject: "Votre e-billet Paris → Lyon",
    text: "Bonjour,\n\nVotre e-billet pour le 14 novembre est en pièce jointe. Départ 08:04, Paris Gare de Lyon, voiture 12, place 64.\n\nBon voyage !",
    at: minutes(60 * 26),
    read: true,
    attachments: [{ n: 0, name: "e-billet-QZX4.pdf", size: 182_000, mime: "application/pdf" }],
  });
  fake.deliverMail(address, {
    from: "devis@demeco.fr",
    fromName: "Demeco",
    subject: "Votre devis de déménagement",
    tag: "devis",
    text: "Bonjour,\n\nSuite à votre demande, vous trouverez ci-joint notre devis n° 4821 pour un déménagement Paris → Lyon le 28 novembre : 1 240 € TTC, emballage compris.\n\nPour l'accepter, signez-le en ligne : https://www.demeco.fr/devis/4821\n\nCordialement,\nL'équipe Demeco",
    at: minutes(60 * 18),
    links: [{ url: "https://www.demeco.fr/devis/4821", text: "Signer le devis en ligne", foreign: false }],
    attachments: [{ n: 0, name: "devis-4821.pdf", size: 220_000, mime: "application/pdf" }],
  });
  fake.deliverMail(address, {
    from: "promo@offres-flash.example",
    fromName: "Doctolib Support",
    subject: "Votre compte va être suspendu",
    text: "Cliquez ici pour garder votre compte : https://doctolib-verif.example/login",
    at: minutes(9),
    verified: false,
    code: null,
    links: [{ url: "https://doctolib-verif.example/login", text: "Garder mon compte", foreign: true }],
  });
  fake.deliverMail(address, {
    from: "no-reply@doctolib.fr",
    fromName: "Doctolib",
    subject: "Confirmez votre adresse e-mail",
    text: "Bonjour,\n\nVoici votre code de vérification : 482 913. Il expire dans 10 minutes.\n\nOu confirmez votre adresse en un clic : https://www.doctolib.fr/confirm?t=abc\n\nL'équipe Doctolib",
    at: minutes(2),
    code: "482 913",
    links: [
      { url: "https://www.doctolib.fr/confirm?t=abc", text: "Confirmer mon adresse", foreign: false },
      { url: "https://suivi.mailer.example/o/1", text: "Se désabonner", foreign: true },
    ],
  });
}

/** `deployMs` : combien de temps dure une mise en ligne (4 s par défaut). */
export type FakeProjects = { state: ProjectsState; diffs: Record<string, ProjectDiff>; logs: Record<string, { out: string; err: string }>; deployMs?: number };

/** Deux projets d'exemple : Buy House, avec un site en ligne et trois fichiers changés par l'agent Dev ; un site arrêté. */
export function demoProjects(): FakeProjects {
  const now = Date.now();
  const patch = [
    "diff --git a/src/price.ts b/src/price.ts",
    "--- a/src/price.ts",
    "+++ b/src/price.ts",
    "@@ -8,9 +8,12 @@ import { rates } from \"./rates\";",
    " ",
    " /** Le prix affiché d'un bien, frais de notaire compris. */",
    " export function displayPrice(listing: Listing): number {",
    "-  const fees = listing.price * 0.08;",
    "-  return listing.price + fees;",
    "+  // Les frais de notaire dépendent du bien : 7 à 8 % dans l'ancien, 2 à 3 % dans le neuf.",
    "+  const rate = listing.isNew ? rates.notaryNew : rates.notaryOld;",
    "+  const fees = Math.round(listing.price * rate);",
    "+  return listing.price + fees + (listing.agencyFees ?? 0);",
    " }",
    " ",
    " export function pricePerSquareMeter(listing: Listing): number {",
    "@@ -40,4 +43,4 @@ export function monthly(listing: Listing, years = 20): number {",
    "   const months = years * 12;",
    "-  return Math.round((listing.price * 0.035) / 12 / (1 - Math.pow(1 + 0.035 / 12, -months)));",
    "+  return Math.round((displayPrice(listing) * rates.loan) / 12 / (1 - Math.pow(1 + rates.loan / 12, -months)));",
    " }",
  ].join("\n");
  const rates = ["--- /dev/null", "+++ b/src/rates.ts", "@@ -0,0 +1,6 @@", "+/** Les taux du moment, relus chaque mois. */", "+export const rates = {", "+  notaryOld: 0.075,", "+  notaryNew: 0.025,", "+  loan: 0.034,", "+};"].join("\n");
  const files = [
    { path: "src/price.ts", status: "M" as const, added: 6, removed: 3 },
    { path: "src/rates.ts", status: "?" as const, added: 6, removed: 0 },
    { path: "public/logo.png", status: "M" as const, added: 0, removed: 0 },
  ];
  return {
    state: {
      profile: "dev",
      projects: [
        {
          id: "buy-house",
          name: "Buy House",
          repo: "git@github.com:camille/buy-house.git",
          url: "https://buy-house.fr",
          devPort: 3101,
          prod: {
            processes: [
              { project: "buy-house", name: "buy-house-web", status: "online", restarts: 0, since: now - 3 * 86_400_000, cpu: 0.4, memory: 86_000_000 },
              { project: "buy-house", name: "buy-house-worker", status: "errored", restarts: 12, since: null, cpu: 0, memory: 0 },
            ],
            canDeploy: true,
          },
          dev: { branch: "main", head: "a1b2c3d", ahead: 2, behind: 0, files },
          // La dernière mise en ligne a échoué, comme sur le VPS le 8 novembre : git ne trouvait plus gh pour GitHub.
          deploy: {
            state: "failed",
            by: "user",
            startedAt: now - 14 * 3_600_000,
            finishedAt: now - 14 * 3_600_000 + 600,
            steps: [
              {
                command: "git pull --ff-only",
                code: 1,
                output: "/home/ubuntu/bin/gh auth git-credential get: 1: /home/ubuntu/bin/gh: not found\nfatal: could not read Username for 'https://github.com': terminal prompts disabled\n",
              },
            ],
            error: "L'étape « git pull --ff-only » a échoué : rien n'a été redémarré.",
          },
        },
        {
          id: "atelier",
          name: "L'Atelier de Camille",
          repo: "git@github.com:camille/atelier.git",
          url: "https://atelier-camille.fr",
          prod: { processes: [{ project: "atelier", name: "atelier", status: "stopped", restarts: 0, since: null, cpu: 0, memory: 0 }], canDeploy: false },
          dev: { branch: "main", head: "9f8e7d6", ahead: 0, behind: 0, files: [] },
        },
      ],
      devProcesses: [
        { project: "buy-house", name: "buy-house-dev", status: "online", restarts: 1, since: now - 3_600_000, cpu: 1.2, memory: 142_000_000 },
        // Pas une copie de travail que le service laisse piloter (`<id>-dev`, `<id>-dev-…`) : elle se montre seulement.
        { project: "buy-house", name: "buy-house-storybook", status: "online", restarts: 0, since: now - 7_200_000, cpu: 0.3, memory: 64_000_000 },
      ],
    },
    diffs: {
      "buy-house": {
        files: [
          { ...files[0], binary: false, patch },
          { ...files[1], binary: false, patch: rates },
          { ...files[2], binary: true, patch: "" },
        ],
        truncated: false,
      },
    },
    logs: {
      "buy-house-web": { out: "> buy-house@1.4.0 start\n> next start -p 3000\n\n  ▲ Next.js 16.1.0\n  - Local: http://localhost:3000\n ✓ Ready in 412ms", err: "" },
      "buy-house-worker": { out: "Relevé des annonces…", err: "Error: connect ECONNREFUSED 127.0.0.1:6379\n    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1611:16)" },
    },
  };
}


/** `update` : son catalogue a une autre version (avec `features` « skills-update », ticket #22). */
export type FakeSkill = { name: string; title: string; summary: string; description: string; category: string | null; origin: "base" | "added" | "learned"; french: boolean; addedAt: number; method: string; update?: true };
export type FakeHubSkill = { id: string; name: string; summary: string; source: string; official: boolean; category: string | null; check: "ok" | "warn" | "block"; hasCode: boolean; method: string };

const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export async function startFakeSync(account: FakeSync["account"], port = 0): Promise<FakeSync> {
  const seen = new Set<string>();
  const attempts: number[] = [];
  /** Les essais avec la clé de Hermes, comptés à part pour ne pas gêner les tests des comptes. */
  const keyAttempts: number[] = [];
  const streams = new Map<ServerResponse, string>();
  let jwks: { keys: (Record<string, unknown> & { kid?: string })[] } | null = null;
  const fake = {
    features: ["sync", "devices", "accounts", "apps"],
    account,
    hermesKey: "cle-hermes-de-test",
    devices: [],
    hermesProfiles: new Map(),
    profiles: new Map(),
    apps: { catalog: [...CATALOG], accounts: [] },
    appLinks: new Map(),
    vault: [],
    vaultAddresses: [],
    routines: [],
    skills: [],
    hub: [],
    lessons: [],
    brief: null,
    calls: [],
    received: [],
    journal: [],
    browserResults: [],
    projects: null,
    mail: { domain: "orionspace.app", handle: null, suggestion: null, taken: [], max: 20, addresses: [], mails: [], refused: 0, calls: [] },
    hermes: fakeHermes(),
  } as unknown as FakeSync;

  // Le Mac qui attend les commandes du navigateur (un seul à la fois, comme le vrai service).
  let browserChannel: ServerResponse | null = null;
  fake.browserSend = (frame) => {
    if (!browserChannel) return false;
    browserChannel.write(`data: ${JSON.stringify(frame)}\n\n`);
    return true;
  };

  // La synchro des fiches que le service écrit (ici, seulement les savoir-faire).
  const log: { kind: string; id: string; parent: null; data: unknown; at: number; rev: number; device: string }[] = [];
  fake.putSkill = (name, skill) => {
    fake.skills = fake.skills.filter((s) => s.name !== name);
    if (skill) fake.skills.push(skill);
    const rev = log.length + 1;
    log.push({ kind: "skill", id: name, parent: null, data: skill && (({ method: _, ...data }) => data)(skill), at: Date.now(), rev, device: "orion-sync" });
    for (const stream of streams.keys()) stream.write(`data: ${JSON.stringify({ rev })}\n\n`);
  };

  fake.putLesson = (id, lesson) => {
    fake.lessons = fake.lessons.filter((l) => l.id !== id);
    if (lesson) fake.lessons.push(lesson);
    const rev = log.length + 1;
    log.push({ kind: "lesson", id, parent: null, data: lesson && (({ id: _, ...data }) => data)(lesson), at: Date.now(), rev, device: "orion-sync" });
    for (const stream of streams.keys()) stream.write(`data: ${JSON.stringify({ rev })}\n\n`);
  };

  fake.putRecord = (kind, id, data, parent) => {
    if (kind === "brief") fake.brief = data as Brief | null;
    const rev = log.length + 1;
    log.push({ kind, id, parent: (parent ?? null) as null, data, at: Date.now(), rev, device: "orion-sync" });
    for (const stream of streams.keys()) stream.write(`data: ${JSON.stringify({ rev })}\n\n`);
  };

  // Le courrier des agents, comme le vrai service : les fiches `mailAddress` et `agentMail`, jamais le corps d'un mail.
  const addressRecord = (a: FakeMailAddress) => fake.putRecord("mailAddress", a.agentId, { agentId: a.agentId, address: a.address, email: a.email, display: a.display, state: a.state, createdAt: a.createdAt, closedAt: a.closedAt, tags: a.tags, blocked: a.blocked });
  const publicAddress = ({ tags: _, ...a }: FakeMailAddress) => a;
  const mailRecord = (m: FakeAgentMail, gone = false) => {
    const email = `${m.address}@${fake.mail.domain}`;
    fake.putRecord(
      "agentMail",
      m.id,
      gone ? null : { address: m.address, email, tag: m.tag, from: m.from, fromName: m.fromName, subject: m.subject, preview: m.text.replace(/\s+/g, " ").trim().slice(0, 200), at: m.at, verified: m.verified, ...(m.verified && m.code ? { code: m.code } : {}), read: m.read, pinned: m.pinned, attachments: m.attachments },
      m.agentId,
    );
  };
  fake.deliverMail = (address, input) => {
    const owner = fake.mail.addresses.find((a) => a.address === address);
    if (!owner) throw new Error(`Pas d'adresse ${address}.`);
    const mail: FakeAgentMail = { id: `ml_${randomBytes(12).toString("hex")}`, agentId: owner.agentId, address, tag: null, fromName: "", to: `${address}@${fake.mail.domain}`, at: Date.now(), links: [], attachments: [], verified: true, code: null, read: false, pinned: false, ...input };
    fake.mail.mails.push(mail);
    if (mail.tag && !owner.tags.includes(mail.tag)) {
      owner.tags.push(mail.tag);
      addressRecord(owner);
    }
    mailRecord(mail);
    return mail;
  };
  const slug = (name: string) =>
    name
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 20) || "agent";

  fake.addDevice = (name, platform, lastSeenAt = Date.now(), key = secret("ord")) => {
    const id = `dev_${randomBytes(8).toString("hex")}`;
    fake.devices.push({ id, device: id, name, platform, keyHash: b64url(sha256(key)), createdAt: lastSeenAt, lastSeenAt });
    return { id, key };
  };

  /** La clé de la requête : l'appareil, ou le refus du contrat. */
  const authenticate = (req: IncomingMessage): DeviceRecord | Reply => {
    const key = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (!key) return fail(401, "missing_key", "Clé manquante.");
    const device = fake.devices.find((d) => d.keyHash === b64url(sha256(key)));
    if (!device) return fail(401, "invalid_key", "Ta connexion n'est plus valable.");
    if (device.revokedAt) return fail(401, "device_revoked", "Cet appareil a été déconnecté.");
    device.lastSeenAt = Date.now();
    return device;
  };

  const verifyAssertion = async (token: string): Promise<string | null> => {
    if (!fake.account) return "pas de compte";
    const [header, payload, signature] = token.split(".");
    if (!header || !payload || !signature) return "forme";
    const { kid, alg } = JSON.parse(Buffer.from(header, "base64url").toString("utf8")) as { kid?: string; alg?: string };
    jwks ??= (await (await fetch(`${fake.account.issuer}/.well-known/jwks.json`)).json()) as typeof jwks;
    const jwk = jwks!.keys.find((k) => k.kid === kid);
    if (alg !== "ES256" || !jwk) return "clé inconnue";
    const key: KeyObject = createPublicKey({ key: jwk as never, format: "jwk" });
    if (!verify("sha256", Buffer.from(`${header}.${payload}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))) return "signature";
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
    const now = Math.floor(Date.now() / 1000);
    if (claims.iss !== fake.account.issuer) return "iss";
    if (claims.aud !== fake.account.serverId) return "aud";
    if (typeof claims.exp !== "number" || claims.exp + 30 < now) return "exp";
    if (claims.sub !== fake.account.owner) return "sub";
    if (typeof claims.jti !== "string" || seen.has(claims.jti)) return "jti";
    seen.add(claims.jti);
    return null;
  };

  const publicDevice = (d: DeviceRecord, current: DeviceRecord | null) => ({
    id: d.id,
    name: d.name,
    platform: d.platform,
    createdAt: d.createdAt,
    lastSeenAt: d.lastSeenAt,
    current: d.id === current?.id,
  });

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<Reply | null> => {
    const url = new URL(req.url ?? "/", fake.url);
    const path = url.pathname;
    fake.calls.push(`${req.method} ${path}`);

    if (req.method === "GET" && path === "/orion/v1/health") return { status: 200, body: { status: "ok", service: "orion-sync", version: "fake", features: fake.features } };
    if (req.method === "GET" && path === "/v1/health") return { status: 200, body: { status: "ok", version: "faux Hermes" } };

    if (req.method === "POST" && path === "/orion/v1/auth/device") {
      const now = Date.now();
      while (attempts.length && attempts[0] < now - 60_000) attempts.shift();
      if (attempts.push(now) > 10) return fail(429, "rate_limited", "Trop d'essais. Réessaie dans une minute.", { "Retry-After": "60" });
      const body = await readJson(req);
      const { assertion, device, name, platform } = body ?? {};
      if (typeof assertion !== "string" || typeof device !== "string" || !device || typeof name !== "string" || name.length < 1 || name.length > 60 || (platform !== "mac" && platform !== "ios")) {
        return fail(400, "invalid_request", "Il manque un champ, ou il est trop long.");
      }
      if (!fake.account || !fake.features.includes("accounts")) return fail(404, "accounts_disabled", "Ce serveur n'accepte pas encore les comptes.");
      const refused = await verifyAssertion(assertion);
      if (refused) return fail(401, "invalid_assertion", "Ton serveur a refusé la connexion. Reconnecte-toi.");
      // Le même appareil qui se réinscrit reçoit une nouvelle clé ; l'ancienne est coupée.
      for (const old of fake.devices) if (old.device === device && !old.revokedAt) old.revokedAt = now;
      const key = secret("ord");
      const record: DeviceRecord = { id: `dev_${randomBytes(8).toString("hex")}`, device, name, platform, keyHash: b64url(sha256(key)), createdAt: now, lastSeenAt: now };
      fake.devices.push(record);
      return { status: 201, body: { device: publicDevice(record, record), key } };
    }

    // Sans compte : la clé de Hermes contre une clé d'appareil (apps/sync/src/server.ts, enrollWithKey).
    if (req.method === "POST" && path === "/orion/v1/auth/key") {
      if (!fake.features.includes("key-signin")) return fail(404, "key_signin_disabled", "Ce serveur n'accepte pas la connexion avec la clé de Hermes.");
      const now = Date.now();
      while (keyAttempts.length && keyAttempts[0] < now - 60_000) keyAttempts.shift();
      if (keyAttempts.push(now) > 10) return fail(429, "rate_limited", "Trop d'essais de connexion : réessaie dans une minute.", { "Retry-After": "60" });
      const body = await readJson(req);
      const { key: given, device, name, platform } = body ?? {};
      if (typeof given !== "string" || typeof device !== "string" || !device || typeof name !== "string" || name.length < 1 || name.length > 60 || (platform !== "mac" && platform !== "ios" && platform !== "web")) {
        return fail(400, "invalid_request", "Inscription invalide : il manque un champ, ou il est trop long.");
      }
      if (given.trim() !== fake.hermesKey) return fail(401, "wrong_server_key", "Cette clé ne correspond pas à celle de Hermes sur ce serveur.");
      for (const old of fake.devices) if (old.device === device && !old.revokedAt) old.revokedAt = now;
      const key = secret("ord");
      const record: DeviceRecord = { id: `dev_${randomBytes(8).toString("hex")}`, device, name, platform, keyHash: b64url(sha256(key)), createdAt: now, lastSeenAt: now };
      fake.devices.push(record);
      return { status: 201, body: { device: publicDevice(record, record), key } };
    }

    // L'écran du fournisseur, dans le navigateur : « Autoriser » tout de suite, ou ?refuser.
    const authorize = /^\/autoriser\/([^/]+)$/.exec(path);
    if (req.method === "GET" && authorize) {
      const target = fake.apps?.accounts.find((a) => a.id === decodeURIComponent(authorize[1]) && a.status === "pending");
      if (!target) return { status: 404, body: "<p>Ce lien n'est plus valable.</p>" };
      const refused = url.searchParams.has("refuser");
      target.status = refused ? "failed" : "active";
      if (!refused) target.identity = target.toolkit === "slack" ? "camille · Exemple" : "camille@example.com";
      return { status: 200, body: `<h1>${refused ? "L'autorisation n'a pas abouti" : "C'est fait"}</h1><p>Tu peux fermer cet onglet et revenir dans Orion.</p>` };
    }

    // Tout le reste demande une clé.
    const who = authenticate(req);
    if (!("id" in who)) return who;

    // Le faux Hermes : les runs, les sessions, la mémoire et les documents (fakeHermes.ts).
    const hermes = await hermesRoute(fake.hermes, fake.features, req, res, path);
    if (hermes !== undefined) return hermes;

    // Les applications connectées : ce que relaie le vrai service vers orionspace.ai (apps/sync/src/apps.ts).
    if (path.startsWith("/orion/v1/apps/") && fake.apps) {
      const apps = fake.apps;
      const same = (a: string | null, b: string) => a !== null && a.toLowerCase() === b.toLowerCase();
      if (req.method === "GET" && path === "/orion/v1/apps/catalog") return { status: 200, body: { toolkits: apps.catalog } };
      if (req.method === "GET" && path === "/orion/v1/apps/accounts") return { status: 200, body: { accounts: apps.accounts } };
      if (req.method === "POST" && path === "/orion/v1/apps/link") {
        const body = (await readJson(req)) ?? {};
        const app = apps.catalog.find((a) => a.toolkit === body.toolkit);
        if (!app) return fail(404, "unknown_toolkit", "Cette application n'est pas proposée.");
        const others = apps.accounts.filter((a) => a.toolkit === app.toolkit);
        let alias = typeof body.alias === "string" ? body.alias.trim() : "";
        if (alias && others.some((a) => same(a.alias, alias))) return fail(409, "alias_taken", `Tu as déjà un compte ${app.name} nommé « ${alias} ».`);
        for (let n = 1; !alias; n++) {
          const candidate = n === 1 ? app.name : `${app.name} ${n}`;
          if (!others.some((a) => same(a.alias, candidate))) alias = candidate;
        }
        const id = `ca_${randomBytes(6).toString("base64url")}`;
        apps.accounts.push({ id, toolkit: app.toolkit, alias, identity: null, status: "pending", createdAt: Date.now() });
        // Le vrai service garde `resume` pour lui (il ne part pas vers orionspace.ai).
        if (fake.features.includes("apps-resume") && body.resume && typeof body.resume === "object") fake.appLinks.set(id, { resume: body.resume, state: "waiting" });
        return { status: 200, body: { id, url: `${fake.url}/autoriser/${id}`, expiresAt: Date.now() + 10 * 60_000 } };
      }
      // La reprise après « Connecter » : la première demande gagne ; un lien inconnu reste à l'app.
      const resumed = /^\/orion\/v1\/apps\/links\/([^/]+)\/(resume|cancel)$/.exec(path);
      if (resumed && req.method === "POST" && fake.features.includes("apps-resume")) {
        const link = fake.appLinks.get(decodeURIComponent(resumed[1]));
        if (resumed[2] === "cancel") {
          if (link?.state === "waiting") link.state = "cancelled";
          return { status: 200, body: { ok: true } };
        }
        if (link?.state === "waiting") link.state = "app";
        return { status: 200, body: { resume: !link || link.state === "app" } };
      }
      const appMatch = /^\/orion\/v1\/apps\/accounts\/([^/]+)$/.exec(path);
      const target = appMatch ? apps.accounts.find((a) => a.id === decodeURIComponent(appMatch[1])) : undefined;
      if (appMatch && !target) return fail(404, "not_found", "Ce compte n'existe pas, ou il est déjà déconnecté.");
      if (target && req.method === "PATCH") {
        const alias = String((await readJson(req))?.alias ?? "").trim();
        if (apps.accounts.some((a) => a.id !== target.id && a.toolkit === target.toolkit && same(a.alias, alias))) {
          return fail(409, "alias_taken", `Tu as déjà un compte nommé « ${alias} ».`);
        }
        target.alias = alias;
        return { status: 200, body: target };
      }
      if (target && req.method === "DELETE") {
        apps.accounts.splice(apps.accounts.indexOf(target), 1);
        return { status: 204 };
      }
    }

    // Les routines : créer, mettre en pause (le vrai service crée une tâche planifiée de Hermes).
    if (path.startsWith("/orion/v1/routines") && fake.features.includes("routines")) {
      if (req.method === "POST" && path === "/orion/v1/routines") {
        const { name, prompt, reminder, schedule, conversationId, agentId } = (await readJson(req)) ?? {};
        if (!name || !(prompt || reminder) || !schedule || !conversationId) return fail(400, "invalid_request", "Il manque le nom, la consigne, l'horaire ou la conversation.");
        const jobId = randomBytes(6).toString("hex");
        // Un rappel simple (`reminder`) ou une tâche (`prompt`) ; une heure unique est aussi le prochain passage.
        const once = (schedule as { kind?: string; at?: string }).kind === "once" ? Date.parse(String((schedule as { at?: string }).at)) : NaN;
        const routine = { key: `default:${jobId}`, jobId, name, ...(reminder ? { reminder } : { prompt }), schedule, timeZone: "Europe/Paris", state: "scheduled", technical: false, nextRunAt: Number.isFinite(once) ? once : null, lastRunAt: null, lastOutcome: null, failureStreak: 0, missed: null, repeat: null, conversationId, agentId: agentId ?? undefined, createdAt: Date.now() };
        fake.routines.push(routine);
        return { status: 201, body: { routine } };
      }
      const pause = /^\/orion\/v1\/routines\/([^/]+)\/pause$/.exec(path);
      const routine = pause && fake.routines.find((r) => r.key === decodeURIComponent(pause[1]));
      if (req.method === "POST" && routine) {
        routine.state = "paused";
        return { status: 200, body: { routine } };
      }
      // « Fait » et « Plus tard » d'un rappel (apps/sync/src/reminders.ts), seulement si `features` a `reminder-actions` :
      // la fiche, et le message `messageId` posé par `putRecord`.
      const reminder = /^\/orion\/v1\/routines\/([^/]+)\/(done|later)$/.exec(path);
      const target = reminder && fake.features.includes("reminder-actions") ? fake.routines.find((r) => r.key === decodeURIComponent(reminder[1])) : undefined;
      if (req.method === "POST" && reminder && target) {
        const { done, at, messageId } = (await readJson(req)) ?? {};
        const message = [...log].reverse().find((c) => c.kind === "message" && c.id === messageId) as { id: string; parent: string | null; data: Record<string, unknown> } | undefined;
        const mark = (next: Record<string, unknown>) => {
          if (!message?.parent) return;
          const { done: _done, later: _later, ...note } = (message.data.reminder ?? {}) as Record<string, unknown>;
          fake.putRecord("message", message.id, { ...message.data, reminder: { ...note, ...next } }, message.parent);
        };
        if (reminder[2] === "done") {
          if (done === false) delete target.doneAt;
          else target.doneAt = Date.now();
          fake.putRecord("routine", String(target.key), target);
          mark(done === false ? {} : { done: target.doneAt });
          return { status: 200, body: { routine: target } };
        }
        if (typeof at !== "number" || at < Date.now() - 60_000) return fail(400, "invalid_request", "Choisis une heure à venir.");
        const jobId = randomBytes(6).toString("hex");
        const key = `default:${jobId}`;
        const copy: Record<string, unknown> = { ...target, key, jobId, schedule: { kind: "once", at: new Date(at).toISOString() }, state: "scheduled", nextRunAt: at, lastRunAt: null };
        delete copy.doneAt;
        fake.routines.push(copy);
        fake.putRecord("routine", key, copy);
        mark({ later: { at, key } });
        return { status: 200, body: { routine: copy, at } };
      }
    }

    // La bibliothèque de savoir-faire, comme le vrai service (sans tableau de bord de Hermes derrière).
    if (path.startsWith("/orion/v1/skills") && fake.features.includes("skills")) {
      const hub = (s: FakeHubSkill) => ({ id: s.id, name: s.name, summary: s.summary, source: s.source, official: s.official, category: s.category, installed: fake.skills.some((k) => k.name === s.name) });
      if (req.method === "GET" && path === "/orion/v1/skills/hub") {
        const q = (url.searchParams.get("q") ?? "").toLowerCase();
        return { status: 200, body: { skills: fake.hub.filter((s) => (q ? `${s.name} ${s.summary}`.toLowerCase().includes(q) : s.official)).map(hub) } };
      }
      if (req.method === "GET" && path === "/orion/v1/skills/hub/preview") {
        const s = fake.hub.find((h) => h.id === url.searchParams.get("id"));
        if (!s) return fail(404, "not_found", "Ce savoir-faire n'est plus dans la bibliothèque.");
        return { status: 200, body: { ...hub(s), method: s.method, files: s.hasCode ? ["SKILL.md", "scripts/run.py"] : ["SKILL.md"], hasCode: s.hasCode, check: s.check, warnings: s.check === "warn" ? ["Runs a shell command."] : [] } };
      }
      // Les mises à jour des catalogues (ticket #22) : la vérification de la nouvelle version est celle du catalogue du même nom.
      const outdated = () =>
        fake.skills
          .filter((s) => s.update)
          .map((s) => {
            const h = fake.hub.find((x) => x.name === s.name);
            return { name: s.name, title: s.title, hasCode: h?.hasCode ?? false, check: h?.check ?? "ok", warnings: h?.check === "warn" ? ["Runs a shell command."] : [] };
          });
      if (fake.features.includes("skills-update") && req.method === "GET" && path === "/orion/v1/skills/hub/updates") return { status: 200, body: { updates: outdated() } };
      if (fake.features.includes("skills-update") && req.method === "POST" && path === "/orion/v1/skills/hub/update") {
        const accept = (await readJson(req))?.accept === true;
        const updates = outdated();
        if (!updates.length) return fail(409, "up_to_date", "Tes savoir-faire sont déjà à jour.");
        if (updates.some((u) => u.check === "block")) return fail(409, "unsafe", "La nouvelle version n'est pas sûre : rien n'a été mis à jour.");
        if (!accept && updates.some((u) => u.check !== "ok" || u.hasCode)) return fail(409, "needs_approval", "Lis ce que la vérification dit de ces mises à jour, puis confirme.");
        for (const u of updates) {
          const { update: _, ...skill } = fake.skills.find((s) => s.name === u.name)!;
          fake.putSkill(u.name, skill);
        }
        return { status: 200, body: { updated: updates.map((u) => u.name), left: [] } };
      }
      if (req.method === "POST" && path === "/orion/v1/skills/install") {
        const id = (await readJson(req))?.id;
        const s = fake.hub.find((h) => h.id === id);
        if (!s) return fail(404, "not_found", "Ce savoir-faire n'est plus dans la bibliothèque.");
        if (s.check === "block") return fail(409, "unsafe", "Ce savoir-faire n'est pas sûr : il ne peut pas être installé.");
        await new Promise((r) => setTimeout(r, 1500));
        const skill: FakeSkill = { name: s.name, title: s.name.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase()), summary: s.summary, description: s.summary, category: null, origin: "added", french: false, addedAt: Date.now(), method: s.method };
        fake.putSkill(s.name, skill);
        return { status: 201, body: { skill } };
      }
      if (req.method === "POST" && path === "/orion/v1/skills/refresh") return { status: 200, body: { count: fake.skills.length } };
      if (req.method === "POST" && path === "/orion/v1/skills") {
        const { title, summary, method } = (await readJson(req)) ?? {};
        if (!title || !summary || !method) return fail(400, "invalid_request", "Il manque le titre, la phrase ou la méthode.");
        const name = String(title).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        const skill: FakeSkill = { name, title, summary, description: summary, category: "orion", origin: "learned", french: true, addedAt: Date.now(), method: `# ${title}\n\n${method}` };
        fake.putSkill(name, skill);
        return { status: 201, body: { skill } };
      }
      const named = /^\/orion\/v1\/skills\/([^/]+)$/.exec(path);
      const skill = named && fake.skills.find((k) => k.name === decodeURIComponent(named[1]));
      if (named && !skill) return fail(404, "not_found", "Ce savoir-faire n'est plus dans la bibliothèque.");
      if (skill && req.method === "GET") return { status: 200, body: { method: skill.method } };
      if (skill && req.method === "PATCH") {
        const { title, summary, method } = (await readJson(req)) ?? {};
        const next = { ...skill, ...(title ? { title } : {}), ...(summary ? { summary } : {}), ...(method ? { method } : {}), french: true };
        fake.putSkill(skill.name, next);
        return { status: 200, body: { skill: next } };
      }
      if (skill && req.method === "DELETE") {
        if (skill.origin === "base") return fail(409, "conflict", "Un savoir-faire de base ne se supprime pas : retire-le de tes agents.");
        fake.putSkill(skill.name, null);
        return { status: 204 };
      }
    }

    // Le carnet d'erreurs, comme le vrai service.
    if (path.startsWith("/orion/v1/lessons") && fake.features.includes("lessons")) {
      if (req.method === "POST" && path === "/orion/v1/lessons") {
        const { agentId, mistake, why, rule, skill, conversationId } = (await readJson(req)) ?? {};
        if (!agentId || !mistake || !rule) return fail(400, "invalid_request", "Il manque l'erreur ou la leçon.");
        const same = fake.lessons.find((l) => l.agentId === agentId && l.rule === rule);
        const lesson: Lesson = same
          ? { ...same, state: "kept" }
          : { id: randomBytes(8).toString("hex"), agentId, mistake, why: why ?? "", rule, skill: fake.skills.some((k) => k.name === skill) ? skill : null, state: "kept", source: "conversation", conversationId: conversationId ?? null, createdAt: Date.now() };
        fake.putLesson(lesson.id, lesson);
        return { status: 201, body: { lesson } };
      }
      const m = /^\/orion\/v1\/lessons\/([^/]+)(\/keep)?$/.exec(path);
      const lesson = m && fake.lessons.find((l) => l.id === m[1]);
      if (m && !lesson) return fail(404, "not_found", "Cette leçon n'est plus dans le carnet.");
      if (lesson && m?.[2] && req.method === "POST") {
        const kept: Lesson = { ...lesson, state: "kept" };
        fake.putLesson(lesson.id, kept);
        return { status: 200, body: { lesson: kept } };
      }
      if (lesson && !m?.[2] && req.method === "DELETE") {
        fake.putLesson(lesson.id, null);
        return { status: 204 };
      }
    }

    // Le brief : ses promesses à suivre (« Le suivre » en fait une attente « en cours »), comme le vrai service.
    if (path.startsWith("/orion/v1/brief/") && req.method === "POST" && fake.features.includes("brief")) {
      if (path === "/orion/v1/brief/refresh") return { status: 200, body: { brief: fake.brief } };
      // « Jeter » le brouillon d'un mail (apps/sync/src/drafts.ts, ticket #10).
      if (path === "/orion/v1/brief/drafts/discard" && fake.features.includes("brief-drafts")) {
        const item = (await readJson(req))?.item;
        if (!fake.brief?.mail.some((m) => m.id === item && m.draft)) return fail(404, "not_found", "Ce brouillon n'est plus dans le brief.");
        fake.putRecord("brief", fake.brief.day, { ...fake.brief, mail: fake.brief.mail.map(({ draft, ...m }) => (m.id === item || !draft ? m : { ...m, draft })) });
        return { status: 200, body: { brief: fake.brief } };
      }
      const m = /^\/orion\/v1\/brief\/promises\/([^/]+)\/(follow|decline)$/.exec(path);
      const promise = m && fake.features.includes("promises") ? fake.brief?.promises?.find((p) => p.id === m[1]) : undefined;
      if (!fake.brief || !promise) return fail(404, "not_found", "Cette promesse n'est plus proposée.");
      const body = (await readJson(req)) ?? {};
      if (m![2] === "follow" && (typeof body.sessionId !== "string" || typeof body.agent?.instructions !== "string")) return fail(400, "invalid_request", "Agent invalide.");
      const promises = fake.brief.promises!.filter((p) => p !== promise);
      const ongoing = m![2] === "follow" ? [...(fake.brief.ongoing ?? []), { ...promise, id: `${promise.id}:p-00000000` }] : fake.brief.ongoing;
      fake.putRecord("brief", fake.brief.day, { ...fake.brief, promises, ongoing });
      return { status: 200, body: { brief: fake.brief } };
    }
    // « Appris cette nuit » (ticket #11) : « Retirer » ou « Annuler » marque le fait comme défait dans la fiche du jour.
    const learned = /^\/orion\/v1\/dream\/undo\/([^/]+)$/.exec(path);
    if (learned && req.method === "POST" && fake.features.includes("night-facts")) {
      if (!fake.brief?.learned?.some((l) => l.id === learned[1])) return fail(404, "not_found", "Ce souvenir n'est plus dans le brief.");
      fake.putRecord("brief", fake.brief.day, { ...fake.brief, learned: fake.brief.learned.map((l) => (l.id === learned[1] ? { ...l, undone: true as const } : l)) });
      return { status: 200, body: { brief: fake.brief } };
    }
    const cancelWait = /^\/orion\/v1\/waits\/([^/]+)\/cancel$/.exec(path);
    if (cancelWait && req.method === "POST" && fake.features.includes("waits")) {
      if (fake.brief) fake.putRecord("brief", fake.brief.day, { ...fake.brief, ongoing: (fake.brief.ongoing ?? []).filter((w) => w.id !== cancelWait[1]) });
      return { status: 200, body: { waits: [] } };
    }

    // Le coffre, comme le vrai service : jamais le mot de passe dans une réponse.
    if (path.startsWith("/orion/v1/vault/") && fake.features.includes("vault")) {
      const shown = ({ password: _, ...login }: FakeSync["vault"][number]) => login;
      if (req.method === "GET" && path === "/orion/v1/vault/logins") return { status: 200, body: { logins: [...fake.vault].reverse().map(shown) } };
      if (req.method === "POST" && path === "/orion/v1/vault/logins") {
        const { origin, username, password, label } = (await readJson(req)) ?? {};
        let site: URL;
        try {
          site = new URL(/^https?:\/\//.test(String(origin)) ? String(origin) : `https://${String(origin)}`);
        } catch {
          return fail(400, "invalid_request", "Cette adresse de site n'est pas valide.");
        }
        if (site.protocol !== "https:") return fail(400, "invalid_request", "Ce site n'est pas sécurisé (pas de cadenas dans ton navigateur) : Orion n'y range pas de mot de passe.");
        if (typeof username !== "string" || !username.trim() || typeof password !== "string" || !password) return fail(400, "invalid_request", "Écris ton identifiant et ton mot de passe.");
        const login = { id: `vault_${randomBytes(6).toString("hex")}`, label: typeof label === "string" && label ? label : site.host, origin: site.origin, username: username.trim(), password, addedAt: Date.now() };
        fake.vault.push(login);
        return { status: 201, body: { login: shown(login) } };
      }
      const loginMatch = /^\/orion\/v1\/vault\/logins\/(vault_[a-f0-9]+)(\/password)?$/.exec(path);
      const target = loginMatch ? fake.vault.find((l) => l.id === loginMatch[1]) : undefined;
      if (loginMatch && !target) return fail(404, "not_found", "Cette connexion n'est plus dans ton coffre.");
      if (target && loginMatch?.[2] && req.method === "POST") {
        const password = (await readJson(req))?.password;
        if (typeof password !== "string" || !password) return fail(400, "invalid_request", "Écris le nouveau mot de passe.");
        fake.vault.splice(fake.vault.indexOf(target), 1);
        const login = { ...target, id: `vault_${randomBytes(6).toString("hex")}`, password, addedAt: Date.now() };
        fake.vault.push(login);
        return { status: 200, body: { login: shown(login) } };
      }
      if (target && req.method === "DELETE") {
        fake.vault.splice(fake.vault.indexOf(target), 1);
        return { status: 204 };
      }

      // Les adresses : leur nom et leur site, jamais leur contenu (fonction « vault-addresses »).
      if (path.startsWith("/orion/v1/vault/addresses") && fake.features.includes("vault-addresses")) {
        const shownAddress = ({ fields: _, ...address }: FakeSync["vaultAddresses"][number]) => address;
        const added = async () => {
          const raw = ((await readJson(req)) ?? {}) as Record<string, unknown>;
          let site: URL;
          try {
            site = new URL(/^https?:\/\//.test(String(raw.origin)) ? String(raw.origin) : `https://${String(raw.origin)}`);
          } catch {
            return fail(400, "invalid_request", "Cette adresse de site n'est pas valide.");
          }
          if (site.protocol !== "https:") return fail(400, "invalid_request", "Ce site n'est pas sécurisé (pas de cadenas dans ton navigateur) : Orion n'y range pas ton adresse.");
          const fields: Record<string, string> = {};
          for (const key of ["line1", "line2", "postalCode", "city", "country"]) if (typeof raw[key] === "string" && String(raw[key]).trim()) fields[key] = String(raw[key]).trim();
          if (!fields.line1 || !fields.postalCode || !fields.city || !fields.country) return fail(400, "invalid_request", "Écris la rue, le code postal, la ville et le pays.");
          const label = typeof raw.label === "string" && raw.label.trim() ? raw.label.trim() : "Mon adresse";
          const address = { id: `vault_${randomBytes(6).toString("hex")}`, label, origin: site.origin, addedAt: Date.now(), fields };
          fake.vaultAddresses.push(address);
          return { status: 201, body: { address: shownAddress(address) } };
        };
        if (req.method === "GET" && path === "/orion/v1/vault/addresses") return { status: 200, body: { addresses: [...fake.vaultAddresses].reverse().map(shownAddress) } };
        if (req.method === "POST" && path === "/orion/v1/vault/addresses") return added();
        const id = /^\/orion\/v1\/vault\/addresses\/(vault_[a-f0-9]+)$/.exec(path)?.[1];
        const old = id ? fake.vaultAddresses.find((a) => a.id === id) : undefined;
        if (id && !old) return fail(404, "not_found", "Cette adresse n'est plus dans ton coffre.");
        if (old && req.method === "POST") {
          const res = await added();
          if (res.status === 201) fake.vaultAddresses.splice(fake.vaultAddresses.indexOf(old), 1);
          return res.status === 201 ? { ...res, status: 200 } : res;
        }
        if (old && req.method === "DELETE") {
          fake.vaultAddresses.splice(fake.vaultAddresses.indexOf(old), 1);
          return { status: 204 };
        }
      }
    }

    // Les projets et l'agent Dev, comme le vrai service (fonction « projects »).
    if (path.startsWith("/orion/v1/projects") && fake.features.includes("projects") && fake.projects) {
      const projects = fake.projects;
      if (req.method === "GET" && path === "/orion/v1/projects") return { status: 200, body: projects.state };
      const m = /^\/orion\/v1\/projects\/([^/]+)\/(diff|revert|commit|push|deploy|processes\/([^/]+)\/(start|stop|restart|logs))$/.exec(path);
      const project = m && projects.state.projects.find((p) => p.id === decodeURIComponent(m[1]));
      if (!m || !project) return fail(404, "unknown_project", "Ce projet n'est pas sur ton serveur.");
      const dev = project.dev;
      const diff = (projects.diffs[project.id] ??= { files: [], truncated: false });
      if (m[2] === "diff" && req.method === "GET") return { status: 200, body: { ok: true, ...diff } };
      if (m[2] === "revert" && req.method === "POST" && dev) {
        const file = (await readJson(req))?.path;
        if (!dev.files.some((f) => f.path === file)) return fail(404, "not_found", "Ce fichier n'a pas changé.");
        dev.files = dev.files.filter((f) => f.path !== file);
        diff.files = diff.files.filter((f) => f.path !== file);
        return { status: 200, body: { ok: true } };
      }
      if (m[2] === "commit" && req.method === "POST" && dev) {
        const message = (await readJson(req))?.message;
        if (typeof message !== "string" || !message.trim()) return fail(400, "invalid_request", "Écris un message pour ce commit.");
        if (dev.files.length === 0) return fail(409, "nothing_to_commit", "Rien à committer : aucun fichier n'a changé.");
        dev.files = [];
        diff.files = [];
        dev.ahead += 1;
        dev.head = randomBytes(4).toString("hex").slice(0, 7);
        return { status: 200, body: { commit: dev.head, subject: message.trim().split("\n")[0] } };
      }
      if (m[2] === "push" && req.method === "POST" && dev) {
        dev.ahead = 0;
        return { status: 200, body: { branch: dev.branch, output: `To github.com:camille/${project.id}.git` } };
      }
      // La mise en ligne : lancée, sans l'attendre (202) ; son état arrive avec GET /projects, une seule à la fois.
      if (m[2] === "deploy" && req.method === "POST") {
        if (!project.prod?.canDeploy) return fail(409, "project_failed", "Ce projet ne sait pas encore se mettre en ligne.");
        if (project.deploy?.state === "running") return fail(409, "deploy_running", "Une mise en ligne de ce projet est déjà en cours.");
        // Comme le vrai service : « user » (l'app) ou « agent » (l'agent Dev, par son outil).
        const deploy = { state: "running" as const, by: "user", startedAt: Date.now() };
        project.deploy = deploy;
        setTimeout(() => {
          project.deploy = {
            ...deploy,
            state: "done",
            steps: [
              { command: "git pull --ff-only", code: 0, output: "Already up to date." },
              { command: "npm ci", code: 0, output: "added 412 packages in 9s" },
              { command: "npm run build", code: 0, output: "✓ Compiled successfully" },
              { command: `pm2 restart ${project.id}-web`, code: 0, output: `[PM2] [${project.id}-web](0) ✓` },
            ],
          };
        }, projects.deployMs ?? 4000).unref();
        return { status: 202, body: { deploy } };
      }
      // Les processus : ceux du site en ligne, ou les copies de travail `<id>-dev`, `<id>-dev-…` ; les autres sont refusés.
      const name = m[3] && decodeURIComponent(m[3]);
      const allowed = name && (project.prod?.processes.some((p) => p.name === name) || name === `${project.id}-dev` || name.startsWith(`${project.id}-dev-`));
      const proc = allowed ? [...(project.prod?.processes ?? []), ...projects.state.devProcesses].find((p) => p.name === name) : undefined;
      if (name && !proc) return fail(404, "unknown_process", "Ce processus n'est pas celui de ce projet.");
      if (proc && m[4] === "logs" && req.method === "GET") return { status: 200, body: projects.logs[proc.name] ?? { out: "", err: "" } };
      if (proc && req.method === "POST") {
        proc.status = m[4] === "stop" ? "stopped" : "online";
        proc.since = m[4] === "stop" ? null : Date.now();
        if (m[4] === "restart") proc.restarts += 1;
        return { status: 200, body: { process: proc } };
      }
    }

    // Le courrier des agents (ticket #50, phase 1), d'après le contrat commun : seulement avec `agent-mail`.
    const agentAddress = /^\/orion\/v1\/agents\/([^/]+)\/address$/.exec(path);
    if ((path.startsWith("/orion/v1/agent-mail") || agentAddress) && fake.features.includes("agent-mail")) {
      const mail = fake.mail;
      mail.calls.push(`${req.method} ${path}`);
      const refuse = (status: number, error: string, message: string, extra: Record<string, unknown> = {}): Reply => ({ status, body: { error, message, ...extra } });
      if (req.method === "GET" && path === "/orion/v1/agent-mail") {
        return { status: 200, body: { domain: mail.domain, handle: mail.handle, suggestion: mail.handle ? null : mail.suggestion, addresses: mail.addresses.map(publicAddress) } };
      }
      if (agentAddress) {
        const agentId = decodeURIComponent(agentAddress[1]);
        const body = (await readJson(req)) ?? {};
        const own = mail.addresses.find((a) => a.agentId === agentId);
        if (req.method === "POST") {
          if (own) return { status: 200, body: publicAddress(own) };
          const handle = typeof body.handle === "string" ? body.handle : undefined;
          if (handle && !mail.handle) {
            if (!/^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])$/.test(handle)) return refuse(400, "invalid", "Cette fin d'adresse n'est pas valable : des lettres, des chiffres et des tirets, de 2 à 30.");
            if (mail.taken.includes(handle)) return refuse(409, "taken", `« ${handle} » est déjà prise. Choisis une autre fin d'adresse.`);
            mail.handle = handle;
          }
          if (!mail.handle) return refuse(409, "handle_needed", "Choisis d'abord la fin des adresses de tes agents.", { suggestion: mail.suggestion });
          if (mail.addresses.length >= mail.max) return refuse(409, "too_many", `Ton serveur a déjà ${mail.max} adresses : c'est le maximum.`);
          const base = slug(typeof body.name === "string" ? body.name : "");
          let local = `${base}.${mail.handle}`;
          for (let n = 2; mail.addresses.some((a) => a.address === local); n++) local = `${base}${n}.${mail.handle}`;
          const created: FakeMailAddress = { address: local, email: `${local}@${mail.domain}`, agentId, display: typeof body.display === "string" ? body.display.slice(0, 80) : base, state: "open", createdAt: Date.now(), closedAt: null, blocked: [], tags: [] };
          mail.addresses.push(created);
          addressRecord(created);
          mail.created?.(created);
          return { status: 201, body: publicAddress(created) };
        }
        if (req.method === "PATCH") {
          if (!own) return fail(404, "not_found", "Cet agent n'a pas d'adresse.");
          if (body.state === "open" || body.state === "closed") {
            own.state = body.state;
            own.closedAt = body.state === "closed" ? Date.now() : null;
          }
          addressRecord(own);
          return { status: 200, body: publicAddress(own) };
        }
      }
      if (req.method === "GET" && path === "/orion/v1/agent-mail/usage") {
        const month = new Date().toISOString().slice(0, 7);
        const addresses = Object.fromEntries(mail.addresses.map((a) => [a.address, { received: mail.mails.filter((m) => m.address === a.address).length, refused: 0 }]));
        return { status: 200, body: { month, received: mail.mails.length, refused: mail.refused, addresses } };
      }
      if (path === "/orion/v1/agent-mail/block" && (req.method === "POST" || req.method === "DELETE")) {
        const body = (await readJson(req)) ?? {};
        const target = mail.addresses.find((a) => a.address === body.address);
        if (!target || typeof body.sender !== "string") return fail(404, "not_found", "Cette adresse n'est pas à ton serveur.");
        target.blocked = req.method === "POST" ? [...new Set([...target.blocked, body.sender])] : target.blocked.filter((s) => s !== body.sender);
        addressRecord(target);
        return { status: 204 };
      }
      const one = /^\/orion\/v1\/agent-mail\/(ml_[0-9a-f]{24})(\/file)?$/.exec(path);
      const target = one ? mail.mails.find((m) => m.id === one[1]) : undefined;
      if (!one || !target) return fail(404, "not_found", "Ce mail n'est plus dans la boîte.");
      if (one[2] && req.method === "POST") {
        const n = (await readJson(req))?.n;
        const attachment = target.attachments.find((a) => a.n === n);
        if (!attachment) return fail(404, "not_found", "Cette pièce jointe n'existe pas.");
        attachment.documentId ??= `doc_${randomBytes(8).toString("hex")}`;
        fake.putRecord("document", attachment.documentId, { name: attachment.name, mime: attachment.mime, size: attachment.size, path: `/documents/${attachment.name}`, textChars: 0, addedAt: Date.now(), updatedAt: Date.now(), category: "Pièce jointe" });
        mailRecord(target);
        return { status: 200, body: { documentId: attachment.documentId } };
      }
      if (req.method === "GET") {
        target.read = true;
        mailRecord(target);
        const { agentId: _, read: __, pinned: ___, ...shown } = target;
        return { status: 200, body: { ...shown, code: target.verified ? target.code : null } };
      }
      if (req.method === "PATCH") {
        const body = (await readJson(req)) ?? {};
        if (typeof body.read === "boolean") target.read = body.read;
        if (typeof body.pinned === "boolean") target.pinned = body.pinned;
        mailRecord(target);
        return { status: 204 };
      }
      if (req.method === "DELETE") {
        mail.mails.splice(mail.mails.indexOf(target), 1);
        mailRecord(target, true);
        return { status: 204 };
      }
    }

    if (req.method === "GET" && path === "/orion/v1/devices") {
      const list = fake.devices.filter((d) => !d.revokedAt).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
      return { status: 200, body: { devices: list.map((d) => publicDevice(d, who)) } };
    }
    const deviceMatch = /^\/orion\/v1\/devices\/([^/]+)$/.exec(path);
    if (req.method === "DELETE" && deviceMatch) {
      const target = fake.devices.find((d) => d.id === decodeURIComponent(deviceMatch[1]) && !d.revokedAt);
      if (!target) return fail(404, "not_found", "Cet appareil n'existe pas.");
      target.revokedAt = Date.now();
      for (const [stream, id] of streams) if (id === target.id) stream.end();
      return { status: 204 };
    }

    if (req.method === "GET" && path === "/orion/v1/profiles") {
      return { status: 200, body: { profiles: [...fake.profiles].map(([name, { updatedAt }]) => ({ name, updatedAt })) } };
    }
    const profileMatch = /^\/orion\/v1\/profiles\/([^/]+)$/.exec(path);
    if (profileMatch) {
      const name = decodeURIComponent(profileMatch[1]);
      if (!PROFILE_NAME.test(name) || name.toLowerCase() === "default") return fail(400, "invalid_request", "Nom de profil invalide.");
      if (req.method === "PUT") {
        const key = (await readJson(req))?.key;
        if (typeof key !== "string" || !key) return fail(400, "invalid_request", "Il manque la clé.");
        if (fake.hermesProfiles.get(name) !== key) return fail(400, "invalid_profile_key", "Hermes ne reconnaît pas cette clé.");
        fake.profiles.set(name, { key, updatedAt: Date.now() });
        return { status: 204 };
      }
      if (req.method === "DELETE") {
        fake.profiles.delete(name);
        return { status: 204 };
      }
    }

    // Juste assez de la synchro et du relais vers Hermes pour que l'app tourne.
    if (req.method === "GET" && path === "/orion/v1/changes") {
      const since = Number(url.searchParams.get("since") ?? 0);
      return { status: 200, body: { changes: log.filter((c) => c.rev > since), more: false, latest: Math.max(since, log.length) } };
    }
    if (req.method === "POST" && path === "/orion/v1/changes") {
      const changes = ((await readJson(req))?.changes ?? []) as FakeSync["received"];
      const kinds = new Set(["agent", "conversation", "message", "agentMemory", "profile", "view", "viewItem", ...(fake.features.includes("library") ? ["libraryPin"] : []), ...(fake.features.includes("sends-review") ? ["sendRule"] : []), ...(fake.features.includes("trust") ? ["grant"] : [])]);
      if (!changes.every((c) => kinds.has(c?.kind))) return fail(400, "invalid_request", "Changement invalide.");
      fake.received.push(...changes);
      return { status: 200, body: { applied: changes.map(() => true) } };
    }
    if (req.method === "GET" && path === "/orion/v1/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      res.write(": bonjour\n\n");
      streams.set(res, who.id);
      req.on("close", () => streams.delete(res));
      return null;
    }
    // Le navigateur du Mac (apps/sync/src/browser.ts) : le flux des commandes, et leurs résultats.
    if (req.method === "GET" && path === "/orion/v1/browser/channel" && fake.features.includes("browser")) {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      res.write(": bonjour\n\n");
      browserChannel = res;
      req.on("close", () => browserChannel === res && (browserChannel = null));
      return null;
    }
    if (req.method === "POST" && path === "/orion/v1/browser/result" && fake.features.includes("browser")) {
      fake.browserResults.push((await readJson(req)) ?? {});
      return { status: 200, body: { ok: true } };
    }
    if (req.method === "POST" && /^\/orion\/v1\/(presence|push\/)/.test(path)) return { status: 200, body: {} };
    // Les pauses des groupes (apps/sync/src/groups.ts, ticket 16) : « Arrêter » et « Reprendre » réécrivent la fiche
    // `groupState` posée par `putRecord`. Seulement si `features` a `holds`.
    if (req.method === "POST" && path === "/orion/v1/groups/hold" && fake.features.includes("holds")) {
      const { conversationId, agentId, held } = (await readJson(req)) ?? {};
      if (typeof conversationId !== "string" || typeof agentId !== "string" || typeof held !== "boolean") return fail(400, "invalid_request", "Pause invalide.");
      const before = [...log].reverse().find((c) => c.kind === "groupState" && c.id === conversationId)?.data as { holds?: Record<string, unknown>; heldMessages?: unknown } | undefined;
      const holds = { ...before?.holds };
      if (held) holds[agentId] ??= { at: Date.now() };
      else delete holds[agentId];
      fake.putRecord("groupState", conversationId, { holds, heldMessages: before?.heldMessages ?? {} }, conversationId);
      return { status: 200, body: { ok: true } };
    }
    // Les envois retenus (apps/sync/src/sends.ts) : une fiche `send` posée par `putRecord`, envoyée ou annulée.
    const sendMatch = /^\/orion\/v1\/sends\/([0-9a-f-]{36})$/.exec(path);
    if (req.method === "POST" && sendMatch) {
      const held = [...log].reverse().find((c) => c.kind === "send" && c.id === sendMatch[1])?.data as Record<string, unknown> | null | undefined;
      if (!held) return fail(404, "not_found", "Cet envoi n'existe plus.");
      if (!["pending", "late", "leaving"].includes(held.state as string)) return fail(409, "conflict", "Il n'est plus en attente.");
      const next = { ...held, state: (await readJson(req))?.decision === "send" ? "sent" : "cancelled", decidedAt: Date.now() };
      fake.putRecord("send", sendMatch[1], next);
      return { status: 200, body: { send: next } };
    }
    // Les missions (apps/sync/src/missions.ts, ticket 17) : la réponse à la question d'une mission, et « Arrêter », sur
    // la fiche `message` posée par `putRecord` (la réponse s'écrit dans le fil). Seulement si `features` a `mission-questions`.
    if (req.method === "POST" && (path === "/orion/v1/missions/answer" || path === "/orion/v1/missions/stop") && fake.features.includes("mission-questions")) {
      const body = (await readJson(req)) ?? {};
      const latest = [...log].reverse().find((c) => c.kind === "message" && c.id === body.messageId);
      const message = latest?.data as { missions?: { id: string; state: string; threadId?: string }[] } | null | undefined;
      const mission = message?.missions?.find((m) => m.id === body.missionId);
      const answering = path.endsWith("/answer");
      if (!latest || !message || !mission || !["running", "needs_input"].includes(mission.state) || (answering && mission.state !== "needs_input")) return fail(409, "conflict", "Cette mission n'attend plus de réponse.");
      const { question: _q, askedAt: _a, ...rest } = mission as Record<string, unknown>;
      const next = answering ? { ...rest, state: "running" } : { ...mission, state: "stopped", endedAt: Date.now() };
      const missions = message.missions!.map((m) => (m.id === mission.id ? next : m));
      const user = body.user as { id: string } | undefined;
      if (answering && user && mission.threadId) fake.putRecord("message", user.id, { ...user, role: "user" }, mission.threadId);
      fake.putRecord("message", latest.id, { ...message, missions }, (latest.parent as string | null) ?? undefined);
      return { status: 200, body: answering ? { missions } : { stopped: true } };
    }
    // Les niveaux de confiance (apps/sync/src/access.ts, journal.ts, ticket 7) : juste de quoi les voir dans l'app.
    const accessMatch = /^\/orion\/v1\/access\/([0-9a-f-]{36})$/.exec(path);
    if (req.method === "POST" && accessMatch && fake.features.includes("trust")) {
      const asked = [...log].reverse().find((c) => c.kind === "access" && c.id === accessMatch[1])?.data as Record<string, unknown> | null | undefined;
      if (!asked) return fail(404, "not_found", "Cette demande n'existe plus.");
      if (asked.state !== "pending") return fail(409, "conflict", "Cette demande n'attend plus de réponse.");
      const decision = (await readJson(req))?.decision;
      const next = { ...asked, state: decision === "deny" ? "denied" : "allowed", decision, decidedAt: Date.now() };
      fake.putRecord("access", accessMatch[1], next);
      return { status: 200, body: { access: next } };
    }
    if (path === "/orion/v1/journal" && fake.features.includes("trust")) {
      if (req.method === "DELETE") {
        fake.journal.length = 0;
        return { status: 204 };
      }
      const agent = url.searchParams.get("agent");
      return { status: 200, body: { entries: fake.journal.filter((e) => !agent || e.agentId === agent), more: false } };
    }
    if (path === "/orion/v1/journal.csv" && fake.features.includes("trust")) {
      res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8" });
      res.end(`﻿Date;Agent;Action\r\n${fake.journal.map((e) => `${new Date(e.at as number).toISOString()};${e.agentName ?? ""};${e.summary}`).join("\r\n")}\r\n`);
      return null;
    }
    if (req.method === "GET" && /^(\/p\/[^/]+)?\/v1\/toolsets$/.test(path)) return { status: 200, body: { data: [{ name: "web", enabled: true }] } };
    return fail(404, "not_found", "Introuvable.");
  };

  const server = createServer((req, res) => void handle(req, res).then((reply) => reply && send(res, reply)));
  fake.url = await listen(server, port);
  // Comme le vrai service : « : keepalive » toutes les 15 s, que le chien de garde de l'app attend (main/watchdog.ts).
  const keepalive = setInterval(() => {
    for (const stream of streams.keys()) stream.write(": keepalive\n\n");
  }, 15_000);
  keepalive.unref();
  fake.close = async () => {
    clearInterval(keepalive);
    for (const stream of streams.keys()) stream.end();
    await stop(server);
  };
  return fake;
}

// ---------------------------------------------------------------- Seul, pour l'app Mac

if (import.meta.main) {
  const owner: FakeUser = { id: "user_01JFAUX", email: "camille@example.com" };
  const account = await startFakeAccount([owner], 4810);
  const sync = await startFakeSync({ issuer: account.url, serverId: "srv_faux", owner: owner.id }, 4811);
  // ORION_FAKE_CATALOG=<fichier> : le catalogue d'un vrai serveur ({ toolkits: [...] }, celui de /orion/v1/apps/catalog).
  if (process.env.ORION_FAKE_CATALOG && sync.apps) {
    const { readFileSync } = await import("node:fs");
    sync.apps.catalog = (JSON.parse(readFileSync(process.env.ORION_FAKE_CATALOG, "utf8")) as { toolkits: FakeCatalogApp[] }).toolkits;
  }
  // ORION_FAKE_PROJECTS=1 : la page Projets et l'agent Dev, avec deux projets d'exemple et la clé du profil « dev ».
  if (process.env.ORION_FAKE_PROJECTS) {
    sync.features.push("projects");
    sync.projects = demoProjects();
    sync.profiles.set("dev", { key: "cle-du-profil-dev", updatedAt: Date.now() });
  }
  // ORION_FAKE_MAIL=1 : le courrier des agents (« agent-mail ») ; la fin « camille » proposée (ORION_FAKE_MAIL=ask : à
  // choisir), et des mails d'exemple dès qu'une adresse est créée.
  if (process.env.ORION_FAKE_MAIL) {
    sync.features.push("agent-mail");
    sync.mail.suggestion = process.env.ORION_FAKE_MAIL === "ask" ? null : "camille";
    sync.mail.created = (address) => setTimeout(() => demoMails(sync, address.address), 1500);
  }
  // Ton propre serveur, sans compte : son adresse et cette clé de Hermes (« Utiliser ton propre serveur »).
  sync.features.push("key-signin");
  console.log(`Ton propre serveur : ${sync.url}, clé de Hermes « ${sync.hermesKey} »`);
  owner.server = { id: "srv_faux", url: sync.url };
  const iphone = sync.addDevice("iPhone de Camille", "ios", Date.now() - 2 * 3_600_000, "ord_iphone_de_camille");
  sync.addDevice("Mac mini du bureau", "mac", Date.now() - 3 * 86_400_000);
  // L'e-mail de WorkOS, ici : le code s'affiche dans le terminal.
  const outbox = account.outbox;
  outbox.push = (...mails) => {
    for (const { email, code } of mails) console.log(`Code pour ${email} : ${code}`);
    return Array.prototype.push.apply(outbox, mails);
  };
  console.log(`Faux orionspace.ai : ${account.url}  (ORION_ACCOUNT_URL)`);
  console.log(`Faux Orion Sync    : ${sync.url}`);
  console.log(`Compte avec serveur: ${owner.email} ; toute autre adresse : « On prépare ton serveur »`);
  console.log(`Clé de l'iPhone    : ${iphone.key}  (pour déconnecter un appareil depuis l'iPhone)`);
  setInterval(() => {}, 1 << 30);
}
