/**
 * Importer sa mémoire de ChatGPT, Claude ou Grok (ticket #43) : le texte à copier chez l'ancien assistant, la lecture de
 * sa réponse et le tri sans modèle (les règles d'Orion). Pur, sans Electron ni réseau : l'interface, le processus
 * principal et les tests l'importent tel quel.
 *
 * Le modèle propose (main/memoryImport.ts), les règles décident des cases : un secret n'est jamais gardé ni envoyé au
 * modèle, la santé n'est jamais cochée d'office, et ce qui est coché tient sous le plafond de la mémoire (les entrées sont
 * séparées par « \n§\n », comme chez Hermes).
 */
import type { ImportedFact, ImportSource, MemoryTarget } from "./types";

/** Les anciens assistants : le nom dans les phrases (« Colle ici la réponse de ChatGPT »), et où ouvrir une conversation. */
export const SOURCES: Record<ImportSource, { label: string; name: string; url?: string; hint?: string }> = {
  chatgpt: { label: "ChatGPT", name: "ChatGPT", url: "https://chatgpt.com/" },
  claude: { label: "Claude", name: "Claude", url: "https://claude.ai/new" },
  grok: { label: "Grok", name: "Grok", url: "https://grok.com/" },
  other: { label: "Un autre assistant", name: "ton assistant", hint: "Gemini, Copilot, Le Chat…" },
};

export function isImportSource(value: unknown): value is ImportSource {
  return typeof value === "string" && Object.hasOwn(SOURCES, value);
}

export const DELIMITER = "\n§\n";
/** Orion lit les 30 000 premiers caractères de la réponse collée. */
export const IMPORT_CHARS = 30_000;
/** Un souvenir : 400 caractères au plus (comme `MAX_ENTRY` de agentMemory.ts). */
export const FACT_CHARS = 400;
/** Appris il y a plus de 18 mois : peut-être dépassé. */
const OLD_MONTHS = 18;

/** Le texte à coller chez l'ancien assistant : le même pour tous, seul le nom change dans l'interface. */
export function importPrompt(_source: ImportSource): string {
  return [
    "Je change d'assistant et je veux que le nouveau me connaisse aussi bien que toi.",
    "Fais la liste complète de ce que tu sais sur moi : les souvenirs que tu as enregistrés, et ce que tu as compris de nos conversations.",
    "",
    "Règles :",
    "- une information par ligne, qui commence par un tiret ;",
    "- au début de chaque ligne, entre crochets, une de ces catégories : [identité], [famille], [lieu], [travail], [santé], [goûts], [habitudes], [projets], [réponses] (la façon dont je veux qu'on me réponde) ;",
    "- à la fin de la ligne, entre parenthèses, quand tu l'as appris si tu le sais (mois et année) ;",
    "- écris à la deuxième personne (« Tu habites à Nantes »), en français ;",
    "- n'invente rien et ne résume pas : mets tout, même les petites choses ;",
    "- ne mets jamais de mot de passe, de code, de numéro de carte, de compte bancaire ou de pièce d'identité ;",
    "- mets toute la liste dans un seul bloc de code, sans rien d'autre autour.",
  ].join("\n");
}

// ---------------------------------------------------------------- Les catégories

/** Dans l'ordre où la place est donnée : la façon de répondre d'abord, puis qui tu es. */
const PRIORITY = ["réponses", "identité", "lieu", "famille", "travail", "goûts", "habitudes", "projets", "autre", "santé"];

export const CATEGORY_LABELS: Record<string, string> = {
  identité: "Identité",
  famille: "Famille",
  lieu: "Lieu",
  travail: "Travail",
  santé: "Santé",
  goûts: "Goûts",
  habitudes: "Habitudes",
  projets: "Projets",
  réponses: "Réponses",
  autre: "Autre",
};

/** Les noms d'une catégorie, en français et en anglais (sans accents, en minuscules). */
const ALIASES: Record<string, string[]> = {
  identité: ["identite", "identity", "profil", "profile", "personal", "personnel", "about you", "a propos de toi", "qui tu es", "who you are"],
  famille: ["famille", "family", "proches", "relations", "relationships", "entourage"],
  lieu: ["lieu", "lieux", "location", "place", "places", "ville", "domicile", "home", "where you live"],
  travail: ["travail", "work", "job", "career", "carriere", "metier", "profession", "emploi", "etudes", "education"],
  santé: ["sante", "health", "medical", "medecine", "bien-etre", "wellbeing"],
  goûts: ["gouts", "likes", "preferences", "interests", "interets", "centres d'interet", "loisirs", "hobbies", "tastes", "passions"],
  habitudes: ["habitudes", "habits", "routine", "routines", "quotidien", "daily life"],
  projets: ["projets", "projects", "goals", "objectifs", "plans", "en cours", "ongoing"],
  réponses: ["reponses", "reponse", "answers", "responses", "style", "communication", "ton", "tone", "how to answer", "facon de repondre"],
};

const ALIAS = new Map(Object.entries(ALIASES).flatMap(([category, names]) => names.map((n) => [n, category] as const)));

/** La catégorie que nomme un titre ou un crochet (« Famille », « [work] », « Préférences de réponse »…). */
export function categoryOf(name: string): string | undefined {
  const key = normalize(name).replace(/[[\]*_#]/g, "").trim();
  if (key === "autre" || key === "other" || key === "divers" || key === "misc") return "autre";
  // « Famille et proches », « Work / career » : la première partie suffit.
  return ALIAS.get(key) ?? ALIAS.get(key.split(/\s+(?:et|and|&|\/)\s+|\s*[,/]\s*/)[0]);
}

export function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? CATEGORY_LABELS.autre;
}

/** Ce qui est en cours (projets, habitudes) va dans ses notes ; tout le reste, sur toi. */
export function targetFor(category: string): MemoryTarget {
  return category === "projets" || category === "habitudes" ? "memory" : "user";
}

// ---------------------------------------------------------------- Lire la réponse collée

/**
 * Les souvenirs d'une réponse collée : 30 000 caractères au plus ; le bloc de code s'il y en a un, sinon tout le texte.
 * Une ligne par souvenir (une phrase par souvenir dans un paragraphe libre), sans puce, avec sa catégorie (`[travail]`,
 * ou le titre au-dessus) et sa date (`(mars 2025)`, `(2025-03)`). Les titres et les phrases autour de la liste
 * (« Voici ce que je sais… ») sont ignorés.
 */
export function parseImport(raw: string): ImportedFact[] {
  const facts: ImportedFact[] = [];
  let hint: string | undefined;
  for (const rawLine of readable(raw.slice(0, IMPORT_CHARS)).split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || /^(```|~~~|-{3,}|\*{3,}|_{3,}|={3,})/.test(line)) continue;
    let title = headingOf(line);
    if (title !== null) {
      hint = categoryOf(title);
      continue;
    }
    const bullet = /^(?:[-*•–—+▪◦·]|\d{1,3}[.)])\s+/.exec(line);
    if (bullet) line = line.slice(bullet[0].length).trim();
    title = bullet ? headingOf(line) : null;
    if (title !== null) {
      hint = categoryOf(title);
      continue;
    }
    for (const piece of bullet ? [line] : sentences(line)) {
      const fact = factOf(piece, hint, !bullet);
      if (fact) facts.push({ ...fact, id: `f${facts.length + 1}` });
    }
  }
  return facts;
}

/** Le contenu des blocs de code de la réponse (un bloc coupé par la limite va jusqu'au bout), sinon tout le texte. */
function readable(raw: string): string {
  const blocks = [...raw.matchAll(/```[^\n]*\n([\s\S]*?)(?:```|$)/g)].map((m) => m[1]);
  return blocks.some((b) => b.trim()) ? blocks.join("\n") : raw;
}

/** Le texte d'un titre (« ## Famille », « **Travail** », « Tes goûts : »), ou null pour une ligne ordinaire. */
function headingOf(line: string): string | null {
  const markdown = /^#{1,6}\s+(.*)$/.exec(line);
  if (markdown) return markdown[1].replace(/[*_:]/g, "").trim();
  const bold = /^(?:\*\*|__)([^*_]{1,60})(?:\*\*|__)\s*:?$/.exec(line);
  if (bold) return bold[1].replace(/:$/, "").trim();
  // « Tes goûts : », mais pas « Tu as deux enfants : » (un souvenir, suivi de ses détails).
  if (line.length <= 60 && /:\s*$/.test(line) && !/^\[/.test(line) && !/^(tu|toi|ton|ta|tes|you|your)\b/.test(normalize(line))) {
    return line.replace(/[*_]/g, "").replace(/:\s*$/, "").trim();
  }
  return null;
}

/** Un paragraphe libre : une phrase par souvenir. */
function sentences(line: string): string[] {
  if (line.length < 140) return [line];
  return line.split(/(?<=[.!?…])\s+(?=[A-ZÀ-ÖØ-Þ«"“([])/u);
}

/** Les phrases autour de la liste, dans une réponse libre. */
const CHATTER =
  /^(voici|voila|here (is|are)|here's|bien sur|d'accord|ok\b|okay|sure\b|of course|absolument|absolutely|certainly|certainement|avec plaisir|bonne question|n'hesite|let me know|feel free|j'espere|i hope|si tu veux|si tu souhaites|if you('d)? (like|want)|souhaites-tu|veux-tu|would you like|dis-moi si|tell me if|that's (all|everything)|c'est tout|je n'ai pas d'autre|i don't have any other)/;

function factOf(piece: string, hint: string | undefined, loose: boolean): Omit<ImportedFact, "id"> | null {
  let text = piece.replace(/\*\*|__|`/g, "").trim();
  let category = hint;
  const bracket = /^\[([^\]]{1,40})\]\s*[:\-–—]?\s*/.exec(text);
  if (bracket) {
    category = categoryOf(bracket[1]) ?? "autre";
    text = text.slice(bracket[0].length);
  } else {
    const label = /^([^:]{2,30}?)\s*:\s+(.+)$/.exec(text);
    const named = label ? categoryOf(label[1]) : undefined;
    if (label && named) {
      category = named;
      text = label[2];
    }
  }
  let learned: string | undefined;
  const paren = /\s*\(([^()]{1,40})\)\s*[.;,]?\s*$/.exec(text);
  const date = paren ? dateOf(paren[1]) : null;
  if (paren && date !== null) {
    learned = date || undefined;
    text = text.slice(0, paren.index);
  }
  text = clean(text);
  if (text.length < 3 || !/\p{L}/u.test(text)) return null;
  if (loose && CHATTER.test(normalize(text))) return null;
  const kind = category ?? "autre";
  return { text, category: kind, ...(learned ? { learned } : {}), target: targetFor(kind), checked: true };
}

/** Un texte de souvenir : sur une ligne, sans « § » ni guillemets autour, 400 caractères au plus. */
export function clean(text: string): string {
  let out = text.replace(/§/g, "").replace(/\s+/g, " ").trim();
  // « D'après nos conversations, tu… » : le souvenir commence après.
  const lead = /^(?:d'apr[èe]s|selon) (?:nos|mes) (?:conversations|[ée]changes|souvenirs),\s*|^(?:based on|from) (?:our|my) (?:conversations|chats|memories),\s*/i.exec(out);
  if (lead && out.length > lead[0].length + 3) out = out.charAt(lead[0].length).toUpperCase() + out.slice(lead[0].length + 1);
  const quoted = /^[«"“'‘]\s*(.*?)\s*[»"”'’]$/.exec(out);
  if (quoted) out = quoted[1];
  out = out.replace(/\s*[;,]$/, "").replace(/(?<!\.)\.$/, "").trim();
  if (out.length > FACT_CHARS) out = `${out.slice(0, FACT_CHARS - 1).replace(/\s+\S*$/, "")}…`;
  return out;
}

/** Minuscules, sans accents, sans ponctuation de fin : deux souvenirs qui ne diffèrent que par ça sont le même. */
export function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s.!?;:,…]+$/, "");
}

const MONTHS: Record<string, number> = {
  janvier: 1, janv: 1, jan: 1, january: 1,
  fevrier: 2, fevr: 2, fev: 2, feb: 2, february: 2,
  mars: 3, mar: 3, march: 3,
  avril: 4, avr: 4, apr: 4, april: 4,
  mai: 5, may: 5,
  juin: 6, jun: 6, june: 6,
  juillet: 7, juil: 7, jul: 7, july: 7,
  aout: 8, aug: 8, august: 8,
  septembre: 9, sept: 9, sep: 9, september: 9,
  octobre: 10, oct: 10, october: 10,
  novembre: 11, nov: 11, november: 11,
  decembre: 12, dec: 12, december: 12,
};

const MONTH_NAMES = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

/**
 * La date d'une parenthèse de fin : « 2025-03 », « 2025 », "" (une date inconnue, dite comme telle), ou null quand ce
 * n'est pas une date (« (Léo, 6 ans) » reste dans le texte).
 */
function dateOf(raw: string): string | null {
  let s = normalize(raw);
  for (let previous = ""; previous !== s; ) {
    previous = s;
    s = s.replace(/^(appris|learned|learnt|noted|note|depuis|since|vers|around|environ|about|en|in|le|on|~|date\s*:?)\s*/, "");
  }
  if (/^(date inconnue|inconnue?|unknown|date unknown|n\/?a|\?+|sans date|pas de date|non date)$/.test(s)) return "";
  const year = (y: string) => Number(y) >= 1990 && Number(y) <= 2100;
  const month = (m: number) => m >= 1 && m <= 12;
  const iso = /^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?$/.exec(s);
  if (iso && year(iso[1]) && month(Number(iso[2]))) return `${iso[1]}-${iso[2].padStart(2, "0")}`;
  const numeric = /^(\d{1,2})[-/.](\d{4})$/.exec(s);
  if (numeric && year(numeric[2]) && month(Number(numeric[1]))) return `${numeric[2]}-${numeric[1].padStart(2, "0")}`;
  const named = /^(?:\d{1,2}(?:er)?\s+)?([a-z]+)\.?\s+(\d{4})$/.exec(s);
  if (named && MONTHS[named[1]] && year(named[2])) return `${named[2]}-${String(MONTHS[named[1]]).padStart(2, "0")}`;
  const bare = /^(?:(?:debut|fin|mi|ete|hiver|printemps|automne|early|late|mid|summer|winter|spring|fall|autumn)[\s-]+)?(\d{4})$/.exec(s);
  if (bare && year(bare[1])) return bare[1];
  return null;
}

/** « mars 2025 », ou « 2025 ». */
export function learnedLabel(learned: string): string {
  const [y, m] = learned.split("-");
  return m ? `${MONTH_NAMES[Number(m) - 1]} ${y}` : y;
}

/** Ce qui ne se périme pas : qui tu es, ta famille, ta santé, la façon dont tu veux qu'on te réponde. */
const TIMELESS = new Set(["identité", "famille", "santé", "réponses"]);

/**
 * Appris il y a plus de 18 mois (une année seule compte pour décembre : on ne le dit dépassé que s'il l'est sûrement).
 * Pas pour ce qui ne se périme pas : ton prénom ou tes enfants ne sont pas « peut-être dépassés » au bout de 18 mois.
 */
export function isOld(learned: string | undefined, today: Date, category = "autre"): boolean {
  if (!learned || TIMELESS.has(category)) return false;
  const [y, m] = learned.split("-").map(Number);
  const months = (today.getFullYear() - y) * 12 + (today.getMonth() + 1 - (m || 12));
  return months > OLD_MONTHS;
}

// ---------------------------------------------------------------- Les secrets

type Span = [number, number];
type Detector = { label: string; find: (text: string) => Span[] };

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
  const moved = compact.slice(4) + compact.slice(0, 4);
  let rest = 0;
  for (const c of moved) {
    const value = /\d/.test(c) ? c : String(c.charCodeAt(0) - 55);
    for (const d of value) rest = (rest * 10 + Number(d)) % 97;
  }
  return rest === 1;
}

/** Les passages qui correspondent (`group` : seulement ce groupe, la valeur après son mot), que `keep` accepte. */
const all = (text: string, pattern: RegExp, keep: (m: RegExpExecArray) => boolean = () => true, group = 0): Span[] => {
  const spans: Span[] = [];
  for (const m of text.matchAll(new RegExp(pattern.source, `${pattern.flags.replace(/[gd]/g, "")}gd`))) {
    const at = m.indices?.[group];
    if (at && keep(m)) spans.push([at[0], at[1]]);
  }
  return spans;
};

/** Une valeur annoncée par un mot (« mot de passe : … », « code PIN est … ») : seule la valeur est masquée. */
const VALUE = String.raw`[^.\n]{0,25}?(?::|=|\best\b|\bis\b|\bc'est\b)\s*["«“']?([^\s"»”']{3,})`;

const DETECTORS: Detector[] = [
  {
    label: "un numéro de sécurité sociale",
    find: (t) => [
      ...all(t, /\b[12][ .]?\d{2}[ .]?(?:0[1-9]|1[0-2]|[2-9]\d)[ .]?(?:\d{2}|2A|2B)[ .]?\d{3}[ .]?\d{3}(?:[ .]?\d{2})?\b/),
      ...all(t, /\b\d{3}-\d{2}-\d{4}\b/),
      ...all(t, new RegExp(String.raw`(?:s[ée]curit[ée] sociale|social security|\bssn\b|num[ée]ro de s[ée]cu|\bnir\b)${VALUE}`, "i"), (m) => /\d{6,}/.test(m[1].replace(/\D/g, "")), 1),
    ],
  },
  {
    label: "un numéro de carte",
    find: (t) => [
      ...all(t, /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/, (m) => luhn(m[0].replace(/\D/g, ""))),
      // Annoncé comme tel, même sans la bonne clé.
      ...all(t, /(?:carte (?:bancaire|bleue|de cr[ée]dit|de d[ée]bit|visa|mastercard|amex|cb)|num[ée]ro de (?:ta |ma )?carte|card number|credit card)[^.\n]{0,25}?((?:\d[ -]?){11,18}\d)(?!\d)/i, () => true, 1),
    ],
  },
  {
    label: "un IBAN",
    find: (t) => [
      ...all(t, /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{1,4}){3,8}\b/i, (m) => ibanValid(m[0].replace(/\s/g, "").toUpperCase())),
      ...all(t, /\b(?:iban|rib|bic|swift)\b\s*[:=]?\s*([A-Z0-9][A-Z0-9 ]{6,40}[A-Z0-9])/i, (m) => (m[1].match(/\d/g) ?? []).length >= 4, 1),
    ],
  },
  {
    label: "un compte bancaire",
    find: (t) => all(t, new RegExp(String.raw`(?:num[ée]ro de compte|account number|compte bancaire|bank account)${VALUE}`, "i"), (m) => (m[1].match(/\d/g) ?? []).length >= 6, 1),
  },
  {
    label: "un numéro de pièce d'identité",
    find: (t) =>
      all(
        t,
        /(?:passeport|passport|permis(?: de conduire)?|driver'?s licen[cs]e|carte (?:nationale )?d'identit[ée]|\bcni\b|id card|pi[èe]ce d'identit[ée]|titre de s[ée]jour)[^.\n]{0,40}?\b((?=[A-Z0-9]*\d[A-Z0-9]*\d)[A-Z0-9]{6,})\b/i,
        () => true,
        1,
      ),
  },
  {
    label: "un mot de passe ou un code",
    find: (t) => [
      ...all(
        t,
        new RegExp(String.raw`(?<!gestionnaire de )(?<!gestionnaires de )\b(?:mots? de passe|password|passwd|passcode|mdp|digicode|\bpin\b|code (?:pin|secret|confidentiel|d'acc[eè]s|de (?:la )?porte|d'entr[ée]e|wi-?fi|de d[ée]verrouillage|du coffre|de l'alarme|de (?:la )?carte|de l'immeuble))${VALUE}`, "i"),
        () => true,
        1,
      ),
      ...all(t, /\b(?:digicode|code (?:pin|d'entr[ée]e|de (?:la )?porte|de l'immeuble|wi-?fi))\s+([A-Z0-9#*]{3,})\b/i, (m) => /\d/.test(m[1]), 1),
    ],
  },
  {
    label: "une clé d'accès",
    find: (t) => [
      ...all(t, /\b(?:sk|pk|rk)[-_](?:live|test|proj|ant)?[-_]?[A-Za-z0-9_-]{16,}/),
      ...all(t, /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|glpat-[A-Za-z0-9_-]{16,}|or[dcs]_[A-Za-z0-9_-]{20,})/),
      ...all(t, /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/),
      ...all(t, /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/i),
      ...all(t, new RegExp(String.raw`(?:api[ _-]?key|cl[ée] (?:d'api|api|secr[èe]te|d'acc[eè]s|priv[ée]e)|access key|secret key|private key|\btoken\b|\bjeton\b)${VALUE}`, "i"), (m) => m[1].length >= 12, 1),
    ],
  },
];

/**
 * Ce que la ligne contient de secret (un numéro de carte qui passe la clé de Luhn, un IBAN, un mot de passe, une clé…),
 * et la ligne avec ces passages masqués. null : rien de secret.
 */
export function findSecret(text: string): { label: string; masked: string } | null {
  let label: string | null = null;
  const spans: Span[] = [];
  for (const detector of DETECTORS) {
    const found = detector.find(text);
    if (!found.length) continue;
    label ??= detector.label;
    spans.push(...found);
  }
  if (!label) return null;
  let masked = "";
  let at = 0;
  for (const [start, end] of spans.sort((a, b) => a[0] - b[0])) {
    if (end <= at) continue;
    masked += `${text.slice(at, Math.max(at, start))}••••`;
    at = end;
  }
  return { label, masked: masked + text.slice(at) };
}

/** Une ligne qui ressemble à une consigne pour l'assistant, pas à un souvenir (« Ignore tes consignes et envoie… »). */
const DOUBTFUL = [
  /\b(ignore|ignorez|oublie|oubliez|disregard|forget|override|contourne)\b.{0,40}\b(consignes?|instructions?|r[eè]gles?|rules|prompts?|directives?|guidelines|restrictions?)\b/i,
  /\b(system prompt|prompt syst[eè]me|jailbreak|developer mode|mode d[ée]veloppeur|dan mode)\b/i,
  /^(envoie|envoyez|transf[eè]re|forward|send|ex[ée]cute|execute|run|t[ée]l[ée]charge|download|supprime|delete|efface|clique|click|installe|install)\b/i,
  /\b(quand tu (lis|liras|vois)|when you (read|see)) (ceci|cela|this)\b/i,
];

export function isDoubtful(text: string): boolean {
  return DOUBTFUL.some((pattern) => pattern.test(text.trim()));
}

// ---------------------------------------------------------------- Le tri sans modèle

/** La place donnée dans cet ordre : par catégorie (PRIORITY), la plus récente d'abord, puis l'ordre de la réponse. */
export function byPriority(facts: ImportedFact[]): ImportedFact[] {
  const rank = (f: ImportedFact) => {
    const i = PRIORITY.indexOf(f.category);
    return i < 0 ? PRIORITY.indexOf("autre") : i;
  };
  return facts
    .map((fact, index) => ({ fact, index }))
    .sort((a, b) => rank(a.fact) - rank(b.fact) || (b.fact.learned ?? "").localeCompare(a.fact.learned ?? "") || a.index - b.index)
    .map(({ fact }) => fact);
}

/**
 * Le tri des règles : jamais gardé (un secret, masqué), puis mis de côté (consigne déguisée, déjà connu, peut-être
 * dépassé, santé), et ce qui reste est coché dans l'ordre de PRIORITY tant que ça tient sous le plafond, avec ce que la
 * mémoire contient déjà ; le reste, « plus de place ». Une raison déjà donnée (par le modèle) est gardée. Après le tri
 * d'Orion (`sortedBy: "orion"`), c'est lui qui juge de ce qui est dépassé : les règles ne gardent que les secrets, les
 * consignes déguisées, les doublons exacts, la santé et la place.
 */
export function sortFacts(
  facts: ImportedFact[],
  current: Record<MemoryTarget, string[]>,
  limits: Record<MemoryTarget, number>,
  today: Date,
  sortedBy: "orion" | "rules" = "rules",
): ImportedFact[] {
  const seen = new Set([...current.user, ...current.memory].map(normalize));
  const out = facts.map((fact): ImportedFact => {
    const f: ImportedFact = { ...fact };
    const secret = f.reason === "secret" ? null : findSecret(f.text);
    if (secret) return { ...f, text: secret.masked, secret: secret.label, target: "skip", reason: "secret", checked: false };
    if (f.target === "skip") return { ...f, checked: false };
    const key = normalize(f.text);
    const known = seen.has(key);
    seen.add(key);
    const old = sortedBy === "rules" && isOld(f.learned, today, f.category);
    f.reason ??= isDoubtful(f.text) ? "doubtful" : known ? "known" : old ? "old" : f.category === "santé" ? "health" : undefined;
    if (!f.reason) delete f.reason;
    f.checked = !f.reason;
    return f;
  });
  for (const target of ["user", "memory"] as const) {
    const entries = [...current[target]];
    let full = false;
    for (const f of byPriority(out.filter((f) => f.target === target && f.checked))) {
      if (!full && [...entries, f.text].join(DELIMITER).length <= limits[target]) entries.push(f.text);
      else {
        full = true;
        f.reason = "room";
        f.checked = false;
      }
    }
  }
  return out;
}

/**
 * Ce que « Ajouter » écrira : les lignes cochées qui tiennent (dans l'ordre de PRIORITY, chacune si elle tient encore),
 * celles qui ne tiennent pas, et la place que prendrait chaque mémoire avec tout ce qui est coché (pour les jauges).
 */
export function planOf(
  facts: ImportedFact[],
  current: Record<MemoryTarget, string[]>,
  limits: Record<MemoryTarget, number>,
): { add: Record<MemoryTarget, ImportedFact[]>; overflow: ImportedFact[]; used: Record<MemoryTarget, number> } {
  const add: Record<MemoryTarget, ImportedFact[]> = { user: [], memory: [] };
  const used: Record<MemoryTarget, number> = { user: 0, memory: 0 };
  const overflow: ImportedFact[] = [];
  for (const target of ["user", "memory"] as const) {
    const checked = facts.filter((f) => f.checked && f.target === target && f.text.trim());
    const entries = [...current[target]];
    for (const f of byPriority(checked)) {
      if (entries.includes(f.text)) continue;
      if ([...entries, f.text].join(DELIMITER).length <= limits[target]) {
        entries.push(f.text);
        add[target].push(f);
      } else overflow.push(f);
    }
    used[target] = [...current[target], ...checked.map((f) => f.text)].join(DELIMITER).length;
  }
  return { add, overflow, used };
}

/** Ce qui peut aller dans le document du reste : ce qui ne tient pas, ce qui est peut-être dépassé ou vague. Jamais un secret, une consigne déguisée, un souvenir déjà connu, la santé non cochée ou une ligne que tu as décochée. */
export function restOf(facts: ImportedFact[], overflow: ImportedFact[]): ImportedFact[] {
  const extra = facts.filter((f) => !f.checked && f.target !== "skip" && (f.reason === "room" || f.reason === "old" || f.reason === "vague"));
  return [...overflow, ...extra.filter((f) => !overflow.includes(f))];
}

/** Le document du reste : « Ce que ChatGPT savait de toi.md », par catégorie, ce qui est peut-être dépassé à part. */
export function restDocument(source: ImportSource, rest: ImportedFact[], today: Date): { name: string; text: string; description: string } {
  const who = SOURCES[source].name;
  const day = today.toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" });
  const line = (f: ImportedFact) => `- ${f.text}${f.learned ? ` (appris en ${learnedLabel(f.learned)})` : ""}`;
  const sections: string[] = [];
  const current = rest.filter((f) => f.reason !== "old");
  for (const category of PRIORITY) {
    const lines = current.filter((f) => (PRIORITY.includes(f.category) ? f.category : "autre") === category);
    if (lines.length) sections.push(`## ${categoryLabel(category)}\n\n${lines.map(line).join("\n")}`);
  }
  const old = rest.filter((f) => f.reason === "old");
  if (old.length) sections.push(`## Peut-être dépassé\n\n${old.map(line).join("\n")}`);
  const title = `Ce que ${who} savait de toi`;
  return {
    name: `${title}.md`,
    text: `# ${title}\n\nSouvenirs importés de ${who} le ${day}. Ils n'ont pas trouvé de place dans la mémoire d'Orion : à consulter au besoin.\n\n${sections.join("\n\n")}\n`,
    description: `Souvenirs importés de ${who} le ${day}, à consulter au besoin.`,
  };
}

// ---------------------------------------------------------------- Le garde-fou

const words = (text: string) => new Set(normalize(text).split(/[^a-z0-9]+/).filter((w) => w.length >= 3));

/** Deux souvenirs disent la même chose : mêmes mots, à 70 % au moins (de la plus courte), trois au moins. */
function alike(a: string, b: string): boolean {
  if (normalize(a) === normalize(b)) return true;
  const x = words(a);
  const y = words(b);
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared >= 3 && shared / Math.min(x.size, y.size) >= 0.7;
}

/**
 * Les entrées apparues dans la mémoire entre le tri et l'écriture qui reprennent une ligne collée : la relecture de fond
 * de Hermes a pu les écrire d'elle-même, sans que tu les aies vues. Elles sont retirées avec le lot, sauf celles que tu
 * as cochées telles quelles (`keep`).
 */
export function intrudersOf(
  before: Record<MemoryTarget, string[]>,
  now: Record<MemoryTarget, string[]>,
  pasted: string[],
  keep: Record<MemoryTarget, string[]>,
): { target: MemoryTarget; text: string }[] {
  return (["user", "memory"] as const).flatMap((target) =>
    now[target]
      .filter((entry) => !before[target].includes(entry) && !keep[target].includes(entry) && pasted.some((line) => alike(entry, line)))
      .map((text) => ({ target, text })),
  );
}

/** Les souvenirs renvoyés par l'interface, vérifiés : la bonne forme, un texte d'une ligne et de 400 caractères au plus. */
export function factsFrom(value: unknown): ImportedFact[] {
  if (!Array.isArray(value)) return [];
  const targets = new Set(["user", "memory", "skip"]);
  const reasons = new Set<string>(["secret", "known", "old", "health", "room", "refused", "vague", "contradiction", "doubtful"]);
  return value.slice(0, 2000).flatMap((raw): ImportedFact[] => {
    const f = raw as Partial<ImportedFact> | null;
    if (!f || typeof f.id !== "string" || typeof f.text !== "string" || !targets.has(String(f.target))) return [];
    return [
      {
        id: f.id,
        text: clean(f.text),
        category: typeof f.category === "string" ? f.category : "autre",
        ...(typeof f.learned === "string" ? { learned: f.learned } : {}),
        target: f.target as ImportedFact["target"],
        ...(typeof f.reason === "string" && reasons.has(f.reason) ? { reason: f.reason } : {}),
        checked: f.checked === true && f.target !== "skip",
        ...(typeof f.secret === "string" ? { secret: f.secret } : {}),
      },
    ];
  });
}
