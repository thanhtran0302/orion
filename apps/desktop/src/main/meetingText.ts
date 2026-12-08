/**
 * Le rappel d'un rendez-vous sur cet appareil (le brief du matin, ticket 10) : 10 minutes avant, le service du serveur
 * pousse la notification à l'iPhone (APNs) et marque le rendez-vous dans la fiche `brief` (`remindedAt`,
 * apps/sync/src/meetings.ts). Le Mac n'a pas APNs : il remarque la marque en recevant la fiche (brief.ts) et prévient à
 * son tour (notify.ts). Rien ici ne touche à Electron : tout se teste (test/meetingText.test.ts).
 */
import type { Brief, BriefMeeting } from "../shared/types";

/** Le rappel part 10 minutes avant : reçu plus tard que ça (un Mac sorti de veille), il ne sert plus. */
const LEAD_MS = 10 * 60_000;

/**
 * Les rendez-vous dont le rappel vient d'apparaître dans la fiche : la fiche d'avant (gardée sur l'appareil) ne l'avait
 * pas. Une app relancée retrouve sa fiche : elle ne prévient pas deux fois.
 */
export function newlyReminded(before: Brief | undefined, after: Brief): BriefMeeting[] {
  return after.meetings.filter(
    (m) => typeof m.remindedAt === "number" && !before?.meetings.some((b) => b.id === m.id && b.start === m.start && typeof b.remindedAt === "number"),
  );
}

/** « 9 h 30 », à l'heure de l'appareil (comme la page Aujourd'hui), en espaces insécables. */
function hourOf(at: number): string {
  const d = new Date(at);
  return d.getMinutes() ? `${d.getHours()}\u00a0h\u00a0${String(d.getMinutes()).padStart(2, "0")}` : `${d.getHours()}\u00a0h`;
}

/**
 * « Dans 10 min : Appel avec Martin Dupont », puis l'heure et le lieu (ou « en visio ») ; jamais les invités. Null quand il
 * est trop tard : le rendez-vous a commencé, ou le rappel date de plus de 10 minutes.
 */
export function meetingAlert(m: BriefMeeting, now: number): { title: string; body: string } | null {
  if (typeof m.remindedAt !== "number" || m.allDay || m.start <= now || now - m.remindedAt > LEAD_MS) return null;
  const minutes = Math.min(LEAD_MS / 60_000, Math.max(1, Math.round((m.start - now) / 60_000)));
  const body = [`${hourOf(m.start)} – ${hourOf(m.end)}`, m.where ?? (m.join ? "en visio" : "")].filter(Boolean).join(" · ");
  return { title: `Dans ${minutes}\u00a0min : ${m.title}`, body };
}
