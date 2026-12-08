/**
 * Les chemins de fichiers de l'ordinateur de l'agent ne s'affichent jamais. Dans une réponse, un fichier qu'on peut
 * donner (un document, une image, une archive) devient un bouton de téléchargement à son nom ; tout autre chemin est
 * masqué. Mêmes types de fichiers que le service (apps/sync/src/files.ts).
 */

const SHAREABLE = new Set(
  (
    "pdf doc docx odt rtf txt md csv tsv xls xlsx ods ppt pptx odp key pages numbers epub html htm json xml " +
    "png jpg jpeg gif webp heic svg mp3 m4a wav mp4 mov webm zip"
  ).split(" "),
);

/**
 * Un chemin absolu d'un ordinateur (ou `~/…`), pas au milieu d'une adresse web ni d'un mot. Il s'arrête aux espaces,
 * guillemets, parenthèses et à la ponctuation finale.
 */
const PATH = /(?<![\w/.:~\\-])(?:~\/|\/(?:home|root|tmp|var|srv|opt|mnt|data|Users|etc|usr|private|workspace|app|Volumes)\/)[^\s"'`<>()[\]{}*|]+/g;

export type PathPart = string | { path: string };

/** Découpe un texte en morceaux : du texte, ou un chemin de fichier. */
export function splitPaths(text: string): PathPart[] {
  const parts: PathPart[] = [];
  let last = 0;
  for (const match of text.matchAll(PATH)) {
    const path = match[0].replace(/[.,;:!?»…]+$/, "");
    if (!path || path.endsWith("/")) continue;
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push({ path });
    last = match.index + path.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export function fileName(path: string): string {
  return path.split("/").pop() ?? path;
}

export function extension(path: string): string {
  return /\.([a-z0-9]{1,8})$/i.exec(fileName(path))?.[1]?.toLowerCase() ?? "";
}

/** Un fichier qu'un agent peut donner à l'utilisateur. */
export function isShareable(path: string): boolean {
  return path.startsWith("/") && SHAREABLE.has(extension(path));
}

/** Ce qu'on écrit à la place d'un chemin dans un texte simple : le nom du fichier qu'on peut donner, sinon rien de précis. */
export const HIDDEN_PATH = "un fichier interne";

/** Un texte simple (petite phrase d'avancement, sous-tâche…) sans ses chemins de fichiers. */
/**
 * Le moteur des agents ne se nomme pas : « Hermes Agent » et « Nous Research » deviennent « OrionSpace ». Les agents
 * ont déjà pour consigne de ne pas les nommer (apps/sync/src/guard.ts) : ceci rattrape un oubli, à l'affichage.
 * « Hermes » seul reste (le dieu grec, ou la maison Hermès écrite sans accent). Sauf pour le créateur d'Orion (fonction
 * `creator` d'Orion Sync) : ses agents lui parlent des coulisses, et le vrai nom s'affiche (`showEngine`).
 */
const ENGINE = /\b(?:hermes[ _-]agent|nous[ _-]?(?:research|portal))\b/gi;

let engineShown = false;

/** Le serveur est celui du créateur d'Orion : le nom du moteur s'affiche tel quel. */
export function showEngine(shown: boolean): void {
  engineShown = shown;
}

export function hideEngine(text: string): string {
  return engineShown ? text : text.replace(ENGINE, "OrionSpace");
}

export function hidePaths(text: string): string {
  return splitPaths(hideEngine(text))
    .map((part) => (typeof part === "string" ? part : isShareable(part.path) ? fileName(part.path) : HIDDEN_PATH))
    .join("");
}
