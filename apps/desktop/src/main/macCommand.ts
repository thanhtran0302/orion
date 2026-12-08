/**
 * Juge une commande qu'un agent veut lancer sur le Mac (mac.ts) : peut-elle passer sans demander ?
 *
 * - **Lecture** : chaque commande de la ligne est un programme qui ne fait que lire (ls, cat, grep, git status…),
 *   sans écriture dans un fichier (`>`, `>>`, sauf vers /dev/null), sans sous-commande (`$(…)`, `` `…` ``), sans
 *   tâche de fond ni variable posée devant. Elle passe.
 * - **Sensible** : même en lecture, toucher aux secrets (clés SSH, `.env`, mots de passe, jetons, Trousseau, les données
 *   d'Orion) demande ton feu vert : un agent trompé par une page web ne doit pas pouvoir les lire et les répéter.
 * - **Toujours** : un programme (avec sa sous-commande, comme `git commit`) que tu as autorisé pour toujours passe.
 *   Jamais pour ceux qui peuvent tout faire (rm, sudo, sh, curl…) : eux demandent à chaque fois.
 * - Le reste demande ton feu vert. En « Tout demander », tout le demande, règles « toujours » comprises.
 * Le juge se trompe dans le sens prudent : ce qu'il ne comprend pas demande ton feu vert.
 */

import { normalize } from "node:path";

export type Level = "read" | "ask";

export type Verdict = {
  /** La commande passe sans demander. */
  auto: boolean;
  /** lecture, toujours (une règle) ; sinon pourquoi il faut demander. */
  why: "lecture" | "toujours" | "écriture" | "sensible" | "complexe" | "tout demander";
  /** Ce qu'on peut autoriser pour toujours (`git commit`, `mkdir`…), vide si ce n'est pas proposé. */
  rules: string[];
};

/** Programmes qui ne font que lire, quels que soient leurs arguments. */
const READ = new Set([
  "ls", "cat", "head", "tail", "wc", "grep", "egrep", "fgrep", "pwd", "cd", "echo", "printf", "which", "whereis",
  "whoami", "id", "groups", "date", "cal", "df", "du", "stat", "uname", "sw_vers", "uptime", "ps", "basename",
  "dirname", "realpath", "readlink", "cut", "tr", "nl", "fold", "column", "diff", "cmp", "comm", "jq", "md5",
  "shasum", "cksum", "mdfind", "mdls", "true", "false", "test", "[", "type", "seq", "system_profiler", "vm_stat", "lsof",
  "otool", "strings", "hexdump", "od", "zipinfo",
]);

/** Programmes en lecture avec certaines sous-commandes ou options seulement. */
const READ_SUB: Record<string, (args: string[]) => boolean> = {
  // sort -o (aussi collé : -uo), uniq ou xxd avec deux fichiers (le second est écrit), xxd -r, plutil -convert,
  // tree -o ou -R, file -C… écrivent ; rg --pre, sort --compress-program lancent un programme : seulement sans ces formes.
  sort: (a) => !a.some((w) => /^--(output|compress-program)|^-[^-]*o/.test(w)),
  uniq: (a) => a.filter((w) => !w.startsWith("-")).length <= 1,
  xxd: (a) => !a.some((w) => /^-r/.test(w)) && a.filter((w) => !w.startsWith("-")).length <= 1,
  rg: (a) => !a.some((w) => /^--(pre|hostname-bin)(=|$)/.test(w)),
  tree: (a) => !a.some((w) => /^-[^-]*[oR]/.test(w)),
  file: (a) => !a.some((w) => /^-[^-]*C|^--compile/.test(w)),
  plutil: (a) => ["-p", "-lint", "-help"].includes(a[0] ?? ""),
  pmset: (a) => a[0] === "-g",
  sysctl: (a) => !a.some((w) => w === "-w" || w.includes("=")),
  hostname: (a) => a.length === 0,
  git: (a) => {
    if (a.some((w) => w.startsWith("--output") || gitRuns(w))) return false;
    const sub = a.find((w) => !w.startsWith("-"));
    const rest = a.slice(a.indexOf(sub ?? "") + 1);
    // git grep -O / --open-files-in-pager=… lance un programme sur les fichiers trouvés.
    if (sub === "grep") return !rest.some((w) => /^-[^-]*O|^--open-files-in-pager/.test(w));
    // git reflog expire / delete effacent : seulement l'affichage.
    if (sub === "reflog") return rest.length === 0 || rest[0] === "show" || rest[0].startsWith("-");
    if (["status", "log", "diff", "show", "ls-files", "blame", "rev-parse", "describe", "shortlog"].includes(sub ?? "")) return true;
    if (sub === "branch" || sub === "tag") return rest.every((w) => ["-a", "-r", "-v", "-vv", "--list", "-l", "--all"].includes(w));
    if (sub === "remote") return rest.every((w) => w === "-v");
    if (sub === "config") return rest.some((w) => ["--get", "--list", "-l", "--get-all"].includes(w));
    return false;
  },
  find: (a) => !a.some((w) => /^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(w)),
  brew: (a) => ["list", "ls", "info", "search", "outdated", "deps", "--version", "config", "doctor"].includes(a[0] ?? ""),
  npm: (a) => ["ls", "list", "view", "info", "outdated", "--version", "-v", "root", "prefix", "config"].includes(a[0] ?? "") && (a[0] !== "config" || a[1] === "list" || a[1] === "get"),
  pnpm: (a) => ["ls", "list", "why", "outdated", "--version", "-v", "root"].includes(a[0] ?? ""),
  defaults: (a) => ["read", "domains", "read-type"].includes(a[0] ?? ""),
  launchctl: (a) => ["list", "print"].includes(a[0] ?? ""),
  node: (a) => a.length === 1 && ["--version", "-v"].includes(a[0]),
  python3: (a) => a.length === 1 && ["--version", "-V"].includes(a[0]),
  xcodebuild: (a) => a.length >= 1 && a.every((w) => ["-version", "-showsdks", "-list"].includes(w)),
  xcrun: (a) => (a[0] === "--show-sdk-path" && a.length === 1) || (a[0] === "--find" && a.length === 2),
  docker: (a) => ["ps", "images", "version", "info", "logs", "inspect"].includes(a[0] ?? ""),
};

/** Programmes qui peuvent tout faire : jamais d'autorisation pour toujours. */
const NEVER_ALWAYS = new Set([
  "rm", "sudo", "su", "dd", "mkfs", "diskutil", "security", "osascript", "kill", "killall", "pkill", "chmod", "chown",
  "chflags", "shutdown", "reboot", "halt", "curl", "wget", "sh", "bash", "zsh", "fish", "python", "python3", "node",
  "ruby", "perl", "php", "eval", "exec", "source", ".", "xargs", "ssh", "scp", "sftp", "rsync", "nc", "ncat", "telnet",
  "crontab", "launchctl", "defaults", "csrutil", "spctl", "tccutil", "networksetup", "systemsetup", "dscl", "passwd",
  "open", "env", "nohup", "time", "watch", "find",
  // Ceux qui lancent la commande qui les suit (`command sh -c …`, `nice rm …`) : autant que ce qu'ils lancent.
  "command", "builtin", "noglob", "nocorrect", "nice", "caffeinate", "arch", "script", "timeout", "gtimeout", "stdbuf",
  "sandbox-exec", "parallel",
]);

/**
 * Jamais pour toujours : les programmes ci-dessus, et un programme écrit avec son chemin (`/bin/rm`, `./x.sh`) : le
 * juge ne sait pas ce qu'il lance.
 */
function never(rule: string): boolean {
  const program = rule.split(" ")[0];
  return program.includes("/") || NEVER_ALWAYS.has(program);
}

/** Les options de git qui lui font lancer un programme ou changer sa configuration (`--receive-pack=…`, `-c`). */
function gitRuns(word: string): boolean {
  return /^--(receive-pack|upload-pack|exec|exec-path|config-env)(=|$)|^-c$/.test(word);
}

/** Programmes qu'on autorise avec leur sous-commande (`git commit`, pas tout `git`). */
const WITH_SUB = new Set(["git", "npm", "pnpm", "yarn", "npx", "brew", "docker", "kubectl", "pip", "pip3", "cargo", "go", "gh", "xcrun", "swift", "make", "mise", "uv", "bun", "deno"]);

/** Ce qui touche aux secrets : à demander, même en lecture. Les fichiers du shell peuvent exporter des clés. */
const SENSITIVE =
  /(^|\/)\.(ssh|gnupg|aws|kube|azure|gcloud|docker|password-store)(\/|$)|(^|\/)\.(zshrc|zprofile|zshenv|zlogin|bashrc|bash_profile|profile)\b|(^|\/)\.config\/(gh|gcloud|op)(\/|$)|\.netrc|\.npmrc|\.pypirc|\.git-credentials|Library\/(Keychains|Cookies|Messages|Mail)|Application Support\/(Orion|Google\/Chrome|Firefox|com\.apple\.TCC)|id_(rsa|dsa|ecdsa|ed25519)|\.(pem|p12|p8|key|keychain|kdbx)\b|\.env\b|secret|password|passwd|token|credential|private[_-]?key/i;

/** Ce chemin touche aux secrets (clés, mots de passe, jetons, données d'Orion) : les dossiers partagés ne le lisent pas. */
export function sensitivePath(path: string): boolean {
  return SENSITIVE.test(path);
}

/** Une commande simple de la ligne : ses mots, et ce qu'elle lit en entrée (`< fichier`). */
type Simple = { words: string[]; inputs: string[] };

/**
 * `expand` : les chemins qu'un motif (`~/Library/Messag?s/*`) désigne vraiment sur le Mac (mac.ts), pour juger ce qu'il
 * lit et pas seulement son texte.
 */
export function judge(command: string, level: Level, always: string[], expand?: (word: string) => string[]): Verdict {
  const parsed = parse(command);
  const keys = parsed.ok ? [...new Set(parsed.commands.map(ruleOf).filter(Boolean))] : [];
  const offer = parsed.ok ? keys.filter((k) => !never(k)) : [];
  // Pour toujours : jamais pour ce qui est complexe, sensible, ou en « Tout demander ».
  const ask = (why: Verdict["why"]): Verdict => ({ auto: false, why, rules: why === "écriture" ? offer : [] });
  if (level === "ask") return ask("tout demander");
  if (!parsed.ok) return ask("complexe");
  // Une option qui fait lancer un autre programme (`rg --pre`, `git -c`…) : ni lecture, ni « pour toujours ».
  if (parsed.commands.some(runsProgram)) return ask("complexe");
  // Un `cd` plus tôt dans la ligne : les chemins relatifs qui suivent partent de là (`cd ~/Library && cat Messages/…`).
  let base: string | undefined;
  for (const c of parsed.commands) {
    if (touchesSecrets(c, base, expand)) return ask("sensible");
    if (c.words[0] === "cd") base = moved(base, c.words[1]);
  }
  let allowed = true;
  for (const c of parsed.commands) {
    if (isRead(c)) continue;
    const rule = ruleOf(c);
    // « git push » pour toujours ne couvre pas `git push --receive-pack='…'`, qui lance une commande.
    if (rule && always.includes(rule) && !never(rule) && !(c.words[0] === "git" && c.words.some(gitRuns))) continue;
    allowed = false;
  }
  if (allowed) {
    const reads = parsed.commands.every(isRead);
    return { auto: true, why: reads ? "lecture" : "toujours", rules: [] };
  }
  // N'offre pour toujours que ce qui n'est pas déjà de la lecture.
  return { auto: false, why: "écriture", rules: offer.filter((k) => !parsed.commands.some((c) => isRead(c) && ruleOf(c) === k)) };
}

function isRead({ words }: Simple): boolean {
  const [program, ...args] = words;
  if (!program) return true;
  if (READ.has(program)) return true;
  return READ_SUB[program]?.(args) ?? false;
}

function touchesSecrets({ words, inputs }: Simple, base: string | undefined, expand?: (word: string) => string[]): boolean {
  return [...words.slice(1), ...inputs].some((word) => {
    if (secretVariable(word)) return true;
    // `~/Library/Caches/../Messages` vise ~/Library/Messages : on juge le chemin remis d'aplomb.
    const paths = [word, normalize(word)];
    if (base && !/^[~/-]/.test(word)) paths.push(normalize(`${base}/${word}`));
    return paths.some((w) => SENSITIVE.test(w) || hiddenGlob(w) || globReaches(w, expand));
  });
}

/** La commande fait lancer un programme de son choix par un programme qui, sinon, se contente de lire ou d'écrire. */
function runsProgram({ words: [program, ...args] }: Simple): boolean {
  if (program === "rg") return args.some((w) => /^--(pre|hostname-bin)(=|$)/.test(w));
  if (program === "sort") return args.some((w) => /^--compress-program/.test(w));
  if (program !== "git") return false;
  const sub = args.find((w) => !w.startsWith("-"));
  return args.some(gitRuns) || (sub === "grep" && args.some((w) => /^-[^-]*O|^--open-files-in-pager/.test(w)));
}

/** Le dossier après `cd target`, depuis `base` (le dossier de départ si rien avant). */
function moved(base: string | undefined, target: string | undefined): string {
  if (!target || target === "~") return "~";
  if (/^[~/]/.test(target)) return target;
  return `${base ?? "."}/${target}`;
}

/** `$OPENAI_API_KEY` : le shell de connexion relit ~/.zprofile, qui peut remettre les clés retirées de l'environnement. */
function secretVariable(word: string): boolean {
  return /\$[A-Za-z_]*(KEY|TOKEN|SECRET|PASS|CREDENTIAL)/i.test(word);
}

/** Un motif (`*`, `?`, `[…]`) qui désigne un chemin sensible une fois développé. `**` parcourrait tout : sensible. */
function globReaches(word: string, expand?: (word: string) => string[]): boolean {
  if (!/[*?[]/.test(word)) return false;
  if (word.includes("**")) return true;
  if (!expand) return false;
  try {
    return expand(word).some((path) => SENSITIVE.test(path));
  } catch {
    return true;
  }
}

/** `~/.*` ou `~/.s*` : un motif qui peut viser un dossier caché (.ssh…). */
function hiddenGlob(word: string): boolean {
  return /[*?[]/.test(word) && /(^|\/)\.[^/]*[*?[]/.test(word);
}

/**
 * Ce qu'on autoriserait pour toujours : le programme tel qu'il est écrit (`mkdir`, pas `/tmp/x/mkdir` réduit à
 * `mkdir`), avec sa sous-commande pour git, npm…
 */
export function ruleOf({ words }: Simple): string {
  const [program, ...args] = words;
  if (!program) return "";
  if (!WITH_SUB.has(program)) return program;
  const sub = args.find((w) => !w.startsWith("-"));
  return sub ? `${program} ${sub}` : program;
}

/**
 * Découpe la ligne en commandes simples (séparées par |, ||, &&, ; ou un retour à la ligne), en respectant les
 * guillemets. `ok: false` dès qu'une construction n'est pas comprise ou peut écrire sans le dire.
 */
export function parse(command: string): { ok: true; commands: Simple[] } | { ok: false } {
  const commands: Simple[] = [];
  let words: string[] = [];
  let inputs: string[] = [];
  let word = "";
  let inWord = false;
  /** Ce que le prochain mot désigne : la cible d'une redirection, ou un fichier lu. */
  let expect: "out" | "in" | null = null;
  const s = command;

  const endWord = (): boolean => {
    if (!inWord) return true;
    if (expect === "out") {
      if (word !== "/dev/null") return false;
    } else if (expect === "in") inputs.push(word);
    // Une variable posée devant la commande (VAR=x cmd) : comprise comme « complexe ».
    else if (words.length === 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) return false;
    else words.push(word);
    expect = null;
    word = "";
    inWord = false;
    return true;
  };
  const endCommand = (): boolean => {
    if (!endWord() || expect) return false;
    if (words.length || inputs.length) commands.push({ words, inputs });
    words = [];
    inputs = [];
    return true;
  };

  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end === -1) return { ok: false };
      word += s.slice(i + 1, end);
      inWord = true;
      i = end;
    } else if (c === '"') {
      let j = i + 1;
      for (; j < s.length && s[j] !== '"'; j++) {
        if (s[j] === "\\" && j + 1 < s.length) {
          word += s[++j];
          continue;
        }
        if (s[j] === "`" || (s[j] === "$" && s[j + 1] === "(")) return { ok: false };
        word += s[j];
      }
      if (j >= s.length) return { ok: false };
      inWord = true;
      i = j;
    } else if (c === "\\") {
      if (i + 1 < s.length && s[i + 1] !== "\n") word += s[i + 1];
      inWord = true;
      i++;
    } else if (c === " " || c === "\t") {
      if (!endWord()) return { ok: false };
    } else if (c === "\n" || c === ";") {
      if (!endCommand()) return { ok: false };
    } else if (c === "|" || c === "&") {
      const double = s[i + 1] === c;
      // Tâche de fond (&), &> et |& : refusées. && et || séparent deux commandes, | les enchaîne.
      if ((c === "&" && !double) || (c === "|" && s[i + 1] === "&")) return { ok: false };
      if (!endCommand()) return { ok: false };
      if (double) i++;
    } else if (c === ">" || c === "<") {
      // Un chiffre juste avant (2>, 1>) est le descripteur, pas un mot.
      if (inWord && /^\d$/.test(word)) {
        word = "";
        inWord = false;
      } else if (!endWord()) return { ok: false };
      if (c === "<") {
        if (s[i + 1] === "<" || s[i + 1] === "(" || s[i + 1] === ">") return { ok: false };
        expect = "in";
      } else {
        if (s[i + 1] === "(") return { ok: false };
        if (s[i + 1] === ">") i++;
        // 2>&1 : vers un autre descripteur, sans fichier.
        if (s[i + 1] === "&" && /\d/.test(s[i + 2] ?? "")) {
          i += 2;
          continue;
        }
        expect = "out";
      }
    } else if (c === "`" || c === "(" || c === ")" || c === "{" || c === "}") {
      return { ok: false };
    } else if (c === "$" && (s[i + 1] === "(" || s[i + 1] === "{" || s[i + 1] === "'" || s[i + 1] === '"')) {
      // $(…) lance une commande ; ${…} peut en contenir une ; $'\x2e' écrit un texte que le juge ne lit pas (« ~/$'\x2e'ssh »
      // vise ~/.ssh) : tous complexes.
      return { ok: false };
    } else {
      // ~ en tête de mot : le dossier personnel, gardé tel quel (le juge raisonne sur le texte).
      word += c;
      inWord = true;
    }
  }
  if (!endCommand()) return { ok: false };
  return { ok: true, commands };
}
