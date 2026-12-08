/**
 * iOS : le clavier de l'écran des agents. Le clavier de l'iPhone écrit dans un champ caché (ScreenPanel), qui contient
 * toujours FILLER entre deux saisies ; on compare le champ à FILLER pour en tirer les touches à envoyer à l'écran (des
 * keysyms X11, comme noVNC), puis on le remet à FILLER. Le remplissage permet de voir un effacement : un champ vide
 * n'annonce rien quand on efface.
 */

export const FILLER = "________";

export const KEY = { backspace: 0xff08, tab: 0xff09, enter: 0xff0d, escape: 0xff1b, left: 0xff51, up: 0xff52, right: 0xff53, down: 0xff54 };

/** Les touches d'un clavier physique (iPad) qui n'écrivent rien dans le champ : elles partent telles quelles. */
export const SPECIAL_KEYS: Record<string, number> = {
  Tab: KEY.tab,
  Escape: KEY.escape,
  ArrowLeft: KEY.left,
  ArrowUp: KEY.up,
  ArrowRight: KEY.right,
  ArrowDown: KEY.down,
};

/** Le keysym X11 d'un caractère : Latin-1 tel quel, le reste par son point de code Unicode (0x01000000 + code). */
export function keysymOf(char: string): number {
  if (char === "\n") return KEY.enter;
  if (char === "\t") return KEY.tab;
  const code = char.codePointAt(0) ?? 0;
  return (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) ? code : 0x01000000 + code;
}

/**
 * Les touches qui font passer le champ de FILLER à `value` : les effacements, puis les caractères ajoutés. On compare le
 * début et la fin, pour retrouver ce qui a changé même si le curseur n'était pas au bout.
 */
export function keysFromInput(value: string): number[] {
  let start = 0;
  while (start < FILLER.length && start < value.length && value[start] === FILLER[start]) start++;
  let end = 0;
  while (end < FILLER.length - start && end < value.length - start && value[value.length - 1 - end] === FILLER[FILLER.length - 1 - end]) end++;
  const erased: number[] = Array(FILLER.length - start - end).fill(KEY.backspace);
  return [...erased, ...[...value.slice(start, value.length - end)].map(keysymOf)];
}
