/** `node:crypto` : seulement `randomUUID`, que la webview fournit (contexte sûr, capacitor://localhost). */
export function randomUUID(): string {
  return crypto.randomUUID();
}
