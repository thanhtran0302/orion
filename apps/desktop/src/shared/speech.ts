/**
 * « Écouter » une réponse (ticket 23) : ce que la voix de l'appareil dit, et en quels morceaux. Une réponse s'écrit pour
 * l'écran (Markdown, tableaux, fiches, liens) : ici elle devient des phrases à dire. Jamais d'adresse web, de code, de
 * symbole ni d'emoji ; les chemins de fichiers sont retirés avant (`hidePaths`, par l'appelant). Et la voix de chaque
 * agent, la vitesse, la lecture d'une réponse pendant qu'elle s'écrit (« Lire ses réponses à voix haute »).
 */
import type { AgentVoice, SpeakOptions, SpeechRate, SpeechVoice } from "./types";

/**
 * La phrase des vues dans la conversation (shared/views.ts, ticket 27), branchée par l'interface (renderer/src/lib/speech.ts) :
 * ce fichier n'importe rien à l'exécution, les tests le lisent tel quel.
 */
let viewSpoken: ((language: string, body: string) => string) | null = null;
export function speakViewsWith(fn: (language: string, body: string) => string): void {
  viewSpoken = fn;
}

type Json = Record<string, unknown>;

const FENCE = /```([\w-]*)[^\n]*\n([\s\S]*?)(?:```|$)/g;

function json(text: string): Json | unknown[] | null {
  try {
    const data = JSON.parse(text) as unknown;
    return data && typeof data === "object" ? (data as Json | unknown[]) : null;
  } catch {
    return null; // encore en cours d'écriture
  }
}

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** « 3 fiches », en lettres jusqu'à dix. */
const NUMBERS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const count = (n: number) => NUMBERS[n] ?? String(n);

/** Fiches : leur nombre, puis les deux premières (titre et prix), et ce qui reste. */
function cardsSpoken(body: string): string {
  const data = json(body);
  const list = Array.isArray(data) ? data : Array.isArray((data as Json | null)?.cards) ? ((data as Json).cards as unknown[]) : null;
  const cards = (list ?? []).filter((c): c is Json => !!c && typeof c === "object").filter((c) => str(c.title));
  if (!cards.length) return "";
  const named = cards.slice(0, 2).map((c) => [str(c.title), str(c.price)].filter(Boolean).join(", "));
  const rest = cards.length - named.length;
  const tail = rest === 1 ? "and one more" : rest > 1 ? `and ${count(rest)} more` : "";
  const what = cards.length === 1 ? "a card" : `${count(cards.length)} cards`;
  return `I put ${what} in the conversation: ${[...named, tail].filter(Boolean).join("; ")}.`;
}

/** Ce que dit un bloc de code : les blocs d'Orion en une phrase, les autres en une mention. */
function blockSpoken(language: string, body: string): string {
  if (!language.startsWith("orion-")) return "I put a passage for you to copy.";
  const data = json(body) as Json | null;
  const name = str(data?.name);
  switch (language) {
    case "orion-cards":
      return cardsSpoken(body);
    case "orion-file":
      return name ? `The document “${name.replace(/\.[a-z0-9]{1,8}$/i, "")}” is ready.` : data ? "The document is ready." : "";
    case "orion-screen":
      return data ? `Your turn: ${str(data.task) || "a step is waiting for you on the agent's screen."}` : "";
    case "orion-agent":
      return name ? `I suggest a new agent, ${name}.` : "";
    case "orion-group":
      return name ? `I suggest a group, ${name}.` : "";
    case "orion-agent-remove":
      return name ? `I suggest deleting the agent ${name}.` : "";
    case "orion-connect": {
      const app = str(data?.app) || str(data?.toolkit);
      return app ? `${app} needs to be connected.` : "";
    }
    case "orion-lesson": {
      const rule = str(data?.lecon);
      return rule ? `I suggest remembering a lesson: ${rule.replace(/[.!]+$/, "")}.` : "";
    }
    case "orion-wait": {
      const what = str(data?.what);
      return what ? `I'm waiting for: ${what}.` : "";
    }
    case "orion-changes":
      // Les changements de l'agent Dev (shared/projects.ts) : la carte sous la réponse les montre, fichier par fichier.
      return data ? "My changes are just below, for you to review." : "";
    case "orion-trigger":
      // Une routine sur événement (ticket 49) : la carte sous la réponse la dit.
      return name ? `Noted: ${name}.` : "";
    case "orion-mission": {
      const to = str(data?.to).replace(/^@/, "");
      return to ? `I'm giving a mission to ${to}.` : "";
    }
    case "orion-secret": {
      const label = str(data?.label);
      const of = label ? ` for ${label}` : "";
      if (!data) return "";
      // Une adresse (shared/vault.ts) : « pour » le site. Une clé ou une carte : le coffre ne les garde pas, la carte le dit.
      if (str(data.kind) === "address") return `Save your address${label ? ` for ${label}` : ""} in your vault, just below.`;
      if (str(data.kind) !== "login") return "";
      return `Save your sign-in details${of} in your vault, just below.`;
    }
    default:
      // Une vue (ticket 27) : sa phrase. orion-memory, orion-document… : une ligne discrète à l'écran, rien à dire.
      return viewSpoken ? viewSpoken(language, body) : "";
  }
}

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => inline(cell))
    .map((cell) => cell.replace(/[.:;,]+$/, "").trim());

/**
 * Un tableau : l'en-tête une fois, puis chaque ligne, « Harmonie : 42 €, dentaire bien remboursé. ». Un en-tête encore
 * sans ligne (le tableau s'écrit) se dit déjà comme un en-tête : la lecture pendant l'écriture ne le redit pas.
 */
function tableSpoken(rows: string[]): string[] {
  const separator = (row: string) => /^\s*\|?[\s:|-]+\|?\s*$/.test(row);
  const body = rows.filter((row) => !separator(row));
  const [head, ...lines] = body.map(cells);
  const headed = rows.length > 1 && separator(rows[1]!);
  const out: string[] = [];
  if (head?.some(Boolean) && (lines.length || headed)) out.push(`${head.filter(Boolean).join(", ")}.`);
  for (const line of lines.length ? lines : head && !headed ? [head] : []) {
    const [first, ...rest] = line;
    const others = rest.filter(Boolean);
    if (first && others.length) out.push(`${first}: ${others.join(", ")}.`);
    else if (first || others.length) out.push(`${[first, ...others].filter(Boolean).join(", ")}.`);
  }
  return out;
}

const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}‍️⃣]/gu;

/** Le texte d'une ligne : sans liens, adresses, code, gras, mentions ni emoji. */
function inline(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/\bhttps?:\/\/\S+|\bwww\.\S+\.\S+/gi, "a link")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__|\*|~~)(\S(?:[^]*?\S)?)\1/g, "$2")
    .replace(/(^|[\s(])@([\p{L}][\p{L}\p{N}'’-]*)/gu, "$1$2")
    .replace(/(€|euros?|\$|dollars?)\s*\/\s*/gi, "$1 per ")
    .replace(EMOJI, "")
    .replace(/[*_`~#|\\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Ce que la voix dit d'une réponse : des phrases, sans rien de ce qui ne se lit qu'à l'écran. */
export function spokenText(markdown: string): string {
  const sentences: string[] = [];
  const say = (line: string) => {
    const text = line.trim();
    if (!text) return;
    sentences.push(/[.!?…:;»)]$/.test(text) ? text : `${text}.`);
  };

  let last = 0;
  const parts: { text?: string; block?: [string, string] }[] = [];
  for (const match of markdown.matchAll(FENCE)) {
    parts.push({ text: markdown.slice(last, match.index) }, { block: [match[1] ?? "", match[2] ?? ""] });
    last = match.index + match[0].length;
  }
  parts.push({ text: markdown.slice(last) });

  for (const part of parts) {
    if (part.block) {
      say(blockSpoken(...part.block));
      continue;
    }
    let table: string[] = [];
    const flush = () => {
      for (const line of tableSpoken(table)) say(line);
      table = [];
    };
    for (const raw of (part.text ?? "").split("\n")) {
      if (/^\s*\|.*\|\s*$/.test(raw)) {
        table.push(raw);
        continue;
      }
      flush();
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(raw)) continue; // ligne de séparation
      say(inline(raw.replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)+/, "")));
    }
    flush();
  }
  return sentences.join(" ").replace(/\s+([.,])(?=\s|$)/g, "$1").replace(/([.!?])\.+(?=\s|$)/g, "$1");
}

/** Mots suivis d'un point qui ne finissent pas une phrase. */
const ABBREVIATIONS = /(?:^|\s)(?:M|Mme|Mlle|Mr|Mrs|Ms|Dr|Pr|Prof|St|Ste|Jr|Sr|av|bd|cf|env|etc|ex|e\.g|i\.e|vs|p|tél|janv|févr|oct|nov|déc|Jan|Feb|Mar|Apr|Aug|Sept?|Oct|Nov|Dec)\.$/i;

/**
 * Les morceaux à dire, un par un : une phrase chacun (une phrase de moins de `min` caractères va avec la suivante).
 * Le premier fait `firstMax` caractères au plus, pour que la voix parte tout de suite ; les autres, `max`. Une phrase
 * trop longue se coupe à une virgule, sinon à un espace.
 */
export function utterances(text: string, { firstMax = 90, max = 280, min = 12 } = {}): string[] {
  const chunks: string[] = [];
  let open = false; // le dernier morceau finit sur une abréviation, ou est trop court : la suite s'y ajoute
  for (const piece of text.trim().split(/(?<=[.!?…])\s+/)) {
    if (open) chunks[chunks.length - 1] += ` ${piece}`;
    else chunks.push(piece);
    const last = chunks.at(-1) ?? "";
    open = ABBREVIATIONS.test(last) || last.length < min;
  }
  return chunks.flatMap((chunk, i) => split(chunk, i === 0 ? firstMax : max, max)).filter((chunk) => /[\p{L}\p{N}]/u.test(chunk));
}

function split(sentence: string, limit: number, max: number): string[] {
  if (sentence.length <= limit) return [sentence];
  const comma = Math.max(sentence.lastIndexOf(", ", limit), sentence.lastIndexOf("; ", limit), sentence.lastIndexOf(": ", limit));
  const space = sentence.lastIndexOf(" ", limit);
  const at = comma > limit / 3 ? comma + 1 : space > 0 ? space : limit;
  return [sentence.slice(0, at).trim(), ...split(sentence.slice(at).trim(), max, max)];
}

// ---------------------------------------------------------------- Lire pendant que l'agent écrit

/**
 * « Lire ses réponses à voix haute » : ce qu'il reste à dire d'une réponse, d'après les morceaux déjà partis à la voix
 * (`said`) et ceux de son texte du moment (`parts`, de `utterances(spokenText(…))`). Tant que l'agent écrit, le dernier
 * morceau peut encore changer : il attend la suite. À la fin (`final`), tout part. Un morceau déjà dit qui a changé (un
 * lien qui finissait de s'écrire, le texte final un peu différent) : la lecture reprend à partir de lui.
 */
export function followUp(said: string[], parts: string[], final: boolean): { said: string[]; next: string[] } {
  const ready = final ? parts : parts.slice(0, -1);
  let same = 0;
  while (same < said.length && same < ready.length && said[same] === ready[same]) same++;
  if (same === ready.length) return { said, next: [] };
  return { said: ready, next: ready.slice(same) };
}

// ---------------------------------------------------------------- Les voix

/** La vitesse des Réglages, en multiple de la vitesse normale (Mac : `rate` de la fenêtre ; iPhone : celle d'iOS). */
export const SPEECH_RATES: Record<SpeechRate, number> = { slow: 0.85, normal: 1, fast: 1.2 };

export const speechRateOf = (rate: SpeechRate | undefined): number => SPEECH_RATES[rate ?? "normal"] ?? 1;

const isEnglish = (language: string) => /^en([-_]|$)/i.test(language);
const regionOf = (language: string) => (language.replace("_", "-").split("-")[1] ?? "").toUpperCase();
const sameLanguage = (a: string, b: string) => a.replace("_", "-").toLowerCase() === b.replace("_", "-").toLowerCase();
const COUNTRIES: Record<string, string> = { GB: "UK", AU: "Australia", IE: "Ireland", IN: "India", ZA: "South Africa", CA: "Canada", NZ: "New Zealand", SG: "Singapore" };

/** Les voix de fantaisie d'Apple (« Grandma », « Rocko »…), aussi rangées en français : jamais par défaut, en fin de liste. */
const NOVELTY = /^(albert|bad news|bahh|bells|boing|bubbles|cellos|eddy|flo|good news|grandma|grandpa|jester|organ|reed|rocko|sandy|shelley|superstar|trinoids|whisper|wobble|zarvox)$/i;

/** La qualité d'une voix d'après son nom, quand l'appareil ne la donne pas (la fenêtre du Mac) : « Audrey (Enhanced) ». */
export function voiceQuality(name: string): SpeechVoice["quality"] {
  if (/premium/i.test(name)) return "premium";
  if (/enhanced|améliorée?|optimisée?/i.test(name)) return "enhanced";
  return "default";
}

/** Le prénom d'une voix, sans sa qualité ni sa langue : « Audrey (améliorée) », « Eddy (Français (France)) » : Audrey, Eddy. */
export function voiceFirstName(name: string): string {
  return name.replace(/\s*\(.*$/s, "").trim() || name.trim();
}

/** Ce que la liste montre : le prénom, le pays hors de France, la qualité. « Amélie (Canada) », « Audrey (améliorée) ». */
export function voiceLabel(voice: SpeechVoice): string {
  const region = regionOf(voice.language);
  const notes = [
    region && region !== "US" ? (COUNTRIES[region] ?? region) : "",
    voice.quality === "premium" ? "premium" : voice.quality === "enhanced" ? "enhanced" : "",
  ].filter(Boolean);
  const first = voiceFirstName(voice.name);
  return notes.length ? `${first} (${notes.join(", ")})` : first;
}

const RANK: Record<SpeechVoice["quality"], number> = { premium: 2, enhanced: 1, default: 0 };

/** La meilleure d'une liste : la plus belle qualité, sinon la première. */
const best = (voices: SpeechVoice[]): SpeechVoice | undefined =>
  voices.reduce<SpeechVoice | undefined>((found, v) => (!found || RANK[v.quality] > RANK[found.quality] ? v : found), undefined);

/**
 * Les voix françaises de l'appareil, pour la liste de la fiche : la France d'abord, les plus belles en tête, les voix de
 * fantaisie à la fin ; une voix en double (même nom, même langue) une seule fois.
 */
export function listedVoices(voices: SpeechVoice[]): SpeechVoice[] {
  const seen = new Set<string>();
  const english = voices.filter((v) => {
    const key = `${v.name}|${v.language.replace("_", "-").toLowerCase()}`;
    if (!isEnglish(v.language) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const order = (v: SpeechVoice) => [regionOf(v.language) === "US" ? 0 : 1, NOVELTY.test(voiceFirstName(v.name)) ? 1 : 0, -RANK[v.quality]];
  return english
    .map((v, i) => ({ v, i, key: order(v) }))
    .sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2] || voiceLabel(a.v).localeCompare(voiceLabel(b.v), "en") || a.i - b.i)
    .map(({ v }) => v);
}

/**
 * La voix choisie pour un agent, sur cet appareil : la même (nom et langue), sinon la même d'une autre qualité ou d'un
 * autre appareil (« Audrey » pour « Audrey (améliorée) » choisie sur l'iPhone ; dans sa langue d'abord), sinon rien :
 * l'appelant prend la voix française par défaut.
 */
export function matchVoice(voices: SpeechVoice[], wanted: Pick<AgentVoice, "name" | "language"> | undefined): SpeechVoice | undefined {
  const name = wanted?.name;
  if (!name) return undefined;
  const english = voices.filter((v) => isEnglish(v.language));
  const inLanguage = (list: SpeechVoice[]) => (wanted.language ? list.filter((v) => sameLanguage(v.language, wanted.language!)) : list);
  const exact = english.filter((v) => v.name === name);
  if (exact.length) return inLanguage(exact)[0] ?? exact[0];
  const first = voiceFirstName(name).toLocaleLowerCase("en");
  const kin = english.filter((v) => voiceFirstName(v.name).toLocaleLowerCase("en") === first);
  const near = inLanguage(kin);
  return best(near.length ? near : kin);
}

/**
 * La voix française par défaut : une voix « premium » ou « améliorée » de France si elle est installée, sinon une voix
 * ordinaire (Thomas), jamais une voix de fantaisie s'il y a mieux.
 */
export function defaultVoice(voices: SpeechVoice[]): SpeechVoice | undefined {
  const english = voices.filter((v) => isEnglish(v.language));
  const us = english.filter((v) => regionOf(v.language) === "US");
  const pool = us.length ? us : english;
  const serious = pool.filter((v) => !NOVELTY.test(voiceFirstName(v.name)));
  const list = serious.length ? serious : pool;
  return best(list.filter((v) => v.quality !== "default")) ?? list.find((v) => !v.name.includes("(")) ?? list[0];
}

/** Ce qui vient de l'interface pour la voix d'iOS (main/index.ts) : un identifiant de voix court, une vitesse raisonnable. */
export function speakOptions(raw: unknown): SpeakOptions {
  if (!raw || typeof raw !== "object") return {};
  const { voice, rate, append } = raw as Record<string, unknown>;
  return {
    ...(typeof voice === "string" && voice && voice.length <= 200 ? { voice } : {}),
    ...(typeof rate === "number" && Number.isFinite(rate) ? { rate: Math.min(Math.max(rate, 0.5), 2) } : {}),
    ...(append === true ? { append: true } : {}),
  };
}

/** La voix d'une fiche, vérifiée : un nom et une langue courts, « lire ses réponses » oui ou non. Rien de tout ça : absente. */
export function cleanVoice(input: unknown): AgentVoice | undefined {
  if (!input || typeof input !== "object") return undefined;
  const v = input as Record<string, unknown>;
  const name = typeof v.name === "string" ? v.name.replace(/\s+/g, " ").trim().slice(0, 100) : "";
  const language = typeof v.language === "string" && /^[a-z]{2,3}([-_][a-z0-9]{1,8}){0,3}$/i.test(v.language.trim()) ? v.language.trim() : "";
  const voice: AgentVoice = {
    ...(name ? { name } : {}),
    ...(name && language ? { language } : {}),
    ...(v.speakReplies === true ? { speakReplies: true } : {}),
  };
  return Object.keys(voice).length ? voice : undefined;
}
