/**
 * Vérifie le brief du matin (src/brief.ts) sur un serveur réel, sans rien garder ni prévenir :
 * - les mails : les nouveaux mails de l'onglet Principale de chaque boîte (`--hours`, 24 par défaut), jugés par Jev ;
 *   n'affiche que le domaine de l'expéditeur, la probabilité et la raison ;
 * - l'agenda : le nombre de rendez-vous du jour de chaque compte, et leurs heures.
 *
 *   node scripts/brief-check.ts [--hours 24]
 *
 * Avec l'environnement du service, comme scripts/wait-check.ts.
 */
import { meetingsBetween } from "../src/agenda.ts";
import { judge, prefsOf, REASONS, shiftDay, wallClock, wallTime } from "../src/brief.ts";
import { record } from "../src/db.ts";
import { connectedAccounts, searchMail } from "../src/mail.ts";
import { offsetAt, zoneOf } from "../src/routines.ts";

const args = process.argv.slice(2);
const at = args.indexOf("--hours");
const hours = at === -1 ? 24 : Number(args[at + 1]);
const me = (await record("profile", "me"))?.data;
const zone = zoneOf(me) ?? "Europe/Paris";
const { focus } = prefsOf(me);
const hide = (account: string) => account.replace(/^(.).*(@.*)$/, "$1…$2");
const why = Object.fromEntries(Object.values(REASONS).map((r, i) => [r.why, Object.keys(REASONS)[i]]));

const accounts = await connectedAccounts();
for (const a of accounts.filter((a) => a.toolkit === "gmail")) {
  if (a.status !== "active") {
    console.log(`Gmail ${hide(a.name)} : à reconnecter (${a.status})`);
    continue;
  }
  const since = Math.floor((Date.now() - hours * 3600_000) / 1000);
  const started = Date.now();
  const mails = await searchMail(a.name, `in:inbox category:primary after:${since}`, 25, "Orion Sync : essai du brief du matin.");
  console.log(`Gmail ${hide(a.name)} : ${mails.length} mail(s) en ${Date.now() - started} ms`);
  for (const m of mails) {
    const v = await judge(m, focus);
    const domain = (/@([^>\s]+)/.exec(m.from)?.[1] ?? "?").toLowerCase();
    console.log(`  ${v ? v.p.toFixed(2) : " ?  "} ${v && v.p >= 0.6 ? "retenu " : "       "} ${domain}${v && v.p >= 0.6 ? ` · ${why[v.why] ?? v.why}` : ""}`);
  }
}

const { day } = wallClock(Date.now(), zone);
for (const a of accounts.filter((a) => a.toolkit === "googlecalendar")) {
  if (a.status !== "active") {
    console.log(`Agenda ${hide(a.name)} : à reconnecter (${a.status})`);
    continue;
  }
  const meetings = await meetingsBetween(a.name, wallTime(day, "00:00", zone), wallTime(shiftDay(day, 1), "00:00", zone), zone, (d) => offsetAt(`${d}T00:00`, zone));
  const times = meetings.map((m) => (m.allDay ? "journée" : new Intl.DateTimeFormat("fr-FR", { timeZone: zone, hour: "2-digit", minute: "2-digit" }).format(m.start)));
  console.log(`Agenda ${hide(a.name)} : ${meetings.length} rendez-vous aujourd'hui${times.length ? ` (${times.join(", ")})` : ""}`);
}
process.exit(0);
