/**
 * Reconnaître un code (ou un lien) de connexion dans un mail (ticket #41), pour codes.ts. Pas de modèle, pas de Jev :
 * du code, sur ce serveur.
 *
 * Le site, le code d'un message et les refus sont les mêmes que sur le Mac pour les SMS (apps/desktop/src/main/
 * macMessages.ts, « Les codes ») : `siteOf`, `extractCode`, `refusedCategory` sont recopiés de là, à garder pareils.
 * Ce qui est propre aux mails :
 *
 * - le code d'un mail (`mailCode`) : la ligne « @site #code », sinon le code du sujet, sinon un seul code à moins de
 *   60 caractères d'un mot qui l'annonce (un mail a souvent d'autres nombres : l'année, une adresse, un numéro) ;
 * - le mail vient-il du site (`mailFromSite`) : l'adresse de l'expéditeur dans le domaine du site (sous-domaines
 *   compris), ou le nom du site à la fois dans le nom affiché et dans le sujet ;
 * - un lien de connexion (`loginLink`), plus strict : seulement d'un expéditeur du domaine du site, en https, et sur le
 *   domaine du site ; un lien qui passe par une autre adresse (un traceur qui redirige) n'est jamais ouvert : on dit
 *   seulement où il mène (`elsewhere`).
 */
import { decode, elements, withoutComments } from "./mailThread.ts";

export type Site = { domain: string; host: string; names: string[] };
export type Found = { code: string; bound?: string };
export type Refusal = "bank" | "payment" | "recovery" | "platform" | "telecom" | "identity";

// ---------------------------------------------------------------- Recopié de apps/desktop/src/main/macMessages.ts

/** Les suffixes à deux étiquettes ou plus, où le domaine enregistrable en a une de plus. */
const SUFFIXES = ["co.uk", "org.uk", "ac.uk", "com.au", "co.jp", "com.br", "gouv.fr", "asso.fr", "workers.dev", "pages.dev", "github.io", "vercel.app", "netlify.app", "herokuapp.com"];
/** Des étiquettes qui ne disent rien du site. */
const GENERIC = new Set(["www", "m", "app", "apps", "web", "login", "auth", "account", "accounts", "compte", "comptes", "connexion", "secure", "my", "mon", "id", "sso", "demo", "fr", "com", "net", "org"]);

/** « https://www.lumen-demo.fr/connexion » → le domaine (lumen-demo.fr), l'hôte, et les noms qui le désignent (lumen, demo…). */
export function siteOf(input: string): Site | null {
  let host = input.trim().toLowerCase();
  if (!host) return null;
  try {
    host = new URL(/^[a-z]+:\/\//.test(host) ? host : `https://${host}`).hostname;
  } catch {
    return null;
  }
  host = host.replace(/^www\./, "").replace(/\.$/, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return null;
  const labels = host.split(".");
  const suffix = SUFFIXES.find((s) => host === s || host.endsWith(`.${s}`));
  const keep = suffix ? suffix.split(".").length + 1 : 2;
  const domain = labels.slice(-keep).join(".");
  const tail = suffix ? suffix.split(".").length : 1;
  const names = [...new Set(labels.slice(0, labels.length - tail).flatMap((l) => [l.replace(/-/g, ""), ...l.split("-")]).filter((n) => n.length >= 3 && !GENERIC.has(n)))];
  return { domain, host, names };
}

/** Ce qui annonce un code dans un message. */
export const CODE_WORD = /(?<!\p{L})(?:(?:codes?|otp|pin|2fa|digicode|passcode|password)(?!\p{L})|mot de passe|v[ée]rif|connexion|connecter|confirm|s[ée]curit|usage unique|one[- ]time|sign[- ]?in|log[- ]?in|authenti)/iu;
export const DIGITS = /(?<![\p{L}\p{N}.,/:])(?:\d{3,4}[ -]\d{3,4}|\d{4,8})(?!\p{N}|[.,/:]\d|\s?(?:€|eur|\$|%))/giu;
export const MIXED = /(?<![\p{L}\p{N}])(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,10}(?![\p{L}\p{N}])/gu;
/** La ligne des codes liés à un site (WebKit) : « @lumen-demo.fr #482913 ». */
const BOUND = /^@([a-z0-9.-]+\.[a-z]{2,})\s+#([A-Za-z0-9-]{4,12})\s*$/im;

/** Le code d'un message, s'il en a un (sans espace ni tiret) ; `bound` : le site de la ligne « @site #code ». */
export function extractCode(text: string): Found | null {
  if (!text) return null;
  const bound = BOUND.exec(text);
  if (bound) return { code: bound[2].replace(/-/g, ""), bound: bound[1].toLowerCase() };
  if (!CODE_WORD.test(text)) return null;
  const tokens = [...new Set([...(text.match(DIGITS) ?? []), ...(text.match(MIXED) ?? [])].map((t) => t.replace(/[ -]/g, "")))];
  // Deux codes différents dans le même message : on ne devine pas.
  return tokens.length === 1 ? { code: tokens[0] } : null;
}

/** Pour comparer sans majuscules ni accents. */
export const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** La ligne « @site #code » est-elle celle de ce site ? */
function boundTo(found: Found, site: Site): boolean {
  const bound = siteOf(found.bound ?? "");
  return Boolean(bound && bound.domain === site.domain && (bound.host === site.host || site.host.endsWith(`.${bound.host}`) || bound.host.endsWith(`.${site.host}`) || bound.host === site.domain));
}

const BANKS = [
  "bnp", "bnpparibas", "societegenerale", "creditagricole", "lcl", "caisseepargne", "banquepopulaire", "cic", "creditmutuel",
  "labanquepostale", "laposte", "boursobank", "boursorama", "fortuneo", "hellobank", "monabanq", "ing", "axa", "revolut", "n26", "qonto",
  "shine", "nickel", "paypal", "lydia", "sumeria", "wise", "klarna", "alma", "oney", "cofidis", "cetelem", "floa", "younited", "coinbase",
  "binance", "kraken", "stripe", "amex", "americanexpress", "visa", "mastercard", "paylib",
];
const PLATFORMS = ["apple", "icloud", "google", "gmail", "microsoft", "outlook", "hotmail", "1password", "bitwarden", "dashlane", "lastpass", "orionspace", "orion"];
const PAYMENT = /paiement|payer|achat|virement|b[ée]n[ée]ficiaire|3d ?secure|transaction|pr[ée]l[èe]vement|iban|montant|carte bancaire|\d+[,.]\d{2}\s?(?:€|eur)|€\s?\d/iu;
const RECOVERY = /mot de passe oubli|r[ée]initialis|r[ée]cup[ée]ration|nouvelle adresse|nouveau num[ée]ro|changement d'adresse|d[ée]sactiv|reset|recover|forgot/iu;
const TELECOM = /code rio|carte sim|e-?sim|portabilit/iu;
const IDENTITY = /france ?identit|franceconnect|identit[ée] num[ée]rique/iu;

/** Pourquoi ce code ne doit jamais se lire tout seul ; null s'il peut. `site` seul : on vérifie avant de lire. */
export function refusedCategory(site: Site, message?: { sender?: string; text: string }): Refusal | null {
  const sender = fold(message?.sender ?? "").replace(/[^a-z0-9]/g, "");
  // Toutes les étiquettes de l'adresse, jusqu'à la dernière (« mabanque.bnpparibas »), et l'expéditeur.
  const names = [...site.names, ...site.host.split(/[.-]/), site.host.replace(/[.-]/g, ""), ...(sender && /[a-z]/.test(sender) ? [sender] : [])];
  if (names.some((n) => BANKS.includes(n))) return "bank";
  if (names.some((n) => PLATFORMS.includes(n))) return "platform";
  if (IDENTITY.test(site.host)) return "identity";
  const text = message?.text ?? "";
  if (IDENTITY.test(text)) return "identity";
  if (PAYMENT.test(text)) return "payment";
  if (RECOVERY.test(text)) return "recovery";
  if (TELECOM.test(text)) return "telecom";
  return null;
}

// ---------------------------------------------------------------- Les mails

export type MailLike = { from: string; subject: string };

/** L'adresse d'un expéditeur (« Lumen <no-reply@lumen-demo.fr> » → no-reply@lumen-demo.fr). */
export function addressIn(from: string): string {
  return (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();
}

/** Le nom affiché d'un expéditeur (« Lumen »), ou son adresse s'il n'en a pas. */
export function senderName(from: string): string {
  const name = from.replace(/<[^>]*>/, "").replace(/["']/g, "").trim();
  return name || addressIn(from);
}

/** L'adresse de l'expéditeur est-elle dans le domaine du site (sous-domaines compris) ? */
export function sentFromDomain(mail: MailLike, site: Site): boolean {
  const domain = addressIn(mail.from).split("@")[1] ?? "";
  return domain === site.domain || domain.endsWith(`.${site.domain}`);
}

const named = (text: string, site: Site) => site.names.some((n) => n.length >= 4 && new RegExp(`(?<![a-z0-9])${n}(?![a-z0-9])`).test(fold(text)));

/** Le mail vient-il du site ? La ligne « @site », l'adresse de l'expéditeur, ou le nom du site dans son nom et le sujet. */
export function mailFromSite(mail: MailLike, found: Found | null, site: Site): boolean {
  if (found?.bound) return boundTo(found, site);
  if (sentFromDomain(mail, site)) return true;
  return named(senderName(mail.from), site) && named(mail.subject, site);
}

/** « Votre code postal », « code promo » : un mot qui n'annonce pas un code de connexion. */
const NOT_LOGIN = /^\s*(?:postal|promo|promotionnel|de r[ée]duction|client|cadeau|parrainage)/iu;
/** Le code suit son mot à 60 caractères au plus (« Ton code : 482913 »), ou le précède de 40 au plus sur sa ligne. */
const AFTER = 60;
const BEFORE = 40;

/**
 * Le code d'un mail : la ligne « @site #code », sinon le code du sujet, sinon, dans le texte, le code le plus proche de
 * chaque mot qui en annonce un : après lui sur sa ligne, sinon avant lui sur sa ligne, sinon juste en dessous. Un mail a
 * d'autres nombres (l'année, une adresse, un téléphone) : seul le plus proche compte. Deux codes différents : on ne
 * devine pas.
 */
export function mailCode(subject: string, text: string): Found | null {
  const bound = BOUND.exec(text);
  if (bound) return { code: bound[2].replace(/-/g, ""), bound: bound[1].toLowerCase() };
  const fromSubject = extractCode(subject);
  if (fromSubject) return fromSubject;
  const tokens = [DIGITS, MIXED]
    .flatMap((re) => [...text.matchAll(new RegExp(re.source, re.flags))].map((t) => ({ start: t.index, end: t.index + t[0].length, code: t[0].replace(/[ -]/g, "") })))
    .sort((a, b) => a.start - b.start);
  const near = new Set<string>();
  for (const word of text.matchAll(new RegExp(CODE_WORD.source, "giu"))) {
    const end = word.index + word[0].length;
    if (NOT_LOGIN.test(text.slice(end, end + 30))) continue;
    const after = tokens.find((t) => t.start >= end && t.start - end <= AFTER);
    const before = tokens.findLast((t) => t.end <= word.index && word.index - t.end <= BEFORE && !text.slice(t.end, word.index).includes("\n"));
    // Sur la ligne du mot, d'abord ; sinon celui d'avant, sur sa ligne ; sinon la ligne d'après (« Ton code :\n\n482913 »).
    const nearest = after && !text.slice(end, after.start).includes("\n") ? after : (before ?? after);
    if (nearest) near.add(nearest.code);
  }
  return near.size === 1 ? { code: [...near][0] } : null;
}

/** Ce qui entoure le code dans le mail : ce qui décide d'un refus (un pied de mail parle souvent de mot de passe oublié). */
export function aroundCode(text: string, code: string): string {
  const spaced = new RegExp(code.split("").join("[ -]?"));
  const at = spaced.exec(text)?.index ?? -1;
  return at < 0 ? text.slice(0, 600) : text.slice(Math.max(0, at - 200), at + code.length + 200);
}

/** Au-delà, le HTML d'un mail n'est pas lu pour y chercher un code : le code est toujours vers le début. */
const MAX_HTML = 300_000;

/**
 * Le texte d'un mail en HTML (ou déjà en texte) : sans balises, styles ni scripts, avec ses retours à la ligne.
 * En un passage, comme la vue Mail (mailThread.ts) : `<(style|script|head)…</\1>` relisait tout le texte à chaque balise
 * ouvrante sans fin (un mail de 1 Mo figeait le service 10 s, à chaque relevé), et `&#x110000;` faisait jeter
 * `String.fromCodePoint` (plus aucun code trouvé pour toute la demande).
 */
export function htmlText(raw: string): string {
  if (!/<[a-z!][^<>]*>/i.test(raw)) return raw;
  let s = elements(raw.length > MAX_HTML ? raw.slice(0, MAX_HTML) : raw, /<(style|script|head)\b()/gi, () => " ");
  s = withoutComments(s)
    .replace(/<(br|\/p|\/div|\/tr|\/h\d|\/li|\/td)\b[^<>]*>/gi, "\n")
    .replace(/<[^<>]*>/g, " ");
  return decode(s)
    .replace(/[ \t\r\f\v\u00a0]+/g, " ")
    .replace(/ ?\n\s*/g, "\n")
    .trim();
}

/** Ce qu'un lien de connexion a dans son adresse ; et ce qui n'en est jamais un (désinscription, images, aide). */
const SIGN_IN = /log-?in|sign-?in|connexion|connect|auth|magic|verif|token|session|confirm|valid|acc[eè]s|access|otp|code|link|lien/i;
const NOT_SIGN_IN = /unsubscribe|d[ée]sinscri|desabonn|preferences|privacy|confidentialit|cgu|legal|mentions|aide|help|support|faq|\.(png|jpe?g|gif|svg|webp|css|js|ico)(\?|$)/i;
const URLS = /https?:\/\/[^\s"'<>()[\]{}]+/gi;

/**
 * Le lien de connexion d'un mail, s'il en a un seul : en https, sur le domaine du site. Sinon, un lien qui y ressemble
 * mais mène ailleurs (un traceur) : on dit seulement où (`elsewhere`), on ne l'ouvre pas. null : rien de tel.
 */
export function loginLink(raw: string, site: Site): { link: string } | { elsewhere: string } | null {
  const onSite = new Set<string>();
  let elsewhere = "";
  for (const match of raw.matchAll(URLS)) {
    const href = match[0].replace(/&amp;/g, "&").replace(/[.,;:!?]+$/, "");
    let url: URL;
    try {
      url = new URL(href);
    } catch {
      continue;
    }
    const where = `${url.pathname}${url.search}`;
    if (NOT_SIGN_IN.test(where) || !SIGN_IN.test(where)) continue;
    const host = url.hostname.toLowerCase();
    const mine = host === site.domain || host.endsWith(`.${site.domain}`);
    if (mine && url.protocol === "https:" && !url.username && !url.password) onSite.add(url.href);
    else if (!mine) elsewhere ||= host;
  }
  // Le même lien deux fois (le bouton et l'adresse en clair) n'en fait qu'un ; deux liens différents : on ne devine pas.
  if (onSite.size === 1) return { link: [...onSite][0] };
  if (onSite.size === 0 && elsewhere) return { elsewhere };
  return null;
}
