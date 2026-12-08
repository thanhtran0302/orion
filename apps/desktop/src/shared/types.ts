/** Contrat entre le processus principal (qui parle au serveur) et l'interface. */
import type { CostModel, ModelPrice } from "./prices";
import type { View, ViewItem } from "./views";
import type { MailAction, MailActionKind, MailRef, MailResult, MailThread } from "./mailDirect";
import type { AgendaWeekResult } from "./agendaWeek";
import type { Library, LibraryOwner } from "./library";
import type { TeamExportPreview, TeamFile, TeamWarning } from "./teamFile";

/** Le serveur d'Orion, connu en se connectant avec son compte. Sans clé (`hasToken` faux) : la page de connexion. */
export type Settings = {
  url: string;
  hasToken: boolean;
  /** `account` : avec un compte Orion. `server` : avec l'adresse de son serveur et la clé de Hermes. */
  mode?: "account" | "server";
  /** L'e-mail du compte. */
  email?: string;
  /** Pourquoi cet appareil n'est plus connecté (« Cet appareil a été déconnecté. ») : affiché sur la page de connexion. */
  notice?: string;
};

/**
 * Une étape de la connexion qui n'a pas abouti. `code` : celui du contrat (`invalid_code`, `rate_limited`,
 * `server_pending`…), ou `outdated` (serveur pas à jour), `unreachable` (hors ligne, service injoignable).
 * `message` s'affiche tel quel ; `retryAfter` : dans combien de secondes réessayer.
 */
export type AccountFailure = { ok: false; code: string; message: string; retryAfter?: number };

/** « Recevoir un code » : le code est parti, il vaut jusqu'à `expiresAt`. */
export type CodeResult = { ok: true; expiresAt: number } | AccountFailure;

/** Le code vérifié et cet appareil inscrit sur ton serveur : les nouveaux réglages. */
export type SignInResult = { ok: true; settings: Settings } | AccountFailure;

/** Un appareil connecté à ton serveur. `current` : celui-ci. */
export type ConnectedDevice = {
  id: string;
  name: string;
  /** `null` : une clé créée sur le serveur, à la main. */
  platform: "mac" | "ios" | "web" | null;
  createdAt: number;
  lastSeenAt: number;
  current: boolean;
};

/** Préférences de l'utilisateur, sans rien de technique (le serveur reste dans `Settings`). */
export type Preferences = {
  /** Comment les agents l'appellent (vide : pas de prénom). */
  name: string;
  /** Les agents le tutoient ou le vouvoient. */
  address: "tu" | "vous";
  theme: "system" | "light" | "dark";
  textSize: "normal" | "large" | "larger";
  /** Notification macOS quand une réponse est prête et qu'Orion n'est pas au premier plan. */
  notify: boolean;
  /** Modèle des estimations de coût : celui du serveur, ou un modèle choisi à la main (sans page pour le choisir). */
  costModel: CostModel;
  /** La limite d'utilisation de la semaine, en dollars : 100 % de la jauge « Utilisation ». */
  weeklyLimit: number;
  /**
   * Le fuseau de l'utilisateur (« Europe/Paris »), le même sur ses appareils : celui où ses routines se lisent. Le
   * premier appareil y met le sien ; un appareil passé dans un autre fuseau propose de le changer.
   */
  timeZone?: string;
  /** Les voyages déjà demandés (« Europe/Paris>America/Toronto ») : la question ne revient pas. Sur cet appareil. */
  zoneAsked?: string[];
  /** Le brief du matin (apps/sync/src/brief.ts), le même sur ses appareils. Absent : jamais réglé, donc coupé. */
  brief?: BriefPrefs;
  /** « Parler à Orion » d'un geste (bouton Action, Siri, raccourci du Mac) : sur cet appareil, jamais synchronisé. */
  talk?: TalkPrefs;
  /** Mac : le raccourci clavier global « Parler à Orion ». Sur ce Mac seulement. Absent : coupé. */
  talkShortcut?: TalkShortcut;
  /**
   * L'import de la mémoire d'un autre assistant (ticket #43) : la carte d'accueil écartée (« Plus tard »), ou l'import
   * fait, depuis quel assistant. Le même sur ses appareils : la carte ne revient sur aucun. Absent : jamais proposé.
   */
  memoryImport?: { state: "dismissed" | "done"; at: number; source?: string };
  /** Ce qui part sans te demander (ticket 42), le même sur ses appareils. Absent : jamais réglé, donc coupé. */
  sends?: SendsPrefs;
  /**
   * « Apprendre de mes conversations, la nuit » (ticket #11, apps/sync/src/facts.ts), le même sur ses appareils. Absent :
   * allumé dès que le brief du matin l'est ; `false` : coupé.
   */
  dream?: boolean;
  /**
   * « Prépare les brouillons tout seul » (ticket #10, apps/sync/src/drafts.ts), le même sur ses appareils : un brouillon de
   * réponse prêt sous les mails importants qui en attendent une. Absent : coupé.
   */
  briefDrafts?: boolean;
  /**
   * « Remplir le cerveau avec mes mails » (ticket #25, phase 2, apps/sync/src/brainMail.ts), le même sur ses appareils :
   * chaque nuit, les mails importants du jour et ceux qu'il a envoyés mettent à jour les pages du cerveau. Absent : coupé.
   */
  brainMail?: boolean;
  /** La vitesse de la voix qui lit les réponses (ticket 23). Sur cet appareil, comme le thème. Absent : normale. */
  speechRate?: SpeechRate;
};

export type SpeechRate = "slow" | "normal" | "fast";

/**
 * Le feu vert intelligent (ticket 42) : `auto`, laisser partir ce que tu as demandé toi-même, avec tes mots ;
 * `offeredAt` : la fenêtre « Avant que ça parte » l'a déjà proposé (une fois).
 */
export type SendsPrefs = { auto: boolean; offeredAt?: number };

/** Les réglages du brief du matin : allumé, l'heure de la notification (« 08:00 »), et ce qui compte pour l'utilisateur. */
export type BriefPrefs = { enabled: boolean; at: string; focus: string };

/** « Parler à Orion » (shared/talk.ts) : à qui parle le geste (Orion par défaut), et si le message part quand on se tait. */
export type TalkPrefs = { agentId: string; autoSend: boolean };
/** Les trois raccourcis du Mac au choix : ⌃⌥Espace sert aussi à changer de clavier sur macOS. */
export type TalkKey = "ctrl-opt-space" | "ctrl-shift-space" | "opt-shift-space";
export type TalkShortcut = { enabled: boolean; key: TalkKey };
/**
 * Une demande « Parler à Orion » pour l'interface : la conversation de cet agent s'ouvre, micro ouvert (iOS) ou curseur
 * dans le champ (Mac). `note` : l'agent demandé n'existe plus, c'est Orion qui écoute.
 */
export type TalkRequest = { agentId: string; autoSend: boolean; note?: string };

export type ConnectionStatus =
  | { state: "unconfigured" }
  | { state: "checking" }
  | { state: "ok"; version?: string }
  | { state: "error"; error: string };

/** Mises à jour automatiques de l'app empaquetée. `unsupported` : en développement. */
export type UpdateStatus =
  | { state: "unsupported" }
  | { state: "idle"; checkedAt?: number }
  | { state: "checking" }
  | { state: "downloading"; version: string; percent: number }
  | { state: "ready"; version: string }
  | { state: "error"; error: string };

/**
 * Ce que macOS a fait de la dernière notification d'Orion. `unknown` : aucune envoyée encore.
 * `blocked` : refusée (notifications désactivées pour Orion, ou app non signée, comme en développement).
 */
export type NotificationStatus = { state: "unknown" } | { state: "ok"; at: number } | { state: "blocked"; error: string; at: number };

/**
 * Synchronisation avec les autres appareils, par le service Orion du serveur (`sync.ts`, `apps/sync`).
 * `off` : serveur pas encore configuré ; `absent` : le serveur n'a pas le service de synchro.
 */
/**
 * `heard` : le dernier signe du service sur le flux de la synchro (une trame, ou « : keepalive » toutes les 15 s).
 * `lost` : il se tait depuis plus de 40 s, l'app s'y reconnecte (la bande « Connexion à ton serveur perdue »).
 */
export type SyncStatus =
  | { state: "off" }
  | { state: "absent" }
  | { state: "syncing" }
  | { state: "ok"; at: number; heard?: number; lost?: true }
  | { state: "error"; error: string; heard?: number; lost?: true };

/**
 * L'écran des agents : l'ordinateur sur lequel ils naviguent, servi par le service du serveur (`screen.ts`).
 * `control` : qui a la main, l'agent, toi (cet appareil), ou un autre appareil.
 */
export type ScreenState = { running: boolean; control: "agent" | "you" | "other"; blocker: string | null };

/** De quoi afficher l'écran : l'adresse du flux, avec un ticket à usage unique (30 s), et le spectateur de cet appareil. */
export type ScreenWatch = { url: string; viewer: string; state: ScreenState };

/**
 * Le terminal du Mac pour les agents (main/mac.ts, apps/sync/src/mac.ts). Tout reste sur le Mac : rien n'est
 * synchronisé, et l'iPhone n'en a pas.
 */
export type MacAccess = {
  /** « Les agents peuvent utiliser ce Mac ». */
  enabled: boolean;
  /** `read` : la lecture passe seule, le reste demande ton feu vert ; `ask` : tout demande ton feu vert. */
  level: "read" | "ask";
  /** Ce que tu as autorisé pour toujours : un programme (`mkdir`), ou avec sa sous-commande (`git commit`). */
  always: string[];
};

/** Une commande d'agent qui attend ton feu vert sur le Mac. */
export type MacRequest = {
  id: string;
  command: string;
  cwd?: string;
  /** Pourquoi l'agent la lance, en une phrase. */
  reason?: string;
  /** Pourquoi elle demande ton feu vert. */
  why: "écriture" | "sensible" | "complexe" | "tout demander";
  /** Ce qu'on peut autoriser pour toujours avec elle (vide : seulement une fois). */
  rules: string[];
  /** L'agent qui la demande, quand on le retrouve (sa réponse en cours utilise l'outil). */
  agent?: { name: string; conversationId: string };
  expiresAt: number;
};

/** Une commande passée dans le journal. */
export type MacEntry = {
  at: number;
  command: string;
  cwd?: string;
  decision: "lecture" | "toujours" | "une fois" | "refusée" | "sans réponse" | "erreur";
  exitCode?: number | null;
  agent?: string;
};

export type MacState = {
  access: MacAccess;
  /** Le service du serveur sait relayer les commandes des agents (fonction « mac »). */
  available: boolean;
  /** Le Mac attend les commandes en ce moment. */
  connected: boolean;
  pending: MacRequest[];
  journal: MacEntry[];
};

export type MacChoice = "once" | "always" | "deny";

/**
 * Les données de l'appareil que les agents peuvent lire, une fois autorisées (main/deviceAccess.ts,
 * apps/sync/src/device.ts) : sur le Mac comme sur l'iPhone. Tout reste sur l'appareil : rien n'est synchronisé, et
 * chaque appareil a ses propres autorisations.
 */
export const DEVICE_KINDS = ["location", "contacts", "calendar", "reminders", "photos", "files", "notes", "messages", "calls", "codes"] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

/**
 * Ce que macOS ou iOS permet à Orion : `limited` pour une partie seulement (les photos choisies), `unsupported` quand
 * cet appareil ne le permet à aucune app (les Notes sur iOS) ou qu'il manque un morceau d'Orion.
 */
export type DevicePermission = "granted" | "limited" | "denied" | "not_determined" | "unsupported";

export type DeviceKindState = {
  kind: DeviceKind;
  /** L'interrupteur d'Orion : les agents peuvent lire ces données. */
  enabled: boolean;
  permission: DevicePermission;
};

/** Un dossier que tu partages avec tes agents (« Fichiers ») : seulement eux, et ce qu'ils contiennent. */
export type DeviceFolder = { id: string; name: string; /** Sur le Mac : son chemin, pour le reconnaître. */ path?: string };

/** Ce qu'un agent a lu, dans le journal de l'appareil. */
export type DeviceEntry = { at: number; kind: DeviceKind; summary: string; ok: boolean; agent?: string };

export type DeviceAccessState = {
  /** Le service du serveur sait relayer les demandes des agents (fonction « device »). */
  available: boolean;
  /** Les agents peuvent aussi y ajouter, modifier ou supprimer, après ton accord (fonction « device-write », ticket 13). */
  changes?: boolean;
  /** L'appareil attend les demandes en ce moment. */
  connected: boolean;
  kinds: DeviceKindState[];
  folders: DeviceFolder[];
  journal: DeviceEntry[];
  /** Les codes de connexion (ticket #41), là où ils se lisent (le Mac) ; `mailAvailable` : le service lit Gmail (« codes-mail »). */
  codes?: LoginCodePrefs & { mailAvailable: boolean };
};

/**
 * Les codes de connexion (ticket #41), sur cet appareil : `mail`, les chercher aussi dans les mails reçus (Gmail, par le
 * service) ; `never`, « Ne jamais lire les codes de… », des sites (leboncoin.fr) qui s'ajoutent aux refus d'Orion.
 */
export type LoginCodePrefs = { mail: boolean; never: string[] };

/** « Les agents peuvent utiliser <navigateur> sur ce Mac » (ticket #14, browserControl.ts). */
export type BrowserAccess = {
  enabled: boolean;
  /** L'utilisateur a dit « Autoriser » dans la fenêtre de macOS, une fois. */
  consented: boolean;
};

/** Une action d'un agent dans le navigateur du Mac. */
export type BrowserEntry = {
  at: number;
  agent?: string;
  /** Le site de la page (www.leboncoin.fr). */
  site?: string;
  /** L'action de Hermes (browser_navigate, browser_click…). */
  action: string;
  ok: boolean;
  /** Pourquoi elle a été refusée (secret_field, blocked_url, user_control…). */
  code?: string;
};

export type BrowserState = {
  access: BrowserAccess;
  /** Le service du serveur sait confier le navigateur au Mac (fonction « browser »). */
  available: boolean;
  /** Le Mac attend les commandes en ce moment. */
  connected: boolean;
  /** Le navigateur des agents : celui par défaut, s'il se pilote. */
  browser?: { id: string; name: string };
  /** Le navigateur par défaut, quand il ne se pilote pas (Safari). */
  unsupportedDefault?: string;
  /** `not_enabled` : la case de chrome://inspect n'est pas cochée ; `closed` : le navigateur est fermé ; `missing` : aucun. */
  status: "ready" | "not_enabled" | "closed" | "missing";
  /** Le navigateur a autorisé Orion (« Autoriser »), et la connexion tient. */
  authorized: boolean;
  /** Orion attend que l'utilisateur clique sur « Autoriser » dans le navigateur. */
  authorizing: boolean;
  /** L'utilisateur a pris la main : les commandes des agents sont refusées. */
  userControl: boolean;
  /** L'agent qui navigue en ce moment (une commande depuis moins de 15 s). */
  active?: { agent: string; conversationId: string; site?: string };
  journal: BrowserEntry[];
};

export type TestResult =
  | { ok: true; version?: string; toolsets: string[] }
  | { ok: false; error: string };

// ---------------------------------------------------------------- Agents

export const AGENT_COLORS = ["violet", "blue", "orange", "green", "pink", "amber"] as const;
export type AgentColor = (typeof AGENT_COLORS)[number];

/** Identifiant fixe de l'agent maître. */
export const MASTER_ID = "orion";

/**
 * Profil Hermes dédié, sur le serveur : l'agent a sa propre mémoire, ses skills, ses outils et son ordinateur.
 * Sa clé reste chiffrée dans le processus principal et ne revient jamais vers l'interface.
 */
export type AgentEngine = { profile: string };

export type Agent = {
  id: string;
  name: string;
  /** Une ligne : à quoi sert l'agent. */
  role: string;
  /** Sa mission et sa façon de travailler, envoyées avec chaque tâche. */
  instructions: string;
  color: AgentColor;
  /** L'agent maître (Orion) : il peut tout faire, ne se supprime pas. */
  master?: boolean;
  /**
   * Son navigateur : `mac`, celui du Mac de l'utilisateur quand il est joignable (browserControl.ts), sinon celui du
   * serveur. Absent : `mac` pour Orion, `server` pour les autres.
   */
  browser?: "server" | "mac";
  /** Sans moteur, l'agent tourne sur l'agent Hermes par défaut du serveur, partagé avec les autres. */
  engine?: AgentEngine;
  /** Épinglé en haut de la liste, depuis cette date : les épinglés se rangent dans cet ordre. Orion l'est toujours. */
  pinnedAt?: number;
  /** Ses savoir-faire : les noms de ceux de la bibliothèque du serveur qu'il a reçus (fonction « skills », skills.ts). */
  skills?: string[];
  /** Ce qu'il peut faire sans te demander (ticket 7, fonction « trust » du serveur). Absent : « Lire sans demander ». */
  trust?: TrustLevel;
  /** Sa voix sur tes appareils (ticket 23), synchronisée. Absent : la voix française par défaut, rien lu tout seul. */
  voice?: AgentVoice;
  /** Venu d'une équipe (ticket 18) : son identifiant, sa version, et la clé de l'agent dans le fichier. Gardé au partage. */
  template?: { id: string; release: string; key: string };
  createdAt: number;
  updatedAt: number;
};

/**
 * La voix d'un agent (ticket 23) : `name` et `language`, ceux d'une voix de l'appareil où elle a été choisie (« Thomas »,
 * « Audrey (améliorée) », `fr-FR`) ; un appareil qui ne l'a pas prend la même voix d'une autre qualité, sinon la voix
 * française par défaut (shared/speech.ts, `pickVoice`). `speakReplies` : ses réponses se lisent toutes seules, sur
 * l'appareil au premier plan où la conversation est ouverte.
 */
export type AgentVoice = { name?: string; language?: string; speakReplies?: boolean };

export type AgentInput = Pick<Agent, "name" | "role" | "instructions" | "color"> & {
  /** Profil dédié (absent ou nom vide : l'agent Hermes par défaut). Sans `key`, on garde la clé enregistrée pour ce profil. */
  engine?: AgentEngine & { key?: string };
  /** Son navigateur (absent : inchangé). */
  browser?: Agent["browser"];
  /** Ses savoir-faire (absent : inchangés). */
  skills?: string[];
  /** Sa voix (absent : inchangée ; vide : la voix par défaut, rien lu tout seul). */
  voice?: AgentVoice;
};

/** Les deux mémoires d'un agent sur le serveur : ses notes (`memory`) et ce qu'il sait de l'utilisateur (`user`). */
export type MemoryTarget = "memory" | "user";

export type AgentMemory = {
  memory: string[];
  user: string[];
  /**
   * D'où vient cette mémoire : `general`, celle de Hermes (fiche d'Orion, contexte de tous) ; `profile`, celle du
   * profil dédié de l'agent ; `agent`, la mémoire propre d'un agent sans profil, gardée par Orion sur le Mac.
   */
  kind: "general" | "profile" | "agent";
  /** Taille maximale de chaque mémoire, en caractères. */
  limits: Record<MemoryTarget, number>;
  /**
   * Ticket #19. Mémoire propre (`agent`) : chaque souvenir, daté, avec qui l'a ajouté, et l'historique. Mémoire de Hermes
   * avec la fonction `memory-journal` du service : les souvenirs vivants et l'historique tenu par le service.
   */
  entries?: MemoryEntry[];
  journal?: MemoryJournalRow[];
  /**
   * L'essentiel, ce que l'agent relit à chaque message (octets UTF-8) : `ids`, les souvenirs qui y tiennent ; `search`,
   * le reste se cherche avec l'outil memory_search (sinon il n'est pas lu).
   */
  essential?: { used: number; budget: number; ids: string[]; search: boolean };
};

export type MemoryChange = { action: "add" | "remove"; target: MemoryTarget; text: string };

// Voir ce que tes agents retiennent, le corriger et l'annuler (ticket #19, shared/agentMemory.ts, main/agentMemory.ts).

/**
 * Qui a fait un changement de mémoire. `elsewhere` : sur un autre appareil, avec une app d'avant l'historique.
 * `legacy` : un souvenir déjà là avant l'historique (on ne sait ni qui ni quand).
 */
export type MemoryAuthor = {
  kind: "agent" | "user" | "expiry" | "import";
  agentId?: string;
  conversationId?: string;
  messageId?: string;
  elsewhere?: true;
  legacy?: true;
  /** Mémoire de Hermes : ajouté ou corrigé par le rêve de nuit (« appris la nuit », ticket #11). */
  night?: true;
};

/** Un souvenir. Oublié = barré (`struckAt`), jamais effacé tout de suite. */
export type MemoryEntry = {
  /** "mem_" + 10 caractères. */
  id: string;
  target: MemoryTarget;
  /** 400 caractères au plus. */
  text: string;
  createdAt: number;
  by: MemoryAuthor;
  updatedAt?: number;
  /** "AAAA-MM-JJ" : n'est plus envoyé à l'agent après ce jour. */
  until?: string;
  /** « Toujours s'en souvenir » : choisi par l'utilisateur, l'agent ne peut pas le changer. */
  pinned?: boolean;
  struckAt?: number;
  struckBy?: MemoryAuthor;
  /** Remplacé par ce souvenir (« Mis à jour »). */
  replacedBy?: string;
  /** Retiré par l'utilisateur : un agent ne peut plus le remettre. */
  denied?: boolean;
};

/**
 * Une ligne de l'historique. `dated` : la date de fin changée (`before`, `after` : les dates) ; `reverted` : défait parce
 * que la tâche a été arrêtée (mémoire de Hermes) ; `replacedId` (`updated`) : le souvenir remplacé.
 */
export type MemoryJournalRow = {
  id: string;
  at: number;
  entryId: string;
  action: "added" | "updated" | "struck" | "restored" | "expired" | "pinned" | "unpinned" | "edited" | "dated" | "reverted";
  target?: MemoryTarget;
  before?: string;
  after?: string;
  by: MemoryAuthor;
  replacedId?: string;
  /** Cette ligne annule celle-ci. */
  undoOf?: string;
  /** Mémoire de Hermes : la ligne a été annulée (le service le note sur elle). */
  undoneAt?: number;
};

/**
 * Ce que montre la ligne sous une réponse. `refused` : `reason` dit pourquoi (trop d'oublis d'un coup, un secret, un
 * souvenir punaisé, sa mémoire est pleine) ; `denied` : l'utilisateur l'avait retiré ; `dropped` : rien trouvé à oublier
 * (pas montré) ; `stopped` : la tâche n'est pas allée au bout, rien n'a été retenu (`kept` : mémoire de Hermes, un
 * autre run du même profil tournait, ses changements sont gardés).
 */
export type MemoryNoteItem = {
  action: "added" | "updated" | "struck" | "refused" | "denied" | "dropped" | "stopped";
  text: string;
  before?: string;
  journalId?: string;
  reason?: "many" | "secret" | "pinned" | "full" | "kept";
};

// Importer sa mémoire de ChatGPT, Claude ou Grok (ticket #43, shared/memoryImport.ts, main/memoryImport.ts).

/** L'ancien assistant d'où vient la réponse collée. */
export type ImportSource = "chatgpt" | "claude" | "grok" | "other";

/**
 * Pourquoi un souvenir est mis de côté (décoché d'office) ou jamais gardé (`secret`, `refused`) : déjà connu, peut-être
 * dépassé, santé (à toi de choisir), plus de place, trop vague, contredit par un plus récent, ou qui ressemble à une
 * consigne plutôt qu'à un souvenir.
 */
export type ImportReason = "secret" | "known" | "old" | "health" | "room" | "refused" | "vague" | "contradiction" | "doubtful";

/**
 * Un souvenir lu dans la réponse collée : une ligne, avec sa catégorie (« travail », « autre »…) et quand l'ancien
 * assistant l'a appris (« 2025-03 », ou « 2025 »). `target` : où il va s'il est coché (`skip` : jamais gardé, sans case).
 * `secret` : ce qu'il contenait (« un numéro de carte ») ; son texte est alors masqué, et il ne quitte jamais l'appareil.
 */
export type ImportedFact = {
  id: string;
  text: string;
  category: string;
  learned?: string;
  target: MemoryTarget | "skip";
  reason?: ImportReason;
  checked: boolean;
  secret?: string;
};

/**
 * Le tri d'une réponse collée : les souvenirs, la mémoire actuelle et ses plafonds, qui a trié (`orion` : une tâche du
 * modèle ; `rules` : les règles seules, quand elle a échoué), et si le reste peut aller dans les documents.
 */
export type ImportSort = {
  facts: ImportedFact[];
  current: Record<MemoryTarget, string[]>;
  limits: Record<MemoryTarget, number>;
  sortedBy: "orion" | "rules";
  documents: boolean;
};

/**
 * Ce que « Ajouter » a fait : les souvenirs ajoutés (relus, tels quels), ceux que la mémoire a refusés (leur `id`),
 * ceux que l'agent a mal recopiés (le texte demandé), les lignes collées que la mémoire avait prises d'elle-même pendant
 * le tri et qui ont été retirées, et le document du reste.
 */
export type ImportResult = {
  added: { target: MemoryTarget; text: string }[];
  refused: string[];
  missing: string[];
  intruders: number;
  document?: { id: string; name: string };
};

/** Pour « Tester » un profil avant d'enregistrer. Sans `key`, la clé enregistrée pour ce profil. */
export type ProfileTestInput = { profile: string; key?: string };

// ---------------------------------------------------------------- Conversations

export type ToolActivity = {
  id: string;
  tool: string;
  preview?: string;
  /** `unknown` : la réponse s'est arrêtée (Stop, coupure, échec) avant que l'étape dise son résultat. */
  status: "running" | "done" | "error" | "unknown";
  durationS?: number;
};

export type ApprovalChoice = "once" | "session" | "always" | "deny";

export type Approval = {
  id: string;
  requestId?: string;
  generation?: number;
  /** Ce que l'agent veut faire, tel que le serveur le décrit. */
  detail: string;
  /** Les réponses que le serveur accepte pour cette demande (absent : toutes). */
  choices?: ApprovalChoice[];
  /** `settled` : réglée ailleurs (vue puis disparue chez Hermes sans réponse d'ici), la réponse n'est pas connue. */
  state: "pending" | "sending" | "answered" | "failed" | "settled";
  answer?: ApprovalChoice;
  error?: string;
  /** Réglée depuis l'écran verrouillé d'un iPhone ou d'un iPad (ticket 8), et lequel : « Feu vert donné depuis l'iPhone ». */
  via?: "lockscreen";
  deviceName?: string;
  /**
   * Réglée par le service sans te déranger (ticket 7) : le niveau de l'agent (`trust`) ou une de tes autorisations
   * (`grant`) ; `label` : le nom du niveau ou de l'autorisation (« Autorisé seul · Lire sans demander »).
   */
  by?: "trust" | "grant";
  rule?: string;
  label?: string;
};

/**
 * Une réponse donnée par le service (enregistrement `answer`, écrit par lui seul) à une demande de Hermes : depuis le
 * bouton d'une notification (`via: "lockscreen"`, apps/sync/src/actions.ts). L'appareil qui a la réponse règle sa carte.
 * `choice` : `once` ou `deny` pour un feu vert, le libellé brut ou le texte pour une question.
 */
export type ServiceAnswer = {
  messageId: string;
  requestId: string;
  generation?: number;
  choice: string;
  by: string;
  device?: string;
  deviceName?: string;
  via?: "lockscreen";
  /** Une réponse du service lui-même (ticket 7, `by: "trust"` ou `"grant"`) : la règle, et ce que la ligne en dit. */
  rule?: string;
  label?: string;
  at: number;
};

/**
 * Question de l'agent pendant sa tâche (outil clarify de Hermes), qui attend ta réponse : un choix parmi 4 au plus
 * (le premier est son conseil), plusieurs avec `multiple`, ou une réponse libre. `closed` : elle n'attend plus
 * (réponse donnée ailleurs, délai passé, tâche finie).
 */
export type Question = {
  id: string;
  requestId?: string;
  generation?: number;
  question: string;
  choices: string[];
  multiple?: boolean;
  state: "pending" | "sending" | "answered" | "failed" | "closed";
  /** Ta réponse, telle qu'affichée (plusieurs choix : séparés par des virgules). */
  answer?: string;
  error?: string;
  /** Répondue depuis l'écran verrouillé d'un iPhone ou d'un iPad, et lequel. */
  via?: "lockscreen";
  deviceName?: string;
};

/** Réponse à une question : un choix ou un texte libre, ou plusieurs choix (`multiple`). */
export type QuestionAnswer = string | string[];

export type Usage = { input?: number; output?: number; cacheRead?: number };

/**
 * Une réponse en échec parce que tous les moteurs étaient saturés (ticket 21, shared/busy.ts), que son message va
 * renvoyer seul. `attempt` : les échecs jusqu'ici, le premier à `since`. `next` : l'heure du prochain essai (absent
 * pendant un essai). `device` : qui relance, l'appareil qui a mené la réponse ou `orion-sync` (un groupe mené par le
 * service). `end` : plus d'essai, trop longtemps saturé (`gaveUp`) ou arrêté (`cancelled` : « Annuler », un nouveau
 * message).
 */
export type BusyRetry = { since: number; attempt: number; next?: number; device?: string; end?: "gaveUp" | "cancelled" };

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  /** Agent qui répond (messages « assistant »). */
  agentId?: string;
  text: string;
  createdAt: number;
  runId?: string;
  /** Profil Hermes qui exécute le run (absent : l'agent par défaut). Gardé pour l'arrêter ou le reprendre au bon endroit. */
  profile?: string;
  /** La réponse navigue dans le navigateur du Mac (browserControl.ts), pas dans celui du serveur. */
  browserOnMac?: true;
  /** « passed » : dans un groupe, l'agent n'avait rien à ajouter (message masqué). */
  status?: "running" | "done" | "error" | "stopped" | "passed";
  /** Petite phrase d'avancement envoyée par l'agent pendant qu'il travaille. */
  interim?: string;
  tools?: ToolActivity[];
  approvals?: Approval[];
  questions?: Question[];
  error?: string;
  usage?: Usage;
  durationMs?: number;
  /**
   * Le moteur habituel de l'agent était saturé : un moteur de secours a fait la réponse (main/engines.ts, ou le
   * service pour un groupe). L'app l'écrit sous la bulle, sans jamais nommer de modèle ni de fournisseur.
   */
  relayed?: true;
  /** Tous les moteurs étaient saturés (ticket 21, shared/busy.ts) : le message repart tout seul, plus tard. */
  busy?: BusyRetry;
  /** Messages de l'utilisateur : fichiers et images joints. */
  attachments?: Attachment[];
  /** Messages de l'utilisateur : dicté (message vocal, iOS) puis transcrit sur l'appareil. La durée de l'enregistrement. */
  voice?: VoiceNote;
  /**
   * Message envoyé pendant qu'un agent travaillait : transmis tout de suite à l'agent (« steered »),
   * ou en attente de la fin de sa tâche (« queued »).
   */
  delivery?: "steered" | "queued";
  /**
   * Message de l'utilisateur pas encore parti, faute de réseau (main/outbox.ts, ticket #15) : il attend ici et part
   * seul au retour du réseau (« waiting »), ou ne partira plus sans toi (« failed » : « Pas envoyé · Réessayer »).
   * Il reste sur cet appareil tant qu'il attend : les autres ne le voient qu'une fois parti.
   */
  outbox?: "waiting" | "failed";
  /**
   * Groupe en mode libre, message sans @mention : le groupe décide qui répond (« choosing »), puis le dit
   * (`agentIds`, du plus concerné au moins concerné, et pourquoi en une phrase). Vide : personne n'a besoin de
   * répondre. `lead` : à plusieurs, celui qui rédige la réponse du groupe après la concertation.
   */
  triage?: { state: "choosing" } | { state: "done"; agentIds: string[]; why?: string; lead?: string };
  /**
   * Groupe mené par le serveur : ce message était une consigne (« stop @Léa », « reprends @Léa », « stop »), appliquée
   * par le service au lieu d'aller aux agents (apps/sync/src/holds.ts). `kept` : le message répond à un membre en pause,
   * le service le lui garde pour son retour ; `first` : la première fois de cette pause (l'app dit comment le faire revenir).
   */
  hold?: { action: "held" | "released" | "stopped" | "kept"; agentIds: string[]; first?: true };
  /**
   * Conversation directe : un autre agent est clairement mieux placé pour ce message (Jev, par Orion Sync). L'app le
   * propose sous le message (« C'est plutôt pour Gabrielle »), l'agent de la conversation répond quand même. `used` :
   * l'utilisateur lui a posé la question.
   */
  hint?: { agentId: string; used?: boolean };
  /** Ce que l'agent attend (bloc ```orion-wait```), tel que le service le surveille (apps/sync/src/waits.ts). */
  waits?: WaitState[];
  /** Messages de l'utilisateur : la réponse d'un agent (ou le passage) auquel il répond. */
  replyTo?: ReplyTo;
  /**
   * Groupe, tour mené par le service du serveur (`apps/sync/src/groups.ts`) : les apports des autres membres, en
   * privé, avant cette réponse unique. L'interface les montre repliés.
   */
  deliberation?: Contribution[];
  /** Réponse menée par le service du serveur, pas par un appareil : c'est lui qui l'arrête et transmet les feux verts. */
  onServer?: boolean;
  /** Sous-tâches lancées en arrière-plan pendant cette réponse : elles continuent après elle. */
  delegations?: Delegation[];
  /** Les missions que l'agent a confiées dans cette réponse (bloc ```orion-mission```), tenues par le service. */
  missions?: Mission[];
  /** La bulle du demandeur en tête du fil d'une mission : ce qu'il confie, et à qui. */
  handoff?: { missionId: string; to: string };
  /**
   * Écrit par le service du serveur (apps/sync/src/crons.ts) : le résultat d'une tâche planifiée que l'agent a créée
   * dans cette conversation (un rappel, un résumé du matin). Sa session ne l'a pas vu : il le reçoit avec le message
   * suivant de l'utilisateur.
   */
  reminder?: {
    jobId: string;
    name: string;
    /** La routine (`Routine.key`), pour ouvrir sa fiche. */
    key?: string;
    /**
     * Absent : un résultat. `failed` : le passage n'a pas abouti (une bulle). `recovered` (rétablie après un échec),
     * `missed` (passages manqués), `quiet` (« Lancer maintenant » sans rien à dire), `limited` (une routine sur
     * événement qui attend l'heure suivante ou le lendemain) et `paused` (mise en pause toute seule) : une ligne
     * discrète, pas une bulle.
     */
    outcome?: "failed" | "recovered" | "missed" | "quiet" | "limited" | "paused";
    /** Un rappel : « Fait » touché sur ce passage, quand (écrit par le service, apps/sync/src/reminders.ts). */
    done?: number;
    /** Un rappel : « Plus tard », quand il revient, et le rappel unique qui le ramène (`Routine.key`). */
    later?: { at: number; key: string };
  };
  /**
   * Un passage d'une routine sur événement (apps/sync/src/triggers.ts) : la ligne au-dessus du résultat (« Un mail de
   * ecole.fr est arrivé (« Sortie », 9 h 12) »). `count` : ce qui est arrivé ensemble.
   */
  fired?: { kind: RoutineTrigger["kind"]; text: string; count: number };
  /** Écrit par le service : les routines que l'agent a créées, modifiées ou supprimées dans cette réponse (la carte). */
  routines?: RoutineChange[];
  /**
   * Ce que la réponse a vraiment changé dans la mémoire propre de l'agent (ticket #19), écrit à la fin du tour. Sans lui
   * (vieux messages, appareil en retard), l'interface retombe sur le bloc ```orion-memory```.
   */
  memoryNotes?: MemoryNoteItem[];
  /** Les réactions posées sur ce message, sans rien écrire (shared/reactions.ts) : une par auteur. */
  reactions?: Reaction[];
};

/**
 * Une réaction sur un message (shared/reactions.ts). `from: "user"` : la tienne, sur la réponse d'un agent ; l'agent
 * l'apprend avec ton message suivant. `from: "agent"` : celle d'un agent sur ton message (`agentId`, absent pour
 * l'assistant d'une conversation libre). `auto` : il a réagi au lieu de répondre (un « merci »), sans travailler ; il
 * lira ce message avec le suivant.
 */
export type Reaction = { emoji: string; from: "user" | "agent"; agentId?: string; at: number; auto?: true };

/**
 * Les pauses des groupes (« stop @Léa », ticket 16), telles que l'interface les lit : les membres en pause de chaque
 * groupe, du plus ancien au plus récent. `available` : le service sait mettre en pause et faire revenir d'un bouton
 * (fonction « holds »).
 */
export type GroupHolds = { available: boolean; paused: Record<string, string[]> };

// ---------------------------------------------------------------- Routines

/** Quand une routine passe : une expression cron (5 champs), un intervalle, ou une fois (ISO, avec son décalage). */
export type RoutineSchedule = { kind: "cron"; expr: string } | { kind: "interval"; minutes: number } | { kind: "once"; at: string };

/**
 * Une tâche planifiée d'un agent, tenue par le service du serveur (apps/sync/src/routines.ts) et synchronisée : on la
 * voit, on la modifie, on la met en pause depuis la page Routines et depuis la carte d'une réponse.
 */
export type Routine = {
  /** `<profil>:<tâche>` : son identifiant ici. Jamais affiché. */
  key: string;
  jobId: string;
  name: string;
  /** Ce que l'agent fait. Absent pour un rappel simple (`reminder`) ou une tâche technique. */
  prompt?: string;
  /** Un rappel simple : le message que l'agent transmet, tel quel. */
  reminder?: string;
  schedule: RoutineSchedule | null;
  /** Le fuseau où les heures se lisent (celui de l'utilisateur). null : celui du serveur. */
  timeZone: string | null;
  state: "scheduled" | "paused" | "completed";
  /** Un script, ou une tâche sans agent : seulement Pause, Reprendre, Supprimer. */
  technical: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastOutcome: "done" | "quiet" | "failed" | "missed" | null;
  failureStreak: number;
  missed: { count: number; since: number } | null;
  repeat: { times: number; completed: number } | null;
  /** Où le résultat arrive. Absent : une tâche créée ailleurs (une messagerie), reliée à rien. */
  conversationId?: string;
  agentId?: string;
  agentName?: string;
  createdAt: number | null;
  /** Une routine qui part quand quelque chose arrive (clé `@trigger:…`), tenue par le service : pas d'horaire. */
  trigger?: RoutineTrigger;
  /** Un rappel : « Fait » sur son dernier passage, quand (fonction « reminder-actions »). Jusqu'au passage suivant. */
  doneAt?: number;
};

/**
 * Ce qui lance une routine sur événement (apps/sync/src/triggers.ts, `FicheTrigger`) : un mail, un message du Mac, ou
 * l'appel d'un autre service à son adresse web (jamais entière ici : `hook.hint`, ses quatre dernières lettres).
 */
export type RoutineTrigger = {
  kind: "mail" | "message" | "hook" | "app";
  /** « Quand un mail de ecole.fr arrive · boîte Perso ». */
  text: string;
  mail?: RoutineMailCondition;
  message?: RoutineMessageCondition;
  hook?: { hint: string | null; label?: string; lastCalledAt: number | null };
  /** Au plus tant de passages par heure ; au-delà, la suite part ensemble l'heure d'après. */
  perHour: number;
  firedToday: number;
  /** Ce qui attend de partir, et quand (une heure pleine, le plafond du jour). */
  waiting: number;
  waitingUntil: number | null;
  /** Le plafond du jour du serveur est atteint. */
  dayLimited: boolean;
  /** `loop` : mise en pause toute seule (partie trop souvent). */
  pausedReason: "user" | "loop" | null;
  pausedAt: number | null;
  /** Un message : le Mac qui écoute, ou depuis quand plus aucun n'écoute. */
  listening?: { device: string; since: number } | null;
  silentSince?: number | null;
  /** La consigne de l'agent est arrivée au serveur (l'app l'envoie). */
  instructions: boolean;
};

export type RoutineMailCondition = { account?: string; from?: string; subject: string[]; words: string[]; about?: string };
/** `from.handles` : ses numéros et adresses iMessage ; vide, le contact reste à choisir dans la fiche. */
export type RoutineMessageCondition = { from?: { name: string; handles: string[] }; words: string[] };

/** Ce qu'une app envoie pour une routine sur événement, à la place de `schedule`. */
export type RoutineTriggerInput =
  | { kind: "mail"; mail: Partial<RoutineMailCondition> }
  | { kind: "message"; message: Partial<RoutineMessageCondition> }
  | { kind: "hook"; hook: { label?: string } };

/** Un contact, pour « Quand un message arrive » : son nom, ses numéros et adresses. */
export type RoutineContact = { name: string; handles: string[] };

/**
 * Ce que le serveur sait écouter (fonctions `triggers-mail`, `triggers-message`, `triggers-hook`), et si cet appareil est
 * un Mac. `reminders` : il coche et redit un rappel qui arrive (« Fait », « Plus tard », fonction `reminder-actions`).
 */
export type RoutineSources = { mail: boolean; message: boolean; hook: boolean; mac: boolean; reminders?: boolean };

/** Un passage d'une routine : quand, et le début de ce qui a été dit. */
export type RoutineRun = { id: string; at: number; excerpt: string };

/** Créer ou modifier une routine : un rappel (`reminder`) ou une tâche (`prompt`), quand, et où le résultat arrive. */
/** Ce qu'un envoi retenu va faire partir, tel que l'outil le recevra (apps/sync/src/sends.ts). */
export type SendPreview = {
  app: string;
  action: "mail" | "reply" | "forward" | "message" | "post" | "other";
  account?: string;
  to: string[];
  cc: string[];
  subject?: string;
  body?: string;
  attachments: string[];
};

/**
 * Un envoi au nom de l'utilisateur, retenu jusqu'à son feu vert. `pending` : l'agent attend ; `late` : plus tard.
 * Le feu vert intelligent (ticket 42) : `leaving`, il part sans fenêtre et s'annule encore ; `blocked`, un nouvel essai
 * après un refus, refusé sans fenêtre.
 */
export type HeldSend = {
  id: string;
  previews: SendPreview[];
  state: "pending" | "leaving" | "sent" | "failed" | "cancelled" | "late" | "expired" | "blocked";
  createdAt: number;
  holdUntil: number;
  conversationId?: string;
  agentId?: string;
  agentName?: string;
  decidedAt?: number;
  error?: string;
  /** La réponse qui envoie : la ligne « Parti sans te redemander » se met dessous. */
  messageId?: string;
  auto?: SendAuto;
  /** Pourquoi la fenêtre est là, quand c'est utile. */
  reason?: { code: SendReasonCode; detail?: string };
  /** La fenêtre propose, une fois, de laisser partir ce que tu as demandé toi-même. */
  offer?: true;
};

/** Un envoi parti sans fenêtre : par quoi, pourquoi, ta demande, et jusqu'à quand l'annuler (heure du serveur). */
export type SendAuto = {
  by: "jev" | "rule" | "level";
  reason: "asked" | "approved" | "rule" | "level";
  rule?: string;
  ruleLabel?: string;
  request?: { at: number; excerpt: string };
  leavesAt: number;
};

/** Pourquoi la fenêtre est là (apps/sync/src/review.ts) ; le texte : shared/sendRules.ts, `reasonText`. */
export type SendReasonCode =
  | "rule"
  | "draft"
  | "new_fact"
  | "recipient"
  | "attachment"
  | "copy"
  | "forward"
  | "post"
  | "recipients"
  | "several"
  | "routine"
  | "agent"
  | "wait"
  | "followup";

/**
 * Une règle des envois (fiche `sendRule`, synchronisée ; seul l'appareil l'écrit, le serveur la lit). `ask` : toujours
 * me demander (tous les champs facultatifs) ; `allow` : laisser partir sans me demander (un agent, une application, une
 * personne, une sorte de message, sans chiffre ni lien).
 */
export type SendRule = {
  id: string;
  effect: "ask" | "allow";
  agentId?: string;
  app?: string;
  account?: string;
  to?: string;
  toLabel?: string;
  content?: string;
  label: string;
  createdAt: number;
  createdBy?: string;
  proposedBy?: string;
};
export type SendRuleInput = Omit<SendRule, "id" | "createdAt" | "createdBy" | "label"> & { label?: string };

/**
 * Une connexion du coffre de ton serveur (fonction « vault » d'Orion Sync) : le site exact de la page de connexion et
 * l'identifiant, jamais le mot de passe. Les agents s'en servent pour se connecter sans le lire.
 */
export type VaultLogin = { id: string; label: string; origin: string; username: string; addedAt: number };

/** Une connexion à ranger : le mot de passe part au serveur une seule fois, et n'est gardé nulle part sur l'appareil. */
export type VaultLoginInput = { origin: string; username: string; password: string; label?: string };

/**
 * Une adresse du coffre de ton serveur (fonction « vault-addresses ») : son nom (« Maison ») et le site exact où les
 * agents la remplissent. Le serveur n'en rend jamais le contenu : il ne le connaît pas.
 */
export type VaultAddress = { id: string; label: string; origin: string; addedAt: number };

/** Une adresse à ranger, en entier : elle part au serveur une seule fois, et n'est gardée nulle part sur l'appareil. */
export type VaultAddressInput = { origin: string; label?: string; line1: string; line2?: string; postalCode: string; city: string; country: string };

// ---------------------------------------------------------------- Le courrier des agents (ticket #50, phase 1)

/**
 * L'adresse mail d'un agent (`lea.exemple@orionspace.app`), telle que la fiche `mailAddress` la donne : écrite par le
 * service seul (fonction « agent-mail », apps/sync), jamais renvoyée par l'app. `address` : sans le domaine
 * (`lea.exemple`). Coupée (`closed`), elle peut être rouverte ; elle n'est jamais effacée ni donnée à un autre.
 * `tags` : les étiquettes déjà vues (`lea.exemple+devis@…`) ; `blocked` : les expéditeurs bloqués (une adresse, ou `@domaine`).
 */
export type MailAddress = {
  agentId: string;
  address: string;
  email: string;
  /** « Léa (pour Thanh Tran) » : le nom que voient ceux qui lui écrivent. */
  display: string;
  state: "open" | "closed";
  createdAt: number;
  closedAt: number | null;
  tags: string[];
  blocked: string[];
};

/** Une pièce jointe d'un mail reçu : son numéro dans le mail (`n`), et le document qu'elle est devenue, une fois rangée. */
export type AgentMailAttachment = { n: number; name: string; size: number; mime: string; documentId?: string };

/**
 * Un mail reçu par un agent, tel que la fiche `agentMail` le donne (écrite par le service seul ; `parent` : l'agent).
 * Jamais le corps : il se lit à la demande (`agentMail.read`). `verified` : l'expéditeur est authentifié (DKIM aligné
 * ou DMARC) ; `code` : le code repéré, seulement pour un mail vérifié.
 */
export type AgentMail = {
  id: string;
  agentId: string;
  address: string;
  email: string;
  tag: string | null;
  /** L'adresse de l'expéditeur ; `fromName` : son nom, s'il en donne un. */
  from: string;
  fromName: string;
  subject: string;
  /** Les 200 premiers caractères du texte. */
  preview: string;
  at: number;
  verified: boolean;
  code?: string;
  read: boolean;
  pinned: boolean;
  attachments: AgentMailAttachment[];
};

/** Un lien d'un mail lu ; `foreign` : son domaine n'est pas celui de l'expéditeur. */
export type AgentMailLink = { url: string; text: string; foreign: boolean };

/** Un mail lu en entier (`GET /orion/v1/agent-mail/:id`) : le texte nettoyé, jamais de HTML ni d'image distante. */
export type AgentMailRead = {
  id: string;
  address: string;
  tag: string | null;
  from: string;
  fromName: string;
  to: string;
  subject: string;
  at: number;
  text: string;
  links: AgentMailLink[];
  attachments: AgentMailAttachment[];
  verified: boolean;
  code: string | null;
};

/** Une adresse comme orionspace.ai la rend (`GET /orion/v1/agent-mail`), sans les étiquettes vues. */
export type MailAddressInfo = Omit<MailAddress, "tags">;

/**
 * Le courrier du serveur (`GET /orion/v1/agent-mail`) : le domaine, la fin des adresses (`handle`, une par serveur ; null :
 * pas encore choisie), celle qu'on propose, et les adresses de tous les agents (coupées comprises).
 */
export type AgentMailAccount = { domain: string; handle: string | null; suggestion: string | null; addresses: MailAddressInfo[] };

/** Les mails du mois (`GET /orion/v1/agent-mail/usage`), en tout et par adresse (`lea.exemple`). */
export type AgentMailUsage = { month: string; received: number; refused: number; addresses: Record<string, { received: number; refused: number }> };

/**
 * « Créer son adresse » : l'adresse, ou pourquoi pas. `handle_needed` : il faut d'abord choisir la fin des adresses
 * (`suggestion`) ; `taken` : cette fin est prise ; `too_many` : la limite d'adresses du serveur. `error` : le message à
 * montrer tel quel.
 */
export type MailAddressResult = { ok: true; address: MailAddress } | { ok: false; code: string; error: string; suggestion?: string };

/** Une attente d'un agent : un mail d'un expéditeur, ou une date (`from` absent). */
export type WaitState = {
  id: string;
  what: string;
  from?: string;
  until: number;
  /** `replaced` : l'agent a reposé la même attente plus tard dans la conversation. */
  state: "open" | "arrived" | "expired" | "cancelled" | "replaced";
  endedAt?: number;
  mail?: { from: string; subject: string; at: number };
};

/**
 * Une idée de routine du rêve de nuit (apps/sync/src/ideas.ts) : une demande qui revient dans les conversations,
 * que l'agent propose de faire tout seul. « Oui » la transforme en routine, « Non merci » l'écarte pour de bon.
 */
export type RoutineIdea = {
  id: string;
  name: string;
  prompt: string;
  schedule: { kind: "cron"; expr: string };
  conversationId: string;
  agentId: string | null;
  agentName: string | null;
  /** « Tu me demandes chaque lundi le point sur tes factures. » */
  why: string;
  seen: { messages: number; days: number };
  createdAt: number;
};

/**
 * Le brief du matin d'un jour (apps/sync/src/brief.ts) : la fiche `brief`, écrite par le service seul. Tout ce qui vient
 * d'un mail ou d'un rendez-vous (`from`, `subject`, `title`, `people`, `where`, `detail`) est du texte simple : jamais
 * passé par Markdown.
 */
export type Brief = {
  /** `2026-10-31`, dans le fuseau de l'utilisateur. */
  day: string;
  zone: string;
  updatedAt: number;
  /** La dernière lecture des mails et de l'agenda. */
  checkedAt: number | null;
  /** Elle a de quoi ouvrir la page Aujourd'hui toute seule. */
  worth: boolean;
  summary: string;
  needsYou: BriefLine[];
  meetings: BriefMeeting[];
  mail: BriefMail[];
  routines: { key: string; name: string; outcome: "done" | "quiet" | "failed" | "missed"; at: number; conversationId?: string }[];
  /** Ce que les agents ont promis sans le noter, trouvé la nuit : « Le suivre » en fait une attente (Orion Sync 0.39.0). */
  promises?: BriefWait[];
  /** Ce que les agents attendent ou reprendront à une date (les attentes ouvertes ; Orion Sync 0.39.0). */
  ongoing?: BriefWait[];
  /** Les promesses du cerveau qui arrivent à échéance : « Fait » les retire (fonction « brain »). */
  due?: BriefDue[];
  /** Ce que le rêve de nuit a retenu dans la mémoire d'Orion : « Retirer », « Annuler » (fonction « night-facts »). */
  learned?: BriefLearned[];
  /** Les pages du cerveau que les mails ont mises à jour cette nuit : « Voir » (fonction « brain-mail »). */
  brain?: BriefBrain;
  sources: { gmail: number; calendar: number };
};

/**
 * « Appris cette nuit » (apps/sync/src/facts.ts) : un fait vu dans au moins deux conversations (`learned`), ou une entrée
 * corrigée (`corrected`, `before` : l'ancien texte). `undone` : retiré ou annulé depuis.
 */
export type BriefLearned = { id: string; kind: "learned" | "corrected"; text: string; before?: string; at: number; undone?: true };

/**
 * Le cerveau rempli la nuit avec les mails (apps/sync/src/brainMail.ts) : les pages touchées (leur titre d'alors), combien
 * de lignes notées et de promesses tenues.
 */
export type BriefBrain = { pages: { id: string; title: string }[]; notes: number; done: number; at: number };

/** Une attente ouverte (« En cours »), ou une promesse à suivre. `until` : la date dite, ou la date limite d'un mail. */
export type BriefWait = { id: string; agent: string; agentId?: string; what: string; from?: string; until?: number; conversationId: string; title?: string };

/** Une ligne de « À toi de voir », et où aller pour agir. */
export type BriefLine = {
  id: string;
  kind: "approval" | "question" | "send" | "routine" | "wait" | "clash" | "reconnect";
  text: string;
  detail?: string;
  open?: { conversationId?: string; routine?: string; apps?: string };
};

export type BriefMeeting = {
  id: string;
  start: number;
  end: number;
  allDay: boolean;
  title: string;
  people?: string;
  join?: string;
  where?: string;
  /** « Pour préparer », repliée : quelques lignes de texte simple, pour un rendez-vous dans moins de 4 heures (fonction « brief-meetings »). */
  prep?: string[];
  /** Le service a envoyé le rappel 10 minutes avant (ms) : l'app prévient à son tour (meetingText.ts). */
  remindedAt?: number;
};

export type BriefMail = {
  id: string;
  account: string;
  messageId: string;
  threadId?: string;
  from: string;
  address: string;
  subject: string;
  why: string;
  at: number;
  link?: string;
  /** Le brouillon de réponse prêt (fonction « brief-drafts »), du texte simple : gardé par Orion, jamais envoyé ni dans Gmail. */
  draft?: string;
};

export type RoutineInput = {
  name?: string;
  prompt?: string;
  reminder?: string;
  schedule?: RoutineSchedule;
  conversationId?: string;
  agentId?: string | null;
  /** Une routine sur événement : ce qui la lance (à la place de `schedule`), et au plus tant de passages par heure. */
  trigger?: RoutineTriggerInput;
  perHour?: number;
  /** La consigne de l'agent, calculée ici : c'est le service qui fait partir une routine sur événement. */
  instructions?: string;
  /** Créée par un agent (bloc orion-trigger) : sa réponse, pour la carte, et le bloc (`<réponse>:<n°>`). */
  messageId?: string;
  source?: string;
};

/** Ce qu'un agent a fait d'une routine dans une réponse. `revision` : de quoi savoir si Annuler est encore possible. */
export type RoutineChange = { key: string; action: "created" | "updated" | "deleted"; name: string; revision: string };

/**
 * Sous-tâches qu'un agent lance en arrière-plan (outil delegate_task de Hermes) : des assistants temporaires, qui
 * travaillent après sa réponse. Leurs résultats reviennent dans la session Hermes de l'agent, puis Orion le relance
 * pour qu'il donne la suite (`followUp`). Le service du serveur les suit (apps/sync/src/delegations.ts), ou l'app
 * sans lui (main/delegations.ts).
 * `stopping` : arrêt demandé ; `lost` : plus de nouvelles (délai dépassé).
 */
/**
 * Une mission qu'un agent confie à un autre agent de l'utilisateur (bloc ```orion-mission```, apps/sync/src/missions.ts) :
 * le destinataire y travaille dans un fil à part (`threadId`), puis le compte rendu revient au demandeur, qui reprend
 * (`followUp`). `refused` : elle n'est pas partie (`refusal` le dit) ; `failed` : le travail n'a pas abouti.
 * `needs_input` : le destinataire attend ta réponse à `question` (fonction « mission-questions » du serveur), posée à
 * `askedAt` ; la mission l'attend 24 heures.
 */
export type Mission = {
  /** `<id de la réponse>:<n° du bloc>`. */
  id: string;
  from?: string;
  to: string;
  brief: string;
  doneWhen?: string;
  why?: string;
  threadId?: string;
  state: "running" | "needs_input" | "done" | "stopped" | "failed" | "refused";
  refusal?: string;
  question?: string;
  askedAt?: number;
  observed?: string;
  startedAt: number;
  endedAt?: number;
  followUp?: string;
};

export type Delegation = {
  /** Identifiant chez Hermes (deleg_…). */
  id: string;
  /** Qui les a lancées (absent : l'assistant d'une conversation libre), dans quelle session Hermes et quel profil. */
  agentId?: string;
  sessionId: string;
  profile?: string;
  tasks: DelegatedTask[];
  state: "running" | "stopping" | "done" | "stopped" | "lost";
  startedAt: number;
  endedAt?: number;
  /** La réponse où l'agent reprend avec les résultats. */
  followUp?: string;
};

export type DelegatedTask = { goal: string; status: "running" | "done" | "error" | "stopped"; durationS?: number };

/**
 * Ce qui travaille en ce moment, sur tous tes appareils (écran « En cours ») : un agent qui écrit sa réponse
 * (`reply`), ou des sous-tâches en arrière-plan (`tasks`, aussi celles finies depuis moins d'un jour), ou une mission
 * confiée à un autre agent (`mission` : `conversationId` est son fil, `messageId` la réponse qui l'a confiée).
 */
export type Ongoing = {
  conversationId: string;
  conversationTitle: string;
  messageId: string;
  agentId?: string;
  kind: "reply" | "tasks" | "mission";
  startedAt: number;
  /** Réponse, mission : ce que l'agent annonce faire en ce moment. */
  doing?: string;
  /** Réponse, mission : elle attend ton feu vert, ou ta réponse à une question (`answer` : la question d'une mission). */
  waiting?: "approval" | "question" | "answer";
  delegation?: Delegation;
  mission?: Mission;
};

/** L'apport d'un membre pendant la concertation d'un groupe. `passed` : il n'avait rien à ajouter. */
export type Contribution = { agentId: string; text: string; status: "running" | "done" | "passed" | "error" };

/**
 * Réponse à un message d'agent tout entier (bouton « Répondre » ; avant « Citer », aussi un passage sélectionné). L'agent
 * reçoit l'extrait avec ta réponse, et c'est l'auteur du message qui répond. Les passages cités, eux, sont dans le texte.
 */
export type ReplyTo = { messageId: string; agentId?: string; excerpt: string };

/** Fichier joint à un message. Pour une image, une miniature (data URL) sert à l'affichage. */
/** `documentId` : le fichier est gardé dans les documents de l'utilisateur, sur le serveur (`UserDocument`). */
export type Attachment = { id: string; name: string; mime: string; size: number; preview?: string; documentId?: string };

/**
 * Un document de l'utilisateur, gardé sur le serveur par le service (apps/sync/src/documents.ts) : chaque pièce jointe
 * envoyée à Orion, et ce qu'il ajoute depuis la page Documents. Les agents s'en resservent (un CV, une pièce d'identité…).
 * `path` et `textPath` : où l'agent le trouve sur son ordinateur. Ils ne s'affichent jamais.
 */
export type UserDocument = {
  id: string;
  name: string;
  mime: string;
  size: number;
  addedAt: number;
  updatedAt: number;
  path: string;
  textPath?: string;
  /** Caractères du texte tiré du fichier (0 : rien à lire). */
  textChars: number;
  /** Vignette d'une image. */
  preview?: string;
  /** Ce que l'agent en a dit en le lisant : « CV », sa description, la date du document lui-même. */
  category?: string;
  description?: string;
  date?: string;
  /** Le message avec lequel il est arrivé. */
  source?: { conversationId: string; messageId: string };
};

/**
 * Un savoir-faire de la bibliothèque du serveur (les « skills » de Hermes) : une méthode qu'un agent suit pour une
 * tâche (réserver un train, résilier un abonnement). La fiche arrive par la synchro (sorte `skill`, écrite par le service
 * seul, apps/sync/src/skills.ts) ; chaque agent reçoit ceux de sa fiche (`Agent.skills`). `name` : sa clé chez Hermes,
 * jamais affichée.
 */
export type Skill = {
  name: string;
  /** En français, court : « Réserver un train ». */
  title: string;
  /** À quoi il sert, en une phrase. */
  summary: string;
  /** `base` : fourni avec le serveur ; `added` : ajouté depuis un catalogue ; `learned` : écrit pour toi (par toi ou un agent). */
  origin: "base" | "added" | "learned";
  category: string | null;
  /** Arrivé dans la bibliothèque (0 : il y était déjà). */
  addedAt: number;
  /** Ajouté depuis un catalogue, qui en a une autre version : « Mise à jour disponible ». */
  update?: true;
};

/** Une mise à jour d'un savoir-faire d'un catalogue : ce que la vérification dit de la nouvelle version. */
export type SkillUpdate = { name: string; title: string; hasCode: boolean; check: SkillPreview["check"]; warnings: string[] };

/**
 * Un savoir-faire d'un catalogue, à installer. `id` : son identifiant dans le catalogue ; `category` : celle du catalogue
 * officiel (finance, productivity…), absente dans une recherche.
 */
export type HubSkill = { id: string; name: string; summary: string; source: string; official: boolean; installed: boolean; category: string | null };

/** L'aperçu d'un savoir-faire d'un catalogue : sa méthode, ses programmes, et la vérification du serveur. */
export type SkillPreview = HubSkill & {
  method: string;
  files: string[];
  hasCode: boolean;
  check: "ok" | "warn" | "block" | "unknown";
  warnings: string[];
};

/** Un savoir-faire à écrire : son titre, à quoi il sert, et la méthode, en étapes. */
export type SkillDraft = { title: string; summary: string; method: string };

/**
 * Une leçon du carnet d'erreurs d'un agent (apps/sync/src/lessons.ts) : ce qu'il a fait, pourquoi c'était faux, ce qu'il
 * fait désormais. `proposed` : proposée la nuit, en attente de « Oui » ; `kept` : dans son carnet, elle part avec ses
 * tâches. `skill` : le savoir-faire qu'elle concerne (elle arrive avec sa méthode).
 */
export type Lesson = {
  id: string;
  agentId: string;
  mistake: string;
  why: string;
  rule: string;
  skill: string | null;
  state: "proposed" | "kept";
  source: "conversation" | "night";
  conversationId: string | null;
  createdAt: number;
};

/** Une leçon proposée par un agent dans la conversation (bloc ```orion-lesson```), que l'utilisateur retient. */
export type LessonDraft = { agentId: string; mistake: string; why: string; rule: string; skill?: string; conversationId?: string };

/** Le genre d'une page du cerveau d'Orion (apps/sync/src/brain.ts, ticket #25). */
export type BrainType = "person" | "company" | "project" | "note";

/**
 * Une ligne d'une page du cerveau, datée, jamais réécrite. `promise` : l'utilisateur a promis ; `owed` : on lui doit.
 * `date` (AAAA-MM-JJ) : quand c'est arrivé, ou l'échéance. `source` : d'où vient l'information ; `by` : qui l'a notée,
 * et dans quelle conversation. Barrée (`struckAt`) : oubliée par l'utilisateur, ou corrigée par l'agent (`replacedBy`).
 */
export type BrainEntry = {
  id: string;
  kind: "fact" | "promise" | "owed" | "exchange";
  text: string;
  date?: string;
  done?: number;
  /** Tenue d'après un mail, vu la nuit (« d'après mail envoyé à Claire Martin le 8 nov. »). */
  doneSource?: { kind: "mail"; label: string; ref?: string };
  /** `ref` d'un mail lu la nuit : le lien vers son fil dans Gmail. */
  source: { kind: "conversation" | "mail" | "document" | "web" | "user"; label: string; ref?: string };
  by: { kind: "agent" | "user" | "night"; agentId?: string; name?: string; conversationId?: string; messageId?: string };
  createdAt: number;
  struckAt?: number;
  struckBy?: "user" | "agent";
  replaces?: string;
  replacedBy?: string;
};

/** Une page du cerveau : une personne, une entreprise, un projet ou une note. Seul le service l'écrit. */
export type BrainPage = {
  id: string;
  type: BrainType;
  title: string;
  aliases: string[];
  /** Une ou deux phrases, la seule chose réécrite. `summaryBy` : `user`, l'agent ne la remplace plus. */
  summary: string;
  summaryBy?: "agent" | "user";
  /** Les plus récentes d'abord. */
  entries: BrainEntry[];
  createdAt: number;
  updatedAt: number;
};

/** « Oublier », « Annuler », « Fait », et « Fait » annulé. */
export type BrainEntryAction = "strike" | "restore" | "done" | "undone";

/** Une promesse du cerveau dans le brief du matin : en retard, ou à 2 jours de son échéance. */
export type BriefDue = { id: string; pageId: string; page: string; kind: "promise" | "owed"; text: string; date: string; late: boolean };

/**
 * La place prise par les documents et le plafond du serveur, en octets. `maxFile` : seulement avec un serveur d'avant,
 * qui prend un fichier d'un bloc ; un serveur à jour le prend par morceaux, sans plafond par fichier.
 */
export type DocumentsUsage = { used: number; quota: number; maxFile?: number };

/**
 * Un fichier envoyé par l'interface, tel que le processus principal le reçoit, sans être lu d'avance (il peut peser
 * plusieurs Go) : sur le Mac son chemin (le preload le tient du fichier choisi ou déposé), ou les octets d'une image
 * collée ; sur iOS, où tout tient dans la webview, le fichier lui-même (`blob`).
 */
export type AttachmentUpload = { name: string; mime: string; size: number; path?: string; data?: Uint8Array; blob?: Blob };

/** Un fichier qui part vers les documents, par morceaux : où il en est. `id` : celui de sa pièce jointe. */
export type UploadProgress = { id: string; name: string; sent: number; size: number };

/**
 * `queue` : pendant qu'un agent travaille, le message attend la fin de sa réponse au lieu de lui être transmis tout de suite.
 * `replyTo` : le message auquel tu réponds.
 */
export type SendOptions = { queue?: boolean; replyTo?: ReplyTo; voice?: VoiceNote };

/** Un message vocal : sa durée. Le texte transcrit est celui du message. */
export type VoiceNote = { durationMs: number };

/**
 * Dictée d'un message vocal (iOS), au fur et à mesure : ce que la reconnaissance vocale d'Apple a compris, le niveau
 * du micro (0 à 1). `ended` : elle s'est arrêtée d'elle-même (silence trop long, interruption), avec ou sans `error`.
 */
export type VoiceUpdate = { text?: string; level?: number; ended?: boolean; error?: string; durationMs?: number };
/**
 * La dictée lancée d'un geste (« Parler à Orion ») : `endpointMs`, elle s'arrête d'elle-même ce temps après le dernier
 * mot ; `silenceMs`, rien entendu dans ce délai, elle s'arrête sans texte. Sans options, elle attend qu'on l'arrête.
 */
export type VoiceOptions = { endpointMs?: number; silenceMs?: number };
export type VoiceResult = { text: string; durationMs: number };

/** « Écouter » sur iPhone : où en est la lecture `id` (la voix d'iOS, main/speech.ts). */
export type SpeechEvent = { id: string; state: "end" | "cancel" | "error" };

/**
 * Comment dire les morceaux (ticket 23). `voice` : l'identifiant d'une voix de l'appareil (`SpeechVoice.id`), absent :
 * la voix française par défaut. `rate` : 1 pour la vitesse normale. `append` : à la suite de la lecture en cours (une
 * réponse lue pendant qu'elle s'écrit), au lieu de l'arrêter.
 */
export type SpeakOptions = { voice?: string; rate?: number; append?: boolean };

/** Une voix de l'appareil (sur iPhone, celles d'iOS ; sur Mac, celles de la fenêtre). */
export type SpeechVoice = { id: string; name: string; language: string; quality: "default" | "enhanced" | "premium" };

/**
 * Une application que ton serveur propose de connecter (docs/connecteurs.md, « Le contrat ») : `toolkit` est son
 * identifiant chez Composio (`gmail`, `googlecalendar`, `slack`…). `auth` : un écran d'autorisation chez le fournisseur
 * (`oauth`), ou une clé API à donner (`key`).
 */
export type CatalogApp = { toolkit: string; name: string; hint: string; category: string; logo: string; auth: "oauth" | "key" };

/**
 * Un compte connecté. `alias` : le nom que lui donne l'utilisateur (« Perso », « Travail »), que l'agent utilise pour
 * choisir entre deux comptes de la même application. `identity` : ce qu'on sait du compte (son adresse, son espace).
 * `pending` : l'autorisation est en cours ; `expired` : il faut le reconnecter.
 */
export type ConnectedApp = {
  id: string;
  toolkit: string;
  alias: string | null;
  identity: string | null;
  status: "active" | "pending" | "failed" | "expired";
  createdAt: number;
};

/**
 * Le lien vient d'une carte « Connecter » (ticket 4) : la conversation et la réponse de la carte, pour que le serveur
 * relance l'agent si l'app est fermée pendant l'autorisation (fonction « apps-resume », apps/sync/src/appLinks.ts).
 * `app` : le nom de l'application, pour le texte de reprise.
 */
export type ConnectResume = { conversationId: string; messageId: string; app: string };

/** Dans un groupe : tout le monde peut répondre (et passer), ou seulement les membres @mentionnés. */
export type GroupMode = "round" | "mentions";

export type Conversation = {
  id: string;
  kind: "direct" | "group";
  title: string;
  /** Conversation directe : un seul agent, ou aucun (conversation libre). Groupe : ses membres. */
  agentIds: string[];
  /** Session du serveur pour une conversation directe : elle garde le contexte. */
  sessionId: string;
  /** Groupe : une session par membre, pour que chacun garde son propre fil. */
  sessions?: Record<string, string>;
  /** Groupe : nombre de messages déjà vus par chaque membre. */
  cursors?: Record<string, number>;
  mode?: GroupMode;
  /** Groupe : nombre maximal de réponses d'agents après un message de l'utilisateur. */
  maxTurns?: number;
  /** Groupe : les consignes partagées, que chaque membre reçoit (une équipe prête les donne, la fiche du groupe les change). */
  brief?: string;
  /** Groupe venu d'une équipe (ticket 18) : un partage garde son identifiant et propose la version suivante. */
  template?: { id: string; release: string };
  /** « Configure-moi » (ticket 18) : l'agent vierge de cette conversation se configure, depuis cette date (shared/setup.ts). */
  setup?: { at: number };
  /** Le fil d'une mission (écrit par le service) : il ne s'affiche pas dans la liste, on l'ouvre par la carte de la mission. */
  mission?: { id: string; from?: string; parentConversationId: string; parentMessageId: string; doneWhen?: string };
  /**
   * Un fil (ticket #24, shared/threads.ts) : une conversation directe ouverte à côté d'une autre, avec le même agent,
   * depuis l'un de ses messages (`messageId`, à cette date). Sa propre session ; son premier tour reçoit la fin de la
   * conversation d'origine jusqu'à ce message (main/threadText.ts).
   */
  parent?: { conversationId: string; messageId: string; forkedAt: number };
  /** Groupe ou conversation libre épinglé en haut de la liste, depuis cette date. */
  pinnedAt?: number;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
  /** Ce qu'ont coûté les questions à côté (rien d'autre n'en reste), pour l'utilisation de la semaine. 5 semaines gardées. */
  asideUsage?: { at: number; agentId?: string; usage: Usage }[];
  /** Ce que ses agents peuvent faire sans te demander, ici seulement (ticket 7). Absent : celui de leur fiche. */
  trust?: TrustLevel;
};

export type GroupInput = { name: string; agentIds: string[]; mode: GroupMode; maxTurns: number; brief?: string };

/** Une équipe installée (main/teams.ts) : son groupe (null : le fichier n'en avait pas), et ses routines créées en pause. */
export type TeamInstall = {
  groupId: string | null;
  routines: number;
  /** Le serveur ne gère pas encore les routines : aucune n'a été créée. */
  routinesLater: boolean;
};

/** Une équipe à relire : de la galerie, ou le texte d'un fichier choisi par l'utilisateur (jamais une adresse web). */
export type TeamSource = { kind: "gallery"; id: string } | { kind: "file"; text: string };

/**
 * L'écran de revue d'une équipe : l'équipe validée, les prénoms et le nom de groupe qu'elle aura ici (« Nina 2 »), et,
 * pour un fichier (`imported`), les passages à regarder. Rien n'est créé avant `install(id)`.
 */
export type TeamPreview = { id: string; team: TeamFile; names: TeamNames; imported: boolean; warnings: TeamWarning[] };
export type TeamNames = { agents: Record<string, string>; group: string | null };

/** Partager une équipe : les données personnelles à garder quand même (`TeamFinding.id`), et les applications cochées. */
export type TeamExportChoices = { keep: string[]; apps: string[] };

export type ConversationSummary = Pick<Conversation, "id" | "kind" | "title" | "agentIds" | "pinnedAt" | "createdAt" | "updatedAt" | "trust"> & {
  preview: string;
  running: boolean;
  /** Un fil : la conversation d'où il part, si elle est encore là (sinon, c'est une conversation comme une autre). */
  threadOf?: string;
};

// ---------------------------------------------------------------- Question à côté

/** Sur un passage d'une réponse : l'expliquer (avec la conversation), le raccourcir, ou changer son ton. */
export type AsideAction = "explain" | "shorten" | "tone";
export type AsideTone = "simple" | "polite" | "direct" | "warm";

/** Une question à côté (`question`), ou une action sur un passage (`selection`). `agentId` : dans un groupe, le membre interrogé. */
export type AsideInput = {
  question?: string;
  agentId?: string | null;
  selection?: { text: string; action: AsideAction; tone?: AsideTone };
};

/**
 * Où en est une question à côté. `needs_action` : elle demande d'agir (un outil, un feu vert), l'agent a été arrêté ;
 * elle doit passer par la conversation. `error` : la cause brute, que l'interface rend lisible (`friendlyError`).
 */
export type AsideUpdate = {
  id: string;
  conversationId: string;
  status: "running" | "done" | "stopped" | "needs_action" | "error";
  text: string;
  error?: string;
};

// ---------------------------------------------------------------- Utilisation

/**
 * Modèle qu'utilise le serveur Hermes (`GET /api/model/options`), avec son prix quand Orion le trouve. Sert seulement
 * à estimer l'utilisation : il ne s'affiche jamais.
 */
export type ServerModel = {
  /** Identifiant chez le fournisseur : glm-5.3. */
  model: string;
  /** Nom lisible : GLM 5.3. */
  name: string;
  /** Fournisseur que le serveur appelle : identifiant Hermes (zai) et nom court (Z.AI). */
  provider: string;
  providerName: string;
  /** D'abord le prix que publie Hermes (celui du Nous Portal), sinon celui de la table d'Orion. Absent : inconnu. */
  price?: ModelPrice;
  /** Lu sur le serveur à cette date. */
  readAt: number;
};

/**
 * L'utilisation de la semaine (shared/week.ts), en pourcentage de la limite (`Preferences.weeklyLimit`) : au total,
 * par agent, jour par jour (du lundi au dimanche), et les 4 semaines d'avant, de la plus récente à la plus ancienne.
 * Elle peut dépasser 100 % : les agents continuent de travailler.
 */
export type WeeklyUsage = {
  percent: number;
  /** Lundi 00:00 de cette semaine, et le suivant : la remise à zéro. */
  startsAt: number;
  resetsAt: number;
  byAgent: { agentId?: string; name: string; percent: number }[];
  days: { day: number; percent: number }[];
  weeks: { start: number; percent: number }[];
};

/**
 * `after` : le message qui le précède dans la conversation (`null` : il est le premier). Sa place peut changer :
 * une réponse en cours passe après un message transmis pendant qu'elle s'écrivait (voir `orchestrator.ts`).
 * `removed` : le message n'est plus là (la réponse d'un message resté dans la boîte d'envoi, un envoi annulé).
 */
export type MessageUpdate = { conversationId: string; message: ChatMessage; after?: string | null; removed?: true };

// ---------------------------------------------------------------- Niveaux de confiance (ticket 7, shared/trust.ts)

/**
 * Ce qu'un agent peut faire sans te demander : `ask` (Me demander avant d'agir), `read` (Lire sans demander, le niveau
 * d'un agent qui n'en a pas), `sends` (Me demander seulement pour les envois), `full` (Me laisser faire).
 */
export type TrustLevel = "ask" | "read" | "sends" | "full";

/**
 * Une autorisation mémorisée (fiche `grant`, synchronisée) : la lecture d'une application sur un compte (`app_read`),
 * un outil exact sur un compte exact (`app_tool`), ou le texte exact d'une demande de son ordinateur (`agent_command`).
 * `scope: "conversation"` : seulement dans cette conversation. Jamais pour un envoi.
 */
export type Grant = {
  id: string;
  scope: "agent" | "conversation";
  agentId: string;
  conversationId?: string;
  type: "app_read" | "app_tool" | "agent_command";
  toolkit?: string;
  tool?: string;
  account?: string;
  command?: string;
  label: string;
  createdAt: number;
  createdBy?: string;
};

/** Ce qu'on répond à une carte de lecture ou de modification. */
export type AccessChoice = "once" | "conversation" | "always" | "deny";

/**
 * Une lecture ou une modification qu'un agent attend (fiche `access`, écrite par le service : apps/sync/src/access.ts) :
 * « Orion veut créer un événement · Google Agenda « Perso » », avec ce qu'il va créer.
 */
export type AccessRequest = {
  id: string;
  kind: "read" | "write";
  state: "pending" | "allowed" | "denied" | "expired";
  createdAt: number;
  holdUntil: number;
  conversationId?: string;
  messageId?: string;
  agentId?: string;
  agentName?: string;
  app: string;
  appName: string;
  account?: string;
  /** « lire tes e-mails », « créer un événement ». */
  summary: string;
  actions: { tool: string; kind: "read" | "write"; label: string; fields: { label: string; value: string }[] }[];
  choices: AccessChoice[];
  decision?: AccessChoice;
  decidedAt?: number;
  deviceName?: string;
  /** Fait sans te demander (un changement sur ton Mac ou ton iPhone, ticket 13) : la règle qui l'a permis. */
  auto?: string;
};

/** Une ligne de « Ce que tes agents ont fait » (apps/sync/src/journal.ts). */
export type JournalEntry = {
  id: number;
  at: number;
  agentId?: string;
  agentName?: string;
  conversationId?: string;
  conversationTitle?: string;
  /** `projects` : un site redémarré ou mis en ligne (par l'agent Dev ou par toi, depuis la page Projets). */
  area: "apps" | "agent" | "mac" | "device" | "vault" | "settings" | "projects";
  action: "read" | "write" | "send" | "command" | "level" | "grant";
  /** La phrase, sans le nom de l'agent : « a lu tes e-mails (Gmail « Perso ») ». */
  summary: string;
  decision: "auto" | "approved" | "denied" | "expired" | "cancelled" | "failed" | "changed";
  rule?: string;
  device?: string;
  detail?: Record<string, unknown>;
};

export type JournalPage = { entries: JournalEntry[]; more: boolean };

// ---------------------------------------------------------------- Les projets et l'agent Dev (fonction « projects »)

/** L'état d'un processus PM2, tel que le service le donne. */
export type ProcessStatus = "online" | "stopped" | "errored" | "launching" | "stopping" | "unknown";

/** Un processus d'un site, en ligne (`prod`) ou d'une copie de travail (`devProcesses`). `project` : son projet, s'il en a un. */
export type ProjectProcess = {
  project: string | null;
  name: string;
  status: ProcessStatus;
  restarts: number;
  /** Depuis quand il tourne (ms), s'il tourne. */
  since: number | null;
  /** En pourcentage d'un cœur, et en octets. */
  cpu: number;
  memory: number;
};

/** Modifié, ajouté, supprimé, renommé, ou nouveau sans être suivi. */
export type ProjectFileStatus = "M" | "A" | "D" | "R" | "?";

export type ProjectFile = { path: string; status: ProjectFileStatus; added: number; removed: number };

/** La copie de travail de l'agent Dev : sa branche, son dernier commit, ce qui n'est pas poussé, ce qui a changé. */
export type ProjectCopy = { branch: string; head: string; ahead: number; behind: number; files: ProjectFile[] };

/** Un projet du serveur : son site en ligne (`prod`) et la copie de travail où code l'agent Dev (`dev`). */
export type Project = {
  id: string;
  name: string;
  repo?: string;
  url?: string;
  /** Le port de la copie de travail quand elle tourne. */
  devPort?: number;
  prod: { processes: ProjectProcess[]; canDeploy: boolean } | null;
  /** Null aussi quand la copie de travail n'a pas pu être lue (`ProjectsState.devError`). */
  dev: ProjectCopy | null;
  /** La mise en ligne en cours, ou la dernière. */
  deploy?: ProjectDeploy;
};

/**
 * Une mise en ligne : le service la lance et répond tout de suite ; on suit son état en relisant les projets. `by` : qui
 * l'a lancée ; `steps` : chaque étape et son résultat ; `error` : pourquoi elle n'a pas abouti, en une phrase.
 */
export type ProjectDeploy = { state: "running" | "done" | "failed"; by?: string; startedAt: number; steps?: DeployStep[]; error?: string };

/**
 * `GET /orion/v1/projects` : le profil de l'agent Dev, les projets, et les copies de travail qui tournent. `prodError` :
 * les sites en ligne n'ont pas pu être lus (leurs processus gardent leur nom, état inconnu) ; `devError` : les copies de
 * travail non plus (`dev` est null).
 */
export type ProjectsState = { profile: string; projects: Project[]; devProcesses: ProjectProcess[]; prodError?: string; devError?: string };

/** Un fichier du diff, avec son patch unifié (vide pour un fichier binaire). */
export type ProjectDiffFile = ProjectFile & { binary: boolean; patch: string };

export type ProjectDiff = { files: ProjectDiffFile[]; truncated: boolean };

/** Une étape de « Mettre en ligne » : ce qui a été lancé, son code de sortie, ce qu'elle a écrit. */
export type DeployStep = { command: string; code: number; output: string };

export type ProcessAction = "start" | "stop" | "restart";

export interface OrionApi {
  settings: {
    get(): Promise<Settings>;
  };
  account: {
    /** Fait envoyer un code à 6 chiffres à cette adresse. */
    sendCode(email: string): Promise<CodeResult>;
    /** Vérifie le code, puis inscrit cet appareil sur ton serveur. */
    signIn(email: string, code: string): Promise<SignInResult>;
    /** Ton propre serveur, sans compte : son adresse et la clé de Hermes, échangée contre la clé de cet appareil. */
    signInWithKey(url: string, key: string): Promise<SignInResult>;
    /** Se déconnecter : le serveur coupe la clé de cet appareil, puis la page de connexion revient. */
    signOut(): Promise<void>;
  };
  devices: {
    /** Les appareils connectés à ton serveur, le plus récemment vu d'abord. `null` : cet appareil n'a pas de clé à lui. */
    list(): Promise<ConnectedDevice[] | null>;
    /** Déconnecte un autre appareil. */
    remove(id: string): Promise<void>;
  };
  agents: {
    list(): Promise<Agent[]>;
    create(input: AgentInput): Promise<Agent>;
    update(id: string, input: AgentInput): Promise<Agent>;
    remove(id: string): Promise<void>;
    /** Épingle l'agent en haut de la liste, ou le détache (Orion reste toujours épinglé). */
    pin(id: string, pinned: boolean): Promise<Agent>;
    testProfile(input: ProfileTestInput): Promise<TestResult>;
    /** Dernière mémoire lue (depuis le lancement de l'app), pour l'afficher sans attendre. */
    cachedMemory(id: string): Promise<AgentMemory | null>;
    /** Lit la mémoire de l'agent sur le serveur (une dizaine de secondes : c'est l'agent qui l'ouvre). */
    memory(id: string): Promise<AgentMemory>;
    /** Ajoute ou retire un souvenir, puis renvoie la mémoire à jour. */
    changeMemory(id: string, change: MemoryChange): Promise<AgentMemory>;
    // Ticket #19 : chaque changement s'annule, chaque souvenir se punaise, se date, se corrige, s'oublie ou se remet.
    /** Défait une ligne de l'historique (elle-même notée, et annulable à son tour). */
    memoryUndo(id: string, journalId: string): Promise<AgentMemory>;
    memoryPin(id: string, entryId: string, pinned: boolean): Promise<AgentMemory>;
    /** La date de fin (AAAA-MM-JJ), ou null pour la retirer. */
    memoryUntil(id: string, entryId: string, until: string | null): Promise<AgentMemory>;
    memoryEdit(id: string, entryId: string, text: string): Promise<AgentMemory>;
    /** « Remettre » un souvenir oublié. */
    memoryRestore(id: string, entryId: string): Promise<AgentMemory>;
    /** « Oublier » (ou « Retirer ») ; `deny` : un agent ne pourra plus le remettre. */
    memoryRemove(id: string, entryId: string, deny: boolean): Promise<AgentMemory>;
    /** Les pastilles écrites par le service pour une réponse (mémoire de Hermes, `memory-journal`), ou null. */
    memoryNoteOf(messageId: string): Promise<MemoryNoteItem[] | null>;
  };
  groups: {
    create(input: GroupInput): Promise<Conversation>;
    update(id: string, input: GroupInput): Promise<Conversation>;
    /** Les pauses des groupes (« stop @Léa », ticket 16), tenues par le service. */
    holds(): Promise<GroupHolds>;
    /** « Arrêter Léa » (`held`) ou « Reprendre » : le service le fait, la fiche des pauses revient par la synchro. */
    hold(conversationId: string, agentId: string, held: boolean): Promise<void>;
  };
  conversations: {
    list(): Promise<ConversationSummary[]>;
    get(id: string): Promise<Conversation | null>;
    /** Nouvelle conversation directe avec un agent (Orion par défaut), ou libre, sans agent (`null`). */
    create(agentId?: string | null): Promise<Conversation>;
    /**
     * « Continuer dans un fil » (ticket #24) : une conversation à côté, avec le même agent, qui part de ce message (par
     * défaut, du dernier). Trois fils au plus par conversation.
     */
    thread(conversationId: string, messageId?: string): Promise<Conversation>;
    /** Supprime la conversation, et ses fils avec elle. */
    remove(id: string): Promise<void>;
    /** Épingle un groupe ou une conversation libre en haut de la liste, ou le détache. */
    pin(id: string, pinned: boolean): Promise<void>;
    /** Efface tout l'historique, ici et sur les appareils synchronisés (refusé si une tâche est en cours). */
    clear(): Promise<void>;
  };
  chat: {
    send(conversationId: string, text: string, files?: File[], options?: SendOptions): Promise<void>;
    stop(conversationId: string): Promise<void>;
    /** « Réessayer » : relance la dernière réponse, en échec ou interrompue (`retryable`), dans la même bulle. */
    retry(conversationId: string, messageId: string): Promise<void>;
    answer(conversationId: string, messageId: string, approvalId: string, choice: ApprovalChoice): Promise<void>;
    /** Répond à une question de l'agent (`Question`). */
    respond(conversationId: string, messageId: string, questionId: string, answer: QuestionAnswer): Promise<void>;
    /** « Configure-moi » (ticket 18) : l'agent vierge de cette conversation directe vide répond sa phrase d'accueil. */
    setup(conversationId: string): Promise<void>;
    /** Pose ce message à l'agent proposé (`hint`), dans sa conversation, et l'ouvre. */
    forward(conversationId: string, messageId: string): Promise<void>;
    /** Ne plus attendre (bloc ```orion-wait```, `waits`). */
    cancelWait(waitId: string, conversationId?: string): Promise<void>;
    /** Un message qui attend le réseau (`outbox`) ne partira pas : il disparaît de la conversation. */
    cancelSend(conversationId: string, messageId: string): Promise<void>;
    /** « Pas envoyé · Réessayer » : les messages de la conversation qui ne partaient plus seuls repartent. */
    resend(conversationId: string): Promise<void>;
    /** Moteurs saturés (`busy`, ticket 21) : le message ne repartira plus tout seul. */
    cancelBusy(conversationId: string, messageId: string): Promise<void>;
    /** Ta réaction sur la réponse d'un agent (`REACTIONS`) ; null la retire. Rien ne part à l'agent sur le moment. */
    react(conversationId: string, messageId: string, emoji: string | null): Promise<void>;
    /** L'agent a réagi à ton message au lieu d'y répondre (`Reaction.auto`) : il y répond quand même. */
    answerAnyway(conversationId: string, messageId: string): Promise<void>;
  };
  /** Les envois en ton nom retenus par le serveur (fonction « sends ») : ceux qui attendent ta décision. */
  sends: {
    list(): Promise<HeldSend[]>;
    decide(id: string, decision: "send" | "cancel"): Promise<HeldSend>;
    /** Les envois partis sans fenêtre, ou refusés sans fenêtre (ticket 42) : leur ligne sous la réponse. */
    lines(): Promise<HeldSend[]>;
  };
  /** Les niveaux de confiance (fonction « trust » du serveur, ticket 7) : les niveaux, les cartes, les autorisations, le journal. */
  trust: {
    available(): Promise<boolean>;
    /** Le niveau dans la fiche de l'agent. */
    setAgent(agentId: string, level: TrustLevel): Promise<Agent>;
    /** Le niveau de cette conversation ; null : « Comme dans sa fiche ». */
    setConversation(conversationId: string, level: TrustLevel | null): Promise<void>;
    /** Les cartes de lecture et de modification qui attendent, et les dernières réglées. */
    requests(): Promise<AccessRequest[]>;
    answer(id: string, choice: AccessChoice): Promise<AccessRequest>;
    grants(): Promise<Grant[]>;
    /** « Toujours autoriser exactement cette commande pour {Agent} ». */
    allowCommand(agentId: string, command: string): Promise<Grant>;
    removeGrant(id: string): Promise<void>;
    journal(options?: { before?: number; agentId?: string; conversationId?: string; limit?: number }): Promise<JournalPage>;
    /** Le tableur des dates choisies : sur le Mac dans Téléchargements (son nom), sur iOS dans la feuille de partage (null). */
    exportJournal(from: number, to: number): Promise<{ saved: string | null }>;
    clearJournal(): Promise<void>;
  };
  /** Les règles des envois (fonction « sends-review » du serveur, ticket 42). */
  sendRules: {
    available(): Promise<boolean>;
    list(): Promise<SendRule[]>;
    add(input: SendRuleInput): Promise<SendRule>;
    remove(id: string): Promise<void>;
  };
  /** Les missions confiées entre agents (fonction « missions » du serveur). */
  missions: {
    stop(messageId: string, missionId: string): Promise<void>;
    /** Répond à la question d'une mission (`needs_input`) : la réponse s'écrit dans son fil, et l'agent reprend. */
    answer(messageId: string, missionId: string, text: string): Promise<void>;
  };
  /** Les équipes prêtes à l'emploi (shared/teams.ts) et les fichiers d'équipe (shared/teamFile.ts, ticket 18). */
  teams: {
    /** Lit une équipe de la galerie ou un fichier choisi (son texte), pour l'écran de revue. Rien n'est créé. Un fichier refusé : `error`, une phrase. */
    preview(source: TeamSource): Promise<TeamPreview | { error: string }>;
    /** Installe l'équipe relue (`TeamPreview.id`, 10 minutes). */
    install(previewId: string): Promise<TeamInstall>;
    /** Ce que contiendrait le fichier de ce groupe, et ce qu'il faut vérifier avant de le partager. */
    exportPreview(groupId: string): Promise<TeamExportPreview>;
    /** Le fichier : sur le Mac dans Téléchargements (son nom), sur iOS dans la feuille de partage (null). */
    export(groupId: string, choices: TeamExportChoices): Promise<{ saved: string | null }>;
  };
  /** Le coffre de ton serveur (fonction « vault ») : tes connexions, que les agents utilisent sans voir le mot de passe. */
  vault: {
    available(): Promise<boolean>;
    list(): Promise<VaultLogin[]>;
    add(input: VaultLoginInput): Promise<VaultLogin>;
    /** Un nouveau mot de passe pour cette connexion : elle change d'identifiant (`id`). */
    replace(id: string, password: string): Promise<VaultLogin>;
    remove(id: string): Promise<void>;
    /** Le serveur garde aussi les adresses (fonction « vault-addresses ») : sinon, ni liste ni formulaire. */
    addressesAvailable(): Promise<boolean>;
    addresses(): Promise<VaultAddress[]>;
    addAddress(input: VaultAddressInput): Promise<VaultAddress>;
    /** L'adresse entière, retapée : le serveur ne relit jamais l'ancienne. Elle change d'identifiant (`id`). */
    replaceAddress(id: string, input: VaultAddressInput): Promise<VaultAddress>;
    removeAddress(id: string): Promise<void>;
  };
  /**
   * Le courrier des agents (fonction « agent-mail », main/agentMail.ts, ticket #50) : une adresse par agent, qui ne fait
   * que recevoir. Les adresses et les mails arrivent par la synchro (fiches `mailAddress` et `agentMail`, suivies par
   * `onAgentMail`) ; le corps d'un mail se lit à la demande, jamais gardé sur l'appareil.
   */
  agentMail: {
    available(): Promise<boolean>;
    /** Les adresses de tous les agents (fiches `mailAddress`). */
    addresses(): Promise<MailAddress[]>;
    /** La boîte d'un agent (fiches `agentMail`), les plus récents d'abord, sans ceux qu'on vient de supprimer. */
    list(agentId: string): Promise<AgentMail[]>;
    /** Le domaine, la fin des adresses et sa proposition, relus chez orionspace.ai. */
    account(): Promise<AgentMailAccount>;
    /** « Créer son adresse ». `handle` : la fin des adresses, choisie la première fois. */
    create(agentId: string, handle?: string): Promise<MailAddressResult>;
    /** « Couper l'adresse » (`closed`) ou « Rouvrir » (`open`). */
    setState(agentId: string, state: "open" | "closed"): Promise<MailAddress>;
    /** Le mail en entier ; le serveur le marque lu. */
    read(id: string): Promise<AgentMailRead>;
    /** Lu ou non lu, épinglé ou non. */
    mark(id: string, patch: { read?: boolean; pinned?: boolean }): Promise<void>;
    /** « Supprimer » : il disparaît tout de suite, et n'est effacé du serveur qu'après quelques secondes. */
    remove(id: string): Promise<void>;
    /** « Annuler » une suppression dans ces quelques secondes ; false : trop tard. */
    undoRemove(id: string): Promise<boolean>;
    /** « Ranger » la pièce jointe n° `n` dans Documents. */
    file(id: string, n: number): Promise<{ documentId: string }>;
    /** Bloquer un expéditeur de cette adresse (`lea.exemple`) : une adresse, ou `@domaine`. */
    block(address: string, sender: string): Promise<void>;
    unblock(address: string, sender: string): Promise<void>;
    /** Les mails du mois ; null : orionspace.ai ne répond pas. */
    usage(): Promise<AgentMailUsage | null>;
  };
  /** La question à côté : sa réponse arrive par `onAside`, et ni la question ni la réponse n'entrent dans la conversation. */
  aside: {
    ask(conversationId: string, input: AsideInput): Promise<{ id: string }>;
    /** Arrête la réponse en cours. */
    stop(conversationId: string): Promise<void>;
    /** Le panneau se ferme : tout est oublié. */
    close(conversationId: string): Promise<void>;
  };
  /**
   * Importer la mémoire de ChatGPT, Claude ou Grok (ticket #43) : toujours la mémoire générale, celle d'Orion. Le texte
   * collé n'est gardé nulle part : il ne part qu'au tri, dans une session jetable.
   */
  memoryImport: {
    /** Orion sait déjà quelque chose de toi ; null : impossible à savoir sans faire travailler l'agent. */
    knowsYou(): Promise<boolean | null>;
    /** Lit la réponse collée et la trie (Orion, sinon les règles seules). */
    sort(source: ImportSource, raw: string): Promise<ImportSort>;
    /** « Faire tenir » : Orion raccourcit les lignes cochées pour qu'elles tiennent ; on relit le résultat. */
    fit(facts: ImportedFact[]): Promise<ImportedFact[]>;
    /** Ajoute les lignes cochées en une tâche, et garde le reste dans un document si `keepRest`. */
    apply(facts: ImportedFact[], keepRest: boolean): Promise<ImportResult>;
    /** « Annuler l'import » : retire ce qui vient d'être ajouté (et le document). */
    undo(result: ImportResult): Promise<void>;
  };
  /** Les fichiers que les agents donnent (un PDF, un tableur…), par leur chemin sur l'ordinateur de l'agent. */
  files: {
    /** Le télécharge : sur le Mac dans Téléchargements (renvoie le nom donné), sur iOS dans la feuille de partage (null). */
    download(path: string, profile?: string): Promise<{ saved: string | null }>;
  };
  /** Les vues dans la conversation (src/main/views.ts, ticket 27) : elles arrivent par `onViews`. */
  views: {
    list(): Promise<ViewsSnapshot>;
    /** Un élément changé par l'utilisateur ; `null` le retire. */
    putItem(viewId: string, id: string, data: Record<string, unknown> | null): Promise<void>;
    pin(viewId: string, pinned: boolean): Promise<void>;
    /** Annuler le dernier changement d'un agent sur la vue ; refusé s'il n'en reste rien (retouché depuis). */
    undo(viewId: string): Promise<void>;
  };
  /**
   * La vue Mail sans l'agent (fonction « mail-direct » du serveur, main/mailDirect.ts, ticket 29). Chaque appel dit s'il
   * a réussi, ou pourquoi pas ; `fallback` : demander à l'agent, comme avant.
   */
  mail: {
    available(): Promise<boolean>;
    /** Le fil entier, lu dans Gmail ; `fresh` : sans le fil gardé quelques minutes. */
    thread(ref: MailRef, fresh?: boolean): Promise<MailResult<MailThread>>;
    /** Archiver ou marquer comme lu, tout de suite ; `context` sert à la ligne du journal. */
    action(kind: MailActionKind, ref: MailRef, context: { from?: string; subject?: string; conversationId?: string }): Promise<MailResult<MailAction>>;
    /** « Annuler » un geste, dans les quelques secondes. */
    undo(id: string, ref?: MailRef): Promise<MailResult<true>>;
  };
  /** La vraie semaine de Google Agenda dans la vue Agenda (fonction « agenda-week » du serveur, main/agendaWeek.ts, ticket 30). */
  agenda: {
    available(): Promise<boolean>;
    /** Les rendez-vous déjà pris, du jour `from` au jour `to` compris (14 jours au plus). */
    week(from: string, to: string): Promise<AgendaWeekResult>;
  };
  /**
   * La bibliothèque d'un agent ou d'un groupe (src/main/library.ts, ticket 48) : ce qu'il t'a donné, calculé sur
   * l'appareil. Les épingles venues d'un autre appareil s'annoncent par `onLibrary`.
   */
  library: {
    list(owner: LibraryOwner): Promise<Library>;
    /** Épingle un élément en haut de cette bibliothèque (seulement celle-ci), ou le désépingle. */
    pin(owner: LibraryOwner, key: string, pinned: boolean): Promise<void>;
  };
  /** Les documents de l'utilisateur, gardés sur le serveur. */
  /** Les routines des agents (src/main/routines.ts) : leurs fiches arrivent par `onRoutines`. */
  routines: {
    /** Le serveur sait les gérer (fonction « routines » d'Orion Sync). */
    available(): Promise<boolean>;
    list(): Promise<Routine[]>;
    runs(key: string): Promise<RoutineRun[]>;
    create(input: RoutineInput): Promise<Routine | null>;
    update(key: string, input: RoutineInput): Promise<Routine | null>;
    pause(key: string): Promise<void>;
    resume(key: string): Promise<void>;
    /** Lancer maintenant (« Essayer » pour une routine sur événement) : le résultat arrive dans la conversation. */
    run(key: string): Promise<void>;
    remove(key: string): Promise<void>;
    /** Annuler ce qu'un agent a fait dans la réponse `messageId` (refusé si la routine a changé depuis). */
    undo(key: string, messageId: string): Promise<void>;
    /** Un rappel : « Fait » sur son dernier passage (ou plus, `done` false), et sur son message `messageId`. */
    done(key: string, done: boolean, messageId?: string): Promise<void>;
    /** Un rappel : « Plus tard », il revient une fois à `at` (ms) ; son message `messageId` le dit. */
    later(key: string, at: number, messageId?: string): Promise<void>;
    /** L'adresse web entière d'une routine « Quand un service l'appelle » (« Afficher », « Copier »). */
    hook(key: string): Promise<string>;
    /** « Changer d'adresse » : l'ancienne ne marche plus ; la nouvelle, entière. */
    rotateHook(key: string): Promise<string>;
    /** Les contacts qui portent ce nom, pour « Quand un message arrive » (s'ils sont autorisés). */
    contacts(query: string): Promise<RoutineContact[]>;
    /** Ce qui peut lancer une routine sur ce serveur ; rien : seulement « À heure fixe » (un serveur d'avant le ticket 49). */
    sources(): Promise<RoutineSources>;
    /** Les idées du rêve de nuit (fonction « ideas »). */
    ideas(): Promise<RoutineIdea[]>;
    acceptIdea(id: string): Promise<Routine | null>;
    declineIdea(id: string): Promise<void>;
  };
  brief: {
    /** Le service du serveur prépare le brief (fonction « brief »). */
    available(): Promise<boolean>;
    /** La fiche du jour, telle que la synchro l'a apportée (null : pas encore de fiche aujourd'hui). */
    today(): Promise<Brief | null>;
    /** Relire les mails et l'agenda maintenant (au plus toutes les 2 minutes), puis la fiche à jour. */
    refresh(): Promise<Brief | null>;
    /** « Ignorer » un mail du brief. */
    dismiss(item: string): Promise<Brief | null>;
    /**
     * « Préparer une réponse » : une nouvelle conversation avec Orion, qui écrit un brouillon dans Gmail. Avec `draft`
     * (« Répondre avec ce brouillon ») : Orion répond avec ce texte, et l'envoi passe par le feu vert. Son identifiant.
     */
    reply(item: string, draft?: string): Promise<string>;
    /** Le service prépare les brouillons de réponse (fonction « brief-drafts », ticket #10). */
    drafts(): Promise<boolean>;
    /** « Jeter » le brouillon d'un mail : il s'efface, et ce mail n'en aura plus. */
    discardDraft(item: string): Promise<Brief | null>;
    /** « Le suivre » : une promesse d'agent restée sans attente en devient une, dans sa conversation. */
    follow(id: string): Promise<Brief | null>;
    /** « Non merci » : elle ne revient plus. */
    decline(id: string): Promise<Brief | null>;
    /** La nuit, le service retient ce qui revient dans les conversations (fonction « night-facts », ticket #11). */
    learns(): Promise<boolean>;
    /** « Retirer » un fait appris cette nuit, ou « Annuler » sa correction : défait tout de suite, la fiche à jour. */
    undoLearned(id: string): Promise<Brief | null>;
  };
  skills: {
    /** La bibliothèque, telle que la synchro l'a apportée (vide : le serveur n'en a pas). */
    list(): Promise<Skill[]>;
    /** Le serveur tient une bibliothèque (fonction « skills »). */
    available(): Promise<boolean>;
    /** Relire la bibliothèque du serveur (un savoir-faire appris ailleurs). */
    refresh(): Promise<void>;
    /** Les catalogues : sans recherche, les officiels de tous les jours. */
    hub(query: string): Promise<HubSkill[]>;
    preview(id: string): Promise<SkillPreview>;
    /** Installe un savoir-faire d'un catalogue et le donne à ces agents. */
    install(id: string, agentIds: string[]): Promise<Skill>;
    /** Écrit un savoir-faire et le donne à ces agents. */
    create(draft: SkillDraft, agentIds: string[]): Promise<Skill>;
    /** « Voir comment il fait » : la méthode. */
    method(name: string): Promise<string>;
    /** Change son titre et sa phrase, et sa méthode s'il a été écrit pour toi. */
    update(name: string, changes: Partial<SkillDraft>): Promise<Skill>;
    /** Le retire de la bibliothèque (et de tous les agents). */
    remove(name: string): Promise<void>;
    /** Qui l'a : exactement ces agents. */
    assign(name: string, agentIds: string[]): Promise<void>;
    /** Les mises à jour des catalogues, avec la vérification de chaque nouvelle version (fonction « skills-update »). */
    updates(): Promise<SkillUpdate[]>;
    /** Les installe toutes (`accept` : l'utilisateur a lu ce que la vérification dit). */
    applyUpdates(accept: boolean): Promise<{ updated: string[]; left: string[] }>;
  };
  /** Le cerveau d'Orion (main/brain.ts, ticket #25) : une page par personne, entreprise, projet ou note. */
  brain: {
    /** Toutes les pages, les plus récentes d'abord (vide : le serveur n'a pas de cerveau). */
    list(): Promise<BrainPage[]>;
    /** Le serveur tient le cerveau (fonction « brain »). */
    available(): Promise<boolean>;
    /** La nuit, le serveur sait remplir le cerveau avec les mails (fonction « brain-mail ») : l'interrupteur se montre. */
    mailAvailable(): Promise<boolean>;
    /** « Modifier le résumé » : le sien, que l'agent ne remplace plus. */
    summary(id: string, summary: string): Promise<BrainPage>;
    /** « Oublier », « Annuler », « Fait » sur une ligne. */
    entry(id: string, entryId: string, action: BrainEntryAction): Promise<BrainPage>;
    /** « Supprimer la page », pour de bon. */
    remove(id: string): Promise<void>;
    /** « Exporter » : un dossier Markdown, une page par fichier (Téléchargements sur le Mac, feuille de partage sur iOS). */
    export(): Promise<{ saved: string | null }>;
  };
  /** Les projets du serveur et l'agent Dev (main/projects.ts, fonction « projects »). Rien n'est gardé sur l'appareil. */
  projects: {
    /** Le serveur annonce les projets. */
    available(): Promise<boolean>;
    /** L'état de tous les projets, lu à l'instant. */
    list(): Promise<ProjectsState>;
    /** Ce qui a changé dans la copie de travail d'un projet. */
    diff(id: string): Promise<ProjectDiff>;
    /** « Annuler ce fichier » : il revient à son dernier commit (un fichier nouveau est supprimé). */
    revert(id: string, path: string): Promise<void>;
    commit(id: string, message: string): Promise<{ commit: string; subject: string }>;
    push(id: string): Promise<{ branch: string; output: string }>;
    /** « Mettre en ligne » : lancée sur le serveur, sans l'attendre ; la suite arrive avec l'état des projets (`Project.deploy`). */
    deploy(id: string): Promise<ProjectDeploy>;
    process(id: string, name: string, action: ProcessAction): Promise<void>;
    /** Les 200 dernières lignes du journal d'un processus : sa sortie et ses erreurs. */
    logs(id: string, name: string): Promise<{ out: string; err: string }>;
  };
  /** Le carnet d'erreurs des agents (main/lessons.ts). */
  lessons: {
    /** Toutes les leçons, proposées et gardées (vide : le serveur n'en tient pas). */
    list(): Promise<Lesson[]>;
    /** Le serveur tient le carnet (fonction « lessons »). */
    available(): Promise<boolean>;
    /** « Retenir » une leçon proposée dans la conversation. */
    create(draft: LessonDraft): Promise<Lesson>;
    /** « Oui » à une leçon proposée la nuit. */
    keep(id: string): Promise<Lesson>;
    /** « Non merci », ou « Oublier » : elle ne revient plus. */
    forget(id: string): Promise<void>;
  };
  documents: {
    list(): Promise<UserDocument[]>;
    /** La place prise et le plafond ; null : le serveur ne garde pas les documents (service absent ou trop ancien). */
    usage(): Promise<DocumentsUsage | null>;
    add(files: File[]): Promise<void>;
    /** Une nouvelle version du document (un CV mis à jour) : même fiche, nouveau fichier. */
    replace(id: string, file: File): Promise<void>;
    /** Les fichiers en train de partir vers le serveur (avec un message, ou depuis la page Documents). */
    uploads(): Promise<UploadProgress[]>;
    rename(id: string, name: string): Promise<void>;
    remove(id: string): Promise<void>;
    /** Le fichier, pour l'aperçu. */
    file(id: string): Promise<Uint8Array>;
    /** Le texte qui en a été tiré, pour l'aperçu des formats que l'app n'affiche pas. */
    text(id: string): Promise<string>;
    /** Sur le Mac dans Téléchargements (renvoie le nom donné), sur iOS dans la feuille de partage (null). */
    download(id: string): Promise<{ saved: string | null }>;
  };
  /** L'écran « En cours » : ce qui travaille sur tous tes appareils. */
  ongoing: {
    list(): Promise<Ongoing[]>;
    /** Arrête les sous-tâches d'une réponse : c'est l'agent qui les arrête, en quelques secondes. */
    stopTasks(conversationId: string, messageId: string, delegationId: string): Promise<void>;
  };
  /** Les applications connectées, sans passer par l'agent (src/main/account.ts). */
  apps: {
    /** Les applications que ton serveur propose. */
    catalog(): Promise<CatalogApp[]>;
    accounts(): Promise<ConnectedApp[]>;
    /**
     * Ouvre l'autorisation dans le navigateur, et rend le compte en attente : l'app relit les comptes jusqu'à le voir
     * actif. `replace` : le compte à reconnecter, déconnecté d'abord, dont le nouveau reprend le nom.
     */
    connect(toolkit: string, options?: { alias?: string; replace?: string; resume?: ConnectResume }): Promise<{ id: string; expiresAt: number }>;
    /**
     * Le compte de ce lien est actif et l'app va relancer l'agent : true si c'est bien à elle. false : le serveur l'a déjà
     * fait (l'app était fermée, ou trop longue). Un serveur d'avant Orion Sync 0.47.0 : toujours true.
     */
    resuming(id: string): Promise<boolean>;
    /** « Annuler » sur la carte : le serveur ne relancera pas l'agent pour ce lien. */
    forget(id: string): Promise<void>;
    rename(id: string, alias: string): Promise<ConnectedApp>;
    remove(id: string): Promise<void>;
  };
  usage: {
    /** L'utilisation de la semaine, en pourcentage de la limite. */
    week(): Promise<WeeklyUsage>;
  };
  /** Messages vocaux : la dictée, transcrite par la reconnaissance vocale d'Apple. iOS seulement (voir main/voice.ts). */
  voice: {
    start(options?: VoiceOptions): Promise<void>;
    /** Arrête l'enregistrement et renvoie le texte final. */
    stop(): Promise<VoiceResult>;
    cancel(): Promise<void>;
  };
  /**
   * « Écouter » une réponse, avec la voix d'iOS (main/speech.ts) : sur iPhone, la voix de la webview se tait avec le
   * bouton silencieux et ne baisse pas la musique. Sur Mac, la fenêtre lit elle-même (renderer/src/lib/speech.ts).
   */
  speech: {
    /** Dit les morceaux l'un après l'autre ; une lecture en cours s'arrête (sauf `append`). */
    speak(id: string, parts: string[], options?: SpeakOptions): Promise<void>;
    stop(): Promise<void>;
    /** Les voix françaises d'iOS (sur Mac : aucune, la fenêtre a les siennes). */
    voices(): Promise<SpeechVoice[]>;
  };
  preferences: {
    get(): Promise<Preferences>;
    set(patch: Partial<Preferences>): Promise<Preferences>;
  };
  /** « Parler à Orion » d'un geste : le bouton Action et Siri sur iPhone, un raccourci clavier ou un lien orion:// sur Mac. */
  talk: {
    /** Mac : le raccourci choisi est déjà pris par une autre app (il n'a pas pu être enregistré). */
    shortcutTaken(): Promise<boolean>;
  };
  /**
   * Copie dans le presse-papiers de macOS (d'iOS dans l'app iPhone) : du texte, ou du texte et la même chose mise en
   * forme (`html`, ticket 47), que Mail, Notes, Pages ou Gmail gardent au collage.
   */
  copy(content: string | { text: string; html?: string }): Promise<void>;
  /** Version d'Orion. */
  version(): Promise<string>;
  /** Le serveur est celui du créateur d'Orion (fonction `creator` d'Orion Sync) : le nom du moteur s'affiche. */
  creator(): Promise<boolean>;
  updates: {
    status(): Promise<UpdateStatus>;
    check(): Promise<UpdateStatus>;
    /** Redémarre Orion sur la nouvelle version, déjà téléchargée. */
    install(): Promise<void>;
  };
  notifications: {
    status(): Promise<NotificationStatus>;
    /** Envoie une notification d'essai et renvoie ce que macOS en a fait. */
    test(): Promise<NotificationStatus>;
    /** Ouvre Réglages Système > Notifications. */
    openSettings(): Promise<void>;
  };
  sync: {
    status(): Promise<SyncStatus>;
    /** Synchronise tout de suite (envoie, puis reçoit). */
    now(): Promise<SyncStatus>;
  };
  /** Le terminal du Mac pour les agents (Mac seulement). */
  mac: {
    state(): Promise<MacState>;
    set(patch: Partial<Pick<MacAccess, "enabled" | "level">>): Promise<MacState>;
    /** Retire une autorisation « pour toujours ». */
    forget(rule: string): Promise<MacState>;
    answer(id: string, choice: MacChoice): Promise<void>;
  };
  /** Les données de cet appareil que les agents peuvent lire (Mac et iOS). */
  deviceAccess: {
    state(): Promise<DeviceAccessState>;
    /** Allumer demande d'abord l'autorisation de macOS ou d'iOS ; refusée, l'interrupteur reste coupé. */
    set(kind: DeviceKind, enabled: boolean): Promise<DeviceAccessState>;
    /** Les réglages de confidentialité du système, pour autoriser Orion après un refus. */
    openSettings(kind: DeviceKind): Promise<void>;
    /** Choisir un dossier à partager (Fichiers) ; rien ne change si tu annules. */
    addFolder(): Promise<DeviceAccessState>;
    removeFolder(id: string): Promise<DeviceAccessState>;
    /** Les codes de connexion (ticket #41) : les mails, les sites jamais lus (une adresse qui n'en est pas une : erreur). */
    setCodes(patch: Partial<LoginCodePrefs>): Promise<DeviceAccessState>;
  };
  /** Le navigateur du Mac pour les agents (Mac seulement). */
  browser: {
    state(): Promise<BrowserState>;
    set(patch: Pick<BrowserAccess, "enabled">): Promise<BrowserState>;
    /** Ouvre chrome://inspect/#remote-debugging dans un onglet du navigateur ; sinon (`opened: false`), copie l'adresse. */
    openSetting(): Promise<{ opened: boolean }>;
    /** Se connecte au navigateur maintenant : il demande « Autoriser ». */
    authorize(): Promise<BrowserState>;
    /** Ferme la fenêtre des agents. */
    closeWindow(): Promise<BrowserState>;
    /** Prendre la main, la rendre. */
    control(action: "take" | "release"): Promise<BrowserState>;
  };
  screen: {
    /** Le serveur sait montrer l'écran des agents. */
    available(): Promise<boolean>;
    state(viewer?: string): Promise<ScreenState>;
    /** Allume l'écran s'il le faut, et donne de quoi le regarder. `viewer` : celui de cet appareil, s'il en a déjà un. */
    watch(viewer?: string): Promise<ScreenWatch>;
    take(viewer: string): Promise<ScreenState>;
    release(viewer: string): Promise<ScreenState>;
  };
  status(): Promise<ConnectionStatus>;
  onMessage(listener: (update: MessageUpdate) => void): () => void;
  onConversations(listener: (list: ConversationSummary[]) => void): () => void;
  onAgents(listener: (list: Agent[]) => void): () => void;
  onStatus(listener: (status: ConnectionStatus) => void): () => void;
  onUpdate(listener: (status: UpdateStatus) => void): () => void;
  onNotificationStatus(listener: (status: NotificationStatus) => void): () => void;
  onSync(listener: (status: SyncStatus) => void): () => void;
  onMac(listener: (state: MacState) => void): () => void;
  onDeviceAccess(listener: (state: DeviceAccessState) => void): () => void;
  onBrowser(listener: (state: BrowserState) => void): () => void;
  onVoice(listener: (update: VoiceUpdate) => void): () => void;
  onSpeech(listener: (event: SpeechEvent) => void): () => void;
  onAside(listener: (update: AsideUpdate) => void): () => void;
  onOngoing(listener: (list: Ongoing[]) => void): () => void;
  onDocuments(listener: (list: UserDocument[]) => void): () => void;
  onSkills(listener: (list: Skill[]) => void): () => void;
  onLessons(listener: (list: Lesson[]) => void): () => void;
  onBrain(listener: (pages: BrainPage[]) => void): () => void;
  /** Les adresses ou les mails des agents ont changé, ou le service vient d'annoncer « agent-mail » : les relire. */
  onAgentMail(listener: () => void): () => void;
  onRoutines(listener: (list: Routine[]) => void): () => void;
  onViews(listener: (snapshot: ViewsSnapshot) => void): () => void;
  /** Les épingles de la bibliothèque ont changé (ici, ou sur un autre appareil) : la relire. */
  onLibrary(listener: () => void): () => void;
  onIdeas(listener: (ideas: RoutineIdea[]) => void): () => void;
  onBrief(listener: (brief: Brief | null) => void): () => void;
  /** Toucher la notification du brief du matin (iPhone) : la page Aujourd'hui s'ouvre. */
  onOpenToday(listener: () => void): () => void;
  onSends(listener: (sends: HeldSend[]) => void): () => void;
  onSendRules(listener: (rules: SendRule[]) => void): () => void;
  /** Les cartes de lecture et de modification, ou les autorisations, ont changé (ticket 7). */
  onTrust(listener: () => void): () => void;
  /** Les pauses d'un groupe ont changé, ou le service vient d'annoncer qu'il sait les faire (ticket 16) : les relire. */
  onGroupState(listener: () => void): () => void;
  onUploads(listener: (list: UploadProgress[]) => void): () => void;
  /** Les réglages ont changé : connecté, ou déconnecté (Se déconnecter, appareil déconnecté d'ailleurs). */
  onSettings(listener: (settings: Settings) => void): () => void;
  /** Ouvrir une conversation (clic sur une notification). */
  onOpenConversation(listener: (conversationId: string) => void): () => void;
  /** « Parler à Orion » : le geste, Siri, le raccourci ou le lien. Une demande arrivée avant l'interface est rendue tout de suite. */
  onTalk(listener: (request: TalkRequest) => void): () => void;
  /** La mémoire d'un agent a changé (ici, ou sur un autre appareil) : son `agentId` ; `note:<messageId>` : les lignes d'une réponse, écrites par le service (ticket #19). */
  onAgentMemory(listener: (agentId: string) => void): () => void;
}

/** Les vues dans la conversation, telles que l'interface les reçoit (src/main/views.ts). */
export type ViewsSnapshot = {
  views: Record<string, View & { id: string; parent: string | null }>;
  items: Record<string, { id: string; data: ViewItem }[]>;
};
