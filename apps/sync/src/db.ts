/**
 * La base Postgres de la synchro : une table `records`, un enregistrement par donnée d'Orion (agent, conversation,
 * message, mémoire d'agent, profil, document). Chaque écriture reçoit un numéro de révision croissant : un appareil demande
 * « ce qui a changé depuis la révision N ». Une suppression garde l'enregistrement, sans données, pour être transmise.
 */
import postgres from "postgres";

/**
 * Ce que les appareils peuvent écrire. Les vues dans la conversation (`view`, `viewItem`, ticket 27) : l'app les tire
 * des blocs des agents et des gestes de l'utilisateur ; le service écrit aussi des `view` (les vues des applications,
 * apps.ts). Les fiches des documents (`document`), des routines (`routine`), des idées de routines (`routineIdea`), des
 * envois retenus (`send`), du brief du matin (`brief`), des savoir-faire (`skill`) et des leçons du carnet d'erreurs
 * (`lesson`), seul le service les écrit (documents.ts, routines.ts, ideas.ts, sends.ts, brief.ts, skills.ts, lessons.ts).
 * Les épingles de la bibliothèque d'un agent ou d'un groupe (`libraryPin`, ticket 48, `parent` = l'agent ou le groupe) :
 * l'app les écrit, et seulement à un service qui annonce `library` (server.ts).
 * Les règles des envois (`sendRule`, ticket 42) : l'app les écrit et les retire, et seulement à un service qui annonce
 * `sends-review` ; le service les lit (review.ts) et ne les écrit jamais.
 * Les autorisations des niveaux de confiance (`grant`, ticket 7, `parent` = l'agent ou la conversation) : l'app les écrit
 * (« Toujours autoriser exactement cette commande ») et les retire, le service aussi (une carte de lecture ou de
 * modification), seulement à un service qui annonce `trust` ; le service les lit (trust.ts). Les demandes de lecture et
 * de modification (`access`), seul le service les écrit (access.ts).
 * Les pauses d'un groupe (`groupState`, ticket 16, id = parent = la conversation) : seul le service les écrit (groups.ts).
 * Le courrier des agents (ticket 50) : l'adresse d'un agent (`mailAddress`, id = l'agent) et chaque mail reçu
 * (`agentMail`, parent = l'agent, jamais son corps), seul le service les écrit (courrier.ts).
 */
export const KINDS = new Set(["agent", "conversation", "message", "agentMemory", "profile", "view", "viewItem", "libraryPin", "sendRule", "grant"]);

/** Ce qu'un appareil envoie. `at` : quand la donnée a changé chez lui (ms) ; la plus récente gagne. `data: null` : supprimée. */
export type Change = { kind: string; id: string; parent?: string | null; data: unknown; at: number };
export type Stored = Change & { rev: number; device: string };

const sql = postgres(process.env.DATABASE_URL ?? "postgres://orion@127.0.0.1:5432/orion", {
  max: 4,
  idle_timeout: 60,
  onnotice: () => {},
});

export async function migrate(): Promise<void> {
  await sql`create sequence if not exists records_rev`;
  await sql`
    create table if not exists records (
      kind text not null,
      id text not null,
      parent text,
      data jsonb,
      at bigint not null,
      rev bigint not null,
      device text not null,
      primary key (kind, id)
    )`;
  await sql`create index if not exists records_rev_idx on records (rev)`;
  await sql`create index if not exists records_parent_idx on records (parent) where parent is not null`;
  await sql`
    create table if not exists push_devices (
      device text primary key,
      token text not null,
      platform text not null,
      environment text,
      updated_at bigint not null
    )`;
  await sql`
    create table if not exists relay_clients (
      name text primary key,
      key_hash text not null unique,
      created_at bigint not null,
      last_used bigint,
      sent bigint not null default 0
    )`;
  await sql`
    create table if not exists devices (
      id text primary key,
      name text not null,
      platform text,
      device text,
      key_hash text not null unique,
      created_at bigint not null,
      last_seen_at bigint not null,
      revoked_at bigint
    )`;
  await sql`create unique index if not exists devices_device_idx on devices (device) where revoked_at is null`;
  await sql`
    create table if not exists profiles (
      name text primary key,
      key text not null,
      updated_at bigint not null
    )`;
  await sql`
    create table if not exists assertions (
      jti text primary key,
      expires_at bigint not null
    )`;
  await sql`
    create table if not exists crons (
      profile text not null default '',
      job_id text not null,
      conversation_id text not null,
      agent_id text,
      agent_name text,
      name text not null,
      linked_at bigint not null,
      last_run_at text,
      delivered text,
      primary key (profile, job_id)
    )`;
  await sql`
    create table if not exists routine_state (
      key text primary key,
      last_run_at text,
      last_outcome text,
      missed_count int not null default 0,
      missed_since bigint,
      manual_run_at bigint
    )`;
  // « Fait » sur le passage d'un rappel (reminders.ts, tickets 31 et 8) : quand, pour ce passage seulement.
  await sql`alter table routine_state add column if not exists done_at bigint`;
  await sql`
    create table if not exists routine_changes (
      message_id text not null,
      key text not null,
      action text not null,
      revision text not null,
      before jsonb,
      at bigint not null,
      primary key (message_id, key)
    )`;
  // Les attentes (waits.ts) : ce qu'un agent attend (un mail, une date), et de quoi le relancer.
  await sql`
    create table if not exists waits (
      id text primary key,
      conversation_id text not null,
      message_id text not null,
      request jsonb not null,
      state text not null,
      created_at bigint not null,
      until_at bigint not null,
      seen jsonb not null default '[]',
      ended_at bigint,
      mail jsonb
    )`;
  // Les tours de groupe saturés (busy.ts, ticket 21) : de quoi les refaire, un par réponse, même après un redémarrage.
  await sql`
    create table if not exists busy_turns (
      reply_id text primary key,
      conversation_id text not null,
      request jsonb not null,
      since bigint not null,
      attempt integer not null,
      next_at bigint not null,
      running boolean not null default false
    )`;
  // Les liens « Connecter » ouverts depuis une carte (appLinks.ts, ticket 4) : de quoi relancer l'agent une fois le compte
  // actif, même si l'app a été fermée pendant l'autorisation, et qui l'a fait (`app` ou `service`), une seule fois.
  await sql`
    create table if not exists app_links (
      id text primary key,
      toolkit text not null,
      conversation_id text not null,
      message_id text not null,
      request jsonb not null,
      state text not null,
      created_at bigint not null,
      until_at bigint not null,
      active_at bigint,
      account jsonb,
      ended_at bigint
    )`;
  // Les envois retenus (sends.ts) : l'appel tel qu'il est arrivé, pour qu'il parte tel quel, une seule fois.
  await sql`
    create table if not exists sends (
      id text primary key,
      body text not null,
      state text not null,
      created_at bigint not null,
      ended_at bigint
    )`;
  // Le rêve de nuit (ideas.ts) : le jour du dernier rêve, et les idées que l'utilisateur a refusées.
  await sql`create table if not exists dreams (day text primary key, ideas integer not null, at bigint not null)`;
  await sql`create table if not exists ideas_declined (name text primary key, at bigint not null)`;
  // Le carnet d'erreurs (lessons.ts) : les leçons refusées ou oubliées, par agent, qui ne reviennent plus.
  await sql`create table if not exists lessons_declined (agent_id text not null, key text not null, rule text not null, at bigint not null, primary key (agent_id, key))`;
  // Les promesses restées sans attente (promises.ts) : ce que la nuit propose de suivre, et ce que l'utilisateur en a dit.
  await sql`
    create table if not exists promises (
      id text primary key,
      conversation_id text not null,
      message_id text not null,
      data jsonb not null,
      state text not null,
      created_at bigint not null
    )`;
  // Le brief du matin (brief.ts) : une ligne, ce que le service a lu et retenu (curseurs, mails, rendez-vous).
  await sql`create table if not exists brief_state (id integer primary key, data jsonb not null, at bigint not null)`;
  // Les rappels des rendez-vous (meetings.ts) : un par rendez-vous et par heure de début, jamais deux, même redémarré.
  await sql`create table if not exists meeting_reminders (key text primary key, at bigint not null)`;
  // Les brouillons de réponse du brief (drafts.ts) : un par mail, jamais refait, et le texte tant qu'il est prêt.
  await sql`create table if not exists brief_drafts (mail_id text primary key, state text not null, text text, at bigint not null)`;
  // Les décisions confiées à Jev (jev.ts), à côté de celles de la méthode habituelle, pour les comparer.
  await sql`
    create table if not exists jev_decisions (
      id bigserial primary key,
      decision text not null,
      conversation_id text not null,
      message_id text not null,
      jev jsonb not null,
      reference jsonb,
      jev_ms integer,
      reference_ms integer,
      input_tokens integer,
      used text not null,
      at bigint not null
    )`;
  // Les refus d'envoi (review.ts, ticket 42) : pas de nouvel essai à la même personne avant le prochain message.
  // `last_user_at` : la date (celle de l'appareil) du dernier message de l'utilisateur au moment du refus.
  await sql`
    create table if not exists send_refusals (
      conversation_id text not null,
      app text not null,
      recipient_key text not null,
      last_user_at bigint not null,
      at bigint not null
    )`;
  await sql`create index if not exists send_refusals_idx on send_refusals (conversation_id, at)`;
  // Le journal de ce que les agents ont fait (journal.ts, ticket 7) : une ligne par action décidée, gardée un an.
  // Jamais de corps de message, de commande complète ni de secret.
  await sql`
    create table if not exists journal (
      id bigserial primary key,
      at bigint not null,
      agent_id text,
      agent_name text,
      conversation_id text,
      conversation_title text,
      area text not null,
      action text not null,
      summary text not null,
      decision text not null,
      rule text,
      device text,
      detail jsonb
    )`;
  await sql`create index if not exists journal_at_idx on journal (at desc)`;
  // Le cerveau (brain.ts) : les titres et autres noms de ses pages, sans accents ni majuscules ; et la recherche plein
  // texte, gardée toute faite à côté de chaque page (`forceBrain`) : ni la recherche ni le classement ne la recalculent.
  await sql`create index if not exists records_brain_keys_idx on records using gin ((data->'keys')) where kind = 'brainPage'`;
  await sql`create table if not exists brain_index (id text primary key, doc tsvector not null)`;
  await sql`create index if not exists brain_index_doc_idx on brain_index using gin (doc)`;
  await sql`
    insert into brain_index (id, doc)
    select id, to_tsvector('french', coalesce(data->>'search', '')) from records r
    where kind = 'brainPage' and data is not null and not exists (select 1 from brain_index b where b.id = r.id)`;
  // L'historique de la mémoire de Hermes (memoryJournal.ts, ticket #19) : une ligne par ajout ou retrait, et ce que
  // l'utilisateur a retiré, qu'aucun agent ne remet. `profile` : '' pour l'agent par défaut.
  await sql`
    create table if not exists memory_journal (
      id text primary key,
      profile text not null,
      target text,
      action text,
      text text,
      before text,
      run_id text,
      conversation_id text,
      message_id text,
      agent_id text,
      at bigint,
      undo_of text,
      undone_at bigint
    )`;
  await sql`create index if not exists memory_journal_profile_idx on memory_journal (profile, at desc)`;
  await sql`create table if not exists memory_denied (profile text not null, target text not null, identity text not null, text text not null, at bigint not null, primary key (profile, target, identity))`;
  // Ce que le rêve de nuit a retenu (facts.ts, ticket #11) : chaque fait appris ou corrigé (`kind` learned, corrected,
  // ou skipped avec `reason`), sa ligne de `memory_journal`, gardé 90 jours ; et jusqu'où il a relu les conversations.
  await sql`
    create table if not exists night_facts (
      id text primary key,
      at bigint not null,
      kind text not null,
      target text not null,
      text text not null,
      before text,
      sources jsonb not null default '[]',
      journal_id text,
      reason text,
      undone_at bigint
    )`;
  await sql`create index if not exists night_facts_at_idx on night_facts (at)`;
  await sql`create table if not exists night_cursor (id integer primary key, dreamed_to bigint not null, at bigint not null, result jsonb)`;
  // Le cerveau rempli la nuit avec les mails (brainMail.ts, ticket #25, phase 2) : chaque mail lu une seule fois
  // (`gm:<boîte>:<id>`, gardé 30 jours), et ce que chaque nuit a fait (les pages touchées, pour le brief du matin).
  await sql`create table if not exists brain_mail_seen (mail_id text primary key, at bigint not null, notes integer not null default 0)`;
  await sql`create table if not exists brain_mail_nights (day text primary key, at bigint not null, mails integer not null, notes integer not null, done integer not null, pages jsonb not null default '[]')`;
  await migrateTriggers();
}

/**
 * Les routines sur événement (triggers.ts, ticket 49) : la routine, ce qui l'a déclenchée (un mail, un message, un appel),
 * ses passages, et jusqu'où le service a lu (les boîtes Gmail, la file de compte.orionspace.app).
 */
async function migrateTriggers(): Promise<void> {
  await sql`
    create table if not exists triggers (
      id text primary key,
      name text not null,
      prompt text not null,
      kind text not null,
      condition jsonb not null,
      conversation_id text not null,
      agent_id text,
      agent_name text,
      profile text not null default '',
      instructions text,
      enabled boolean not null default true,
      paused_reason text,
      per_hour integer not null default 4,
      remote_id text,
      hook_url text,
      cursor jsonb,
      state jsonb not null default '{}',
      created_at bigint not null,
      updated_at bigint not null
    )`;
  // `id` : mail:<boîte>:<id> | msg:<guid> | hook:<seq>. `due_at` : quand l'événement peut partir (regroupement, limites).
  await sql`
    create table if not exists trigger_events (
      trigger_id text not null,
      id text not null,
      at bigint not null,
      due_at bigint not null,
      state text not null,
      shown jsonb,
      data jsonb,
      run_id text,
      primary key (trigger_id, id)
    )`;
  await sql`create index if not exists trigger_events_queued on trigger_events (trigger_id) where state = 'queued'`;
  await sql`
    create table if not exists trigger_runs (
      id text primary key,
      trigger_id text not null,
      at bigint not null,
      count integer not null,
      manual boolean not null default false,
      outcome text,
      excerpt text,
      message_id text
    )`;
  await sql`create index if not exists trigger_runs_at on trigger_runs (at)`;
  // La lecture commune des boîtes Gmail (mail.ts, `watchMail`) : jusqu'où chaque boîte a été lue.
  await sql`create table if not exists mail_cursor (account text primary key, at bigint not null)`;
  // La file de compte.orionspace.app (incoming.ts) : le dernier événement rangé.
  await sql`create table if not exists incoming_cursor (id integer primary key, seq bigint not null, at bigint not null)`;
  // Le courrier des agents (courrier.ts, ticket 50) : les mails reçus à leur adresse, déchiffrés. Le MIME d'origine et les
  // pièces jointes sont dans MAIL_DIR ; ici, le texte nettoyé et ce qu'on en a tiré. Rien de ce qui sert à envoyer.
  await sql`
    create table if not exists agent_mail (
      id text primary key,
      address text not null,
      agent_id text,
      tag text,
      from_address text not null,
      from_name text,
      to_addresses jsonb not null default '[]',
      cc jsonb not null default '[]',
      subject text not null default '',
      at bigint not null,
      message_id text,
      in_reply_to text,
      text text not null default '',
      auth jsonb,
      verified boolean not null default false,
      code text,
      links jsonb not null default '[]',
      attachments jsonb not null default '[]',
      size integer not null default 0,
      read_at bigint,
      pinned boolean not null default false
    )`;
  await sql`create index if not exists agent_mail_address_at on agent_mail (address, at)`;
}

/**
 * Postgres refuse le caractère nul dans du jsonb : il est retiré des textes et des clés (l'appareil reçoit ensuite la
 * version sans). Sur les valeurs, pas sur le JSON écrit : un texte qui contient « \u0000 » en toutes lettres (du code)
 * s'écrit `\\u0000`, et retirer `\u0000` du JSON le casserait.
 * Il refuse aussi une moitié d'emoji seule (`\ud83d`), que laisse un texte coupé au milieu (`slice(0, 200)` d'un lien,
 * d'un aperçu, d'un sujet de mail) : elle devient « � », sinon un seul mail piégé bloquait toute la file d'arrivée.
 */
const cleanText = (s: string): string => (s.includes("\0") ? s.replaceAll("\0", "") : s).toWellFormed();
function clean(data: unknown): postgres.JSONValue {
  const json = JSON.stringify(data, (_key, value: unknown) => {
    if (typeof value === "string") return cleanText(value);
    if (value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).some((k) => cleanText(k) !== k)) {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [cleanText(k), v]));
    }
    return value;
  });
  return JSON.parse(json) as postgres.JSONValue;
}

/**
 * Applique les changements d'un appareil, dans l'ordre. Un changement plus ancien que la version gardée est ignoré.
 * Une conversation supprimée emporte ses messages et ses vues ; un agent ou un groupe supprimé, les épingles de sa
 * bibliothèque. Renvoie, pour chaque changement, s'il a été appliqué.
 *
 * Le profil : une app plus ancienne ne connaît pas tous ses champs (le fuseau, le brief du matin) et l'envoie sans
 * eux. Ce qu'elle ne connaît pas est gardé, et un profil qui ne change rien n'est pas réécrit : sinon elle et une app
 * plus récente se renverraient le profil sans fin, l'une sans le champ, l'autre avec.
 */
export async function write(device: string, changes: Change[]): Promise<{ applied: boolean[]; rev: number }> {
  return sql.begin(async (tx) => {
    const applied: boolean[] = [];
    for (const c of changes) {
      let data = c.data === null ? null : clean(c.data);
      if (c.kind === "profile" && data && typeof data === "object" && !Array.isArray(data)) {
        const fresh = data as Record<string, postgres.JSONValue>;
        const [old] = await tx`select data from records where kind = 'profile' and id = ${c.id} and data is not null`;
        const kept = old?.data as Record<string, postgres.JSONValue> | undefined;
        if (kept && typeof kept === "object" && !Array.isArray(kept)) {
          const merged = { ...Object.fromEntries(Object.entries(kept).filter(([k]) => !(k in fresh))), ...fresh } as postgres.JSONValue;
          const [{ same }] = await tx`select ${tx.json(merged)}::jsonb = ${tx.json(kept)}::jsonb as same`;
          if (same) {
            applied.push(true);
            continue;
          }
          data = merged;
        }
      }
      const rows = await tx`
        insert into records (kind, id, parent, data, at, rev, device)
        values (${c.kind}, ${c.id}, ${c.parent ?? null}, ${data === null ? null : tx.json(data)}, ${c.at}, nextval('records_rev'), ${device})
        on conflict (kind, id) do update
          set parent = excluded.parent, data = excluded.data, at = excluded.at, rev = excluded.rev, device = excluded.device
          where records.at <= excluded.at
        returning rev`;
      applied.push(rows.length > 0);
      if (c.kind === "conversation" && c.data === null && rows.length > 0) {
        await tx`
          update records set data = null, at = ${c.at}, rev = nextval('records_rev'), device = ${device}
          where kind = 'message' and parent = ${c.id} and data is not null`;
        // Ses vues, et leurs éléments, partent avec elle.
        await tx`
          update records set data = null, at = ${c.at}, rev = nextval('records_rev'), device = ${device}
          where kind = 'viewItem' and data is not null and parent in (select id from records where kind = 'view' and parent = ${c.id})`;
        await tx`
          update records set data = null, at = ${c.at}, rev = nextval('records_rev'), device = ${device}
          where kind = 'view' and parent = ${c.id} and data is not null`;
        // Les pauses du groupe (groups.ts) aussi.
        await tx`
          update records set data = null, at = ${c.at}, rev = nextval('records_rev'), device = ${device}
          where kind = 'groupState' and id = ${c.id} and data is not null`;
      }
      // Un agent ou un groupe supprimé : les épingles de sa bibliothèque partent avec lui.
      if ((c.kind === "agent" || c.kind === "conversation") && c.data === null && rows.length > 0) {
        await tx`
          update records set data = null, at = ${c.at}, rev = nextval('records_rev'), device = ${device}
          where kind = 'libraryPin' and parent = ${c.id} and data is not null`;
      }
    }
    const [{ rev }] = await tx`select coalesce(max(rev), 0) as rev from records`;
    return { applied, rev: Number(rev) };
  });
}

/**
 * Écritures du service lui-même (tours de groupe, `groups.ts`) : elles l'emportent toujours, même si l'horloge d'un
 * appareil avance sur celle du serveur. Renvoie la nouvelle révision.
 */
export async function force(device: string, changes: Change[]): Promise<number> {
  return sql.begin(async (tx) => {
    for (const c of changes) {
      await tx`
        insert into records (kind, id, parent, data, at, rev, device)
        values (${c.kind}, ${c.id}, ${c.parent ?? null}, ${c.data === null ? null : tx.json(clean(c.data))}, ${c.at}, nextval('records_rev'), ${device})
        on conflict (kind, id) do update
          set parent = excluded.parent, data = excluded.data, at = greatest(excluded.at, records.at + 1), rev = excluded.rev, device = excluded.device`;
    }
    const [{ rev }] = await tx`select coalesce(max(rev), 0) as rev from records`;
    return Number(rev);
  });
}

/** Une donnée telle que la base la garde (`data: null` : supprimée), ou undefined si elle n'y est pas. */
export async function record(kind: string, id: string): Promise<{ data: unknown; at: number } | undefined> {
  const [row] = await sql`select data, at from records where kind = ${kind} and id = ${id}`;
  return row ? { data: row.data as unknown, at: Number(row.at) } : undefined;
}

/** Toutes les fiches d'une sorte (agents, conversations…), sauf les supprimées. */
export async function recordsOf(kind: string): Promise<{ id: string; parent: string | null; data: Record<string, unknown>; at: number }[]> {
  const rows = await sql`select id, parent, data, at from records where kind = ${kind} and data is not null order by at`;
  return rows.map((r) => ({ id: r.id as string, parent: (r.parent as string | null) ?? null, data: r.data as Record<string, unknown>, at: Number(r.at) }));
}

/** Les messages d'une conversation, dans l'ordre où ils ont été écrits (`createdAt`). */
/** La conversation d'un message (son parent). */
export async function parentOf(kind: string, id: string): Promise<string | undefined> {
  const [row] = await sql`select parent from records where kind = ${kind} and id = ${id}`;
  return (row?.parent as string | null | undefined) ?? undefined;
}

/** Les réponses qui portent une mission encore en cours, ou qui attend la réponse de l'utilisateur (missions.ts, au démarrage). */
export async function withRunningMissions(state: "running" | "needs_input" = "running"): Promise<{ id: string; parent: string; data: Record<string, unknown> }[]> {
  const rows = await sql`select id, parent, data from records where kind = 'message' and data ? 'missions' and data->'missions' @> ${sql.json([{ state }])}`;
  return rows.map((r) => ({ id: r.id as string, parent: r.parent as string, data: r.data as Record<string, unknown> }));
}

export async function messagesOf(conversationId: string): Promise<{ id: string; data: Record<string, unknown> }[]> {
  const rows = await sql`
    select id, data from records
    where kind = 'message' and parent = ${conversationId} and data is not null
    order by (data->>'createdAt')::bigint, rev`;
  return rows.map((r) => ({ id: r.id as string, data: r.data as Record<string, unknown> }));
}

/** Messages écrits par `device` restés en cours (le service s'est arrêté pendant un tour). */
export async function unfinished(device: string): Promise<{ id: string; parent: string; data: Record<string, unknown> }[]> {
  const rows = await sql`
    select id, parent, data from records
    where kind = 'message' and device = ${device} and data is not null
      and (data->>'status' = 'running' or data->'triage'->>'state' = 'choosing' or data ? 'delivery')`;
  return rows.map((r) => ({ id: r.id as string, parent: r.parent as string, data: r.data as Record<string, unknown> }));
}

// ---------------------------------------------------------------- Appareils à prévenir (push.ts)

/** Un iPhone ou iPad et son jeton APNs. `environment` : production ou sandbox, découvert au premier envoi. */
export type PushDevice = { device: string; token: string; platform: string; environment: "production" | "sandbox" | null };

/** Un nouveau jeton (app réinstallée, autre build) : son environnement est à redécouvrir. */
export async function putPushDevice(device: string, token: string, platform: string): Promise<void> {
  await sql`
    insert into push_devices (device, token, platform, environment, updated_at)
    values (${device}, ${token}, ${platform}, null, ${Date.now()})
    on conflict (device) do update set
      token = excluded.token, platform = excluded.platform, updated_at = excluded.updated_at,
      environment = case when push_devices.token = excluded.token then push_devices.environment end`;
}

export async function dropPushDevice(device: string): Promise<void> {
  await sql`delete from push_devices where device = ${device}`;
}

/** Apple ne connaît plus ce jeton (app supprimée) : il ne sert plus. */
export async function dropPushToken(token: string): Promise<void> {
  await sql`delete from push_devices where token = ${token}`;
}

export async function setPushEnvironment(device: string, environment: "production" | "sandbox"): Promise<void> {
  await sql`update push_devices set environment = ${environment} where device = ${device}`;
}

export async function pushDevices(): Promise<PushDevice[]> {
  const rows = await sql`select device, token, platform, environment from push_devices order by updated_at`;
  return rows.map((r) => ({ device: r.device as string, token: r.token as string, platform: r.platform as string, environment: (r.environment as PushDevice["environment"]) ?? null }));
}

/** Un serveur client qui envoie ses notifications par ce serveur (relay.ts). Seule l'empreinte de sa clé est gardée. */
export type RelayClient = { name: string; createdAt: number; lastUsed: number | null; sent: number };

export async function addRelayClient(name: string, keyHash: string): Promise<void> {
  await sql`insert into relay_clients (name, key_hash, created_at) values (${name}, ${keyHash}, ${Date.now()})`;
}

export async function dropRelayClient(name: string): Promise<boolean> {
  return (await sql`delete from relay_clients where name = ${name}`).count > 0;
}

export async function relayClientByHash(keyHash: string): Promise<string | null> {
  const [row] = await sql`select name from relay_clients where key_hash = ${keyHash}`;
  return (row?.name as string | undefined) ?? null;
}

export async function countRelayed(name: string, sent: number): Promise<void> {
  await sql`update relay_clients set sent = sent + ${sent}, last_used = ${Date.now()} where name = ${name}`;
}

export async function relayClients(): Promise<RelayClient[]> {
  const rows = await sql`select name, created_at, last_used, sent from relay_clients order by created_at`;
  return rows.map((r) => ({ name: r.name as string, createdAt: Number(r.created_at), lastUsed: r.last_used === null ? null : Number(r.last_used), sent: Number(r.sent) }));
}

// ---------------------------------------------------------------- Appareils et clés (auth.ts)

/**
 * Un appareil et sa clé `ord_…`, dont seule l'empreinte est gardée. `device` : son identifiant de synchro, qui le relie
 * à ses notifications (push_devices) ; null pour une clé créée par `device-key.ts`, jusqu'à son inscription aux
 * notifications. `platform` : mac ou ios, null pour une clé créée par `device-key.ts`.
 */
export type Device = { id: string; name: string; platform: string | null; device: string | null; createdAt: number; lastSeenAt: number; revokedAt: number | null };

function deviceOf(r: postgres.Row): Device {
  return {
    id: r.id as string,
    name: r.name as string,
    platform: (r.platform as string | null) ?? null,
    device: (r.device as string | null) ?? null,
    createdAt: Number(r.created_at),
    lastSeenAt: Number(r.last_seen_at),
    revokedAt: r.revoked_at === null ? null : Number(r.revoked_at),
  };
}

/**
 * Un nouvel appareil. Le même `device` qui se réinscrit coupe sa clé d'avant (sans toucher à ses notifications : c'est
 * le même appareil). Renvoie l'appareil, et les identifiants de ceux qu'il remplace.
 */
export async function addDevice(d: { id: string; name: string; platform: string | null; device: string | null; keyHash: string }): Promise<{ device: Device; replaced: string[] }> {
  const now = Date.now();
  return sql.begin(async (tx) => {
    const replaced = d.device === null ? [] : await tx`update devices set revoked_at = ${now} where device = ${d.device} and revoked_at is null returning id`;
    const [row] = await tx`
      insert into devices (id, name, platform, device, key_hash, created_at, last_seen_at)
      values (${d.id}, ${d.name}, ${d.platform}, ${d.device}, ${d.keyHash}, ${now}, ${now})
      returning *`;
    return { device: deviceOf(row), replaced: replaced.map((r) => r.id as string) };
  });
}

export async function deviceByHash(keyHash: string): Promise<Device | undefined> {
  const [row] = await sql`select * from devices where key_hash = ${keyHash}`;
  return row ? deviceOf(row) : undefined;
}

export async function touchDevice(id: string, at: number): Promise<void> {
  await sql`update devices set last_seen_at = ${at} where id = ${id}`;
}

/** Les appareils connectés (pas les déconnectés), le plus récemment vu d'abord. */
export async function activeDevices(): Promise<Device[]> {
  const rows = await sql`select * from devices where revoked_at is null order by last_seen_at desc, created_at desc`;
  return rows.map(deviceOf);
}

/** Déconnecte un appareil : sa clé ne passe plus, et ses notifications s'arrêtent. undefined : inconnu ou déjà déconnecté. */
export async function revokeDevice(id: string): Promise<Device | undefined> {
  return sql.begin(async (tx) => {
    const [row] = await tx`update devices set revoked_at = ${Date.now()} where id = ${id} and revoked_at is null returning *`;
    if (!row) return undefined;
    if (row.device !== null) await tx`delete from push_devices where device = ${row.device}`;
    return deviceOf(row);
  });
}

/**
 * Une clé créée par `device-key.ts` s'inscrit aux notifications : elle est reliée à cet appareil, pour que sa
 * déconnexion les arrête. Sans effet si elle l'est déjà, ou si un autre appareil connecté porte cet identifiant.
 */
export async function linkDevice(id: string, device: string): Promise<void> {
  await sql`
    update devices set device = ${device}
    where id = ${id} and device is null and revoked_at is null
      and not exists (select 1 from devices where device = ${device} and revoked_at is null)`;
}

/** Les profils dédiés dont le service a la clé : les noms seulement. */
export async function profileList(): Promise<{ name: string; updatedAt: number }[]> {
  const rows = await sql`select name, updated_at from profiles order by name`;
  return rows.map((r) => ({ name: r.name as string, updatedAt: Number(r.updated_at) }));
}

export async function profileKeyOf(name: string): Promise<string | undefined> {
  const [row] = await sql`select key from profiles where name = ${name}`;
  return (row?.key as string | undefined) ?? undefined;
}

export async function putProfile(name: string, key: string): Promise<void> {
  await sql`
    insert into profiles (name, key, updated_at) values (${name}, ${key}, ${Date.now()})
    on conflict (name) do update set key = excluded.key, updated_at = excluded.updated_at`;
}

export async function dropProfile(name: string): Promise<void> {
  await sql`delete from profiles where name = ${name}`;
}

/**
 * Une attestation d'orionspace.ai ne sert qu'une fois : son `jti` est gardé jusqu'à son expiration. Renvoie false s'il a
 * déjà été vu. Les expirés partent au passage.
 */
export async function useAssertion(jti: string, expiresAt: number): Promise<boolean> {
  await sql`delete from assertions where expires_at < ${Date.now()}`;
  const rows = await sql`insert into assertions (jti, expires_at) values (${jti}, ${expiresAt}) on conflict (jti) do nothing returning jti`;
  return rows.length > 0;
}

// ---------------------------------------------------------------- Tâches planifiées (crons.ts)

/**
 * Une tâche planifiée de Hermes, reliée à la conversation où un agent l'a créée. `profile` : '' pour l'agent par
 * défaut. `agentName` : son nom quand il l'a créée, si sa fiche manque. `lastRunAt` : le dernier passage vu chez Hermes (son `last_run_at`, tel quel) ; `delivered` : le dernier
 * résultat écrit dans la conversation.
 */
export type CronLink = {
  profile: string;
  jobId: string;
  conversationId: string;
  agentId: string | null;
  agentName: string | null;
  name: string;
  linkedAt: number;
  lastRunAt: string | null;
  delivered: string | null;
};

/** La relie à sa conversation (une seule fois : la première conversation gagne). Renvoie false si elle l'était déjà. */
export async function linkCron(c: Omit<CronLink, "delivered">): Promise<boolean> {
  const rows = await sql`
    insert into crons (profile, job_id, conversation_id, agent_id, agent_name, name, linked_at, last_run_at)
    values (${c.profile}, ${c.jobId}, ${c.conversationId}, ${c.agentId}, ${c.agentName}, ${c.name}, ${c.linkedAt}, ${c.lastRunAt})
    on conflict (profile, job_id) do nothing
    returning job_id`;
  return rows.length > 0;
}

export async function cronLinks(): Promise<CronLink[]> {
  const rows = await sql`select * from crons order by linked_at`;
  return rows.map((r) => ({
    profile: r.profile as string,
    jobId: r.job_id as string,
    conversationId: r.conversation_id as string,
    agentId: (r.agent_id as string | null) ?? null,
    agentName: (r.agent_name as string | null) ?? null,
    name: r.name as string,
    linkedAt: Number(r.linked_at),
    lastRunAt: (r.last_run_at as string | null) ?? null,
    delivered: (r.delivered as string | null) ?? null,
  }));
}

export async function markCronRun(profile: string, jobId: string, lastRunAt: string, delivered: string | null): Promise<void> {
  await sql`update crons set last_run_at = ${lastRunAt}, delivered = coalesce(${delivered}, delivered) where profile = ${profile} and job_id = ${jobId}`;
}

export async function unlinkCron(profile: string, jobId: string): Promise<void> {
  await sql`delete from crons where profile = ${profile} and job_id = ${jobId}`;
}

// ---------------------------------------------------------------- Routines (routines.ts)

/** Ce que le service retient d'une routine, en plus de ce qu'en dit Hermes. `key` : `<profil>:<tâche>`. */
export type RoutineState = {
  key: string;
  /** Le passage dont `lastOutcome` parle (`last_run_at` de Hermes, tel quel). */
  lastRunAt: string | null;
  lastOutcome: string | null;
  missedCount: number;
  missedSince: number | null;
  manualRunAt: number | null;
  /** « Fait » sur le dernier passage d'un rappel (reminders.ts) ; null : pas coché. */
  doneAt?: number | null;
};

export async function routineStates(): Promise<Map<string, RoutineState>> {
  const rows = await sql`select * from routine_state`;
  return new Map(
    rows.map((r) => [
      r.key as string,
      {
        key: r.key as string,
        lastRunAt: (r.last_run_at as string | null) ?? null,
        lastOutcome: (r.last_outcome as string | null) ?? null,
        missedCount: Number(r.missed_count) || 0,
        missedSince: r.missed_since === null ? null : Number(r.missed_since),
        manualRunAt: r.manual_run_at === null ? null : Number(r.manual_run_at),
        doneAt: r.done_at === null || r.done_at === undefined ? null : Number(r.done_at),
      },
    ]),
  );
}

/**
 * Met à jour ce que le service retient d'une routine (seulement les champs donnés), en une requête : lire puis réécrire
 * les cinq colonnes laissait deux mises à jour de la même minute (passages manqués, dernier résultat) s'effacer.
 */
export async function saveRoutineState(key: string, patch: Partial<Omit<RoutineState, "key">>): Promise<void> {
  const columns: Record<string, string | number | null> = {};
  if ("lastRunAt" in patch) columns.last_run_at = patch.lastRunAt ?? null;
  if ("lastOutcome" in patch) columns.last_outcome = patch.lastOutcome ?? null;
  if ("missedCount" in patch) columns.missed_count = patch.missedCount ?? 0;
  if ("missedSince" in patch) columns.missed_since = patch.missedSince ?? null;
  if ("manualRunAt" in patch) columns.manual_run_at = patch.manualRunAt ?? null;
  if (Object.keys(columns).length === 0) return;
  await sql`insert into routine_state ${sql({ key, ...columns })} on conflict (key) do update set ${sql(columns)}`;
}

/** « Fait » sur le dernier passage d'un rappel, ou plus (null), sans toucher au reste (reminders.ts). */
export async function setRoutineDone(key: string, doneAt: number | null): Promise<void> {
  await sql`
    insert into routine_state (key, done_at) values (${key}, ${doneAt})
    on conflict (key) do update set done_at = excluded.done_at`;
}

export async function dropRoutineState(key: string): Promise<void> {
  await sql`delete from routine_state where key = ${key}`;
}

/** Un changement fait par un agent dans une réponse (la carte « Programmé »), de quoi l'annuler tant que rien n'a bougé. */
export type RoutineChange = { messageId: string; key: string; action: string; revision: string; before: unknown; at: number };

/** La note une seule fois : un appel d'outil rejoué n'écrit pas deux cartes. Renvoie false si elle l'était déjà. */
export async function noteRoutineChange(c: RoutineChange): Promise<boolean> {
  const rows = await sql`
    insert into routine_changes (message_id, key, action, revision, before, at)
    values (${c.messageId}, ${c.key}, ${c.action}, ${c.revision}, ${c.before === undefined || c.before === null ? null : sql.json(c.before as postgres.JSONValue)}, ${c.at})
    on conflict (message_id, key) do nothing
    returning key`;
  return rows.length > 0;
}

export async function routineChange(messageId: string, key: string): Promise<RoutineChange | undefined> {
  const [r] = await sql`select * from routine_changes where message_id = ${messageId} and key = ${key}`;
  return r ? { messageId, key, action: r.action as string, revision: r.revision as string, before: r.before as unknown, at: Number(r.at) } : undefined;
}

/** Les fiches `routine` gardées (celles des appareils), pour reprendre le miroir là où il s'était arrêté. */
export async function routineRecords(): Promise<{ id: string; data: Record<string, unknown> }[]> {
  const rows = await sql`select id, data from records where kind = 'routine' and data is not null`;
  return rows.map((r) => ({ id: r.id as string, data: r.data as Record<string, unknown> }));
}

/** La place prise par les documents de l'utilisateur (`documents.ts`), en octets. */
export async function documentsUsed(): Promise<number> {
  const [{ used }] = await sql`select coalesce(sum((data->>'size')::bigint), 0) as used from records where kind = 'document' and data is not null`;
  return Number(used);
}

/** La taille de la base, en octets (le rapport du serveur, report.ts). */
export async function databaseSize(): Promise<number> {
  const [{ bytes }] = await sql`select pg_database_size(current_database()) as bytes`;
  return Number(bytes);
}

/** Combien d'agents, de conversations, de messages et de souvenirs : des nombres, rien de leur contenu. */
export async function recordCounts(): Promise<{ agents: number; conversations: number; messages: number; memories: number }> {
  const rows = await sql`
    select kind, count(*) as n from records
    where data is not null and kind in ('agent', 'conversation', 'message', 'agentMemory')
    group by kind`;
  const n = (kind: string) => Number(rows.find((r) => r.kind === kind)?.n ?? 0);
  return { agents: n("agent"), conversations: n("conversation"), messages: n("message"), memories: n("agentMemory") };
}

/** Les messages écrits chaque jour (UTC, d'après leur createdAt), des `days` derniers jours ; les jours sans message manquent. */
export async function messagesPerDay(days: number): Promise<{ day: string; messages: number }[]> {
  const since = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()) - (days - 1) * 86_400_000;
  const rows = await sql`
    select to_char(to_timestamp((data->>'createdAt')::bigint / 1000) at time zone 'UTC', 'YYYY-MM-DD') as day, count(*) as n
    from records
    where kind = 'message' and data is not null and data->>'createdAt' ~ '^[0-9]+$' and (data->>'createdAt')::bigint >= ${since}
    group by day order by day`;
  return rows.map((r) => ({ day: r.day as string, messages: Number(r.n) }));
}

/** Combien de documents l'utilisateur a gardés. */
export async function documentsStored(): Promise<number> {
  const [{ n }] = await sql`select count(*) as n from records where kind = 'document' and data is not null`;
  return Number(n);
}

export async function latest(): Promise<number> {
  const [{ rev }] = await sql`select coalesce(max(rev), 0) as rev from records`;
  return Number(rev);
}

/** Ce qui a changé depuis la révision `since`, au plus `limit` enregistrements (`more` : il en reste). */
export async function changesSince(since: number, limit: number): Promise<{ changes: Stored[]; more: boolean }> {
  const rows = await sql`
    select kind, id, parent, data, at, rev, device from records
    where rev > ${since} order by rev limit ${limit + 1}`;
  const changes = rows.slice(0, limit).map((r) => ({
    kind: r.kind as string,
    id: r.id as string,
    parent: (r.parent as string | null) ?? null,
    data: r.data as unknown,
    at: Number(r.at),
    rev: Number(r.rev),
    device: r.device as string,
  }));
  return { changes, more: rows.length > limit };
}

export async function close(): Promise<void> {
  await sql.end({ timeout: 5 });
}

// ---------------------------------------------------------------- Les décisions de Jev

export type JevDecisionRow = {
  decision: string;
  conversationId: string;
  messageId: string;
  jev: unknown;
  reference: unknown;
  jevMs: number | null;
  referenceMs: number | null;
  inputTokens: number | null;
  used: "jev" | "reference";
};

export async function noteJevDecision(d: JevDecisionRow): Promise<void> {
  await sql`
    insert into jev_decisions (decision, conversation_id, message_id, jev, reference, jev_ms, reference_ms, input_tokens, used, at)
    values (${d.decision}, ${d.conversationId}, ${d.messageId}, ${sql.json(clean(d.jev))}, ${d.reference === null ? null : sql.json(clean(d.reference))},
      ${d.jevMs}, ${d.referenceMs}, ${d.inputTokens}, ${d.used}, ${Date.now()})`;
}

export async function jevDecisions(decision: string): Promise<(JevDecisionRow & { at: number })[]> {
  const rows = await sql`select * from jev_decisions where decision = ${decision} order by at`;
  return rows.map((r) => ({
    decision: r.decision as string,
    conversationId: r.conversation_id as string,
    messageId: r.message_id as string,
    jev: r.jev as unknown,
    reference: r.reference as unknown,
    jevMs: r.jev_ms === null ? null : Number(r.jev_ms),
    referenceMs: r.reference_ms === null ? null : Number(r.reference_ms),
    inputTokens: r.input_tokens === null ? null : Number(r.input_tokens),
    used: r.used as "jev" | "reference",
    at: Number(r.at),
  }));
}

// ---------------------------------------------------------------- Le rêve de nuit

export async function lastDream(): Promise<string | null> {
  const [row] = await sql`select day from dreams order by at desc limit 1`;
  return row ? (row.day as string) : null;
}

export async function noteDream(day: string, ideas: number): Promise<void> {
  await sql`insert into dreams (day, ideas, at) values (${day}, ${ideas}, ${Date.now()}) on conflict (day) do update set ideas = excluded.ideas, at = excluded.at`;
}

export async function declineIdea(name: string): Promise<void> {
  await sql`insert into ideas_declined (name, at) values (${name}, ${Date.now()}) on conflict (name) do nothing`;
}

export async function declinedIdeas(): Promise<string[]> {
  const rows = await sql`select name from ideas_declined order by at`;
  return rows.map((r) => r.name as string);
}

// ---------------------------------------------------------------- Le carnet d'erreurs

/** `key` : la règle sans accents, majuscules ni ponctuation, pour reconnaître la même leçon écrite autrement. */
export async function declineLesson(agentId: string, key: string, rule: string): Promise<void> {
  await sql`insert into lessons_declined (agent_id, key, rule, at) values (${agentId}, ${key}, ${rule}, ${Date.now()}) on conflict (agent_id, key) do nothing`;
}

export async function declinedLessons(): Promise<{ agentId: string; key: string; rule: string }[]> {
  const rows = await sql`select agent_id, key, rule from lessons_declined order by at`;
  return rows.map((r) => ({ agentId: r.agent_id as string, key: r.key as string, rule: r.rule as string }));
}

// ---------------------------------------------------------------- Les attentes

export type WaitRow = {
  id: string;
  conversationId: string;
  messageId: string;
  request: unknown;
  /** `replaced` : une attente plus récente du même agent, dans la même conversation, attend la même chose. */
  state: "open" | "arrived" | "expired" | "cancelled" | "replaced";
  createdAt: number;
  untilAt: number;
  seen: string[];
  endedAt: number | null;
  mail: unknown;
};

const waitOf = (r: postgres.Row): WaitRow => ({
  id: r.id as string,
  conversationId: r.conversation_id as string,
  messageId: r.message_id as string,
  request: r.request as unknown,
  state: r.state as WaitRow["state"],
  createdAt: Number(r.created_at),
  untilAt: Number(r.until_at),
  seen: (r.seen as string[]) ?? [],
  endedAt: r.ended_at === null ? null : Number(r.ended_at),
  mail: r.mail as unknown,
});

/** Une nouvelle attente ; false si elle existait déjà (l'app la redemande). */
export async function addWait(w: { id: string; conversationId: string; messageId: string; request: unknown; createdAt: number; untilAt: number }): Promise<boolean> {
  const rows = await sql`
    insert into waits (id, conversation_id, message_id, request, state, created_at, until_at)
    values (${w.id}, ${w.conversationId}, ${w.messageId}, ${sql.json(clean(w.request))}, 'open', ${w.createdAt}, ${w.untilAt})
    on conflict (id) do nothing returning id`;
  return rows.length > 0;
}

export async function openWaits(): Promise<WaitRow[]> {
  return (await sql`select * from waits where state = 'open' order by created_at`).map(waitOf);
}

/** Les attentes ouvertes d'une conversation. */
export async function openWaitsIn(conversationId: string): Promise<WaitRow[]> {
  return (await sql`select * from waits where state = 'open' and conversation_id = ${conversationId} order by created_at`).map(waitOf);
}

export async function waitsOfMessage(messageId: string): Promise<WaitRow[]> {
  return (await sql`select * from waits where message_id = ${messageId} order by id`).map(waitOf);
}

export async function waitById(id: string): Promise<WaitRow | undefined> {
  const [r] = await sql`select * from waits where id = ${id}`;
  return r ? waitOf(r) : undefined;
}

/** Ferme une attente ouverte ; false si elle ne l'était plus (deux vérifications en même temps). */
export async function endWait(id: string, state: "arrived" | "expired" | "cancelled" | "replaced", mail: unknown = null): Promise<boolean> {
  const rows = await sql`
    update waits set state = ${state}, ended_at = ${Date.now()}, mail = ${mail === null ? null : sql.json(clean(mail))}
    where id = ${id} and state = 'open' returning id`;
  return rows.length > 0;
}

/** Des mails déjà regardés pour cette attente, qu'on ne regarde plus. */
export async function sawMail(id: string, ids: string[]): Promise<void> {
  if (ids.length) await sql`update waits set seen = seen || ${sql.json(ids)} where id = ${id}`;
}

// ---------------------------------------------------------------- Les liens « Connecter » (appLinks.ts)

/**
 * Un lien ouvert depuis une carte « Connecter ». `waiting` : le service surveille le compte ; `app` : l'app qui a cliqué
 * a relancé l'agent ; `service` : le service l'a fait ; `skipped` : personne (la conversation a continué, ou la carte
 * n'y est plus) ; `failed`, `expired`, `cancelled` : pas de compte actif, ou « Annuler ».
 */
export type AppLinkRow = {
  id: string;
  toolkit: string;
  conversationId: string;
  messageId: string;
  request: unknown;
  state: "waiting" | "app" | "service" | "skipped" | "failed" | "expired" | "cancelled";
  createdAt: number;
  untilAt: number;
  activeAt: number | null;
  account: unknown;
  endedAt: number | null;
};

const appLinkOf = (r: postgres.Row): AppLinkRow => ({
  id: r.id as string,
  toolkit: r.toolkit as string,
  conversationId: r.conversation_id as string,
  messageId: r.message_id as string,
  request: r.request as unknown,
  state: r.state as AppLinkRow["state"],
  createdAt: Number(r.created_at),
  untilAt: Number(r.until_at),
  activeAt: r.active_at === null ? null : Number(r.active_at),
  account: r.account as unknown,
  endedAt: r.ended_at === null ? null : Number(r.ended_at),
});

/** Un lien à surveiller. Le même identifiant redonné (une reconnexion qui retombe dessus) repart de zéro. */
export async function addAppLink(l: { id: string; toolkit: string; conversationId: string; messageId: string; request: unknown; createdAt: number; untilAt: number }): Promise<void> {
  await sql`
    insert into app_links (id, toolkit, conversation_id, message_id, request, state, created_at, until_at)
    values (${l.id}, ${l.toolkit}, ${l.conversationId}, ${l.messageId}, ${sql.json(clean(l.request))}, 'waiting', ${l.createdAt}, ${l.untilAt})
    on conflict (id) do update set toolkit = excluded.toolkit, conversation_id = excluded.conversation_id, message_id = excluded.message_id,
      request = excluded.request, state = 'waiting', created_at = excluded.created_at, until_at = excluded.until_at,
      active_at = null, account = null, ended_at = null`;
}

export async function waitingAppLinks(): Promise<AppLinkRow[]> {
  return (await sql`select * from app_links where state = 'waiting' order by created_at`).map(appLinkOf);
}

export async function appLinkById(id: string): Promise<AppLinkRow | undefined> {
  const [r] = await sql`select * from app_links where id = ${id}`;
  return r ? appLinkOf(r) : undefined;
}

/** Le compte est actif : noté une fois, avec ce qu'on en dira à l'agent. */
export async function appLinkActive(id: string, account: unknown, at: number): Promise<void> {
  await sql`update app_links set active_at = ${at}, account = ${sql.json(clean(account))} where id = ${id} and state = 'waiting' and active_at is null`;
}

/** Ferme un lien qui attendait ; false si quelqu'un l'a déjà fermé (l'app a relancé l'agent entre-temps). */
export async function endAppLink(id: string, state: Exclude<AppLinkRow["state"], "waiting">): Promise<boolean> {
  const rows = await sql`update app_links set state = ${state}, ended_at = ${Date.now()} where id = ${id} and state = 'waiting' returning id`;
  return rows.length > 0;
}

/** Les liens fermés depuis plus d'un jour ne servent plus à rien. */
export async function dropOldAppLinks(before: number): Promise<void> {
  await sql`delete from app_links where state <> 'waiting' and ended_at < ${before}`;
}

// ---------------------------------------------------------------- Les tours saturés (busy.ts)

/** Un tour de groupe à refaire : `running`, l'essai est parti. */
export type BusyTurnRow = { replyId: string; conversationId: string; request: unknown; since: number; attempt: number; nextAt: number; running: boolean };

const busyTurnOf = (r: postgres.Row): BusyTurnRow => ({
  replyId: r.reply_id as string,
  conversationId: r.conversation_id as string,
  request: r.request as unknown,
  since: Number(r.since),
  attempt: Number(r.attempt),
  nextAt: Number(r.next_at),
  running: r.running === true,
});

export async function putBusyTurn(t: BusyTurnRow): Promise<void> {
  await sql`
    insert into busy_turns (reply_id, conversation_id, request, since, attempt, next_at, running)
    values (${t.replyId}, ${t.conversationId}, ${sql.json(clean(t.request))}, ${t.since}, ${t.attempt}, ${t.nextAt}, ${t.running})
    on conflict (reply_id) do update set request = excluded.request, since = excluded.since, attempt = excluded.attempt, next_at = excluded.next_at, running = excluded.running`;
}

export async function busyTurn(replyId: string): Promise<BusyTurnRow | undefined> {
  const [r] = await sql`select * from busy_turns where reply_id = ${replyId}`;
  return r ? busyTurnOf(r) : undefined;
}

export async function busyTurns(conversationId?: string): Promise<BusyTurnRow[]> {
  const rows = conversationId ? await sql`select * from busy_turns where conversation_id = ${conversationId}` : await sql`select * from busy_turns order by next_at`;
  return rows.map(busyTurnOf);
}

/** L'essai part (`running`), ou repart plus tard (`nextAt`). */
export async function markBusyTurn(replyId: string, running: boolean, nextAt?: number): Promise<void> {
  if (nextAt === undefined) await sql`update busy_turns set running = ${running} where reply_id = ${replyId}`;
  else await sql`update busy_turns set running = ${running}, next_at = ${nextAt} where reply_id = ${replyId}`;
}

export async function dropBusyTurn(replyId: string): Promise<void> {
  await sql`delete from busy_turns where reply_id = ${replyId}`;
}

// ---------------------------------------------------------------- Les promesses sans attente

export type PromiseRow = {
  id: string;
  conversationId: string;
  messageId: string;
  data: { agentId?: string; agentName: string; what: string; from?: string; until?: string; then: string };
  /** `proposed` : la nuit le propose ; `followed` : devenu une attente ; `declined` : « Non merci ». */
  state: "proposed" | "followed" | "declined";
  createdAt: number;
};

const promiseOf = (r: postgres.Row): PromiseRow => ({
  id: r.id as string,
  conversationId: r.conversation_id as string,
  messageId: r.message_id as string,
  data: r.data as PromiseRow["data"],
  state: r.state as PromiseRow["state"],
  createdAt: Number(r.created_at),
});

/** Les promesses, d'un état ou de tous, les plus anciennes d'abord. */
export async function promisesOf(state?: PromiseRow["state"]): Promise<PromiseRow[]> {
  const rows = state ? await sql`select * from promises where state = ${state} order by created_at, id` : await sql`select * from promises order by created_at, id`;
  return rows.map(promiseOf);
}

export async function promiseById(id: string): Promise<PromiseRow | undefined> {
  const [r] = await sql`select * from promises where id = ${id}`;
  return r ? promiseOf(r) : undefined;
}

/**
 * Les propositions d'une nuit remplacent celles d'avant restées sans réponse ; les réponses de plus de `keepMs` partent
 * (la nuit ne relit que les deux derniers jours).
 */
export async function replacePromises(rows: PromiseRow[], keepMs: number, now = Date.now()): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`delete from promises where state = 'proposed' or created_at < ${now - keepMs}`;
    for (const p of rows) {
      await tx`
        insert into promises (id, conversation_id, message_id, data, state, created_at)
        values (${p.id}, ${p.conversationId}, ${p.messageId}, ${tx.json(clean(p.data))}, ${p.state}, ${p.createdAt})`;
    }
  });
}

/** « Le suivre » ou « Non merci » ; false si la promesse n'était plus proposée (deux appareils, ou une nuit passée). */
export async function answerPromise(id: string, state: "followed" | "declined"): Promise<boolean> {
  const rows = await sql`update promises set state = ${state} where id = ${id} and state = 'proposed' returning id`;
  return rows.length > 0;
}

// ---------------------------------------------------------------- Les envois retenus

export async function addSend(id: string, body: string, createdAt: number): Promise<void> {
  await sql`insert into sends (id, body, state, created_at) values (${id}, ${body}, 'pending', ${createdAt})`;
}

/** Change l'état d'un envoi s'il est encore `from` ; false sinon (déjà parti, déjà refusé). */
export async function endSend(id: string, state: string, from = "pending"): Promise<boolean> {
  const rows = await sql`update sends set state = ${state}, ended_at = ${Date.now()} where id = ${id} and state = ${from} returning id`;
  return rows.length > 0;
}

export async function sendById(id: string): Promise<{ state: string; body: string } | undefined> {
  const [r] = await sql`select state, body from sends where id = ${id}`;
  return r ? { state: r.state as string, body: r.body as string } : undefined;
}

/** Les envois encore « en attente » en base : au démarrage, ceux d'avant (personne ne les attend plus ici). */
export async function pendingSends(before: number): Promise<string[]> {
  return (await sql`select id from sends where state = 'pending' and created_at < ${before}`).map((r) => r.id as string);
}

export async function sendsToExpire(before: number): Promise<string[]> {
  return (await sql`select id from sends where state = 'late' and created_at < ${before}`).map((r) => r.id as string);
}

// ---------------------------------------------------------------- Le brief du matin

export async function briefState(): Promise<unknown> {
  const [r] = await sql`select data from brief_state where id = 1`;
  return r ? (r.data as unknown) : null;
}

export async function saveBriefState(data: unknown): Promise<void> {
  await sql`
    insert into brief_state (id, data, at) values (1, ${sql.json(clean(data))}, ${Date.now()})
    on conflict (id) do update set data = excluded.data, at = excluded.at`;
}

/** Note le rappel d'un rendez-vous : true la première fois seulement. Les rappels d'avant `forget` s'effacent. */
export async function claimMeetingReminder(key: string, at: number, forget: number): Promise<boolean> {
  await sql`delete from meeting_reminders where at < ${forget}`;
  const rows = await sql`insert into meeting_reminders (key, at) values (${key}, ${at}) on conflict (key) do nothing returning key`;
  return rows.length > 0;
}

/**
 * Un brouillon de réponse du brief (drafts.ts) : `running` pendant la tâche, `ready` avec son texte, `none` (le mail
 * n'appelle pas de réponse, ou la tâche n'a rien rendu d'utilisable), `dropped` (« Jeter »). Jamais refait.
 */
export type BriefDraftRow = { mailId: string; state: "running" | "ready" | "none" | "dropped"; text: string | null; at: number };

/** Prend un mail pour son brouillon : true la première fois seulement. */
export async function claimBriefDraft(mailId: string, at: number): Promise<boolean> {
  const rows = await sql`insert into brief_drafts (mail_id, state, at) values (${mailId}, 'running', ${at}) on conflict (mail_id) do nothing returning mail_id`;
  return rows.length > 0;
}

/** La tâche n'a pas pu partir (Hermes injoignable, trop occupé) : le mail reviendra à la lecture suivante. */
export async function releaseBriefDraft(mailId: string): Promise<void> {
  await sql`delete from brief_drafts where mail_id = ${mailId} and state = 'running'`;
}

export async function settleBriefDraft(mailId: string, text: string | null): Promise<void> {
  await sql`update brief_drafts set state = ${text ? "ready" : "none"}, text = ${text} where mail_id = ${mailId} and state = 'running'`;
}

export async function briefDraftRows(mailIds: string[]): Promise<BriefDraftRow[]> {
  if (!mailIds.length) return [];
  const rows = await sql`select mail_id, state, text, at from brief_drafts where mail_id in ${sql(mailIds)}`;
  return rows.map((r) => ({ mailId: r.mail_id as string, state: r.state as BriefDraftRow["state"], text: (r.text as string | null) ?? null, at: Number(r.at) }));
}

/** Combien de tâches de brouillon sont parties depuis `since` (le plafond du jour). */
export async function briefDraftsSince(since: number): Promise<number> {
  const [r] = await sql`select count(*)::int as n from brief_drafts where at >= ${since}`;
  return Number(r.n);
}

/** « Jeter » : le texte s'efface, le mail n'en aura plus. `missing` : pas de brouillon prêt pour ce mail. */
export async function dropBriefDraft(mailId: string): Promise<"dropped" | "already" | "missing"> {
  const rows = await sql`update brief_drafts set state = 'dropped', text = null where mail_id = ${mailId} and state = 'ready' returning mail_id`;
  if (rows.length) return "dropped";
  const [r] = await sql`select state from brief_drafts where mail_id = ${mailId}`;
  return r?.state === "dropped" ? "already" : "missing";
}

export async function pruneBriefDrafts(before: number): Promise<void> {
  await sql`delete from brief_drafts where at < ${before}`;
}

/** Les rappels partis depuis `since` : la clé du rendez-vous et l'heure du rappel. */
export async function meetingReminders(since: number): Promise<Map<string, number>> {
  const rows = await sql`select key, at from meeting_reminders where at >= ${since}`;
  return new Map(rows.map((r) => [r.key as string, Number(r.at)]));
}

/** Les messages modifiés depuis `since` dont un feu vert ou une question attend l'utilisateur. */
export async function pendingAsks(since: number): Promise<{ id: string; parent: string; data: Record<string, unknown> }[]> {
  const rows = await sql`
    select id, parent, data from records
    where kind = 'message' and data is not null and at > ${since}
      and (data->'approvals' @> '[{"state":"pending"}]' or data->'questions' @> '[{"state":"pending"}]')
    order by at`;
  return rows.map((r) => ({ id: r.id as string, parent: r.parent as string, data: r.data as Record<string, unknown> }));
}

/** Les attentes fermées depuis `since` : arrivées ou arrivées au bout. */
export async function endedWaits(since: number): Promise<WaitRow[]> {
  return (await sql`select * from waits where state in ('arrived', 'expired') and ended_at > ${since} order by ended_at`).map(waitOf);
}

/** Les réponses d'agent en cours d'écriture : celle qui envoie, s'il n'y en a qu'une. `id` : la réponse (ticket 42). */
export async function runningReplies(since: number): Promise<{ id: string; conversationId: string; agentId?: string }[]> {
  const rows = await sql`
    select id, parent, data->>'agentId' as agent from records
    where kind = 'message' and data->>'role' = 'assistant' and data->>'status' = 'running' and at > ${since}`;
  return rows.map((r) => ({ id: r.id as string, conversationId: r.parent as string, ...(r.agent ? { agentId: r.agent as string } : {}) }));
}

// ---------------------------------------------------------------- Le feu vert intelligent (review.ts, ticket 42)

/** Les `limit` derniers messages d'une conversation, dans l'ordre où ils ont été écrits (au lieu de toute la conversation). */
export async function lastMessages(conversationId: string, limit: number): Promise<{ id: string; data: Record<string, unknown> }[]> {
  const rows = await sql`
    select id, data from records
    where kind = 'message' and parent = ${conversationId} and data is not null
    order by (data->>'createdAt')::bigint desc, rev desc
    limit ${limit}`;
  return rows.reverse().map((r) => ({ id: r.id as string, data: r.data as Record<string, unknown> }));
}

/** Un refus (« Ne pas envoyer », « Annuler ») ; ceux de plus de 24 heures partent au passage. */
export async function noteRefusal(r: { conversationId: string; app: string; recipientKey: string; lastUserAt: number; at: number }): Promise<void> {
  await sql`delete from send_refusals where at < ${r.at - 24 * 3600_000}`;
  await sql`
    insert into send_refusals (conversation_id, app, recipient_key, last_user_at, at)
    values (${r.conversationId}, ${r.app}, ${r.recipientKey}, ${r.lastUserAt}, ${r.at})`;
}

/** Les refus d'une conversation depuis `since`. */
export async function refusalsIn(conversationId: string, since: number): Promise<{ app: string; recipientKey: string; lastUserAt: number; at: number }[]> {
  const rows = await sql`select app, recipient_key, last_user_at, at from send_refusals where conversation_id = ${conversationId} and at > ${since} order by at`;
  return rows.map((r) => ({ app: r.app as string, recipientKey: r.recipient_key as string, lastUserAt: Number(r.last_user_at), at: Number(r.at) }));
}

/** Les envois retenus, les plus anciens d'abord : de quoi rejouer la mesure (scripts/jev-eval-sends.ts). */
export async function sendRows(): Promise<{ id: string; body: string; state: string; createdAt: number }[]> {
  const rows = await sql`select id, body, state, created_at from sends order by created_at`;
  return rows.map((r) => ({ id: r.id as string, body: r.body as string, state: r.state as string, createdAt: Number(r.created_at) }));
}


// ---------------------------------------------------------------- Le cerveau (brain.ts)

/** Une page du cerveau, telle que la recherche la montre : sans ses lignes, avec ce qui reste en attente. */
export type BrainHit = { id: string; type: string; title: string; summary: string; pending: number; updatedAt: number; keys: string[] };

const brainHit = (r: postgres.Row): BrainHit => ({
  id: r.id as string,
  type: (r.type as string | null) ?? "note",
  title: (r.title as string | null) ?? "",
  summary: (r.summary as string | null) ?? "",
  pending: Number(r.pending ?? 0),
  updatedAt: Number(r.updated ?? 0),
  keys: (r.keys as string[] | null) ?? [],
});

/**
 * Les colonnes d'une page dans la recherche. `kind = 'brainPage'` est écrit tel quel dans chaque requête : c'est ce qui
 * permet à Postgres de prendre les index partiels de `migrate`.
 */
const BRAIN_HIT = sql`
  r.id, r.data->>'type' as type, r.data->>'title' as title, r.data->>'summary' as summary, (r.data->>'updatedAt')::bigint as updated,
  array(select jsonb_array_elements_text(r.data->'keys')) as keys,
  (select count(*) from jsonb_array_elements(r.data->'entries') e
    where e->>'kind' in ('promise', 'owed') and e->'done' is null and e->'struckAt' is null) as pending`;

/** Écrit une page du cerveau comme `force` (null : supprimée), et sa place dans la recherche, d'un coup. */
export async function forceBrain(device: string, c: Change): Promise<number> {
  return sql.begin(async (tx) => {
    await tx`
      insert into records (kind, id, parent, data, at, rev, device)
      values (${c.kind}, ${c.id}, ${c.parent ?? null}, ${c.data === null ? null : tx.json(clean(c.data))}, ${c.at}, nextval('records_rev'), ${device})
      on conflict (kind, id) do update
        set parent = excluded.parent, data = excluded.data, at = greatest(excluded.at, records.at + 1), rev = excluded.rev, device = excluded.device`;
    if (c.data === null) await tx`delete from brain_index where id = ${c.id}`;
    else {
      await tx`
        insert into brain_index (id, doc)
        select id, to_tsvector('french', coalesce(data->>'search', '')) from records where kind = 'brainPage' and id = ${c.id}
        on conflict (id) do update set doc = excluded.doc`;
    }
    const [{ rev }] = await tx`select coalesce(max(rev), 0) as rev from records`;
    return Number(rev);
  });
}

/** Les pages dont le titre ou un autre nom, sans accents ni majuscules, est exactement `key`. */
export async function brainByKey(key: string): Promise<BrainHit[]> {
  const rows = await sql`select ${BRAIN_HIT} from records r where kind = 'brainPage' and data is not null and data->'keys' ? ${key} order by at desc`;
  return rows.map(brainHit);
}

/** Les pages dont un titre ou un autre nom contient tous ces mots, entiers (« claire » : Claire Martin). */
export async function brainByWords(words: string[]): Promise<BrainHit[]> {
  if (!words.length) return [];
  const rows = await sql`
    select ${BRAIN_HIT} from records r
    where kind = 'brainPage' and data is not null
      and exists (select 1 from jsonb_array_elements_text(data->'keys') k where regexp_split_to_array(k, '[^[:alnum:]]+') @> ${words}::text[])
    order by at desc limit 20`;
  return rows.map(brainHit);
}

/**
 * La recherche plein texte (`query` : une tsquery déjà écrite par brain.ts, `tsQuery`), les plus pertinentes d'abord ;
 * `type` : un seul genre de page.
 */
export async function brainSearch(query: string, type: string | null, limit: number): Promise<BrainHit[]> {
  const rows = await sql`
    with found as (
      select b.id, ts_rank(b.doc, q) as rank, p.at
      from brain_index b join records p on p.kind = 'brainPage' and p.id = b.id, to_tsquery('french', ${query}) q
      where b.doc @@ q and p.data is not null ${type ? sql`and p.data->>'type' = ${type}` : sql``}
      order by rank desc, p.at desc
      limit ${limit}
    )
    select ${BRAIN_HIT} from found f join records r on r.kind = 'brainPage' and r.id = f.id
    order by f.rank desc, f.at desc`;
  return rows.map(brainHit);
}

/** Quand le plein texte ne trouve rien (un bout de mot, une adresse) : les pages qui contiennent ce texte tel quel. */
export async function brainContaining(text: string, type: string | null, limit: number): Promise<BrainHit[]> {
  const rows = await sql`
    select ${BRAIN_HIT} from records r
    where kind = 'brainPage' and data is not null and strpos(data->>'search', ${text}) > 0
      ${type ? sql`and data->>'type' = ${type}` : sql``}
    order by at desc limit ${limit}`;
  return rows.map(brainHit);
}

/** La page qui porte cette ligne. */
export async function brainByEntry(entryId: string): Promise<string | undefined> {
  const [row] = await sql`select id from records where kind = 'brainPage' and data is not null and data->'entries' @> ${sql.json([{ id: entryId }])}`;
  return (row?.id as string | undefined) ?? undefined;
}

/** Ce qui est en attente sur toutes les pages : les promesses ni tenues ni barrées, avec leur page. */
export async function brainPending(): Promise<{ id: string; title: string; type: string; entry: Record<string, unknown> }[]> {
  const rows = await sql`
    select r.id, r.data->>'title' as title, r.data->>'type' as type, e as entry
    from records r, jsonb_array_elements(r.data->'entries') e
    where r.kind = 'brainPage' and r.data is not null
      and e->>'kind' in ('promise', 'owed') and e->'done' is null and e->'struckAt' is null`;
  return rows.map((r) => ({ id: r.id as string, title: (r.title as string | null) ?? "", type: (r.type as string | null) ?? "note", entry: r.entry as Record<string, unknown> }));
}

/**
 * Les réponses d'agent en cours d'écriture, avec leur conversation : qui note dans le cerveau, et où. `mission` : le fil
 * d'une mission, dont les messages « utilisateur » viennent d'un autre agent.
 */
export async function brainWriters(since: number): Promise<{ messageId: string; conversationId: string; agentId?: string; group: boolean; title: string; mission: boolean }[]> {
  const rows = await sql`
    select m.id, m.parent, m.data->>'agentId' as agent, c.data->>'kind' as ckind, c.data->'agentIds'->>0 as owner, c.data->>'title' as title,
      coalesce(c.data->'mission', 'null'::jsonb) not in ('null'::jsonb, 'false'::jsonb) as mission
    from records m left join records c on c.kind = 'conversation' and c.id = m.parent
    where m.kind = 'message' and m.data->>'role' = 'assistant' and m.data->>'status' = 'running' and m.at > ${since}`;
  return rows.map((r) => {
    const group = r.ckind === "group";
    const agentId = (r.agent as string | null) ?? (group ? null : (r.owner as string | null));
    return { messageId: r.id as string, conversationId: r.parent as string, ...(agentId ? { agentId } : {}), group, title: (r.title as string | null) ?? "", mission: r.mission === true };
  });
}

// ---------------------------------------------------------------- L'historique de la mémoire de Hermes (ticket #19)

/** Une ligne de l'historique : `text` (ajouté, retiré), `before` (l'ancien texte), d'où vient le changement, et s'il a été annulé. */
export type MemoryJournalRow = {
  id: string;
  profile: string;
  target: string;
  action: string;
  text: string;
  before: string | null;
  runId: string | null;
  conversationId: string | null;
  messageId: string | null;
  agentId: string | null;
  at: number;
  undoOf: string | null;
  undoneAt: number | null;
};

function memoryRowOf(r: Record<string, unknown>): MemoryJournalRow {
  return {
    id: r.id as string,
    profile: r.profile as string,
    target: r.target as string,
    action: r.action as string,
    text: (r.text as string | null) ?? "",
    before: (r.before as string | null) ?? null,
    runId: (r.run_id as string | null) ?? null,
    conversationId: (r.conversation_id as string | null) ?? null,
    messageId: (r.message_id as string | null) ?? null,
    agentId: (r.agent_id as string | null) ?? null,
    at: Number(r.at),
    undoOf: (r.undo_of as string | null) ?? null,
    undoneAt: r.undone_at === null || r.undone_at === undefined ? null : Number(r.undone_at),
  };
}

export async function addMemoryJournalRows(rows: MemoryJournalRow[]): Promise<void> {
  for (const r of rows) {
    await sql`
      insert into memory_journal (id, profile, target, action, text, before, run_id, conversation_id, message_id, agent_id, at, undo_of, undone_at)
      values (${r.id}, ${r.profile}, ${r.target}, ${r.action}, ${r.text}, ${r.before}, ${r.runId}, ${r.conversationId}, ${r.messageId}, ${r.agentId}, ${r.at}, ${r.undoOf}, ${r.undoneAt})
      on conflict (id) do nothing`;
  }
}

/** Les dernières lignes d'un profil, la plus récente d'abord. */
export async function memoryJournalOf(profile: string, limit: number): Promise<MemoryJournalRow[]> {
  return (await sql`select * from memory_journal where profile = ${profile} order by at desc, id limit ${limit}`).map(memoryRowOf);
}

export async function memoryJournalRow(id: string): Promise<MemoryJournalRow | undefined> {
  const [row] = await sql`select * from memory_journal where id = ${id}`;
  return row ? memoryRowOf(row) : undefined;
}

export async function markUndone(id: string, at: number): Promise<void> {
  await sql`update memory_journal set undone_at = ${at} where id = ${id}`;
}

/** Ce que l'utilisateur a retiré de la mémoire de Hermes : aucun agent ne le remet. `identity` : le texte normalisé. */
export async function denyMemory(profile: string, target: string, identity: string, text: string): Promise<void> {
  await sql`
    insert into memory_denied (profile, target, identity, text, at) values (${profile}, ${target}, ${identity}, ${text}, ${Date.now()})
    on conflict (profile, target, identity) do update set text = excluded.text, at = excluded.at`;
}

/** L'utilisateur l'ajoute lui-même : il redevient permis. */
export async function allowMemory(profile: string, target: string, identity: string): Promise<void> {
  await sql`delete from memory_denied where profile = ${profile} and target = ${target} and identity = ${identity}`;
}

export async function deniedMemory(profile: string, limit = 200): Promise<{ target: string; identity: string; text: string; at: number }[]> {
  const rows = await sql`select target, identity, text, at from memory_denied where profile = ${profile} order by at desc limit ${limit}`;
  return rows.map((r) => ({ target: r.target as string, identity: r.identity as string, text: r.text as string, at: Number(r.at) }));
}

// ---------------------------------------------------------------- Ce que le rêve de nuit a retenu (facts.ts)

export type NightFactRow = {
  id: string;
  at: number;
  kind: "learned" | "corrected" | "skipped";
  target: string;
  text: string;
  before: string | null;
  /** Les conversations où ça se voyait, la plus récente d'abord. */
  sources: string[];
  journalId: string | null;
  /** Laissé : pourquoi (« full » : pas de place, « changed », « refused »). */
  reason: string | null;
  undoneAt: number | null;
};

function nightFactOf(r: Record<string, unknown>): NightFactRow {
  return {
    id: r.id as string,
    at: Number(r.at),
    kind: r.kind as NightFactRow["kind"],
    target: r.target as string,
    text: r.text as string,
    before: (r.before as string | null) ?? null,
    sources: (r.sources as string[] | null) ?? [],
    journalId: (r.journal_id as string | null) ?? null,
    reason: (r.reason as string | null) ?? null,
    undoneAt: r.undone_at === null || r.undone_at === undefined ? null : Number(r.undone_at),
  };
}

export async function addNightFacts(rows: NightFactRow[]): Promise<void> {
  for (const r of rows) {
    await sql`
      insert into night_facts (id, at, kind, target, text, before, sources, journal_id, reason, undone_at)
      values (${r.id}, ${r.at}, ${r.kind}, ${r.target}, ${r.text}, ${r.before}, ${sql.json(r.sources)}, ${r.journalId}, ${r.reason}, ${r.undoneAt})
      on conflict (id) do nothing`;
  }
}

/** Les faits appris ou corrigés depuis `since`, le plus ancien d'abord (ceux laissés n'y sont pas). */
export async function nightFactsSince(since: number): Promise<NightFactRow[]> {
  return (await sql`select * from night_facts where at >= ${since} and kind <> 'skipped' order by at, id`).map(nightFactOf);
}

export async function nightFact(id: string): Promise<NightFactRow | undefined> {
  const [row] = await sql`select * from night_facts where id = ${id}`;
  return row ? nightFactOf(row) : undefined;
}

export async function markNightFactUndone(id: string, at: number): Promise<void> {
  await sql`update night_facts set undone_at = ${at} where id = ${id} and undone_at is null`;
}

export async function pruneNightFacts(before: number): Promise<void> {
  await sql`delete from night_facts where at < ${before}`;
}

/** Jusqu'où le rêve a relu les conversations, ou null : jamais encore. */
export async function nightCursor(): Promise<number | null> {
  const [row] = await sql`select dreamed_to from night_cursor where id = 1`;
  return row ? Number(row.dreamed_to) : null;
}

export async function saveNightCursor(dreamedTo: number, result: Record<string, number>): Promise<void> {
  await sql`
    insert into night_cursor (id, dreamed_to, at, result) values (1, ${dreamedTo}, ${Date.now()}, ${sql.json(result)})
    on conflict (id) do update set dreamed_to = excluded.dreamed_to, at = excluded.at, result = excluded.result`;
}

// ---------------------------------------------------------------- Le cerveau rempli la nuit avec les mails (brainMail.ts)

/** Ceux de ces mails que la nuit a déjà lus. */
export async function brainMailSeen(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  return new Set((await sql`select mail_id from brain_mail_seen where mail_id = any(${ids}::text[])`).map((r) => r.mail_id as string));
}

/** Ces mails sont lus : la nuit suivante ne les relit pas. Ceux d'avant `forget` s'effacent. */
export async function markBrainMailSeen(rows: { id: string; notes: number }[], at: number, forget: number): Promise<void> {
  for (const r of rows) await sql`insert into brain_mail_seen (mail_id, at, notes) values (${r.id}, ${at}, ${r.notes}) on conflict (mail_id) do nothing`;
  await sql`delete from brain_mail_seen where at < ${forget}`;
}

/** Une nuit des mails : combien de mails lus, de lignes notées, de promesses tenues, et les pages touchées. */
export type BrainMailNight = { day: string; at: number; mails: number; notes: number; done: number; pages: { id: string; title: string }[] };

const brainMailNightOf = (r: postgres.Row): BrainMailNight => ({
  day: r.day as string,
  at: Number(r.at),
  mails: Number(r.mails),
  notes: Number(r.notes),
  done: Number(r.done),
  pages: (r.pages as BrainMailNight["pages"] | null) ?? [],
});

/** La nuit `day` (un second passage la même nuit la complète : brainMail.ts additionne). */
export async function brainMailNight(day: string): Promise<BrainMailNight | undefined> {
  const [r] = await sql`select * from brain_mail_nights where day = ${day}`;
  return r ? brainMailNightOf(r) : undefined;
}

export async function saveBrainMailNight(n: BrainMailNight, forget: number): Promise<void> {
  await sql`
    insert into brain_mail_nights (day, at, mails, notes, done, pages) values (${n.day}, ${n.at}, ${n.mails}, ${n.notes}, ${n.done}, ${sql.json(n.pages)})
    on conflict (day) do update set at = excluded.at, mails = excluded.mails, notes = excluded.notes, done = excluded.done, pages = excluded.pages`;
  await sql`delete from brain_mail_nights where at < ${forget}`;
}

/** La dernière nuit des mails depuis `since`, ou undefined. */
export async function brainMailNightSince(since: number): Promise<BrainMailNight | undefined> {
  const [r] = await sql`select * from brain_mail_nights where at >= ${since} order by at desc limit 1`;
  return r ? brainMailNightOf(r) : undefined;
}

// ---------------------------------------------------------------- Les routines sur événement (triggers.ts)

export type TriggerKind = "mail" | "message" | "hook" | "app";

/** Ce que le service retient en marche, à côté de la routine (jamais le contenu d'un mail ni d'un message). */
export type TriggerState = {
  lastRunAt?: number | null;
  lastOutcome?: "done" | "quiet" | "failed" | null;
  failureStreak?: number;
  /** Le dernier appel reçu (une adresse web), et ce qu'il portait : « Essayer » le rejoue, 7 jours au plus. */
  lastCalledAt?: number | null;
  lastCall?: { at: number; shown: unknown; data: unknown } | null;
  /** L'heure (son début) où la ligne « déjà passée N fois » a été écrite ; le jour de la ligne « plafond du jour ». */
  limitedHour?: number | null;
  limitedDay?: string | null;
  /** Le Mac qui écoute les messages : son nom, depuis quand, et quand il s'est tu. */
  listening?: { device: string; since: number } | null;
  silentSince?: number | null;
  /** Le dernier « Essayer » : une fois par minute. */
  triedAt?: number | null;
  /** Mise en pause toute seule : quand. */
  pausedAt?: number | null;
  /** Reprise : quand. Ce qui est arrivé pendant la pause (livré seulement après) ne la fait pas partir. */
  resumedAt?: number | null;
};

export type TriggerRow = {
  id: string;
  name: string;
  prompt: string;
  kind: TriggerKind;
  condition: Record<string, unknown>;
  conversationId: string;
  agentId: string | null;
  agentName: string | null;
  profile: string;
  instructions: string | null;
  enabled: boolean;
  pausedReason: "user" | "loop" | null;
  perHour: number;
  remoteId: string | null;
  hookUrl: string | null;
  state: TriggerState;
  createdAt: number;
  updatedAt: number;
};

const triggerOf = (r: postgres.Row): TriggerRow => ({
  id: r.id as string,
  name: r.name as string,
  prompt: r.prompt as string,
  kind: r.kind as TriggerKind,
  condition: (r.condition as Record<string, unknown>) ?? {},
  conversationId: r.conversation_id as string,
  agentId: (r.agent_id as string | null) ?? null,
  agentName: (r.agent_name as string | null) ?? null,
  profile: (r.profile as string) ?? "",
  instructions: (r.instructions as string | null) ?? null,
  enabled: r.enabled === true,
  pausedReason: (r.paused_reason as TriggerRow["pausedReason"]) ?? null,
  perHour: Number(r.per_hour) || 4,
  remoteId: (r.remote_id as string | null) ?? null,
  hookUrl: (r.hook_url as string | null) ?? null,
  state: (r.state as TriggerState) ?? {},
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

/** Une nouvelle routine sur événement. false : elle existait déjà (le même bloc d'agent, renvoyé). */
export async function addTrigger(t: TriggerRow): Promise<boolean> {
  const rows = await sql`
    insert into triggers (id, name, prompt, kind, condition, conversation_id, agent_id, agent_name, profile, instructions, enabled,
      paused_reason, per_hour, remote_id, hook_url, state, created_at, updated_at)
    values (${t.id}, ${t.name}, ${t.prompt}, ${t.kind}, ${sql.json(clean(t.condition))}, ${t.conversationId}, ${t.agentId}, ${t.agentName},
      ${t.profile}, ${t.instructions}, ${t.enabled}, ${t.pausedReason}, ${t.perHour}, ${t.remoteId}, ${t.hookUrl},
      ${sql.json(clean(t.state))}, ${t.createdAt}, ${t.updatedAt})
    on conflict (id) do nothing
    returning id`;
  return rows.length > 0;
}

export async function triggerById(id: string): Promise<TriggerRow | undefined> {
  const [r] = await sql`select * from triggers where id = ${id}`;
  return r ? triggerOf(r) : undefined;
}

export async function allTriggers(): Promise<TriggerRow[]> {
  return (await sql`select * from triggers order by created_at`).map(triggerOf);
}

/** Change les champs donnés d'une routine (jamais `state`, qui a `patchTriggerState`). */
export async function updateTrigger(id: string, patch: Partial<Omit<TriggerRow, "id" | "state" | "createdAt">>): Promise<void> {
  const columns: Record<string, unknown> = { updated_at: Date.now() };
  const names: Record<string, string> = {
    name: "name",
    prompt: "prompt",
    kind: "kind",
    conversationId: "conversation_id",
    agentId: "agent_id",
    agentName: "agent_name",
    profile: "profile",
    instructions: "instructions",
    enabled: "enabled",
    pausedReason: "paused_reason",
    perHour: "per_hour",
    remoteId: "remote_id",
    hookUrl: "hook_url",
  };
  for (const [key, value] of Object.entries(patch)) {
    if (key === "condition") columns.condition = sql.json(clean(value));
    else if (names[key]) columns[names[key]] = value ?? null;
  }
  await sql`update triggers set ${sql(columns as Record<string, postgres.SerializableParameter>)} where id = ${id}`;
}

/** Ajoute à l'état d'une routine (les champs donnés seulement). */
export async function patchTriggerState(id: string, patch: TriggerState): Promise<void> {
  await sql`update triggers set state = state || ${sql.json(clean(patch))} where id = ${id}`;
}

/** Une routine supprimée part avec ses événements et ses passages. */
export async function dropTrigger(id: string): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`delete from trigger_events where trigger_id = ${id}`;
    await tx`delete from trigger_runs where trigger_id = ${id}`;
    await tx`delete from triggers where id = ${id}`;
  });
}

export type TriggerEvent = { id: string; at: number; dueAt: number; shown: unknown; data: unknown };

/** Range des événements reconnus ; un doublon (même routine, même clé) est écarté. Renvoie ceux qui sont nouveaux. */
export async function queueEvents(triggerId: string, events: TriggerEvent[]): Promise<string[]> {
  const added: string[] = [];
  for (const e of events) {
    const rows = await sql`
      insert into trigger_events (trigger_id, id, at, due_at, state, shown, data)
      values (${triggerId}, ${e.id}, ${e.at}, ${e.dueAt}, 'queued', ${sql.json(clean(e.shown ?? null))}, ${sql.json(clean(e.data ?? null))})
      on conflict (trigger_id, id) do nothing
      returning id`;
    if (rows.length) added.push(e.id);
  }
  return added;
}

/** Ce qui attend de partir, pour une routine : combien, et quand le premier peut partir. */
export async function queuedOf(triggerId: string): Promise<{ count: number; dueAt: number | null }> {
  const [r] = await sql`select count(*) as n, min(due_at) as due from trigger_events where trigger_id = ${triggerId} and state = 'queued'`;
  return { count: Number(r?.n ?? 0), dueAt: r?.due === null || r?.due === undefined ? null : Number(r.due) };
}

/** Les routines dont un événement peut partir maintenant. */
export async function dueTriggers(now: number): Promise<string[]> {
  return (await sql`select distinct trigger_id from trigger_events where state = 'queued' and due_at <= ${now}`).map((r) => r.trigger_id as string);
}

/** Fait attendre ce qui attend déjà jusqu'à `dueAt` (une heure pleine, le plafond du jour). */
export async function deferEvents(triggerId: string, dueAt: number): Promise<void> {
  await sql`update trigger_events set due_at = greatest(due_at, ${dueAt}) where trigger_id = ${triggerId} and state = 'queued'`;
}

/**
 * Prend ce qui attend pour un passage : les `max` plus récents partent ensemble (`running`), les plus vieux au-delà
 * sont écartés (`dropped`). Une seule fois, même si deux tours le demandent en même temps.
 */
export async function claimEvents(triggerId: string, runId: string, max: number): Promise<{ events: TriggerEvent[]; dropped: number }> {
  return sql.begin(async (tx) => {
    const rows = await tx`select * from trigger_events where trigger_id = ${triggerId} and state = 'queued' order by at desc for update`;
    const kept = rows.slice(0, max);
    const old = rows.slice(max);
    if (kept.length) await tx`update trigger_events set state = 'running', run_id = ${runId} where trigger_id = ${triggerId} and id in ${tx(kept.map((r) => r.id as string))}`;
    if (old.length) await tx`update trigger_events set state = 'dropped', data = null where trigger_id = ${triggerId} and id in ${tx(old.map((r) => r.id as string))}`;
    return {
      events: kept.map((r) => ({ id: r.id as string, at: Number(r.at), dueAt: Number(r.due_at), shown: r.shown as unknown, data: r.data as unknown })).sort((a, b) => a.at - b.at),
      dropped: old.length,
    };
  });
}

/** Le passage est fini : ses événements gardent ce qu'affiche la ligne, plus leur contenu. */
export async function settleEvents(runId: string, state: "ran" | "dropped"): Promise<void> {
  await sql`update trigger_events set state = ${state}, data = null where run_id = ${runId}`;
}

/**
 * Au démarrage : un passage coupé par l'arrêt du service repart. Sa ligne part aussi : elle restait « En cours… » 30
 * jours dans « Derniers passages », et comptait dans la limite par heure (le passage rejoué était repoussé d'une heure).
 */
export async function releaseRunningEvents(): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`update trigger_events set state = 'queued', run_id = null where state = 'running'`;
    await tx`delete from trigger_runs where outcome is null`;
  });
}

/** Écarte ce qui attend (une routine mise en pause). */
export async function dropQueuedEvents(triggerId: string): Promise<void> {
  await sql`update trigger_events set state = 'dropped', data = null where trigger_id = ${triggerId} and state = 'queued'`;
}

export type TriggerRun = { id: string; triggerId: string; at: number; count: number; manual: boolean; outcome: string | null; excerpt: string | null; messageId: string | null };

const runOf = (r: postgres.Row): TriggerRun => ({
  id: r.id as string,
  triggerId: r.trigger_id as string,
  at: Number(r.at),
  count: Number(r.count),
  manual: r.manual === true,
  outcome: (r.outcome as string | null) ?? null,
  excerpt: (r.excerpt as string | null) ?? null,
  messageId: (r.message_id as string | null) ?? null,
});

export async function addTriggerRun(run: Pick<TriggerRun, "id" | "triggerId" | "at" | "count" | "manual">): Promise<void> {
  await sql`insert into trigger_runs (id, trigger_id, at, count, manual) values (${run.id}, ${run.triggerId}, ${run.at}, ${run.count}, ${run.manual})`;
}

export async function finishTriggerRun(id: string, outcome: string, excerpt: string | null, messageId: string | null): Promise<void> {
  await sql`update trigger_runs set outcome = ${outcome}, excerpt = ${excerpt}, message_id = ${messageId} where id = ${id}`;
}

/** Les passages depuis `since`, d'une routine ou de toutes. */
export async function runsSince(since: number, triggerId?: string): Promise<number> {
  const [r] = triggerId
    ? await sql`select count(*) as n from trigger_runs where at >= ${since} and trigger_id = ${triggerId}`
    : await sql`select count(*) as n from trigger_runs where at >= ${since}`;
  return Number(r?.n ?? 0);
}

/** Les derniers passages d'une routine, le plus récent d'abord. */
export async function triggerRuns(triggerId: string, limit = 5): Promise<TriggerRun[]> {
  return (await sql`select * from trigger_runs where trigger_id = ${triggerId} order by at desc limit ${limit}`).map(runOf);
}

/** Les événements d'un passage (ce qu'affiche sa ligne). */
export async function eventsOfRun(runId: string): Promise<{ id: string; at: number; shown: unknown }[]> {
  return (await sql`select id, at, shown from trigger_events where run_id = ${runId} order by at`).map((r) => ({ id: r.id as string, at: Number(r.at), shown: r.shown as unknown }));
}

/** Ce qui est gardé pour « Derniers passages » : 30 jours. */
export async function pruneTriggers(before: number): Promise<void> {
  await sql`delete from trigger_events where at < ${before} and state <> 'queued' and state <> 'running'`;
  await sql`delete from trigger_runs where at < ${before}`;
}

export async function mailCursors(): Promise<Map<string, number>> {
  return new Map((await sql`select account, at from mail_cursor`).map((r) => [r.account as string, Number(r.at)]));
}

export async function saveMailCursor(account: string, at: number): Promise<void> {
  await sql`insert into mail_cursor (account, at) values (${account}, ${at}) on conflict (account) do update set at = excluded.at`;
}

export async function incomingCursor(): Promise<number> {
  const [r] = await sql`select seq from incoming_cursor where id = 1`;
  return r ? Number(r.seq) : 0;
}

export async function saveIncomingCursor(seq: number): Promise<void> {
  await sql`
    insert into incoming_cursor (id, seq, at) values (1, ${seq}, ${Date.now()})
    on conflict (id) do update set seq = greatest(incoming_cursor.seq, excluded.seq), at = excluded.at`;
}

// ---------------------------------------------------------------- Le courrier des agents (courrier.ts, ticket 50)

export type MailLink = { url: string; text: string; foreign: boolean };
export type MailAttachment = { n: number; name: string; size: number; mime: string; documentId?: string };
export type MailAuth = { spf: string | null; dkim: string | null; dmarc: string | null; dkimDomain: string | null; fromDomain: string | null };
export type AgentMailRow = {
  id: string;
  address: string;
  agentId: string | null;
  tag: string | null;
  from: string;
  fromName: string | null;
  to: string[];
  cc: string[];
  subject: string;
  at: number;
  messageId: string | null;
  inReplyTo: string | null;
  text: string;
  auth: MailAuth | null;
  verified: boolean;
  code: string | null;
  links: MailLink[];
  attachments: MailAttachment[];
  size: number;
  readAt: number | null;
  pinned: boolean;
};

const agentMailOf = (r: postgres.Row): AgentMailRow => ({
  id: r.id as string,
  address: r.address as string,
  agentId: (r.agent_id as string | null) ?? null,
  tag: (r.tag as string | null) ?? null,
  from: r.from_address as string,
  fromName: (r.from_name as string | null) ?? null,
  to: (r.to_addresses as string[]) ?? [],
  cc: (r.cc as string[]) ?? [],
  subject: r.subject as string,
  at: Number(r.at),
  messageId: (r.message_id as string | null) ?? null,
  inReplyTo: (r.in_reply_to as string | null) ?? null,
  text: r.text as string,
  auth: (r.auth as MailAuth | null) ?? null,
  verified: Boolean(r.verified),
  code: (r.code as string | null) ?? null,
  links: (r.links as MailLink[]) ?? [],
  attachments: (r.attachments as MailAttachment[]) ?? [],
  size: Number(r.size),
  readAt: r.read_at === null || r.read_at === undefined ? null : Number(r.read_at),
  pinned: Boolean(r.pinned),
});

/** Range un mail reçu. Faux s'il l'était déjà (le même événement relu après un redémarrage). */
export async function addAgentMail(m: AgentMailRow): Promise<boolean> {
  // Postgres refuse le caractère nul dans un texte : un expéditeur « A\0B » (en-tête encodé) bloquait sinon la file.
  const t = <T extends string | null>(v: T): T => (typeof v === "string" ? v.replaceAll("\0", "") : v) as T;
  const rows = await sql`
    insert into agent_mail (id, address, agent_id, tag, from_address, from_name, to_addresses, cc, subject, at, message_id, in_reply_to, text, auth, verified, code, links, attachments, size, read_at, pinned)
    values (${m.id}, ${m.address}, ${m.agentId}, ${t(m.tag)}, ${t(m.from)}, ${t(m.fromName)}, ${sql.json(clean(m.to))}, ${sql.json(clean(m.cc))}, ${t(m.subject)}, ${m.at},
      ${t(m.messageId)}, ${t(m.inReplyTo)}, ${t(m.text)}, ${m.auth === null ? null : sql.json(clean(m.auth))}, ${m.verified}, ${t(m.code)}, ${sql.json(clean(m.links))},
      ${sql.json(clean(m.attachments))}, ${m.size}, ${m.readAt}, ${m.pinned})
    on conflict (id) do nothing
    returning id`;
  return rows.length > 0;
}

export async function agentMailById(id: string): Promise<AgentMailRow | undefined> {
  const [r] = await sql`select * from agent_mail where id = ${id}`;
  return r ? agentMailOf(r) : undefined;
}

export async function agentMailKnown(id: string): Promise<boolean> {
  const [r] = await sql`select 1 from agent_mail where id = ${id}`;
  return Boolean(r);
}

/** Les mails de ces adresses, les plus récents d'abord : d'une étiquette, non lus, arrivés depuis `since`. */
export async function agentMailOfAddresses(o: { addresses: string[]; tag?: string; unread?: boolean; since?: number; limit: number }): Promise<AgentMailRow[]> {
  if (o.addresses.length === 0) return [];
  const rows = await sql`
    select * from agent_mail
    where address = any(${o.addresses})
      ${o.tag !== undefined ? sql`and tag = ${o.tag}` : sql``}
      ${o.unread ? sql`and read_at is null` : sql``}
      ${o.since !== undefined ? sql`and at >= ${o.since}` : sql``}
    order by at desc, id desc
    limit ${o.limit}`;
  return rows.map(agentMailOf);
}

/** Lu (`readAt`), épinglé, pièces jointes (une rangée dans Documents). */
export async function patchAgentMail(id: string, patch: { readAt?: number | null; pinned?: boolean; attachments?: MailAttachment[] }): Promise<AgentMailRow | undefined> {
  const [r] = await sql`
    update agent_mail set
      read_at = ${patch.readAt === undefined ? sql`read_at` : patch.readAt},
      pinned = ${patch.pinned === undefined ? sql`pinned` : patch.pinned},
      attachments = ${patch.attachments === undefined ? sql`attachments` : sql.json(clean(patch.attachments))}
    where id = ${id}
    returning *`;
  return r ? agentMailOf(r) : undefined;
}

export async function dropAgentMail(id: string): Promise<boolean> {
  return (await sql`delete from agent_mail where id = ${id} returning id`).length > 0;
}

/** La garde : les mails arrivés avant `before`, sauf les épinglés. Rend leurs identifiants et leur agent. */
export async function expiredAgentMail(before: number): Promise<{ id: string; agentId: string | null }[]> {
  const rows = await sql`select id, agent_id from agent_mail where at < ${before} and not pinned order by at limit 1000`;
  return rows.map((r) => ({ id: r.id as string, agentId: (r.agent_id as string | null) ?? null }));
}

/** Les étiquettes vues sur les mails gardés d'une adresse, de la plus ancienne à la plus récente. */
export async function agentMailTags(address: string): Promise<string[]> {
  const rows = await sql`select tag, min(at) as first from agent_mail where address = ${address} and tag is not null group by tag order by first limit 50`;
  return rows.map((r) => r.tag as string);
}

// ---------------------------------------------------------------- Le journal (journal.ts, ticket 7)

export type JournalRow = {
  id: number;
  at: number;
  agentId: string | null;
  agentName: string | null;
  conversationId: string | null;
  conversationTitle: string | null;
  area: string;
  action: string;
  summary: string;
  decision: string;
  rule: string | null;
  device: string | null;
  detail: Record<string, unknown> | null;
};

const journalOf = (r: postgres.Row): JournalRow => ({
  id: Number(r.id),
  at: Number(r.at),
  agentId: (r.agent_id as string | null) ?? null,
  agentName: (r.agent_name as string | null) ?? null,
  conversationId: (r.conversation_id as string | null) ?? null,
  conversationTitle: (r.conversation_title as string | null) ?? null,
  area: r.area as string,
  action: r.action as string,
  summary: r.summary as string,
  decision: r.decision as string,
  rule: (r.rule as string | null) ?? null,
  device: (r.device as string | null) ?? null,
  detail: (r.detail as Record<string, unknown> | null) ?? null,
});

export async function addJournal(e: Omit<JournalRow, "id">): Promise<void> {
  await sql`
    insert into journal (at, agent_id, agent_name, conversation_id, conversation_title, area, action, summary, decision, rule, device, detail)
    values (${e.at}, ${e.agentId}, ${e.agentName}, ${e.conversationId}, ${e.conversationTitle}, ${e.area}, ${e.action}, ${e.summary}, ${e.decision}, ${e.rule}, ${e.device}, ${e.detail === null ? null : sql.json(clean(e.detail))})`;
}

/** Une page du journal, la plus récente d'abord : avant la ligne `before`, d'un agent ou d'une conversation. */
export async function journalPage(o: { before?: number; limit: number; agent?: string; conversation?: string; from?: number; to?: number }): Promise<JournalRow[]> {
  const rows = await sql`
    select * from journal
    where true
      ${o.before ? sql`and id < ${o.before}` : sql``}
      ${o.agent ? sql`and agent_id = ${o.agent}` : sql``}
      ${o.conversation ? sql`and conversation_id = ${o.conversation}` : sql``}
      ${o.from !== undefined ? sql`and at >= ${o.from}` : sql``}
      ${o.to !== undefined ? sql`and at < ${o.to}` : sql``}
    order by at desc, id desc
    limit ${o.limit}`;
  return rows.map(journalOf);
}

/** Retire ce qui date d'avant `before` ; sans date, tout (« Effacer le journal »). Renvoie le nombre de lignes. */
export async function dropJournal(before?: number): Promise<number> {
  const rows = before === undefined ? await sql`delete from journal returning id` : await sql`delete from journal where at < ${before} returning id`;
  return rows.length;
}

/** Le nom de l'appareil qui écrit sous cet identifiant de synchro (`records.device`), s'il est connu. */
export async function deviceNameOf(syncDevice: string): Promise<string | undefined> {
  const [r] = await sql`select name from devices where device = ${syncDevice} and revoked_at is null order by last_seen_at desc limit 1`;
  return (r?.name as string | undefined) ?? undefined;
}

/** L'appareil qui a écrit en dernier cet enregistrement (`records.device`). */
export async function writerOf(kind: string, id: string): Promise<string | undefined> {
  const [r] = await sql`select device from records where kind = ${kind} and id = ${id}`;
  return (r?.device as string | undefined) ?? undefined;
}
