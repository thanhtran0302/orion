// Les notes d'une version, tirées de CHANGELOG.md, pour la release GitHub (docs/empaquetage.md, étape 5) :
//   node scripts/release-notes.mjs [version] > /tmp/notes.md
// Sans version : celle de package.json. Échoue si la section manque, pour ne jamais publier sans nouveautés.
import { readFileSync } from "node:fs";

const here = new URL("..", import.meta.url);
const version = process.argv[2] ?? JSON.parse(readFileSync(new URL("package.json", here), "utf8")).version;
const lines = readFileSync(new URL("CHANGELOG.md", here), "utf8").replace(/\r\n/g, "\n").split("\n");
const start = lines.findIndex((l) => new RegExp(`^## +${version.replaceAll(".", "\\.")}( |$)`).test(l));
if (start < 0) {
  console.error(`Pas de section « ## ${version} · <date> » dans CHANGELOG.md.`);
  process.exit(1);
}
const end = lines.findIndex((l, i) => i > start && /^## /.test(l));
process.stdout.write(`${lines.slice(start + 1, end < 0 ? undefined : end).join("\n").trim()}\n`);
