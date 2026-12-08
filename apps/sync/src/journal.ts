/**
 * Le journal de ce que les agents ont fait (ticket 7) : « 14:02 · Orion a envoyé un mail à syndic@… (Gmail « Perso »)
 * · avec ton feu vert depuis l'iPhone », « 09:15 · Léa a lu tes e-mails (Gmail « Travail ») · seule, Lire sans
 * demander », « 08:40 · Tu as passé Mariage à « Lire sans demander » (MacBook de Julien) ».
 *
 * - **Qui écrit** : le relais des applications (access.ts : chaque lecture et modification, et sa décision), les envois
 *   retenus (sends.ts), les approbations de Hermes (watch.ts, groups.ts), le terminal du Mac (`/mac/result`), le coffre,
 *   les projets de l'agent Dev (projectsApi.ts : sites en ligne, commits, mises en ligne, par l'agent ou l'utilisateur),
 *   et les réglages (un niveau changé, une autorisation donnée ou retirée : `POST /changes`).
 * - **Ce qu'il garde** : des destinataires, des titres, le nom d'un outil, un compte. Jamais un corps de message, une
 *   commande complète ni un secret. Sur le serveur de l'utilisateur, comme les conversations ; un an (`JOURNAL_DAYS`),
 *   et « Effacer le journal » dans les Réglages.
 * - **Ne fait jamais échouer l'action** : `log` ne rejette pas ; une ligne perdue reste dans le journal du service.
 *
 *   GET    /orion/v1/journal?before=<id>&limit=50&agent=<id>&conversation=<id>  → { entries, more }
 *   GET    /orion/v1/journal.csv?from=<ms>&to=<ms>  un tableur (CSV), UTF-8 avec son indicateur, `;` entre les colonnes
 *   DELETE /orion/v1/journal                        tout effacer
 */
import { addJournal, dropJournal, journalPage, record, type JournalRow } from "./db.ts";
import { zoneOf } from "./routines.ts";
import { LEVEL_NAMES, levelValue } from "./trust.ts";

const DAYS = Math.max(1, Number(process.env.JOURNAL_DAYS ?? 365) || 365);
const PAGE_MAX = 200;
/** Un export : un an au plus. */
const EXPORT_MAX = 20_000;

export type Area = "apps" | "agent" | "mac" | "device" | "vault" | "settings" | "projects";
export type JournalAction = "read" | "write" | "send" | "command" | "level" | "grant";
export type JournalDecision = "auto" | "approved" | "denied" | "expired" | "cancelled" | "failed" | "changed";

export type Entry = {
  at?: number;
  /** L'agent (son nom est relu dans sa fiche s'il manque). Absent : l'utilisateur lui-même (un réglage). */
  agentId?: string;
  agentName?: string;
  conversationId?: string;
  conversationTitle?: string;
  area: Area;
  action: JournalAction;
  /** La phrase, sans le nom de l'agent : « a lu tes e-mails (Gmail « Perso ») ». */
  summary: string;
  decision: JournalDecision;
  /** `level:read`, `grant:g_…`, `card`, `jev`, `rule:sr_…`, `unknown`. */
  rule?: string;
  /** L'appareil qui a répondu, par son nom. */
  device?: string;
  detail?: Record<string, unknown>;
};

/** Ajoute une ligne. Ne rejette jamais : le journal ne doit pas faire échouer l'action. */
export async function log(entry: Entry): Promise<void> {
  try {
    const [agent, conversation] = await Promise.all([
      entry.agentId && !entry.agentName ? record("agent", entry.agentId) : undefined,
      entry.conversationId && entry.conversationTitle === undefined ? record("conversation", entry.conversationId) : undefined,
    ]);
    const agentName = entry.agentName ?? ((agent?.data as { name?: unknown } | null)?.name as string | undefined) ?? (entry.agentId === "orion" ? "Orion" : undefined);
    const title = entry.conversationTitle ?? ((conversation?.data as { title?: unknown } | null)?.title as string | undefined);
    await addJournal({
      at: entry.at ?? Date.now(),
      agentId: entry.agentId ?? null,
      agentName: agentName?.slice(0, 80) ?? null,
      conversationId: entry.conversationId ?? null,
      conversationTitle: title?.slice(0, 200) ?? null,
      area: entry.area,
      action: entry.action,
      summary: entry.summary.slice(0, 400),
      decision: entry.decision,
      rule: entry.rule?.slice(0, 200) ?? null,
      device: entry.device?.slice(0, 100) ?? null,
      detail: entry.detail ?? null,
    });
  } catch (e) {
    console.error("Journal : ligne perdue.", e instanceof Error ? e.message : e);
  }
}

/** Une ligne telle que les apps la reçoivent. */
export type Shown = Omit<JournalRow, "agentId" | "agentName" | "conversationId" | "conversationTitle" | "rule" | "device" | "detail"> & {
  agentId?: string;
  agentName?: string;
  conversationId?: string;
  conversationTitle?: string;
  rule?: string;
  device?: string;
  detail?: Record<string, unknown>;
};

function shown(r: JournalRow): Shown {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) if (v !== null) out[k] = v;
  return out as Shown;
}

/** `GET /orion/v1/journal` : une page, la plus récente d'abord. */
export async function journalList(params: URLSearchParams): Promise<{ entries: Shown[]; more: boolean }> {
  const limit = Math.min(PAGE_MAX, Math.max(1, Number(params.get("limit") ?? 50) || 50));
  const before = Number(params.get("before") ?? 0) || undefined;
  const agent = params.get("agent") || undefined;
  const conversation = params.get("conversation") || undefined;
  const rows = await journalPage({ before, limit: limit + 1, agent, conversation });
  return { entries: rows.slice(0, limit).map(shown), more: rows.length > limit };
}

/** « Effacer le journal ». */
export async function clearJournal(): Promise<number> {
  return dropJournal();
}

// ---------------------------------------------------------------- L'export

const AREA_WORDS: Record<string, string> = { apps: "Applications", agent: "Son ordinateur", mac: "Ton Mac", device: "Ton appareil", vault: "Coffre", settings: "Réglages", projects: "Projets" };
const ACTION_WORDS: Record<string, string> = { read: "Lecture", write: "Modification", send: "Envoi", command: "Commande", level: "Niveau", grant: "Autorisation" };
export const DECISION_WORDS: Record<string, string> = {
  auto: "Seul",
  approved: "Avec ton feu vert",
  denied: "Refusé",
  expired: "Sans réponse",
  cancelled: "Annulé",
  failed: "Échec",
  changed: "Changé",
};

/** La règle qui a décidé, en mots simples. */
export function ruleWords(rule: string | null | undefined, detail?: Record<string, unknown> | null): string {
  if (!rule) return "";
  if (rule.startsWith("level:")) {
    const level = levelValue(rule.slice(6));
    return level ? LEVEL_NAMES[level] : "";
  }
  if (rule.startsWith("grant:")) return typeof detail?.ruleLabel === "string" ? `Ton autorisation « ${detail.ruleLabel} »` : "Ton autorisation";
  if (rule.startsWith("rule:")) return typeof detail?.ruleLabel === "string" ? `Ta règle « ${detail.ruleLabel} »` : "Ta règle des envois";
  if (rule === "jev") return "Ce que tu as demandé";
  if (rule === "card") return "Ta réponse";
  if (rule === "mac") return "Le réglage du Mac";
  if (rule === "unknown") return "Auteur inconnu";
  return "";
}

/** Une cellule : entre guillemets si elle contient le séparateur, un guillemet ou un saut de ligne. */
function cell(value: string): string {
  const v = value.replace(/\r?\n/g, " ");
  return /[;"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Les détails utiles d'une ligne, sur une ligne (« compte : Perso, à : syndic@… »). */
function detailWords(detail: Record<string, unknown> | null): string {
  if (!detail) return "";
  const parts: string[] = [];
  if (typeof detail.app === "string") parts.push(detail.app);
  if (typeof detail.account === "string" && detail.account) parts.push(`compte : ${detail.account}`);
  if (Array.isArray(detail.to) && detail.to.length) parts.push(`à : ${detail.to.join(", ")}`);
  if (typeof detail.title === "string" && detail.title) parts.push(`« ${detail.title} »`);
  if (typeof detail.tool === "string") parts.push(detail.tool);
  return parts.join(", ");
}

/**
 * `GET /orion/v1/journal.csv` : les lignes de `from` à `to` (exclu), les plus anciennes d'abord. L'indicateur UTF-8 en
 * tête et `;` entre les colonnes : Excel en français et Numbers l'ouvrent avec les accents. Les heures sont celles du
 * fuseau de l'utilisateur (sa fiche « me »).
 */
export async function journalCsv(from: number, to: number): Promise<string> {
  const zone = zoneOf((await record("profile", "me"))?.data) ?? "Europe/Paris";
  const format = new Intl.DateTimeFormat("fr-FR", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const rows = (await journalPage({ limit: EXPORT_MAX, from, to })).reverse();
  const lines = [["Date", "Agent", "Conversation", "Domaine", "Action", "Décision", "Règle", "Appareil", "Détail"].join(";")];
  for (const r of rows) {
    const who = r.agentName ?? (r.agentId ? "" : "Toi");
    lines.push(
      [
        format.format(r.at).replace(",", ""),
        who,
        r.conversationTitle ?? "",
        AREA_WORDS[r.area] ?? r.area,
        `${ACTION_WORDS[r.action] ?? r.action} : ${r.summary}`,
        DECISION_WORDS[r.decision] ?? r.decision,
        ruleWords(r.rule, r.detail),
        r.device ?? "",
        detailWords(r.detail),
      ]
        .map(cell)
        .join(";"),
    );
  }
  return `﻿${lines.join("\r\n")}\r\n`;
}

// ---------------------------------------------------------------- Un an au plus

export function startJournal(): void {
  const tick = () => {
    void dropJournal(Date.now() - DAYS * 24 * 3600_000)
      .then((n) => n > 0 && console.log(`Journal : ${n} ligne(s) de plus de ${DAYS} jours retirée(s).`))
      .catch((e: unknown) => console.error("Journal :", e))
      .finally(() => setTimeout(tick, 24 * 3600_000).unref());
  };
  setTimeout(tick, 5 * 60_000).unref();
}
