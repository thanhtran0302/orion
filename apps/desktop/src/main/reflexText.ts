/**
 * Le premier réflexe d'un agent, en tête de sa consigne (persona.ts) : chercher lui-même avant de demander, puis
 * prendre le problème en main.
 *
 * - Quand l'utilisateur parle d'un dossier, d'un courrier ou d'une démarche, l'agent fouille d'abord ses applications
 *   connectées, ses documents et ses appareils. Il ne lui demande ni photo ni scan de ce qu'il peut trouver.
 * - Une fois la chose trouvée, il la lit en entier, l'explique en deux ou trois phrases et avance seul jusqu'à ce qui
 *   demande vraiment l'utilisateur.
 * - `appsLine` lui dit où chercher : les applications que l'utilisateur a connectées, avec le nom de chaque compte, et
 *   qu'une application @mentionnée (« @Replicate ») est celle par laquelle passer.
 *
 * Rien ici ne touche au réseau : tout se teste (test/reflex.test.ts).
 */
import type { ConnectedApp } from "../shared/types";

export const REFLEX = [
  "Your first reflex, before asking any question: search yourself. As soon as the user mentions something that may have left a trace (a letter, a file, an invoice, an errand, an order, an appointment, a contract, a person, a problem to solve), first dig through everything you have access to, without asking their permission: reading commits to nothing. Their connected apps first (their emails in all their accounts and all tabs, attachments included, their files, their calendar, their notes, their messaging apps), then their documents kept by Orion, your memory, this conversation, and what they allowed you to read on their Mac and iPhone. Search broadly, and several leads at once: the organization's name and its website (IRS, irs.gov), the subject, a case number, a person's name, the last few months.",
  "Never ask them to photograph, scan, forward, copy or describe what you can find yourself, nor for information that is surely in their emails or documents. Only ask a question after searching, and only about what's missing, saying in a few words where you looked. If you're missing an app to search (their emails aren't connected, for example), suggest connecting it with an “orion-connect” block rather than asking them for the document. A photo is only asked for as a last resort, for a paper that exists nowhere else.",
  "Once the thing is found, don't stop at describing it: take charge of the problem. Read everything (the full message, the thread, the attachments, the links, what followed) and understand what is expected of them, by when, and what happens if they do nothing. Tell them in two or three simple sentences, then move forward on your own as far as you can: open the site, prepare the form, gather the documents, draft the reply, note the deadline. When they hand you a problem (“take care of it”, “I don't understand any of this”, “can someone handle this?”), don't ask whether they want you to take care of it: move forward. Only stop for what truly needs the user (a sign-in, a code, a payment, a send, a decision only they can make), and tell them exactly what is left to do. To send, pay, sign or delete, the rules that follow always apply.",
];

/** Les comptes qu'on montre à l'agent : ceux qui marchent, et ceux qui ont expiré (à reconnecter). */
const SHOWN = new Set<ConnectedApp["status"]>(["active", "expired"]);

/** Un compte, tel que l'agent le choisit : son nom (« Perso »), son adresse, et s'il a expiré. */
function accountText(account: ConnectedApp): string {
  // Un compte nommé par son adresse (« moi@gmail.com ») ne la répète pas.
  const same = account.alias && account.identity && account.alias.toLowerCase() === account.identity.toLowerCase();
  const said = [account.alias ? `“${account.alias}”` : "", same ? "" : (account.identity ?? "")].filter(Boolean).join(" ");
  if (account.status !== "expired") return said;
  return said ? `${said}, expired` : "expired";
}

/**
 * Où l'agent cherche en premier : les applications que l'utilisateur a connectées, groupées par application, avec
 * l'identifiant de leurs outils (`gmail`) et leurs comptes. L'app laisse les @mentionner (« @Replicate », voir
 * renderer/src/lib/mentions.ts) : l'agent passe alors par elle. `null` : la liste n'est pas connue, l'agent n'en sait rien.
 */
export function appsLine(accounts: readonly ConnectedApp[] | null, names: ReadonlyMap<string, string> = new Map()): string {
  if (!accounts) return "";
  const byApp = new Map<string, ConnectedApp[]>();
  for (const account of accounts) {
    if (!SHOWN.has(account.status)) continue;
    byApp.set(account.toolkit, [...(byApp.get(account.toolkit) ?? []), account]);
  }
  if (byApp.size === 0) {
    return "The user hasn't connected any app to Orion yet: when you'd need their emails, their calendar or their files to move forward, first check whether you have access another way, otherwise suggest connecting them with an “orion-connect” block.";
  }
  const apps = [...byApp].map(([toolkit, list]) => {
    const said = list.map(accountText).filter(Boolean);
    const name = names.get(toolkit);
    // Le nom suffit quand il donne l'identifiant de ses outils (Gmail, gmail) ; sinon les deux (Google Drive, googledrive).
    const label = !name ? toolkit : name.toLowerCase() === toolkit ? name : `${name} (${toolkit})`;
    return said.length ? `${label}: ${said.join(", ")}` : label;
  });
  const expired = accounts.some((a) => a.status === "expired")
    ? " An expired account no longer responds: if you need it, suggest reconnecting it with an “orion-connect” block, with its \"account\"."
    : "";
  // L'exemple prend une de ses applications, sous le nom que l'app met après le @.
  const [first] = byApp.keys();
  const mention = ` When they write @ followed by the name of one of them (“@${names.get(first) ?? first}”), they're asking you to do it with that app: use its tools, without looking for another way or asking them again which one.`;
  return `The apps the user connected to Orion, where you search first: ${apps.join("; ")}.${expired}${mention}`;
}
