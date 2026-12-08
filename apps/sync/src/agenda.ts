/**
 * Lire l'agenda Google de l'utilisateur sans faire travailler l'agent (ticket 10, le brief du matin) : le service
 * appelle lui-même l'outil GOOGLECALENDAR_EVENTS_LIST de Composio, par le même chemin que les mails (mail.ts). Les
 * rendez-vous d'une journée, du calendrier principal de chaque compte.
 */
import { callApps } from "./mail.ts";

export type Meeting = {
  id: string;
  account: string;
  start: number;
  end: number;
  /** Un rendez-vous sur la journée entière (un anniversaire, des congés) : pas d'heure, jamais en conflit. */
  allDay: boolean;
  title: string;
  /** Les autres invités : « Martin Dupont et 2 autres ». */
  people?: string;
  /** Le lien de la visio, seulement en https, sans identifiant (`httpsLink`). */
  join?: string;
  /** Le lieu, quand ce n'est pas un lien. */
  where?: string;
  /** Les autres invités, pour préparer le rendez-vous (meetings.ts). Gardés par le service, jamais dans la fiche. */
  guests?: Guest[];
  /** Le texte de l'invitation, en texte simple et sans liens (`notesOf`), pour la préparation. */
  notes?: string;
};

/** Un invité : son nom (ou son adresse), son adresse en minuscules, et sa réponse à l'invitation. */
export type Guest = { name: string; email?: string; response?: "accepted" | "declined" | "tentative" | "needsAction" };

/** Un lien qu'on peut ouvrir sans crainte : https, sans identifiant ni mot de passe dans l'adresse. */
export function httpsLink(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

type Attendee = { email?: string; displayName?: string; self?: boolean; resource?: boolean; responseStatus?: string };
type Event = {
  id?: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  eventType?: string;
  hangoutLink?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  attendees?: Attendee[];
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
};

const GUESTS_KEPT = 20;
const NOTES_MAX = 240;
const RESPONSES = new Set(["accepted", "declined", "tentative", "needsAction"]);
const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'" };

/**
 * Le texte d'une invitation, en une ligne de texte simple : sans HTML, sans liens (une visio y est souvent collée avec
 * son code), sans le pied que Google Meet et Teams ajoutent. Undefined s'il ne reste rien à lire.
 */
export function notesOf(description: unknown): string | undefined {
  if (typeof description !== "string") return undefined;
  const text = description
    .replace(/<(br|\/p|\/div|\/li)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(nbsp|amp|lt|gt|quot|apos|#39);/g, (_, name: string) => ENTITIES[name])
    // Le pied des invitations : « -::~:~::~:~… » chez Google, une ligne de « ____ » chez Teams.
    .split(/-::~[:~]*::-|_{10,}/)[0]
    .replace(/\bhttps?:\/\/\S+/gi, " ")
    .replace(/[\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!/[\p{L}\p{N}]/u.test(text)) return undefined;
  return text.length > NOTES_MAX ? `${text.slice(0, NOTES_MAX - 1).trimEnd()}…` : text;
}

/** `2026-10-31` dans le fuseau `zone` : minuit, en ms. */
function midnight(day: string, offset: string): number {
  return Date.parse(`${day}T00:00:00${offset}`);
}

/** Ce que l'outil répond, en rendez-vous : les annulés, refusés et lieux de travail écartés. */
export function meetingsFrom(data: unknown, account: string, offsetOf: (day: string) => string): Meeting[] {
  const d = data as { items?: unknown; events?: unknown } | null;
  const items = Array.isArray(d?.items) ? d.items : Array.isArray(d?.events) ? d.events : Array.isArray(data) ? data : null;
  if (!items) throw new Error(`Agenda (${account}) : réponse inattendue.`);
  const out: Meeting[] = [];
  for (const e of items as Event[]) {
    if (!e?.id || e.status === "cancelled" || e.eventType === "workingLocation") continue;
    const me = e.attendees?.find((a) => a.self);
    if (me?.responseStatus === "declined") continue;
    const allDay = !e.start?.dateTime && Boolean(e.start?.date);
    const start = allDay ? midnight(e.start!.date!, offsetOf(e.start!.date!)) : Date.parse(e.start?.dateTime ?? "");
    const end = allDay ? midnight(e.end?.date ?? e.start!.date!, offsetOf(e.end?.date ?? e.start!.date!)) : Date.parse(e.end?.dateTime ?? "");
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const others = (e.attendees ?? []).filter((a) => !a.self && !a.resource);
    const first = others[0] ? (others[0].displayName ?? others[0].email ?? "").trim() : "";
    const people = first ? (others.length > 1 ? `${first} et ${others.length - 1} autre${others.length > 2 ? "s" : ""}` : first) : undefined;
    const video = e.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri;
    const join = httpsLink(e.hangoutLink) ?? httpsLink(video) ?? httpsLink(e.location);
    const where = e.location && !httpsLink(e.location) ? e.location.replace(/\s+/g, " ").trim().slice(0, 120) : undefined;
    const guests = others.slice(0, GUESTS_KEPT).flatMap((a): Guest[] => {
      const email = a.email?.trim().toLowerCase().slice(0, 200) || undefined;
      const name = (a.displayName?.replace(/\s+/g, " ").trim() || email || "").slice(0, 80);
      if (!name) return [];
      const response = a.responseStatus && RESPONSES.has(a.responseStatus) ? (a.responseStatus as Guest["response"]) : undefined;
      return [{ name, ...(email ? { email } : {}), ...(response ? { response } : {}) }];
    });
    const notes = notesOf(e.description);
    out.push({
      id: `ev:${account}:${e.id}`,
      account,
      start,
      end: Math.max(end, start),
      allDay,
      title: (e.summary ?? "").replace(/\s+/g, " ").trim().slice(0, 160) || "Sans titre",
      ...(people ? { people: people.slice(0, 120) } : {}),
      ...(join ? { join } : {}),
      ...(where ? { where } : {}),
      ...(guests.length ? { guests } : {}),
      ...(notes ? { notes } : {}),
    });
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * Les rendez-vous d'un compte Google Agenda qui croisent [`from`, `to`[ (ms). `offsetOf` : le décalage du fuseau de
 * l'utilisateur à minuit d'un jour (`+01:00`), pour placer les rendez-vous d'une journée entière. `max` et `thought` :
 * pour la vue Agenda (agendaView.ts), qui lit une semaine.
 */
export async function meetingsBetween(
  account: string,
  from: number,
  to: number,
  zone: string,
  offsetOf: (day: string) => string,
  max = 50,
  thought = "Orion Sync : le brief du matin lit les rendez-vous du jour.",
): Promise<Meeting[]> {
  const out = (await callApps("COMPOSIO_MULTI_EXECUTE_TOOL", {
    tools: [
      {
        tool_slug: "GOOGLECALENDAR_EVENTS_LIST",
        arguments: {
          calendarId: "primary",
          timeMin: new Date(from).toISOString(),
          timeMax: new Date(to).toISOString(),
          singleEvents: true,
          orderBy: "startTime",
          timeZone: zone,
          maxResults: max,
        },
        account,
      },
    ],
    thought,
  })) as { data?: { results?: { error?: string; response?: { data?: unknown } }[] } } | null;
  const result = out?.data?.results?.[0];
  if (!result) throw new Error(`Agenda (${account}) : pas de réponse.`);
  if (result.error) throw new Error(`Agenda (${account}) : ${String(result.error).slice(0, 200)}`);
  return meetingsFrom(result.response?.data, account, offsetOf).filter((m) => m.start < to && m.end > from);
}
