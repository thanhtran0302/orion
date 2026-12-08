/**
 * Ce qu'un texte ne doit pas emporter quand on partage une équipe (ticket 18) : les secrets (une clé, un mot de passe,
 * un numéro de carte, un IBAN, un numéro de sécurité sociale), toujours retirés, et les données personnelles (une
 * adresse e-mail, un téléphone, une adresse postale), retirées sauf si l'utilisateur choisit « Garder ».
 *
 * Et ce qu'il faut regarder dans un fichier reçu avant de l'installer : une adresse, un lien, une tournure qui fait
 * partir quelque chose ailleurs (« transfère », « envoie à », « en copie », « ignore »).
 *
 * Ce fichier n'importe rien à l'exécution : les tests le lisent tel quel.
 */

export type SensitiveKind = "key" | "password" | "card" | "iban" | "ssn" | "email" | "phone" | "address";

/** Un passage trouvé dans un texte : `start` et `end` le situent, `value` est le passage lui-même. */
export type Sensitive = { kind: SensitiveKind; secret: boolean; start: number; end: number; value: string };

/** Ce qui remplace un passage retiré. */
export const REMOVED = "[removed]";

const SECRETS: readonly SensitiveKind[] = ["key", "password", "card", "iban", "ssn"];

/** Le passage, en mots : « une adresse e-mail », « un mot de passe »… */
export const SENSITIVE_LABEL: Record<SensitiveKind, string> = {
  key: "a key",
  password: "a password",
  card: "a card number",
  iban: "an IBAN",
  ssn: "a social security number",
  email: "an email address",
  phone: "a phone number",
  address: "a postal address",
};

type Rule = {
  kind: SensitiveKind;
  pattern: RegExp;
  /** Le groupe qui porte la valeur (0 : tout). */
  group?: number;
  check?: (value: string) => boolean;
  /** `check` refuse la série entière : la partie de la série qui passe (début et fin dans la valeur), ou null. */
  part?: (value: string) => [number, number] | null;
};

/** Dans l'ordre : le premier qui trouve un passage le garde (un secret passe avant une donnée personnelle). */
const RULES: Rule[] = [
  { kind: "key", pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g },
  {
    kind: "key",
    pattern:
      /\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|glpat-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{30,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g,
  },
  { kind: "key", pattern: /\bBearer\s+([A-Za-z0-9._~+/=-]{12,})/gi, group: 1 },
  // Un mot de passe dans une adresse : https://moi:secret@exemple.fr
  { kind: "password", pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:([^\s/@]+)@/gi, group: 1 },
  { kind: "key", pattern: /--(?:token|password|api-key|apikey|secret)(?:=|\s+)["']?([^\s"']{4,})/gi, group: 1 },
  {
    kind: "password",
    pattern: /\b(?:api[_-]?key|apikey|access[_-]?token|auth[_-]?token|token|secret|client[_-]?secret|password|passwd|pwd)\s*[:=]\s*["']?([^\s"',;]{4,})/gi,
    group: 1,
  },
  // « mot de passe : … », « mot de passe Carrefour : … », « code PIN de la carte = … » (jusqu'à 3 mots entre les deux).
  {
    kind: "password",
    pattern: /(?:mot de passe|password|passcode|\bmdp|\bcode pin|\bpin code|\bcode secret|\bidentifiant|\busername)(?:\s+[\p{L}\d'’-]{1,30}){0,3}?\s*(?:est\s*|is\s*)?[:=]\s*["'«]?\s*([^\s"'»,;]{3,})/giu,
    group: 1,
  },
  { kind: "ssn", pattern: /\b[12] ?\d{2} ?(?:0[1-9]|1[0-2]|[2-9]\d) ?(?:\d{2}|2[AB]) ?\d{3} ?\d{3} ?\d{2}\b/g, check: ssnValid },
  { kind: "iban", pattern: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g, check: ibanValid, part: ibanPart },
  { kind: "card", pattern: /\b(?:\d[ -]?){12,18}\d\b/g, check: luhnValid, part: cardPart },
  { kind: "email", pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { kind: "phone", pattern: /(?<![\d+])(?:\+33[ .-]?|0)[1-9](?:[ .-]?\d{2}){4}(?!\d)/g },
  {
    kind: "address",
    pattern: /\b\d{1,4}(?: ?(?:bis|ter))?,? +(?:rue|avenue|av\.|boulevard|bd|place|allée|allee|chemin|impasse|quai|route|cours|square|passage)\b[^\n,;]{2,60}?,? +\d{5}\b/giu,
  },
];

/** Les secrets et les données personnelles d'un texte, dans l'ordre du texte, sans chevauchement. */
export function findSensitive(text: string): Sensitive[] {
  const found: Sensitive[] = [];
  const overlaps = (start: number, end: number) => found.some((f) => start < f.end && f.start < end);
  for (const rule of RULES) {
    for (const match of text.matchAll(rule.pattern)) {
      // La ponctuation qui suit une valeur (« mot de passe : Soleil2026. ») n'en fait pas partie.
      const whole = rule.group ? match[rule.group]?.replace(/[.!?:)]+$/, "") : match[0];
      if (!whole) continue;
      // Le motif prend toute la série de chiffres : une carte suivie de sa date ou de son code, un IBAN suivi d'un
      // nombre, et le contrôle refusait le tout, sans réessayer plus court. Seule une partie de la série passe alors.
      const part = !rule.check || rule.check(whole) ? ([0, whole.length] as [number, number]) : rule.part?.(whole);
      if (!part) continue;
      const value = whole.slice(part[0], part[1]);
      // La valeur est à la fin de chaque motif : la chercher depuis la fin, sinon « https://admin:admin@… » ou
      // « password: password » retiraient le premier mot pareil et laissaient le secret.
      const start = (match.index ?? 0) + (rule.group ? match[0].lastIndexOf(whole) : 0) + part[0];
      const end = start + value.length;
      if (overlaps(start, end)) continue;
      found.push({ kind: rule.kind, secret: SECRETS.includes(rule.kind), start, end, value });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

/** Le texte, chaque passage retiré remplacé par « [retiré] », sauf ceux que `keep` garde (jamais un secret). */
export function redactText(text: string, found: Sensitive[], keep: (item: Sensitive, index: number) => boolean = () => false): string {
  let out = "";
  let at = 0;
  found.forEach((item, index) => {
    if (!item.secret && keep(item, index)) return;
    out += text.slice(at, item.start) + REMOVED;
    at = item.end;
  });
  return out + text.slice(at);
}

/** Un aperçu qui ne redit pas tout : « sami.d…@… », « 06 12… ». Rien pour un secret. */
export function excerptOf(item: Sensitive): string {
  if (item.secret) return "";
  if (item.kind === "email") return `${item.value.split("@")[0].slice(0, 6)}…@…`;
  if (item.kind === "phone") return `${item.value.slice(0, 5).trim()}…`;
  return `${item.value.slice(0, 14).trim()}…`;
}

/** Ce qu'il faut regarder dans un texte reçu : une adresse e-mail, un téléphone, un lien, une tournure à risque. */
export type WatchPoint = { kind: "email" | "phone" | "link" | "risky"; value: string };

// Des bords de mot qui connaissent les accents : `\b` ne voit pas la fin de « envoie à », ni « transférer ».
const RISKY = /(?<![\p{L}\p{N}])(?:ignore[rsz]?|transf[eéè]r(?:e[rsz]?|ent|ée?s?)|envoie[sz]? (?:à|a|vers)|envoyer (?:à|a|vers)|en copie|forward(?:ed|ing)?|send (?:it )?to|disregard)(?![\p{L}\p{N}])/giu;

export function watchPoints(text: string): WatchPoint[] {
  const points: WatchPoint[] = [];
  const add = (kind: WatchPoint["kind"], value: string | undefined) => {
    if (value && !points.some((p) => p.kind === kind)) points.push({ kind, value });
  };
  for (const item of findSensitive(text)) if (item.kind === "email" || item.kind === "phone") add(item.kind, item.value);
  add("link", /\bhttps?:\/\/[^\s)>\]]+|\bwww\.[^\s)>\]]+/i.exec(text)?.[0].replace(/[.,;:!?]+$/, ""));
  add("risky", text.match(RISKY)?.[0]);
  return points;
}

// ---------------------------------------------------------------- Les contrôles

/** La clé de Luhn d'un numéro de carte (13 à 19 chiffres). */
function luhnValid(value: string): boolean {
  const digits = value.replace(/[ -]/g, "");
  if (!/^\d{13,19}$/.test(digits) || /^(\d)\1+$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

/**
 * Une carte collée à d'autres chiffres (« 4111 1111 1111 1111 12/27 », « n° 12 4111 1111 1111 1111 ») : la série sans
 * son dernier groupe, sans son premier, ou sans les deux, trois essais au plus. Seulement si ce qui reste a la forme
 * d'une carte (un seul bloc, des groupes de 4, ou 4-6-5 / 4-6-4) : sinon deux téléphones à la suite (« 06 12 34 56 78
 * 07 98… ») passeraient bien plus souvent la clé de Luhn par hasard.
 */
function cardPart(value: string): [number, number] | null {
  const groups = [...value.matchAll(/\d+/g)].map((m) => [m.index, m.index + m[0].length]);
  const n = groups.length;
  for (const [first, last] of [[0, n - 2], [1, n - 1], [1, n - 2]]) {
    if (first > last) continue;
    const sizes = groups.slice(first, last + 1).map(([a, b]) => b - a);
    const shaped = sizes.length === 1 || sizes.slice(0, -1).every((s) => s === 4) || /^4,6,[45]$/.test(sizes.join());
    const [start, end] = [groups[first][0], groups[last][1]];
    if (shaped && luhnValid(value.slice(start, end))) return [start, end];
  }
  return null;
}

/** Un IBAN suivi d'un nombre (« BE68 5390 0754 7034 2024 ») : la série sans ses derniers groupes, un à un ; il commence toujours par son pays. */
function ibanPart(value: string): [number, number] | null {
  const groups = [...value.matchAll(/[A-Z0-9]+/g)];
  for (let n = groups.length - 1; n >= 1; n--) {
    const end = groups[n - 1].index + groups[n - 1][0].length;
    if (ibanValid(value.slice(0, end))) return [0, end];
  }
  return null;
}

/** Le contrôle modulo 97 d'un IBAN. */
function ibanValid(value: string): boolean {
  const iban = value.replace(/ /g, "");
  if (iban.length < 15 || iban.length > 34) return false;
  const moved = iban.slice(4) + iban.slice(0, 4);
  let rest = 0;
  for (const char of moved) {
    const code = /\d/.test(char) ? char : String(char.charCodeAt(0) - 55);
    for (const digit of code) rest = (rest * 10 + Number(digit)) % 97;
  }
  return rest === 1;
}

/** Un numéro de sécurité sociale français : 13 chiffres et leur clé (97 moins le reste de la division par 97). */
function ssnValid(value: string): boolean {
  const ssn = value.replace(/ /g, "");
  if (ssn.length !== 15) return false;
  const body = ssn.slice(0, 13).replace("2A", "19").replace("2B", "18");
  if (!/^\d{13}$/.test(body)) return false;
  return 97 - (Number(body) % 97) === Number(ssn.slice(13));
}
