/**
 * Les indices de connexion (ticket 4, phase 2). Quand un appel d'outil passé par le relais (`/mcp/apps`, apps.ts) échoue
 * parce qu'aucun compte n'est connecté pour l'application, ou que sa connexion a expiré, la réponse que reçoit l'agent
 * garde l'erreur telle quelle et gagne une ligne : écrire le bloc ```orion-connect``` de cette application (avec le nom
 * du compte à reconnecter, s'il y en a un), puis terminer sa réponse. L'app en fait une carte « Connecter » ; une fois le
 * compte connecté, l'agent est relancé (par l'app, ou par le service : appLinks.ts).
 *
 * L'idée vient d'OpenMausBot (server/connector-signed-out-hint.ts, Apache-2.0) ; le code est écrit ici. Les erreurs
 * reconnues sont celles de Composio (« No connected account found for this user and toolkit », « Connected account not
 * found », « Auth refresh required » : https://docs.composio.dev/reference/v3/errors ; « No active connection », le mot
 * de sa recherche d'outils), et celles des fournisseurs derrière un jeton expiré ou révoqué (`invalid_grant`, 401,
 * « invalid authentication credentials »).
 *
 * - Seul un résultat en échec est lu : une réponse réussie peut citer ces mots.
 * - Les comptes et le catalogue sont relus (5 secondes au plus) pour nommer l'application et le compte, et pour savoir s'il
 *   faut connecter ou reconnecter. Un compte nommé qui marche encore, ou une application qui a déjà un compte actif sans
 *   qu'un autre soit demandé : pas d'indice (la carte n'y pourrait rien, et l'agent tournerait en rond).
 * - Une erreur ici laisse passer la réponse d'origine, telle quelle.
 */
import { catalogEntries, linkedAccounts, sameName, type CatalogEntry, type LinkedAccount } from "./appLinks.ts";
import { appName } from "./access.ts";

const LOOKUP_MS = 5000;

type Tool = { tool_slug?: unknown; account?: unknown };
type Rpc = { result?: { content?: { type?: string; text?: string }[]; isError?: boolean }; error?: { message?: string; data?: unknown } };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Un appel des outils des applications (COMPOSIO_MULTI_EXECUTE_TOOL), avec ses outils dans l'ordre ; null sinon. */
export function executedTools(body: string): Tool[] | null {
  let msg: { method?: unknown; params?: { name?: unknown; arguments?: { tools?: unknown } } };
  try {
    msg = JSON.parse(body);
  } catch {
    return null;
  }
  if (!msg || Array.isArray(msg) || msg.method !== "tools/call" || msg.params?.name !== "COMPOSIO_MULTI_EXECUTE_TOOL") return null;
  const tools = Array.isArray(msg.params.arguments?.tools) ? (msg.params.arguments.tools as Tool[]) : [];
  return tools.length ? tools : null;
}

// ---------------------------------------------------------------- Reconnaître l'erreur

/** `missing` : aucun compte pour cette application ; `expired` : le compte existe, sa connexion ne marche plus. */
export type SignedOut = "missing" | "expired";

const MISSING =
  /no (?:active )?connected accounts?|no active connections?|connected account (?:not found|was not found|does not exist|deleted|has been deleted)|\bnot connected\b|USER_NOT_LOGGED_IN|not logged in/i;
const EXPIRED =
  /connected account (?:is (?:not active|inactive|expired)|has expired|expired)|connection (?:has )?expired|auth(?:entication)? refresh required|re-?authenticat|invalid_grant|token (?:has )?(?:been )?(?:expired|revoked)|expired or (?:been )?revoked|invalid authentication credentials|\bunauthenticated\b|\bunauthori[sz]ed\b|\b401\b/i;

/** L'erreur d'un appel dit-elle qu'il manque un compte, ou que sa connexion a expiré ? */
export function signedOut(text: string): SignedOut | null {
  if (MISSING.test(text)) return "missing";
  return EXPIRED.test(text) ? "expired" : null;
}

const errorText = (values: unknown[]): string =>
  values
    .flatMap((v) => (typeof v === "string" ? [v] : isObj(v) || Array.isArray(v) ? [JSON.stringify(v)] : []))
    .join(" ")
    .slice(0, 4000);

/** Un outil qui a échoué faute de compte : son nom, le compte que l'agent a demandé, et comment. */
export type Failure = { slug: string; account?: string; kind: SignedOut };

/** Les outils d'une réponse qui ont échoué faute de compte connecté, dans l'ordre. */
export function failuresOf(tools: Tool[], rpc: Rpc): Failure[] {
  const out: Failure[] = [];
  const add = (index: number, slug: string, text: string) => {
    const kind = signedOut(text);
    const account = str(tools[index]?.account);
    if (kind && slug && !/^COMPOSIO_/i.test(slug)) out.push({ slug: slug.toUpperCase(), kind, ...(account ? { account } : {}) });
  };
  const slugAt = (index: number) => str(tools[index]?.tool_slug);
  /** Une erreur de tout l'appel : les outils dont elle parle, ou tous. */
  const whole = (text: string) => {
    const lower = text.toLowerCase();
    const named = tools.map((_, i) => i).filter((i) => slugAt(i) && lower.includes(slugAt(i).split("_")[0].toLowerCase()));
    for (const i of named.length ? named : tools.map((_, i) => i)) add(i, slugAt(i), text);
  };
  if (rpc.error) {
    whole(errorText([rpc.error.message, rpc.error.data]));
    return out;
  }
  const raw = (rpc.result?.content ?? []).map((c) => (typeof c?.text === "string" ? c.text : "")).find(Boolean) ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  const results = isObj(parsed) && isObj(parsed.data) && Array.isArray(parsed.data.results) ? (parsed.data.results as unknown[]) : [];
  if (results.length) {
    results.forEach((r, i) => {
      if (!isObj(r)) return;
      const response = isObj(r.response) ? r.response : {};
      const failed = (r.error !== undefined && r.error !== null && r.error !== "") || r.successful === false || response.successful === false;
      if (!failed) return;
      const index = typeof r.index === "number" && Number.isInteger(r.index) ? r.index : i;
      const data = isObj(response.data) ? response.data : {};
      add(index, str(r.tool_slug) || slugAt(index), errorText([r.error, response.error, data.message, data.error]));
    });
    return out;
  }
  const failed = rpc.result?.isError === true || (isObj(parsed) && parsed.successful === false);
  if (failed) whole(isObj(parsed) ? errorText([parsed.error, isObj(parsed.data) ? parsed.data.message : undefined, isObj(parsed.data) ? parsed.data.error : undefined]) : raw);
  return out;
}

// ---------------------------------------------------------------- Quoi proposer

/** Ce que la carte proposera : l'application, et le compte à reconnecter ou à créer sous ce nom. */
export type Target = { toolkit: string; app: string; account?: string; reconnect: boolean };

/** L'application d'un outil : la plus longue du catalogue dont le nom le commence (GOOGLECALENDAR_… : googlecalendar). */
export function toolkitOf(slug: string, catalog: CatalogEntry[] | null): string {
  let best = "";
  for (const { toolkit } of catalog ?? []) if (slug.toUpperCase().startsWith(`${toolkit.toUpperCase()}_`) && toolkit.length > best.length) best = toolkit;
  return best || slug.split("_")[0].toLowerCase();
}

const broken = (a: LinkedAccount) => a.status === "expired" || a.status === "failed";

/**
 * Connecter ou reconnecter, et quel compte, d'après tes comptes de cette application. null : rien à proposer (le compte
 * demandé marche, ou un compte actif existe et l'agent n'en demandait pas un autre).
 */
export function targetOf(f: Failure, toolkit: string, app: string, accounts: LinkedAccount[] | null): Target | null {
  // Un nom que Composio donne lui-même aux comptes (« gmail_glunch-setae ») ou un identifiant n'est pas un nom de compte.
  const plain = f.account && !f.account.toLowerCase().startsWith(`${toolkit}_`) && !/^(ca|kl)_/.test(f.account) ? f.account : undefined;
  if (!accounts) return { toolkit, app, ...(plain ? { account: plain } : {}), reconnect: f.kind === "expired" };
  const mine = accounts.filter((a) => a.toolkit === toolkit);
  const named = f.account
    ? mine.find((a) => a.id === f.account || sameName(a.alias, f.account) || (!!a.identity && a.identity.toLowerCase().split(" · ").includes(f.account!.toLowerCase())))
    : undefined;
  if (named) return broken(named) ? { toolkit, app, ...(named.alias ? { account: named.alias } : {}), reconnect: true } : null;
  // Un compte que l'utilisateur n'a pas encore (« Travail ») : la carte le connecte sous ce nom.
  if (plain) return { toolkit, app, account: plain, reconnect: false };
  if (mine.some((a) => a.status === "active")) return null;
  const expired = mine.filter(broken);
  if (expired.length === 1 && expired[0].alias) return { toolkit, app, account: expired[0].alias, reconnect: true };
  return { toolkit, app, reconnect: expired.length > 0 };
}

/** Ce que l'agent lit en plus du résultat : ce qui manque, puis le bloc à écrire pour chaque application. */
export function hintText(targets: Target[]): string {
  const what = targets.map((t) =>
    t.reconnect
      ? `Le compte ${t.app}${t.account ? ` « ${t.account} »` : ""} doit être reconnecté : sa connexion a expiré.`
      : t.account
        ? `Il n'y a pas encore de compte ${t.app} « ${t.account} ».`
        : `${t.app} n'est pas connecté.`,
  );
  const blocks = targets.map((t) => {
    const json = `{"toolkit": ${JSON.stringify(t.toolkit)}, "app": ${JSON.stringify(t.app)}${t.account ? `, "account": ${JSON.stringify(t.account)}` : ""}, "why": "<pourquoi tu en as besoin, en une phrase courte>"}`;
    return `\`\`\`orion-connect\n${json}\n\`\`\``;
  });
  const several = targets.length > 1;
  return [
    `[Orion] ${what.join(" ")} ${several ? "Ces appels n'ont" : "Cet appel n'a"} rien fait : ne ${several ? "les" : "le"} réessaie pas et ne cherche pas d'autre moyen.`,
    `Dis à l'utilisateur en une phrase pourquoi tu en as besoin, puis écris à la fin de ta réponse ${several ? "ces blocs" : "ce bloc"}, en remplaçant seulement ce qui est entre < > :`,
    ...blocks,
    `Puis termine ta réponse, sans attendre : l'app montre un bouton pour ${targets.some((t) => t.reconnect) ? "le reconnecter" : "le connecter"} et te dira de continuer une fois que c'est fait. Ne donne jamais de lien d'autorisation toi-même.`,
  ].join("\n");
}

// ---------------------------------------------------------------- La réponse

/** La réponse JSON-RPC, en JSON ou en flux d'événements (Streamable HTTP), et de quoi la réécrire au même endroit. */
function rpcOf(responseText: string): { rpc: Rpc; write: (rpc: Rpc) => string } | null {
  if (responseText.trimStart().startsWith("{")) {
    const rpc = JSON.parse(responseText) as Rpc;
    return isObj(rpc) ? { rpc, write: (next) => JSON.stringify(next) } : null;
  }
  const lines = responseText.split("\n");
  const index = lines.findIndex((l) => l.startsWith("data:") && (l.includes('"result"') || l.includes('"error"')));
  if (index < 0) return null;
  const rpc = JSON.parse(lines[index].slice(5)) as Rpc;
  if (!isObj(rpc)) return null;
  return {
    rpc,
    write: (next) => {
      lines[index] = `data: ${JSON.stringify(next)}`;
      return lines.join("\n");
    },
  };
}

const within = <T>(promise: Promise<T>): Promise<T | null> =>
  Promise.race([promise.catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), LOOKUP_MS).unref())]);

/** La réponse d'un appel des applications, avec l'indice de connexion quand il a échoué faute de compte. */
export async function withConnectHints(tools: Tool[], responseText: string): Promise<string> {
  try {
    const doc = rpcOf(responseText);
    if (!doc) return responseText;
    const found = failuresOf(tools, doc.rpc);
    if (found.length === 0) return responseText;
    const [catalog, accounts] = await Promise.all([within(catalogEntries(LOOKUP_MS)), within(linkedAccounts(LOOKUP_MS))]);
    const targets: Target[] = [];
    for (const f of found) {
      const toolkit = toolkitOf(f.slug, catalog);
      const app = catalog?.find((c) => c.toolkit === toolkit)?.name ?? appName(toolkit);
      const target = targetOf(f, toolkit, app, accounts);
      if (target && !targets.some((t) => t.toolkit === target.toolkit && sameName(t.account ?? "-", target.account ?? "-"))) targets.push(target);
    }
    if (targets.length === 0) return responseText;
    const hint = hintText(targets);
    const { rpc } = doc;
    if (rpc.error) rpc.error.message = `${rpc.error.message ?? ""}\n\n${hint}`.trim();
    else if (rpc.result && Array.isArray(rpc.result.content)) rpc.result.content.push({ type: "text", text: hint });
    else return responseText;
    console.log(`Applications : ${targets.map((t) => `${t.app}${t.account ? ` (${t.account})` : ""}`).join(", ")} ${targets.some((t) => t.reconnect) ? "à reconnecter" : "à connecter"} ; l'agent le saura.`);
    return doc.write(rpc);
  } catch {
    return responseText;
  }
}
