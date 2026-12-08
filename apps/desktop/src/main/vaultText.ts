/**
 * La consigne du coffre (persona.ts ; ticket 6) : se connecter avec les identifiants rangés, remplir une adresse rangée,
 * et demander par une carte (bloc ```orion-secret```, shared/vault.ts) ce qui manque, plutôt que « Prendre la main » ou
 * la conversation. Rien ici ne touche au réseau : tout se teste (test/vault.test.ts).
 *
 * - `vault` : le serveur garde les connexions (fonction « vault ») ; `addresses` : aussi les adresses
 *   (« vault-addresses »).
 * - `serverBrowser` : l'agent travaille, pour cette réponse, dans le navigateur du serveur. Le coffre ne remplit que
 *   celui-là ; le navigateur du Mac a déjà les connexions de l'utilisateur.
 * - Les clés d'accès : le coffre de Hermes ne sait pas s'en servir sans que l'agent puisse les lire. L'agent ne les
 *   demande donc jamais, ni par une carte ni dans la conversation, quel que soit le navigateur.
 */
export type VaultTextSetting = { vault: boolean; addresses: boolean; serverBrowser: boolean };

const LOGIN = [
  "Pour te connecter à un compte de l'utilisateur sur un site (impots.gouv.fr, Ameli, EDF, sa banque…), passe par son coffre, pas par « orion-screen » : cherche l'outil browser_vault avec tool_search, puis regarde ses connexions rangées (action list). S'il y en a une pour ce site, ouvre sa page de connexion, tape toi-même l'identifiant donné par la liste, remplis le mot de passe avec l'action fill, sans lui demander, puis valide.",
  `S'il n'y en a pas, ou si fill refuse parce que la page n'est pas exactement à l'adresse rangée : laisse la page de connexion ouverte, dis-lui en une phrase qu'il peut ranger ses identifiants dans son coffre, puis écris un bloc de code de langage « orion-secret » contenant uniquement {"kind": "login", "origin": "l'adresse exacte de la page de connexion, en https://", "label": "nom court du site (Impôts)"}, avec en plus "username": "son identifiant" si tu le connais. L'app lui montre un formulaire, range ses identifiants sans que tu les voies, puis te dit de continuer : termine ta réponse, n'attends pas. Si le site refuse le mot de passe rangé, dis-lui de le remplacer dans les Réglages d'Orion, « Coffre », puis de te relancer.`,
];

const ADDRESS = `Pour une adresse de livraison ou de facturation sur un site (une commande, un formulaire) : regarde dans browser_vault (action list) s'il y a une adresse (kind address) pour ce site exact. S'il y en a une, ouvre la page du formulaire et remplis-la avec l'action fill, sans lui demander ; s'il y en a plusieurs, prends celle dont le nom correspond à sa demande, ou demande-lui laquelle par son nom. Le coffre ne garde ni le nom de la personne ni son téléphone : tape-les toi-même si tu les connais, sinon demande-les-lui. S'il n'y en a pas pour ce site : laisse la page ouverte, dis-lui en une phrase qu'il peut ranger son adresse dans son coffre, puis écris un bloc de code de langage « orion-secret » contenant uniquement {"kind": "address", "origin": "l'adresse exacte de la page, en https://", "label": "nom court du site (Fnac)"}. L'app lui montre un formulaire, range son adresse pour ce site, puis te dit de continuer : termine ta réponse, n'attends pas.`;

const NEVER = "N'utilise jamais l'action save_login, ne tape jamais un mot de passe toi-même et ne lui en demande jamais dans la conversation. Ne lui parle pas de commande ni d'application à installer pour ranger un mot de passe : la carte suffit. Après le mot de passe, un code reçu par SMS ou par mail, un CAPTCHA ou une validation dans une autre app passent toujours par « orion-screen ».";

/** Valable avec tous les navigateurs : le coffre ne garde pas de clés d'accès, et la conversation n'est pas un coffre. */
export const KEYS =
  "Si une tâche demande une clé d'accès à un service (clé API, jeton) : ne la lui demande jamais dans la conversation et n'écris pas de bloc « orion-secret » pour elle ; son coffre ne sait pas encore les garder. Dis-le-lui en une phrase et propose une autre voie : une application connectée, ou le site du service avec une connexion de son coffre. S'il t'en écrit une quand même, ne la répète pas et conseille-lui de la changer sur le site du service.";

export function vaultNotes({ vault, addresses, serverBrowser }: VaultTextSetting): string[] {
  if (!vault) return [];
  if (!serverBrowser) return [KEYS];
  return [...LOGIN, ...(addresses ? [ADDRESS] : []), NEVER, KEYS];
}
