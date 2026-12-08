/**
 * Ce qui ne s'écrit jamais en clair dans ce que le service garde pour les agents (le cerveau, brain.ts) : un numéro de
 * carte qui passe la clé de Luhn, un IBAN valide, un mot de passe ou un code annoncé comme tel, une clé d'accès. Le
 * passage est remplacé par « •••• », et l'on dit ce qui l'a été, pour que l'agent le dise à l'utilisateur.
 *
 * Les mêmes repères que l'import de mémoire de l'app (apps/desktop/src/shared/memoryImport.ts, `findSecret`), en plus
 * court : le service ne lit pas le code de l'app.
 */

type Span = [number, number];

/** La clé de Luhn d'un numéro de carte. */
export function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return digits.length > 0 && sum % 10 === 0;
}

/** La clé d'un IBAN (ISO 13616, modulo 97). */
export function ibanValid(compact: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(compact)) return false;
  let rest = 0;
  for (const c of compact.slice(4) + compact.slice(0, 4)) {
    for (const d of /\d/.test(c) ? c : String(c.charCodeAt(0) - 55)) rest = (rest * 10 + Number(d)) % 97;
  }
  return rest === 1;
}

/** Les passages qui correspondent (`group` : seulement ce groupe, la valeur après son mot), que `keep` accepte. */
function spans(text: string, pattern: RegExp, keep: (m: RegExpExecArray) => boolean = () => true, group = 0): Span[] {
  const out: Span[] = [];
  for (const m of text.matchAll(new RegExp(pattern.source, `${pattern.flags.replace(/[gd]/g, "")}gd`))) {
    const at = m.indices?.[group];
    if (at && keep(m)) out.push([at[0], at[1]]);
  }
  return out;
}

/** Une valeur annoncée par un mot (« mot de passe : … », « code PIN est … ») : seule la valeur est masquée. */
const VALUE = String.raw`[^.\n]{0,25}?(?::|=|\best\b|\bis\b|\bc'est\b)\s*["«“']?([^\s"»”']{3,})`;

const DETECTORS: { label: string; find: (text: string) => Span[] }[] = [
  {
    label: "un numéro de carte",
    find: (t) => spans(t, /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/, (m) => luhn(m[0].replace(/\D/g, ""))),
  },
  {
    label: "un IBAN",
    find: (t) => [
      ...spans(t, /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{1,4}){3,8}\b/i, (m) => ibanValid(m[0].replace(/\s/g, "").toUpperCase())),
      ...spans(t, /\b(?:iban|rib)\b\s*[:=]?\s*([A-Z0-9][A-Z0-9 ]{6,40}[A-Z0-9])/i, (m) => (m[1].match(/\d/g) ?? []).length >= 4, 1),
    ],
  },
  {
    label: "un mot de passe ou un code",
    find: (t) => [
      ...spans(t, new RegExp(String.raw`(?<!gestionnaire de )\b(?:mots? de passe|password|passwd|passcode|mdp|digicode|\bpin\b|code (?:pin|secret|confidentiel|d'acc[eè]s|de (?:la )?porte|d'entr[ée]e|wi-?fi|de d[ée]verrouillage|du coffre|de l'alarme|de (?:la )?carte|de l'immeuble))${VALUE}`, "i"), () => true, 1),
      ...spans(t, /\b(?:digicode|code (?:pin|d'entr[ée]e|de (?:la )?porte|de l'immeuble|wi-?fi))\s+([A-Z0-9#*]{3,})\b/i, (m) => /\d/.test(m[1]), 1),
    ],
  },
  {
    label: "une clé d'accès",
    find: (t) => [
      ...spans(t, /\b(?:sk|pk|rk)[-_](?:live|test|proj|ant)?[-_]?[A-Za-z0-9_-]{16,}/),
      ...spans(t, /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|glpat-[A-Za-z0-9_-]{16,}|or[dcs]_[A-Za-z0-9_-]{20,})/),
      ...spans(t, /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/),
      ...spans(t, /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/i),
    ],
  },
];

/** Le texte, ses secrets masqués, et ce qui l'a été (« un numéro de carte ») ; `found` vide : rien de secret. */
export function redactSecrets(text: string): { text: string; found: string[] } {
  const found: string[] = [];
  const all: Span[] = [];
  for (const detector of DETECTORS) {
    const hits = detector.find(text);
    if (!hits.length) continue;
    found.push(detector.label);
    all.push(...hits);
  }
  if (!found.length) return { text, found };
  let masked = "";
  let at = 0;
  for (const [start, end] of all.sort((a, b) => a[0] - b[0])) {
    if (end <= at) continue;
    masked += `${text.slice(at, Math.max(at, start))}••••`;
    at = end;
  }
  return { text: masked + text.slice(at), found };
}
