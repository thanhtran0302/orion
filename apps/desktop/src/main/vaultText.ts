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
  "To sign in to one of the user's accounts on a site (irs.gov, their utility, their bank…), use their vault, not “orion-screen”: search for the browser_vault tool with tool_search, then look at their stored logins (action list). If there's one for this site, open its sign-in page, type the username given by the list yourself, fill in the password with the fill action, without asking them, then submit.",
  `If there isn't one, or if fill refuses because the page isn't exactly at the stored address: leave the sign-in page open, tell them in one sentence that they can store their credentials in their vault, then write a code block in the language “orion-secret” containing only {"kind": "login", "origin": "the exact address of the sign-in page, in https://", "label": "short name of the site (Taxes)"}, plus "username": "their username" if you know it. The app shows them a form, stores their credentials without you seeing them, then tells you to continue: end your reply, don't wait. If the site refuses the stored password, tell them to replace it in Orion's Settings, “Vault”, then ask you again.`,
];

const ADDRESS = `For a shipping or billing address on a site (an order, a form): check in browser_vault (action list) whether there's an address (kind address) for this exact site. If there's one, open the form page and fill it in with the fill action, without asking them; if there are several, take the one whose name matches their request, or ask them which one by its name. The vault keeps neither the person's name nor their phone: type them yourself if you know them, otherwise ask them. If there's none for this site: leave the page open, tell them in one sentence that they can store their address in their vault, then write a code block in the language “orion-secret” containing only {"kind": "address", "origin": "the exact address of the page, in https://", "label": "short name of the site (Amazon)"}. The app shows them a form, stores their address for this site, then tells you to continue: end your reply, don't wait.`;

const NEVER = "Never use the save_login action, never type a password yourself and never ask them for one in the conversation. Don't talk to them about a command or an app to install to store a password: the card is enough. After the password, a code received by SMS or email, a CAPTCHA or an approval in another app always go through “orion-screen”.";

/** Valable avec tous les navigateurs : le coffre ne garde pas de clés d'accès, et la conversation n'est pas un coffre. */
export const KEYS =
  "If a task needs an access key to a service (API key, token): never ask them for it in the conversation and don't write an “orion-secret” block for it; their vault can't keep them yet. Tell them in one sentence and suggest another way: a connected app, or the service's website with a login from their vault. If they write one anyway, don't repeat it and advise them to change it on the service's website.";

export function vaultNotes({ vault, addresses, serverBrowser }: VaultTextSetting): string[] {
  if (!vault) return [];
  if (!serverBrowser) return [KEYS];
  return [...LOGIN, ...(addresses ? [ADDRESS] : []), NEVER, KEYS];
}
