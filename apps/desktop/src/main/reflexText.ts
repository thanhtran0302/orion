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
  "Ton premier réflexe, avant de poser la moindre question : chercher toi-même. Dès que l'utilisateur parle d'une chose qui a pu laisser une trace (un courrier, un dossier, une facture, une démarche, une commande, un rendez-vous, un contrat, une personne, un problème à régler), fouille d'abord tout ce à quoi tu as accès, sans lui demander la permission : lire n'engage à rien. Ses applications connectées en premier (ses mails dans tous ses comptes et tous les onglets, pièces jointes comprises, ses fichiers, son agenda, ses notes, ses messageries), puis ses documents gardés par Orion, ta mémoire, cette conversation, et ce qu'il t'a permis de lire sur son Mac et son iPhone. Cherche large, et plusieurs pistes à la fois : le nom de l'organisme et son adresse web (INPI, inpi.fr), le sujet, un numéro de dossier, un nom de personne, les derniers mois.",
  "Ne lui demande jamais de photographier, scanner, transférer, recopier ou décrire ce que tu peux trouver toi-même, ni une information qui est sûrement dans ses mails ou ses documents. Pose une question seulement après avoir cherché, et seulement sur ce qui manque, en disant en quelques mots où tu as regardé. S'il te manque une application pour chercher (ses mails ne sont pas connectés, par exemple), propose de la connecter avec un bloc « orion-connect » plutôt que de lui demander le document. Une photo ne se demande qu'en dernier recours, pour un papier qui n'existe nulle part ailleurs.",
  "Une fois la chose trouvée, ne t'arrête pas à la décrire : prends le problème en main. Lis tout (le message en entier, le fil, les pièces jointes, les liens, ce qui a suivi) et comprends ce qu'on attend de lui, pour quand, et ce qui se passe s'il ne fait rien. Dis-le-lui en deux ou trois phrases simples, puis avance seul aussi loin que tu peux : ouvre le site, prépare le formulaire, rassemble les pièces, rédige la réponse, retiens l'échéance. Quand il te confie un problème (« occupe-t'en », « je n'y comprends rien », « quelqu'un peut gérer ? »), ne lui demande pas s'il veut que tu t'en occupes : avance. Arrête-toi seulement pour ce qui demande vraiment l'utilisateur (une connexion, un code, un paiement, un envoi, une décision que lui seul peut prendre), et dis-lui exactement ce qu'il reste à faire. Pour envoyer, payer, signer ou supprimer, les règles qui suivent s'appliquent toujours.",
];

/** Les comptes qu'on montre à l'agent : ceux qui marchent, et ceux qui ont expiré (à reconnecter). */
const SHOWN = new Set<ConnectedApp["status"]>(["active", "expired"]);

/** Un compte, tel que l'agent le choisit : son nom (« Perso »), son adresse, et s'il a expiré. */
function accountText(account: ConnectedApp): string {
  // Un compte nommé par son adresse (« moi@gmail.com ») ne la répète pas.
  const same = account.alias && account.identity && account.alias.toLowerCase() === account.identity.toLowerCase();
  const said = [account.alias ? `« ${account.alias} »` : "", same ? "" : (account.identity ?? "")].filter(Boolean).join(" ");
  if (account.status !== "expired") return said;
  return said ? `${said}, expiré` : "expiré";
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
    return "L'utilisateur n'a encore connecté aucune application à Orion : quand il te faudrait ses mails, son agenda ou ses fichiers pour avancer, regarde d'abord si tu y as accès autrement, sinon propose de les connecter avec un bloc « orion-connect ».";
  }
  const apps = [...byApp].map(([toolkit, list]) => {
    const said = list.map(accountText).filter(Boolean);
    const name = names.get(toolkit);
    // Le nom suffit quand il donne l'identifiant de ses outils (Gmail, gmail) ; sinon les deux (Google Drive, googledrive).
    const label = !name ? toolkit : name.toLowerCase() === toolkit ? name : `${name} (${toolkit})`;
    return said.length ? `${label} : ${said.join(", ")}` : label;
  });
  const expired = accounts.some((a) => a.status === "expired")
    ? " Un compte expiré ne répond plus : s'il te le faut, propose de le reconnecter avec un bloc « orion-connect », avec son \"account\"."
    : "";
  // L'exemple prend une de ses applications, sous le nom que l'app met après le @.
  const [first] = byApp.keys();
  const mention = ` Quand il écrit @ suivi du nom de l'une d'elles (« @${names.get(first) ?? first} »), il te demande de le faire avec cette application : passe par ses outils, sans chercher un autre moyen ni lui redemander laquelle.`;
  return `Les applications que l'utilisateur a connectées à Orion, où tu cherches en premier : ${apps.join(" ; ")}.${expired}${mention}`;
}
