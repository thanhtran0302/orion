/**
 * La reprise après « Connecter » (ticket 4, phase 2). La carte « Connecter » d'une réponse (bloc ```orion-connect```)
 * ouvre l'autorisation ; une fois le compte actif, l'agent doit reprendre la tâche sans qu'on la lui redemande. L'app
 * qui a cliqué le fait elle-même (« C'est connecté : Gmail (…). Tu peux continuer. »), mais si elle a été fermée pendant
 * l'autorisation, personne ne le faisait. Alors l'app donne au service, avec la demande du lien
 * (`POST /orion/v1/apps/link`, champ `resume`), la conversation, la réponse de la carte et de quoi relancer l'agent
 * (comme pour une attente) ; le service surveille le compte, 10 minutes au plus, comme l'app.
 *
 * Une seule reprise : chacun la prend dans la base avant de la faire (`app_links`, de `waiting` à `app` ou `service`, le
 * premier qui y arrive gagne).
 * - L'app voit le compte actif : elle demande la reprise (`POST /orion/v1/apps/links/:id/resume`). `resume: true` : elle
 *   relance l'agent ; `false` : le service l'a déjà fait (ou la conversation a continué sans elle).
 * - Le service voit le compte actif : il laisse d'abord 15 secondes à l'app (`APPS_RESUME_GRACE_MS`), puis vérifie que
 *   rien n'a été dit dans la conversation depuis la carte (comme « Continuer » dans l'app), et relance l'agent par le même
 *   chemin que ses autres relances (groups.ts, `followUp`), groupes compris, avec le même texte que l'app.
 * - « Annuler » sur la carte : personne ne relance (`POST /orion/v1/apps/links/:id/cancel`).
 * La reprise ne part que d'un lien créé par un clic sur une carte : la fenêtre Applications ne donne pas de conversation,
 * et une carte vue sur un autre appareil ne connaît pas le lien.
 *
 * Les applications à clé : le lien est un `kl_…`, qui laisse la place au compte créé quand le formulaire est envoyé ; le
 * compte actif de la même application, créé après le lien, en tient lieu.
 */
import { appsAvailable } from "./apps.ts";
import { devicesAvailable } from "./auth.ts";
import { addAppLink, appLinkActive, appLinkById, dropOldAppLinks, endAppLink, messagesOf, waitingAppLinks, type AppLinkRow } from "./db.ts";
import { HttpError } from "./errors.ts";
import { followUp, type Member } from "./groups.ts";

const ISSUER = (process.env.ACCOUNT_ISSUER ?? "").replace(/\/+$/, "");
const SERVER_KEY = process.env.ACCOUNT_SERVER_KEY ?? "";
/** Les comptes sont relus toutes les 5 secondes tant qu'un lien attend (l'app, elle, toutes les 2 secondes). */
const POLL_MS = Number(process.env.APPS_RESUME_POLL_MS ?? 5000);
const IDLE_MS = 30_000;
/** Ce que le service laisse à l'app qui a cliqué, une fois le compte actif, avant de relancer lui-même. */
const GRACE_MS = Number(process.env.APPS_RESUME_GRACE_MS ?? 15_000);
/** Une autorisation est suivie 10 minutes au plus (la durée du lien), comme dans l'app. */
const MAX_WAIT_MS = 10 * 60_000;
/** Un compte à clé créé un peu avant le lien, d'après l'horloge de Composio, compte quand même. */
const CLOCK_MS = 60_000;
const TIMEOUT_MS = 10_000;
const CATALOG_MS = 10 * 60_000;
/** Le nom d'un profil dédié, comme dans l'app (`profileNameError`, apps/desktop/src/main/agents.ts). */
const PROFILE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** Le service relance l'agent lui-même après « Connecter » : il faut les applications et la clé de Hermes, sauf APPS_RESUME=off. */
export function appsResumeAvailable(): boolean {
  return appsAvailable() && devicesAvailable() && (process.env.APPS_RESUME ?? "on").trim().toLowerCase() !== "off";
}

// ---------------------------------------------------------------- Les comptes et le catalogue, chez compte.orionspace.app

/** Un compte connecté, tel que compte.orionspace.app le donne (docs/connecteurs.md, « Le contrat »). */
export type LinkedAccount = { id: string; toolkit: string; alias: string | null; identity: string | null; status: string; createdAt: number };
/** Une application du catalogue : son slug (`gmail`) et son nom (« Gmail »). */
export type CatalogEntry = { toolkit: string; name: string };

async function connectGet(path: string, timeout: number): Promise<unknown> {
  const res = await fetch(`${ISSUER}/api/connect${path}`, { headers: { Authorization: `Bearer ${SERVER_KEY}` }, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`Applications : ${res.status}`);
  return res.json();
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** Les comptes connectés de ce serveur, actifs ou non (`pending`, `failed`, `expired`). */
export async function linkedAccounts(timeout = TIMEOUT_MS): Promise<LinkedAccount[]> {
  const body = (await connectGet("/accounts", timeout)) as { accounts?: unknown } | null;
  const list = Array.isArray(body?.accounts) ? (body.accounts as Record<string, unknown>[]) : [];
  return list.flatMap((a): LinkedAccount[] =>
    a && typeof a.id === "string" && typeof a.toolkit === "string"
      ? [{ id: a.id, toolkit: a.toolkit, alias: text(a.alias) || null, identity: text(a.identity) || null, status: text(a.status), createdAt: typeof a.createdAt === "number" ? a.createdAt : 0 }]
      : [],
  );
}

let catalog: { at: number; list: Promise<CatalogEntry[]> } | null = null;

/** Le catalogue des applications (le slug et le nom de chacune), gardé 10 minutes. */
export function catalogEntries(timeout = TIMEOUT_MS): Promise<CatalogEntry[]> {
  if (catalog && Date.now() - catalog.at < CATALOG_MS) return catalog.list;
  const list = connectGet("/catalog", timeout).then((body) => {
    const toolkits = (body as { toolkits?: unknown } | null)?.toolkits;
    return (Array.isArray(toolkits) ? (toolkits as Record<string, unknown>[]) : []).flatMap((t): CatalogEntry[] =>
      t && typeof t.toolkit === "string" && typeof t.name === "string" ? [{ toolkit: t.toolkit, name: t.name }] : [],
    );
  });
  const entry = { at: Date.now(), list };
  catalog = entry;
  list.catch(() => catalog === entry && (catalog = null));
  return list;
}

/** Pour comparer deux noms de compte : sans casse ni espaces autour. */
export const sameName = (a: string | null | undefined, b: string | null | undefined): boolean =>
  !!a && !!b && a.trim().toLocaleLowerCase("fr") === b.trim().toLocaleLowerCase("fr");

/** Ce que l'app dit à l'agent une fois connecté (apps/desktop/src/renderer/src/lib/connect.ts, `continueText`) : le même texte. */
export function continueText(app: string, account?: { alias?: string | null; identity?: string | null } | null): string {
  const label = [account?.alias, account?.identity].filter(Boolean).join(", ");
  return `C'est connecté : ${app}${label ? ` (${label})` : ""}. Tu peux continuer.`;
}

// ---------------------------------------------------------------- Ce que l'app donne avec le lien

/** La conversation, la réponse de la carte, l'application, et de quoi relancer l'agent (comme pour une attente, waits.ts). */
export type ResumeRequest = {
  conversationId: string;
  messageId: string;
  /** Le nom de l'application (« Gmail »), pour le texte de reprise. */
  app: string;
  /** Le nom donné au compte dans la demande de lien, s'il y en a un. */
  alias?: string;
  kind: "direct" | "group";
  title: string;
  sessionId: string;
  agent: { id?: string; name: string; instructions: string; profile?: string };
  names: { id: string; name: string }[];
};

const isText = (v: unknown, max = 200): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

/** Le champ `resume` d'une demande de lien, vérifié comme une attente (server.ts, `validWait`). */
export function validResume(input: unknown, alias?: unknown): ResumeRequest {
  const raw = (input ?? {}) as Record<string, unknown>;
  const agent = (raw.agent ?? {}) as Record<string, unknown>;
  if (!isText(raw.conversationId) || !isText(raw.messageId) || !isText(raw.sessionId, 200)) throw new HttpError(400, "Conversation invalide.");
  if (raw.kind !== "direct" && raw.kind !== "group") throw new HttpError(400, "Conversation invalide.");
  if (!isText(raw.app, 120)) throw new HttpError(400, "Application invalide.");
  if (!isText(agent.name, 80) || typeof agent.instructions !== "string" || agent.instructions.length > 60_000) throw new HttpError(400, "Agent invalide.");
  if (agent.profile !== undefined && !(typeof agent.profile === "string" && PROFILE.test(agent.profile))) throw new HttpError(400, "Profil invalide.");
  const names = Array.isArray(raw.names) ? raw.names.filter((n): n is { id: string; name: string } => isText((n as { id?: unknown })?.id) && isText((n as { name?: unknown })?.name, 80)).slice(0, 50) : [];
  return {
    conversationId: raw.conversationId,
    messageId: raw.messageId,
    app: raw.app,
    ...(isText(alias, 40) ? { alias } : {}),
    kind: raw.kind,
    title: typeof raw.title === "string" ? raw.title.slice(0, 200) : "",
    sessionId: raw.sessionId,
    agent: {
      ...(isText(agent.id, 100) ? { id: agent.id } : {}),
      name: agent.name,
      instructions: agent.instructions,
      ...(agent.profile ? { profile: agent.profile as string } : {}),
    },
    names: names.map(({ id, name }) => ({ id, name })),
  };
}

/** Le lien vient d'être créé : le service le surveille. */
export async function noteLink(link: { id: string; expiresAt?: unknown }, toolkit: string, resume: ResumeRequest, now = Date.now()): Promise<void> {
  const expires = typeof link.expiresAt === "number" && link.expiresAt > now ? link.expiresAt : now + MAX_WAIT_MS;
  await addAppLink({ id: link.id, toolkit, conversationId: resume.conversationId, messageId: resume.messageId, request: resume, createdAt: now, untilAt: Math.min(expires, now + MAX_WAIT_MS) });
  kick();
}

/**
 * L'app a vu le compte actif et va relancer l'agent : true si c'est bien à elle (le service ne le fera plus), false si
 * le service l'a déjà fait, ou si le lien n'attend plus rien. Un lien que le service ne connaît pas : à l'app, comme avant.
 */
export async function claimResume(id: string): Promise<boolean> {
  if (await endAppLink(id, "app")) return true;
  const link = await appLinkById(id);
  return !link || link.state === "app";
}

/** « Annuler » sur la carte : personne ne relance l'agent pour ce lien. */
export async function cancelResume(id: string): Promise<void> {
  await endAppLink(id, "cancelled");
}

// ---------------------------------------------------------------- Surveiller

let wake: (() => void) | null = null;
let started = false;

/** Démarre la surveillance des liens (y compris ceux d'avant un redémarrage). */
export function startAppLinks(): void {
  if (started || !appsResumeAvailable()) return;
  started = true;
  void loop();
  setInterval(() => void dropOldAppLinks(Date.now() - 86_400_000).catch(() => {}), 3600_000).unref();
}

function kick(): void {
  wake?.();
}

async function loop(): Promise<void> {
  for (;;) {
    let busy = false;
    try {
      busy = await checkLinks();
    } catch (e) {
      console.error("Reprises :", e);
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, busy ? POLL_MS : IDLE_MS);
      timer.unref();
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    wake = null;
  }
}

/** Un tour : les comptes relus une fois pour tous les liens qui attendent. false : aucun lien n'attend. */
export async function checkLinks(now = Date.now()): Promise<boolean> {
  const open = await waitingAppLinks();
  if (open.length === 0) return false;
  let accounts: LinkedAccount[] | null = null;
  try {
    accounts = await linkedAccounts();
  } catch (e) {
    console.error(`Reprises : les comptes n'ont pas pu être lus (${(e as Error).message}).`);
  }
  for (const link of open) {
    try {
      await step(link, accounts, now);
    } catch (e) {
      console.error(`Reprise du lien ${link.id} :`, e);
    }
  }
  return true;
}

/** Le compte d'un lien : le même identifiant, ou, pour une application à clé, le compte actif créé depuis le lien. */
export function accountOf(link: { id: string; toolkit: string; createdAt: number; alias?: string }, accounts: LinkedAccount[]): LinkedAccount | undefined {
  const same = accounts.find((a) => a.id === link.id);
  if (same || !link.id.startsWith("kl_")) return same;
  return accounts.find((a) => a.toolkit === link.toolkit && a.status === "active" && a.createdAt >= link.createdAt - CLOCK_MS && (!link.alias || sameName(a.alias, link.alias)));
}

async function step(link: AppLinkRow, accounts: LinkedAccount[] | null, now: number): Promise<void> {
  let activeAt = link.activeAt;
  let account = link.account as { alias?: string | null; identity?: string | null } | null;
  if (activeAt === null) {
    const found = accounts ? accountOf({ ...link, alias: (link.request as ResumeRequest).alias }, accounts) : undefined;
    if (found?.status === "active") {
      account = { alias: found.alias, identity: found.identity };
      await appLinkActive(link.id, { id: found.id, ...account }, now);
      activeAt = now;
    } else if (found?.status === "failed" || found?.status === "expired") {
      if (await endAppLink(link.id, "failed")) console.log(`Reprise : la connexion de ${(link.request as ResumeRequest).app} n'a pas abouti (lien ${link.id}).`);
      return;
    } else {
      if (now > link.untilAt) await endAppLink(link.id, "expired");
      return;
    }
  }
  if (now - activeAt < GRACE_MS) return;
  await resume(link, account);
}

/**
 * La carte est toujours la dernière chose dite dans sa conversation, sans les rappels ni les « PASS » masqués : comme
 * « Continuer » dans l'app. Sinon, la conversation a continué sans attendre (l'app a relancé, ou l'utilisateur est passé
 * à autre chose) : le service ne relance pas.
 */
export function cardIsLast(messages: { id: string; data: Record<string, unknown> }[], messageId: string): boolean {
  const card = messages.find((m) => m.id === messageId);
  if (!card) return false;
  const at = Number(card.data.createdAt ?? 0);
  return !messages.some((m) => m.id !== messageId && Number(m.data.createdAt ?? 0) > at && !m.data.reminder && m.data.status !== "passed");
}

async function resume(link: AppLinkRow, account: { alias?: string | null; identity?: string | null } | null): Promise<void> {
  const req = link.request as ResumeRequest;
  const go = cardIsLast(await messagesOf(link.conversationId), link.messageId);
  // Pris dans la base d'abord : si l'app l'a pris entre-temps, elle a déjà relancé l'agent.
  if (!(await endAppLink(link.id, go ? "service" : "skipped"))) return;
  if (!go) {
    console.log(`Reprise : ${req.app} est connecté, mais la conversation ${link.conversationId} a continué depuis la carte ; rien à relancer.`);
    return;
  }
  console.log(`Reprise : ${req.app} est connecté, l'agent reprend dans la conversation ${link.conversationId}.`);
  const member: Member = { id: req.agent.id ?? "", name: req.agent.name, role: "", instructions: req.agent.instructions, ...(req.agent.profile ? { profile: req.agent.profile } : {}) };
  followUp(undefined, {
    conversationId: link.conversationId,
    kind: req.kind,
    title: req.title,
    member,
    sessionId: req.sessionId,
    names: req.names ?? [],
    since: Date.now(),
    input: continueText(req.app, account),
    relaunch: "other",
    started: () => {},
  });
}
