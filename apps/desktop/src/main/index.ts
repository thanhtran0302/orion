import { app, BrowserWindow, clipboard, ClipboardItem, ipcMain, nativeTheme, Notification, shell } from "electron";
import { join } from "node:path";
import type {
  Agent,
  AgentInput,
  ApprovalChoice,
  AsideAction,
  AsideInput,
  AsideTone,
  AttachmentUpload,
  DeviceKind,
  RoutineInput,
  ChatMessage,
  ConnectionStatus,
  Conversation,
  GroupInput,
  MemoryChange,
  Preferences,
  ProfileTestInput,
  QuestionAnswer,
  SkillDraft,
  ReplyTo,
  VoiceNote,
  SendOptions,
  Settings,
  TestResult,
  VaultLoginInput,
} from "../shared/types";
import { DEVICE_KINDS, MASTER_ID } from "../shared/types";
import { retryable } from "../shared/retry";
import { showEngine } from "../shared/paths";
import { HermesClient, networkErrorMessage } from "./hermes";
import { hasProfileKey, loadDevEnv, publicSettings, resolveSettings, saveProfileKey } from "./settings";
import { devices, disconnect, sendCode, signInWith, signInWithServerKey, signOut, startSignIn } from "./signin";
import { createAgent, getAgent, listAgents, loadAgents, pinAgent, removeAgent, setSkillHolders, updateAgent } from "./agents";
import { profileNameError } from "./profileCheck";
import {
  allConversations,
  clearConversations,
  createConversation,
  createGroup,
  createThread,
  flush,
  forgetAgent,
  getConversation,
  loadConversations,
  pinConversation,
  removeConversation,
  scheduleSave,
  summaries,
  updateGroup,
} from "./conversations";
import { afterResumed, answerAnyway, resendMessage, resumeAfterTasks, resumeQueued, retryReply, sendMessage, speakerInstructions, speakerSession, stopConversation } from "./orchestrator";
import { react } from "./reactions";
import { cancelSend, networkBack, resendHeld, startOutbox } from "./outbox";
import { cancelBusy, noteStarted, noticeBusy, startBusyRetries, startedHere } from "./busyRetry";
import { queuedBehind, seenThrough } from "./resumed";
import type { OutboxEntry } from "../shared/outbox";
import { cancelWait } from "./waits";
import { decideSend, lineSends, listSends, notifySend, onSendAttention, onSends } from "./sends";
import { addRule, listRules, onRules, removeRule, setRulesDevice } from "./sendRules";
import { allowCommand, answerRequest, clearJournal, exportJournal, journal, listGrants, listRequests, notifyRequest, onAccessAttention, onTrust, removeGrant, setTrustDevice, trustAvailable } from "./trust";
import { setAgentTrust } from "./agents";
import { setConversationTrust } from "./conversations";
import { trustValue } from "../shared/trust";
import type { AccessChoice } from "../shared/types";
import { addAddress, addressesAvailable, addToVault, listAddresses, listVault, removeAddress, removeFromVault, replaceAddress, replaceInVault, vaultAvailable } from "./vault";
import { addressInput } from "../shared/vault";
import { noteRelay } from "./engines";
import { exportPreview, exportTeam, installTeam, previewTeam } from "./teams";
import { startSetup } from "./setup";
import { answerInThread, answerMission, noticeGroupMissions, stopMission, type Requester } from "./missions";
import { answerInGroup, approveInGroup, holdInGroup, resendToGroup, retryInGroup, sendToGroup, stopGroup } from "./groups";
import { groupHolds, onGroupState } from "./holds";
import { answerApproval, answerQuestion, isRunning, onRunEnded, onRunStarted, resumeRun } from "./runs";
import { askAside, closeAside, stopAside } from "./aside";
import {
  acceptIdea,
  createRoutine,
  declineIdea,
  listIdeas,
  listRoutines,
  onIdeas,
  onRoutines,
  pauseRoutine,
  removeRoutine,
  resumeRoutine,
  routineRuns,
  routinesAvailable,
  runRoutine,
  undoRoutine,
  updateRoutine,
} from "./routines";
import { findContacts, rotateRoutineHook, routineHook, routineSources, startRoutineInstructions } from "./routines";
import { reminderDone, remindLater } from "./routines";
import { startMessageTriggers } from "./messageTriggers";
import { noticeViews, onViews, pinView, putItem, undoView, viewsSnapshot } from "./views";
import { mailAction, mailDirectAvailable, readMailThread, undoMailAction } from "./mailDirect";
import type { MailRef } from "../shared/mailDirect";
import { agendaWeekAvailable, readAgendaWeek } from "./agendaWeek";
import { clearPins, forgetPinsOf, libraryFor, onLibrary, pinItem } from "./library";
import type { LibraryOwner } from "../shared/library";
import { noticeLaunches, startDelegations, stopTasks } from "./delegations";
import { ongoing } from "./ongoing";
import { downloadFile } from "./files";
import { onPushTap, onTodayTap, pushActive, pushPreferencesChanged, setForeground, watchRun } from "./push";
import { briefAvailable, declinePromise, discardBriefDraft, dismissBriefMail, draftsAvailable, followPromise, learnsAvailable, onBrief, onMeetingReminder, refreshBrief, replyRequest, replyText, todayBrief, undoLearned } from "./brief";
import { answerMac, forgetMacRule, macState, setMacAccess, startMac } from "./mac";
import { addDeviceFolder, deviceAccessOnFocus, deviceAccessState, openDeviceSettings, removeDeviceFolder, setDeviceKind, setLoginCodes, startDeviceAccess } from "./deviceAccess";
import { authorizeBrowser, browserState, closeBrowserWindow, controlBrowser, openBrowserSetting, setBrowserAccess, startBrowserControl } from "./browserControl";
import { browserBandChanged, startBrowserBand } from "./browserBand";
import { cachedMemory, changeMemory, readMemory } from "./memory";
import { memoryNoteOf, onMemoryNotes, removeHermesMemory, undoHermesMemory } from "./memory";
import { applyImport, fitImport, knowsYou, sortPasted, undoImport } from "./memory";
import { factsFrom, isImportSource } from "../shared/memoryImport";
import type { ImportResult } from "../shared/types";
import type { LoginCodePrefs } from "../shared/types";
import { agentMemory, changeAgentMemory, forgetAgentMemory, rememberFrom } from "./agentMemory";
import { editAgentMemory, expireAgentMemories, onAgentMemory, pinAgentMemory, removeAgentMemory, restoreAgentMemory, undoAgentMemory, untilAgentMemory } from "./agentMemory";
import { ALIAS_MAX, appsAccounts, appsCatalog, claimResume, forgetResume, linkApp, removeApp, renameApp, type LinkResume } from "./account";
import { appsChanged, rememberApps, startConnectedApps } from "./connectedApps";
import { applyPreferences, getPreferences, setPreferences } from "./preferences";
import { weeklyUsage } from "./usage";
import { checkForUpdates, installUpdate, startUpdates, updateStatus } from "./updates";
import { speak, speechVoices, stopSpeaking } from "./speech";
import { cancelVoice, startVoice, stopVoice } from "./voice";
import { listenForTalkLinks, startTalk, takeTalk, talkShortcutTaken } from "./talk";
import { voiceOptions } from "../shared/talk";
import { speakOptions } from "../shared/speech";
import { notificationStatus, notifyLoginCode, notifyMeeting, notifyUser, openNotificationSettings, testNotification, watchWindow, type NotifyDeps } from "./notify";
import { firstSyncDone, groupsOnServer, onServiceReady, restartSync, runsElsewhere, serviceHas, startSync, syncNow, syncOnFocus, syncStatus, type SyncUpdate } from "./sync";
import { deviceId } from "./sync";
import {
  addDocuments,
  currentUploads,
  deleteDocument,
  describeFrom,
  documentFile,
  documentsUsage,
  documentText,
  downloadDocument,
  listDocuments,
  onDocuments,
  onUploads,
  renameDocument,
  replaceDocument,
} from "./documents";
import { createSkill, hubSkills, installSkill, listSkills, onSkills, previewSkill, refreshSkills, removeSkill, skillMethod, skillsAvailable, updateSkill } from "./skills";
import { applySkillUpdates, skillUpdates } from "./skills";
import { createLesson, forgetLesson, forgetLessonsOf, keepLesson, lessonsAvailable, listLessons, onLessons } from "./lessons";
import { brainAvailable, brainEntry, brainMailAvailable, editBrainSummary, exportBrain, listBrain, onBrain, removeBrainPage } from "./brain";
import {
  agentMailAvailable,
  blockSender,
  createMailAddress,
  fileAttachment,
  flushAgentMailRemovals,
  listAgentMail,
  listMailAddresses,
  mailAccount,
  mailUsage,
  markAgentMail,
  onAgentMail,
  readAgentMail,
  removeAgentMail,
  setMailAddressState,
  unblockSender,
  undoRemoveAgentMail,
} from "./agentMail";
import { ADDRESS as MAIL_ADDRESS, MAIL_ID, SENDER as MAIL_SENDER, cleanHandle, validHandle } from "../shared/agentMail";
import { commitProject, deployProject, listProjects, processAction, processLogs, projectDiff, projectsAvailable, pushProject, revertFile, startProjects } from "./projects";
import { releaseScreen, screenAvailable, screenState, takeScreen, watchScreen } from "./screen";

let window: BrowserWindow | null = null;
let status: ConnectionStatus = { state: "checking" };

/**
 * Client de l'agent Hermes par défaut, ou d'un profil dédié (même serveur, préfixe /p/<profil>/). La clé de cet appareil
 * sert partout, profils compris : le serveur a celles des profils.
 */
function client(profile?: string): HermesClient {
  const { url, token } = resolveSettings();
  if (!url || !token) throw new Error("Connecte-toi d'abord à ton compte Orion.");
  return new HermesClient(url, token, profile);
}

/** Pour « Tester » : /v1/health répond sans jeton, /v1/toolsets vérifie la clé. */
async function probe(hermes: HermesClient): Promise<TestResult> {
  try {
    const health = await hermes.health();
    const toolsets = await hermes.toolsets();
    return { ok: true, version: health.version, toolsets };
  } catch (e) {
    return { ok: false, error: networkErrorMessage(e) };
  }
}

function send(channel: string, payload: unknown): void {
  window?.webContents.send(channel, payload);
}

function publish(conversation: Conversation, message: ChatMessage): void {
  scheduleSave();
  const index = conversation.messages.indexOf(message);
  send("orion:message", { conversationId: conversation.id, message, after: index > 0 ? conversation.messages[index - 1].id : null });
  send("orion:conversations", summaries());
  ongoingChanged();
  notifyUser(notifier, conversation, message);
}

/** Un message disparaît de la conversation : la réponse d'un message resté dans la boîte d'envoi, un envoi annulé. */
function unpublish(conversation: Conversation, message: ChatMessage): void {
  const index = conversation.messages.indexOf(message);
  if (index === -1) return;
  conversation.messages.splice(index, 1);
  conversation.updatedAt = Date.now();
  scheduleSave();
  send("orion:message", { conversationId: conversation.id, message, removed: true });
  send("orion:conversations", summaries());
  ongoingChanged();
}

/**
 * La boîte d'envoi (outbox.ts) : le serveur répond-il de nouveau ? Un groupe mené par le service passe par la synchro,
 * qui dit aussi si le service a déjà reçu le message ; le reste, par Hermes.
 */
async function reachable(_conversation: Conversation, entry: OutboxEntry): Promise<boolean> {
  if (entry.group && groupsOnServer()) return (await syncNow()).state === "ok";
  try {
    await client().health();
    return true;
  } catch {
    return false;
  }
}

let ongoingTimer: ReturnType<typeof setTimeout> | undefined;

/** L'écran « En cours » suit les réponses mot à mot : au plus une mise à jour toutes les 400 ms. */
function ongoingChanged(): void {
  ongoingTimer ??= setTimeout(() => {
    ongoingTimer = undefined;
    send("orion:ongoing", ongoing());
  }, 400);
}

/** Réponse prête ou feu vert attendu, alors qu'Orion n'est pas au premier plan : notification macOS et Dock. */
const notifier: NotifyDeps = {
  window: () => window,
  focus: () => focusWindow(),
  open: (conversationId) => send("orion:open-conversation", conversationId),
  today: () => send("orion:open-today", null),
  changed: (next) => send("orion:notification-status", next),
};

/**
 * Envoie un message de l'utilisateur. Chaque agent parle à son profil dédié s'il en a un : on vérifie d'abord
 * qu'on peut joindre le titulaire (ou chaque membre d'un groupe). Les réponses arrivent ensuite en arrière-plan.
 * Dans un groupe, si le service du serveur sait mener les tours de parole, c'est lui qui le fait (`groups.ts`).
 */
async function deliver(
  conversation: Conversation,
  text: string,
  uploads: AttachmentUpload[] = [],
  options: SendOptions & { notes?: string[] } = {},
): Promise<void> {
  // Le fil d'une mission qui attend ta réponse : ce que tu y écris lui répond, et l'agent reprend (missions.ts).
  if (conversation.mission && (await answerInThread(conversation, text, uploads, publish, requester))) return;
  const agents = listAgents();
  if (conversation.kind === "group") {
    for (const member of agents.filter((a) => conversation.agentIds.includes(a.id))) client(member.engine?.profile);
  } else if (conversation.agentIds.length > 0) {
    const agent = getAgent(conversation.agentIds[0]);
    if (!agent) throw new Error("Cet agent a été supprimé.");
    client(agent.engine?.profile);
  } else {
    client();
  }
  if (conversation.kind === "group" && groupsOnServer()) await sendToGroup(conversation, text, uploads, agents, publish, options);
  else await sendMessage(client, conversation, text, uploads, agents, publish, options);
}

/**
 * Qui a confié une mission, tel que le service le relancera avec le compte rendu : sa consigne et sa session là où il
 * l'a confiée. Dans un groupe mené par le service, la session est celle que le service lui donne (sans rien écrire ici).
 */
const requester: Requester = (parent, agentId) => {
  const agents = listAgents();
  const led = parent.kind === "group" && groupsOnServer();
  const sessionId = led && agentId ? (parent.sessions?.[agentId] ?? `${parent.sessionId}-${agentId}`) : speakerSession(parent, agentId, agents);
  return { instructions: speakerInstructions(parent, agentId, agents, led), sessionId };
};

/**
 * Bouton Stop. Un tour de groupe mené par le service s'arrête chez lui, comme la suite qu'il mène après des
 * sous-tâches (même dans une conversation directe) ; le reste, ici.
 */
async function stop(conversation: Conversation): Promise<void> {
  const led = conversation.messages.some((m) => m.onServer && m.status === "running");
  if ((conversation.kind === "group" && groupsOnServer()) || led) {
    try {
      if (await stopGroup(conversation)) return;
    } catch (e) {
      console.error("Arrêt du groupe :", (e as Error).message);
    }
  }
  await stopConversation(client, conversation, publish);
}

/**
 * « Réessayer » sur la dernière réponse, en échec ou interrompue. Dans un groupe mené par le service, c'est lui qui
 * refait le tour ; ailleurs, l'agent la refait d'ici. On vérifie d'abord qu'on peut le joindre, comme pour un envoi.
 */
async function retry(conversation: Conversation, messageId: string): Promise<void> {
  const reply = retryable(conversation.messages);
  if (!reply || reply.id !== messageId) throw new Error("Cette réponse ne peut plus être relancée.");
  const agents = listAgents();
  if (conversation.kind === "group") {
    for (const member of agents.filter((a) => conversation.agentIds.includes(a.id))) client(member.engine?.profile);
    if (groupsOnServer()) return retryInGroup(conversation, reply, agents, publish);
  }
  const agent = reply.agentId ? getAgent(reply.agentId) : undefined;
  if (reply.agentId && !agent) throw new Error("Cet agent a été supprimé.");
  client(agent?.engine?.profile);
  retryReply(client, conversation, reply, agents, publish);
}

function answer(conversation: Conversation, messageId: string, approvalId: string, choice: ApprovalChoice): Promise<void> {
  const message = conversation.messages.find((m) => m.id === messageId);
  if (message?.onServer) return approveInGroup(conversation, messageId, approvalId, choice);
  return answerApproval(client, conversation, messageId, approvalId, choice, publish);
}

function respond(conversation: Conversation, messageId: string, questionId: string, reply: QuestionAnswer): Promise<void> {
  const message = conversation.messages.find((m) => m.id === messageId);
  if (message?.onServer) return answerInGroup(conversation, messageId, questionId, reply);
  return answerQuestion(client, conversation, messageId, questionId, reply, publish);
}

/** La question à côté (aside.ts) : sa réponse part à l'interface au fil de l'écriture, jamais dans la conversation. */
function ask(conversation: Conversation, input: AsideInput): Promise<{ id: string }> {
  if (conversation.kind === "direct" && conversation.agentIds.length > 0 && !getAgent(conversation.agentIds[0])) throw new Error("Cet agent a été supprimé.");
  return askAside(client, conversation, listAgents(), input, (update) => send("orion:aside", update));
}

/** Une question, ou un passage avec ce qu'il faut en faire. Les longueurs restent celles d'un message. */
function asideInput(raw: unknown): AsideInput {
  const { question, agentId, selection } = (raw ?? {}) as { question?: unknown; agentId?: unknown; selection?: { text?: unknown; action?: unknown; tone?: unknown } };
  const who = typeof agentId === "string" && agentId ? { agentId } : {};
  if (selection) {
    const text = typeof selection.text === "string" ? selection.text.trim().slice(0, 8000) : "";
    const action = ["explain", "shorten", "tone"].find((a) => a === selection.action) as AsideAction | undefined;
    const tone = ["simple", "polite", "direct", "warm"].find((t) => t === selection.tone) as AsideTone | undefined;
    if (text && action) return { ...who, selection: { text, action, ...(tone ? { tone } : {}) } };
  } else if (typeof question === "string" && question.trim()) {
    return { ...who, question: question.trim().slice(0, 4000) };
  }
  throw new Error("Question vide.");
}

/** Une connexion à ranger : seulement les champs attendus, en texte (le service vérifie l'adresse et le reste). */
function vaultInput(raw: unknown): VaultLoginInput {
  const { origin, username, password, label } = (raw ?? {}) as Record<string, unknown>;
  if (typeof origin !== "string" || typeof username !== "string" || typeof password !== "string") throw new Error("Remplis le site, l'identifiant et le mot de passe.");
  return { origin, username, password, ...(typeof label === "string" && label.trim() ? { label: label.slice(0, 80) } : {}) };
}

function vaultId(raw: unknown, what = "Cette connexion n'est plus dans ton coffre."): string {
  if (typeof raw !== "string" || !/^vault_[a-f0-9]{1,64}$/.test(raw)) throw new Error(what);
  return raw;
}

const GONE_ADDRESS = "Cette adresse n'est plus dans ton coffre.";

/** La clé d'une routine (`<profil>:<tâche>`, ou `@trigger:<id>` pour une routine sur événement), telle que le service la donne. */
function routineKeyOf(raw: unknown): string {
  if (typeof raw !== "string" || !/^(@trigger|[A-Za-z0-9_-]{1,64}):[A-Za-z0-9_-]{1,100}$/.test(raw)) throw new Error("Cette routine n'existe plus.");
  return raw;
}

/** Une routine à créer ou à modifier : seulement les champs attendus, le service vérifie le reste. */
function routineInput(raw: unknown): RoutineInput {
  const r = (raw ?? {}) as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);
  const out: RoutineInput = {};
  if (r.name !== undefined) out.name = text(r.name, 200) ?? "";
  if (r.prompt !== undefined) out.prompt = text(r.prompt, 8000) ?? "";
  if (r.reminder !== undefined) out.reminder = text(r.reminder, 4000) ?? "";
  if (typeof r.conversationId === "string") out.conversationId = r.conversationId;
  if (typeof r.agentId === "string" || r.agentId === null) out.agentId = r.agentId as string | null;
  const s = r.schedule as Record<string, unknown> | undefined;
  if (s?.kind === "cron" && typeof s.expr === "string") out.schedule = { kind: "cron", expr: s.expr.slice(0, 100) };
  else if (s?.kind === "interval" && typeof s.minutes === "number") out.schedule = { kind: "interval", minutes: s.minutes };
  else if (s?.kind === "once" && typeof s.at === "string") out.schedule = { kind: "once", at: s.at.slice(0, 40) };
  // Une routine sur événement : ce qui la lance (le service vérifie la condition), et au plus tant de passages par heure.
  const t = r.trigger as Record<string, unknown> | undefined;
  if (t && ["mail", "message", "hook"].includes(t.kind as string) && JSON.stringify(t).length <= 20_000) out.trigger = JSON.parse(JSON.stringify(t)) as RoutineInput["trigger"];
  if (typeof r.perHour === "number" && Number.isInteger(r.perHour)) out.perHour = r.perHour;
  return out;
}

/**
 * Ramène la fenêtre d'Orion au premier plan. Fermée (le bouton rouge : l'app reste dans le Dock), elle se rouvre :
 * sinon un clic sur « réponse prête » ou « attend ton feu vert » n'ouvrait rien. `createWindow` la note aussitôt dans
 * `window` : un second appel n'en crée pas une autre. Elle s'ouvre sur la conversation la plus récente, celle qui vient
 * de bouger d'habitude. Sur iOS, la webview n'est jamais fermée.
 */
function focusWindow(): void {
  if (!window) createWindow();
  if (window?.isMinimized()) window.restore();
  window?.show();
  app.focus({ steal: true });
}

/** Ton serveur et la clé de cet appareil, pour les applications connectées. */
function serverAccess() {
  const access = resolveSettings();
  if (!access.url || !access.token) throw new Error("Connecte-toi d'abord à ton compte Orion.");
  return { url: access.url, token: access.token };
}

/** Un identifiant d'application (`gmail`, `googlecalendar`…) ou de compte (`ca_…`), tel que le serveur les donne. */
const appId = (value: unknown, what: string): string => {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new Error(`${what} inconnu.`);
  return value;
};
const aliasOf = (value: unknown): string => {
  const alias = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (!alias || [...alias].length > ALIAS_MAX) throw new Error(`Un nom de 1 à ${ALIAS_MAX} caractères.`);
  return alias;
};

/**
 * Un lien ouvert depuis une carte « Connecter » : de quoi relancer l'agent de la carte, là où il parle, pour un serveur
 * qui sait le faire (fonction « apps-resume », Orion Sync 0.47.0). Rien sinon : l'app relancera seule, comme avant.
 */
function linkResume(value: unknown): LinkResume | undefined {
  if (!serviceHas("apps-resume") || !value || typeof value !== "object") return undefined;
  const { conversationId, messageId, app } = value as Record<string, unknown>;
  if (typeof conversationId !== "string" || typeof messageId !== "string" || typeof app !== "string" || !app.trim()) return undefined;
  const conversation = getConversation(conversationId);
  const card = conversation?.messages.find((m) => m.id === messageId);
  if (!conversation || !card) return undefined;
  const agents = listAgents();
  const speaker = card.agentId ? agents.find((a) => a.id === card.agentId) : undefined;
  const { instructions, sessionId } = requester(conversation, speaker?.id);
  return {
    conversationId,
    messageId,
    app: app.trim().slice(0, 120),
    kind: conversation.kind,
    title: conversation.title,
    sessionId,
    agent: { ...(speaker ? { id: speaker.id } : {}), name: speaker?.name ?? "Orion", instructions, ...(speaker?.engine?.profile ? { profile: speaker.engine.profile } : {}) },
    names: agents.map(({ id, name }) => ({ id, name })),
  };
}

/** Connecté avec un compte, ou déconnecté : l'interface, l'état du serveur et la synchro suivent. */
function settingsChanged(next: Settings): void {
  send("orion:settings", next);
  void refreshStatus();
  restartSync();
}

async function refreshStatus(): Promise<ConnectionStatus> {
  const { url, token } = resolveSettings();
  if (!url || !token) status = { state: "unconfigured" };
  else {
    try {
      const health = await new HermesClient(url, token).health();
      status = { state: "ok", version: health.version };
    } catch (e) {
      status = { state: "error", error: networkErrorMessage(e) };
    }
  }
  send("orion:status", status);
  return status;
}

function conversationOrThrow(id: string): Conversation {
  const conversation = getConversation(id);
  if (!conversation) throw new Error("Conversation introuvable.");
  return conversation;
}

/** Le message d'agent auquel l'utilisateur répond, s'il est bien dans la conversation. Son auteur vient du message lui-même. */
function replyTarget(conversation: Conversation, raw?: ReplyTo): ReplyTo | undefined {
  const target = raw && conversation.messages.find((m) => m.id === raw.messageId && m.role === "assistant");
  const excerpt = typeof raw?.excerpt === "string" ? raw.excerpt.trim().slice(0, 1200) : "";
  return target && excerpt ? { messageId: target.id, ...(target.agentId ? { agentId: target.agentId } : {}), excerpt } : undefined;
}

/** Réponse à une question de l'agent : un texte, ou 1 à 4 choix. Hermes refuse plus de 16 384 caractères. */
function questionAnswer(raw: unknown): QuestionAnswer {
  const clean = (value: unknown) => (typeof value === "string" ? value.trim().slice(0, 4000) : "");
  if (Array.isArray(raw)) {
    const picked = raw.map(clean).filter(Boolean);
    if (picked.length > 0 && picked.length <= 4) return picked;
  } else if (clean(raw)) return clean(raw);
  throw new Error("Réponse vide.");
}

/** La durée d'un message vocal, si elle est plausible (au plus une heure). */
function voiceNote(raw?: VoiceNote): VoiceNote | undefined {
  const ms = raw?.durationMs;
  return typeof ms === "number" && Number.isFinite(ms) && ms >= 0 ? { durationMs: Math.round(Math.min(ms, 3_600_000)) } : undefined;
}

/**
 * « Copier » (ticket 47) : du texte, ou du texte et la même chose en HTML, écrits d'un coup. Mail, Notes, Pages ou Gmail
 * prennent le HTML ; un SMS ou le Terminal, le texte. Un HTML trop long n'est pas coupé (il serait cassé) : seul le texte
 * part.
 */
async function writeClipboard(content: unknown): Promise<void> {
  const raw = typeof content === "string" ? { text: content } : content && typeof content === "object" ? (content as { text?: unknown; html?: unknown }) : {};
  if (typeof raw.text !== "string") return;
  const text = raw.text.slice(0, 200_000);
  const html = typeof raw.html === "string" && raw.html.length <= 1_000_000 ? raw.html : "";
  if (html) await clipboard.write([new ClipboardItem({ "text/plain": text, "text/html": html })]);
  else await clipboard.writeText(text);
}

function registerIpc(): void {
  ipcMain.handle("settings:get", () => publicSettings());
  // Se connecter avec son compte (l'e-mail, puis le code reçu), et les appareils connectés au serveur (signin.ts).
  const email = (value: unknown): string => {
    if (typeof value !== "string" || !value.trim() || value.length > 254) throw new Error("Vérifie ton adresse e-mail.");
    return value.trim();
  };
  ipcMain.handle("account:send-code", (_e, address: unknown) => sendCode(email(address)));
  ipcMain.handle("account:sign-in", (_e, address: unknown, code: unknown) => {
    if (typeof code !== "string" || !/^\d{6}$/.test(code)) throw new Error("Le code a 6 chiffres.");
    return signInWith(email(address), code);
  });
  // Ou son propre serveur, sans compte : l'adresse et la clé de Hermes.
  ipcMain.handle("account:sign-in-key", (_e, url: unknown, key: unknown) => {
    if (typeof url !== "string" || !url.trim() || url.length > 500) throw new Error("Donne l'adresse de ton serveur.");
    if (typeof key !== "string" || !key.trim() || key.length > 1000) throw new Error("Donne la clé de l'API Hermes.");
    return signInWithServerKey(url, key);
  });
  ipcMain.handle("account:sign-out", () => signOut());
  ipcMain.handle("devices:list", () => devices());
  ipcMain.handle("devices:remove", (_e, id: unknown) => {
    if (typeof id !== "string" || !id || id.length > 200) throw new Error("Cet appareil n'existe pas.");
    return disconnect(id);
  });
  ipcMain.handle("status:get", () => status);
  ipcMain.handle("sync:status", () => syncStatus());
  ipcMain.handle("sync:now", () => syncNow());
  const viewerOf = (viewer: unknown) => (typeof viewer === "string" && viewer.length <= 200 ? viewer : undefined);
  ipcMain.handle("screen:available", () => screenAvailable());
  ipcMain.handle("screen:state", (_e, viewer: unknown) => screenState(viewerOf(viewer)));
  ipcMain.handle("screen:watch", (_e, viewer: unknown) => watchScreen(viewerOf(viewer)));
  ipcMain.handle("screen:take", (_e, viewer: unknown) => takeScreen(viewerOf(viewer) ?? ""));
  ipcMain.handle("screen:release", (_e, viewer: unknown) => releaseScreen(viewerOf(viewer) ?? ""));
  ipcMain.handle("app:version", () => app.getVersion());
  ipcMain.handle("app:creator", () => serviceHas("creator"));
  ipcMain.handle("clipboard:write", (_e, content: unknown) => writeClipboard(content));
  ipcMain.handle("updates:status", () => updateStatus());
  ipcMain.handle("updates:check", () => checkForUpdates());
  ipcMain.handle("updates:install", () => installUpdate());
  ipcMain.handle("notifications:status", () => notificationStatus());
  ipcMain.handle("notifications:test", () => testNotification(notifier));
  ipcMain.handle("notifications:open-settings", () => openNotificationSettings());
  ipcMain.handle("preferences:get", () => getPreferences());
  ipcMain.handle("usage:week", () => weeklyUsage(() => client()));
  ipcMain.handle("preferences:set", (_e, patch: Partial<Preferences>) => {
    const next = setPreferences(patch, window);
    if (patch.notify !== undefined) pushPreferencesChanged();
    // Le brief allumé, coupé ou réglé ici (Réglages, ou la page Aujourd'hui) : l'interface relit ses réglages.
    if (patch.brief !== undefined) send("orion:brief", todayBrief());
    return next;
  });

  const agentsChanged = () => {
    send("orion:agents", listAgents());
    send("orion:conversations", summaries());
  };
  ipcMain.handle("agents:list", () => listAgents());
  ipcMain.handle("agents:create", async (_e, input: AgentInput) => {
    const agent = await createAgent(input);
    agentsChanged();
    return agent;
  });
  ipcMain.handle("agents:update", async (_e, id: string, input: AgentInput) => {
    const agent = await updateAgent(id, input);
    agentsChanged();
    return agent;
  });
  ipcMain.handle("agents:pin", (_e, id: string, pinned: boolean) => {
    const agent = pinAgent(id, pinned);
    agentsChanged();
    return agent;
  });
  ipcMain.handle("agents:remove", (_e, id: string) => {
    removeAgent(id);
    forgetAgent(id);
    forgetAgentMemory(id);
    forgetLessonsOf(id);
    forgetPinsOf(id);
    agentsChanged();
  });
  // Mémoire affichée dans la fiche : la mémoire générale de Hermes chez Orion, celle du profil dédié d'un agent qui en a
  // un, sinon la mémoire propre de l'agent, gardée sur le Mac. La mémoire générale ne s'affiche que chez Orion.
  const agentOrThrow = (id: string) => {
    const agent = getAgent(id);
    if (!agent) throw new Error("Agent introuvable.");
    return agent;
  };
  const memoryKind = (agent: Agent) => (agent.master ? "general" : agent.engine ? "profile" : "agent");
  ipcMain.handle("agents:memory-cached", (_e, id: string) => {
    const agent = agentOrThrow(id);
    return memoryKind(agent) === "agent" ? agentMemory(id) : (cachedMemory(agent.engine?.profile) ?? null);
  });
  ipcMain.handle("agents:memory", (_e, id: string) => {
    const agent = agentOrThrow(id);
    const kind = memoryKind(agent);
    return kind === "agent" ? agentMemory(id) : readMemory(client(agent.engine?.profile), kind);
  });
  ipcMain.handle("agents:memory-change", async (_e, id: string, change: MemoryChange) => {
    const agent = agentOrThrow(id);
    const kind = memoryKind(agent);
    return kind === "agent" ? changeAgentMemory(id, change) : changeMemory(client(agent.engine?.profile), change, kind);
  });
  // Ticket #19 : annuler, punaiser, dater, corriger, oublier, remettre. La mémoire propre ici ; celle de Hermes (Orion,
  // profils dédiés) par le service, qui en tient l'historique (memory.ts, fonction « memory-journal »).
  const ownMemory = (id: string) => {
    const agent = agentOrThrow(id);
    if (memoryKind(agent) !== "agent") throw new Error("Cette mémoire est celle du serveur : ses souvenirs ne se punaisent, ne se datent ni ne se corrigent ici.");
    return id;
  };
  ipcMain.handle("agents:memory-undo", (_e, id: string, journalId: string) => {
    const agent = agentOrThrow(id);
    const kind = memoryKind(agent);
    // Une ligne de l'historique du service (mémoire de Hermes) commence par « mjh_ », même sous la réponse d'un agent à mémoire propre.
    if (kind === "agent" && !String(journalId).startsWith("mjh_")) return undoAgentMemory(id, journalId);
    return undoHermesMemory(client(agent.engine?.profile), journalId, kind === "agent" ? "general" : kind);
  });
  ipcMain.handle("agents:memory-pin", (_e, id: string, entryId: string, pinned: boolean) => pinAgentMemory(ownMemory(id), entryId, pinned === true));
  ipcMain.handle("agents:memory-until", (_e, id: string, entryId: string, until: string | null) => untilAgentMemory(ownMemory(id), entryId, typeof until === "string" ? until : null));
  ipcMain.handle("agents:memory-edit", (_e, id: string, entryId: string, text: string) => editAgentMemory(ownMemory(id), entryId, String(text ?? "")));
  ipcMain.handle("agents:memory-restore", (_e, id: string, entryId: string) => restoreAgentMemory(ownMemory(id), entryId));
  ipcMain.handle("agents:memory-remove", (_e, id: string, entryId: string, deny: boolean) => {
    const agent = agentOrThrow(id);
    const kind = memoryKind(agent);
    return kind === "agent" ? removeAgentMemory(id, entryId, deny === true) : removeHermesMemory(client(agent.engine?.profile), entryId, deny === true, kind);
  });
  ipcMain.handle("agents:memory-note", (_e, messageId: string) => memoryNoteOf(String(messageId ?? "")));
  // Importer sa mémoire de ChatGPT, Claude ou Grok (ticket #43) : toujours la mémoire générale (le client sans profil).
  ipcMain.handle("memory-import:knows", () => knowsYou(() => client()));
  ipcMain.handle("memory-import:sort", (_e, source: unknown, raw: unknown) =>
    sortPasted(client(), isImportSource(source) ? source : "other", typeof raw === "string" ? raw : ""),
  );
  ipcMain.handle("memory-import:fit", (_e, facts: unknown) => fitImport(client(), factsFrom(facts)));
  ipcMain.handle("memory-import:apply", (_e, facts: unknown, keepRest: unknown) => applyImport(client(), factsFrom(facts), keepRest === true));
  ipcMain.handle("memory-import:undo", (_e, result: ImportResult) => undoImport(client(), result));
  ipcMain.handle("agents:test-profile", async (_e, input: ProfileTestInput): Promise<TestResult> => {
    const profile = input.profile.trim();
    const { url, token } = resolveSettings();
    if (!url || !token) return { ok: false, error: "Connecte-toi d'abord à ton compte Orion." };
    const invalid = profileNameError(profile);
    if (invalid) return { ok: false, error: invalid };
    // Le serveur garde la clé du profil : lui seul peut l'essayer auprès de Hermes, et il la garde si elle marche.
    try {
      if (input.key?.trim()) await saveProfileKey(profile, input.key.trim());
      else if (!(await hasProfileKey(profile))) return { ok: false, error: `Donne la clé du profil « ${profile} ».` };
    } catch (e) {
      return { ok: false, error: networkErrorMessage(e) };
    }
    return probe(new HermesClient(url, token, profile));
  });

  ipcMain.handle("groups:create", (_e, input: GroupInput) => {
    const group = createGroup(input);
    send("orion:conversations", summaries());
    return group;
  });
  ipcMain.handle("groups:update", (_e, id: string, input: GroupInput) => {
    const group = updateGroup(id, input);
    send("orion:conversations", summaries());
    return group;
  });
  // Les pauses des groupes (ticket 16) : le bandeau, « Arrêter Léa » et « Reprendre ».
  ipcMain.handle("groups:holds", () => groupHolds());
  ipcMain.handle("groups:hold", (_e, conversationId: string, agentId: unknown, held: unknown) => {
    if (typeof agentId !== "string" || !agentId || typeof held !== "boolean") throw new Error("Ce membre ne se met pas en pause.");
    return holdInGroup(conversationOrThrow(conversationId), agentId, held);
  });

  ipcMain.handle("conversations:list", () => summaries());
  ipcMain.handle("conversations:get", (_e, id: string) => getConversation(id) ?? null);
  ipcMain.handle("conversations:create", (_e, agentId?: string | null) => {
    const conversation = createConversation(agentId);
    send("orion:conversations", summaries());
    return conversation;
  });
  ipcMain.handle("conversations:clear", () => {
    clearConversations();
    clearPins();
    send("orion:conversations", summaries());
  });
  ipcMain.handle("conversations:pin", (_e, id: string, pinned: boolean) => {
    pinConversation(id, pinned);
    send("orion:conversations", summaries());
  });
  // « Continuer dans un fil » (ticket #24) : une conversation à côté, avec le même agent.
  ipcMain.handle("conversations:thread", (_e, conversationId: string, messageId: unknown) => {
    const thread = createThread(conversationId, typeof messageId === "string" ? messageId : undefined);
    send("orion:conversations", summaries());
    return thread;
  });
  // Ses fils partent avec elle.
  ipcMain.handle("conversations:remove", (_e, id: string) => {
    for (const gone of removeConversation(id)) {
      closeAside(gone);
      forgetPinsOf(gone);
    }
    send("orion:conversations", summaries());
  });

  ipcMain.handle("chat:send", async (_e, conversationId: string, text: string, uploads: AttachmentUpload[] = [], options: SendOptions = {}) => {
    const conversation = conversationOrThrow(conversationId);
    if (!text.trim() && uploads.length === 0) return;
    await deliver(conversation, text.trim(), uploads, { queue: options.queue === true, replyTo: replyTarget(conversation, options.replyTo), voice: voiceNote(options.voice) });
  });
  ipcMain.handle("chat:stop", (_e, conversationId: string) => stop(conversationOrThrow(conversationId)));
  // La boîte d'envoi (outbox.ts) : un message qui attend le réseau ne part plus, ou repart après « Pas envoyé ».
  ipcMain.handle("chat:cancel-send", (_e, conversationId: string, messageId: unknown) => {
    if (typeof messageId === "string") cancelSend(conversationOrThrow(conversationId).id, messageId);
  });
  ipcMain.handle("chat:resend", (_e, conversationId: string) => resendHeld(conversationOrThrow(conversationId).id));
  // Moteurs saturés (busyRetry.ts, ticket 21) : « Annuler », le message ne repartira plus tout seul.
  ipcMain.handle("chat:cancel-busy", (_e, conversationId: string, messageId: unknown) => {
    if (typeof messageId === "string") cancelBusy(conversationOrThrow(conversationId).id, messageId);
  });
  ipcMain.handle("chat:retry", (_e, conversationId: string, messageId: unknown) => {
    if (typeof messageId !== "string") throw new Error("Cette réponse ne peut plus être relancée.");
    return retry(conversationOrThrow(conversationId), messageId);
  });
  ipcMain.handle("files:download", (_e, path: unknown, profile: unknown) => {
    if (typeof path !== "string" || !path.startsWith("/") || path.length > 2000) throw new Error("Fichier introuvable.");
    return downloadFile(path, typeof profile === "string" && profile.length <= 100 ? profile : undefined);
  });
  // Les documents de l'utilisateur, gardés sur le serveur (documents.ts).
  const documentId = (id: unknown): string => {
    if (typeof id !== "string" || !/^[0-9a-f]{16}$/.test(id)) throw new Error("Ce document n'existe pas.");
    return id;
  };
  // Les savoir-faire de la bibliothèque du serveur (skills.ts), et qui les a (agents.ts).
  const skillName = (name: unknown): string => {
    if (typeof name !== "string" || !name || name.length > 200) throw new Error("Ce savoir-faire n'existe pas.");
    return name;
  };
  const agentIds = (ids: unknown): string[] => (Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string" && Boolean(getAgent(id))) : []);
  const draftOf = (draft: unknown): SkillDraft => {
    const { title, summary, method } = (draft ?? {}) as Record<string, unknown>;
    return { title: String(title ?? ""), summary: String(summary ?? ""), method: String(method ?? "") };
  };
  /** Qui a quoi a changé ici : la liste des agents de l'interface aussi. */
  const holdersChanged = <T>(result: T): T => {
    send("orion:agents", listAgents());
    return result;
  };
  ipcMain.handle("skills:list", () => listSkills());
  ipcMain.handle("skills:available", () => skillsAvailable());
  ipcMain.handle("skills:refresh", () => refreshSkills());
  ipcMain.handle("skills:hub", (_e, query: unknown) => hubSkills(typeof query === "string" ? query.slice(0, 200) : ""));
  ipcMain.handle("skills:preview", (_e, id: unknown) => previewSkill(skillName(id)));
  ipcMain.handle("skills:install", async (_e, id: unknown, ids: unknown) => holdersChanged(await installSkill(skillName(id), agentIds(ids))));
  ipcMain.handle("skills:create", async (_e, draft: unknown, ids: unknown) => holdersChanged(await createSkill(draftOf(draft), agentIds(ids))));
  ipcMain.handle("skills:method", (_e, name: unknown) => skillMethod(skillName(name)));
  ipcMain.handle("skills:update", (_e, name: unknown, changes: unknown) => {
    const { title, summary, method } = (changes ?? {}) as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === "string" ? v : undefined);
    return updateSkill(skillName(name), { title: text(title), summary: text(summary), method: text(method) });
  });
  ipcMain.handle("skills:remove", async (_e, name: unknown) => holdersChanged(await removeSkill(skillName(name))));
  ipcMain.handle("skills:assign", (_e, name: unknown, ids: unknown) => holdersChanged(setSkillHolders(skillName(name), agentIds(ids))));
  // Les mises à jour des catalogues (ticket #22).
  ipcMain.handle("skills:updates", () => skillUpdates());
  ipcMain.handle("skills:apply-updates", (_e, accept: unknown) => applySkillUpdates(accept === true));

  // Les projets du serveur et l'agent Dev (projects.ts) : l'identifiant, le nom d'un processus et le chemin d'un fichier
  // sont vérifiés ici, le service vérifie le reste.
  const projectId = (id: unknown): string => {
    if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) throw new Error("Ce projet n'est plus sur ton serveur.");
    return id;
  };
  const processName = (name: unknown): string => {
    if (typeof name !== "string" || !name || name.length > 100 || /[/\\\s]/.test(name)) throw new Error("Ce processus n'existe plus.");
    return name;
  };
  ipcMain.handle("projects:available", () => projectsAvailable());
  ipcMain.handle("projects:list", () => listProjects());
  ipcMain.handle("projects:diff", (_e, id: unknown) => projectDiff(projectId(id)));
  ipcMain.handle("projects:revert", (_e, id: unknown, path: unknown) => {
    if (typeof path !== "string" || !path || path.length > 1000 || path.startsWith("/") || path.includes("\0") || path.split("/").includes("..")) throw new Error("Ce fichier n'est plus dans le projet.");
    return revertFile(projectId(id), path);
  });
  ipcMain.handle("projects:commit", (_e, id: unknown, message: unknown) => {
    if (typeof message !== "string" || !message.trim()) throw new Error("Écris un message pour ce commit.");
    if (message.length > 5000) throw new Error("Ce message est trop long.");
    return commitProject(projectId(id), message.trim());
  });
  ipcMain.handle("projects:push", (_e, id: unknown) => pushProject(projectId(id)));
  ipcMain.handle("projects:deploy", (_e, id: unknown) => deployProject(projectId(id)));
  ipcMain.handle("projects:process", (_e, id: unknown, name: unknown, action: unknown) => {
    if (action !== "start" && action !== "stop" && action !== "restart") throw new Error("Action inconnue.");
    return processAction(projectId(id), processName(name), action);
  });
  ipcMain.handle("projects:logs", (_e, id: unknown, name: unknown) => processLogs(projectId(id), processName(name)));

  // Le carnet d'erreurs des agents (lessons.ts).
  const lessonId = (id: unknown): string => {
    if (typeof id !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(id)) throw new Error("Cette leçon n'existe pas.");
    return id;
  };
  ipcMain.handle("lessons:list", () => listLessons());
  ipcMain.handle("lessons:available", () => lessonsAvailable());
  ipcMain.handle("lessons:create", (_e, draft: unknown) => {
    const { agentId, mistake, why, rule, skill, conversationId } = (draft ?? {}) as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === "string" ? v : undefined);
    if (typeof agentId !== "string" || !getAgent(agentId)) throw new Error("Cet agent n'existe plus.");
    return createLesson({ agentId, mistake: text(mistake) ?? "", why: text(why) ?? "", rule: text(rule) ?? "", skill: text(skill), conversationId: text(conversationId) });
  });
  ipcMain.handle("lessons:keep", (_e, id: unknown) => keepLesson(lessonId(id)));
  ipcMain.handle("lessons:forget", (_e, id: unknown) => forgetLesson(lessonId(id)));

  // Le cerveau d'Orion (brain.ts, ticket #25).
  const brainPageId = (id: unknown): string => {
    if (typeof id !== "string" || !/^brp_[0-9a-f]{10}$/.test(id)) throw new Error("Cette page n'est plus dans le cerveau.");
    return id;
  };
  ipcMain.handle("brain:list", () => listBrain());
  ipcMain.handle("brain:available", () => brainAvailable());
  ipcMain.handle("brain:mail-available", () => brainMailAvailable());
  ipcMain.handle("brain:summary", (_e, id: unknown, summary: unknown) => {
    if (typeof summary !== "string" || summary.length > 2000) throw new Error("Ce résumé est trop long.");
    return editBrainSummary(brainPageId(id), summary);
  });
  ipcMain.handle("brain:entry", (_e, id: unknown, entryId: unknown, action: unknown) => {
    if (typeof entryId !== "string" || !/^bre_[0-9a-f]{10}$/.test(entryId)) throw new Error("Cette ligne n'est plus sur la page.");
    if (action !== "strike" && action !== "restore" && action !== "done" && action !== "undone") throw new Error("Action inconnue.");
    return brainEntry(brainPageId(id), entryId, action);
  });
  ipcMain.handle("brain:remove", (_e, id: unknown) => removeBrainPage(brainPageId(id)));
  ipcMain.handle("brain:export", () => exportBrain());

  // Le courrier des agents (agentMail.ts, ticket #50) : la réception seule.
  const mailAgent = (id: unknown) => {
    const agent = typeof id === "string" ? getAgent(id) : undefined;
    if (!agent) throw new Error("Cet agent n'existe plus.");
    return agent;
  };
  const agentMailId = (id: unknown): string => {
    if (typeof id !== "string" || !MAIL_ID.test(id)) throw new Error("Ce mail n'est plus dans la boîte.");
    return id;
  };
  const mailAddressArg = (address: unknown): string => {
    if (typeof address !== "string" || !MAIL_ADDRESS.test(address)) throw new Error("Cette adresse n'existe pas.");
    return address;
  };
  const mailSender = (sender: unknown): string => {
    if (typeof sender !== "string" || sender.length > 254 || !MAIL_SENDER.test(sender)) throw new Error("Cet expéditeur n'a pas d'adresse lisible.");
    return sender.toLowerCase();
  };
  ipcMain.handle("agentMail:available", () => agentMailAvailable());
  ipcMain.handle("agentMail:addresses", () => listMailAddresses());
  ipcMain.handle("agentMail:list", (_e, agentId: unknown) => listAgentMail(mailAgent(agentId).id));
  ipcMain.handle("agentMail:account", () => mailAccount());
  ipcMain.handle("agentMail:create", (_e, agentId: unknown, handle: unknown) => {
    if (handle !== undefined && handle !== null && (typeof handle !== "string" || !validHandle(cleanHandle(handle)))) {
      return { ok: false, code: "invalid", error: "Cette fin d'adresse n'est pas valable : des lettres, des chiffres et des tirets, de 2 à 30." };
    }
    return createMailAddress(mailAgent(agentId), typeof handle === "string" ? cleanHandle(handle) : undefined);
  });
  ipcMain.handle("agentMail:set-state", (_e, agentId: unknown, state: unknown) => {
    if (state !== "open" && state !== "closed") throw new Error("Couper, ou rouvrir.");
    return setMailAddressState(mailAgent(agentId).id, state);
  });
  ipcMain.handle("agentMail:read", (_e, id: unknown) => readAgentMail(agentMailId(id)));
  ipcMain.handle("agentMail:mark", (_e, id: unknown, patch: unknown) => {
    const { read, pinned } = (patch ?? {}) as { read?: unknown; pinned?: unknown };
    if ((read !== undefined && typeof read !== "boolean") || (pinned !== undefined && typeof pinned !== "boolean") || (read === undefined && pinned === undefined)) throw new Error("Lu, ou épinglé.");
    return markAgentMail(agentMailId(id), { ...(read !== undefined ? { read } : {}), ...(pinned !== undefined ? { pinned } : {}) });
  });
  ipcMain.handle("agentMail:remove", (_e, id: unknown) => removeAgentMail(agentMailId(id)));
  ipcMain.handle("agentMail:undo-remove", (_e, id: unknown) => undoRemoveAgentMail(agentMailId(id)));
  ipcMain.handle("agentMail:file", (_e, id: unknown, n: unknown) => {
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 1000) throw new Error("Cette pièce jointe n'existe pas.");
    return fileAttachment(agentMailId(id), n);
  });
  ipcMain.handle("agentMail:block", (_e, address: unknown, sender: unknown) => blockSender(mailAddressArg(address), mailSender(sender)));
  ipcMain.handle("agentMail:unblock", (_e, address: unknown, sender: unknown) => unblockSender(mailAddressArg(address), mailSender(sender)));
  ipcMain.handle("agentMail:usage", () => mailUsage());

  ipcMain.handle("documents:list", () => listDocuments());
  ipcMain.handle("documents:usage", () => documentsUsage());
  ipcMain.handle("documents:add", (_e, uploads: AttachmentUpload[]) => addDocuments(uploads));
  ipcMain.handle("documents:replace", (_e, id: unknown, upload: AttachmentUpload) => replaceDocument(documentId(id), upload));
  ipcMain.handle("documents:uploads", () => currentUploads());
  ipcMain.handle("documents:rename", (_e, id: unknown, name: unknown) => {
    if (typeof name !== "string" || !name.trim() || name.length > 200) throw new Error("Donne un nom au document.");
    return renameDocument(documentId(id), name);
  });
  ipcMain.handle("documents:remove", (_e, id: unknown) => deleteDocument(documentId(id)));
  ipcMain.handle("documents:file", (_e, id: unknown) => documentFile(documentId(id)));
  ipcMain.handle("documents:text", (_e, id: unknown) => documentText(documentId(id)));
  ipcMain.handle("documents:download", (_e, id: unknown) => downloadDocument(documentId(id)));
  // L'écran « En cours » (ongoing.ts), et l'arrêt des sous-tâches d'une réponse (delegations.ts).
  ipcMain.handle("ongoing:list", () => ongoing());
  ipcMain.handle("ongoing:stop-tasks", (_e, conversationId: string, messageId: string, delegationId: string) => {
    if (![conversationId, messageId, delegationId].every((v) => typeof v === "string" && v.length <= 200)) throw new Error("Sous-tâches introuvables.");
    return stopTasks(conversationId, messageId, delegationId);
  });
  // Le terminal du Mac pour les agents (mac.ts).
  ipcMain.handle("mac:state", () => macState());
  ipcMain.handle("mac:set", (_e, patch: Parameters<typeof setMacAccess>[0]) => setMacAccess(patch));
  ipcMain.handle("mac:forget", (_e, rule: string) => forgetMacRule(rule));
  ipcMain.handle("mac:answer", (_e, id: string, choice: "once" | "always" | "deny") => answerMac(id, choice));
  // Ce que les agents peuvent lire sur cet appareil (deviceAccess.ts), sur le Mac comme sur iOS.
  const kindOf = (kind: unknown): DeviceKind => {
    if (!(DEVICE_KINDS as readonly unknown[]).includes(kind)) throw new Error("Donnée inconnue.");
    return kind as DeviceKind;
  };
  ipcMain.handle("device-access:state", () => deviceAccessState());
  ipcMain.handle("device-access:set", (_e, kind: unknown, enabled: unknown) => setDeviceKind(kindOf(kind), enabled === true));
  ipcMain.handle("device-access:open-settings", (_e, kind: unknown) => openDeviceSettings(kindOf(kind)));
  ipcMain.handle("device-access:add-folder", () => addDeviceFolder());
  ipcMain.handle("device-access:remove-folder", (_e, id: unknown) => removeDeviceFolder(String(id)));
  ipcMain.handle("device-access:set-codes", (_e, patch: unknown) => setLoginCodes((patch ?? {}) as Partial<LoginCodePrefs>));
  // Le navigateur du Mac pour les agents (browserControl.ts).
  ipcMain.handle("browser:state", () => browserState());
  ipcMain.handle("browser:set", (_e, patch: { enabled?: unknown }) => setBrowserAccess({ enabled: patch?.enabled === true }));
  ipcMain.handle("browser:open-setting", () => openBrowserSetting());
  ipcMain.handle("browser:authorize", () => authorizeBrowser());
  ipcMain.handle("browser:close-window", () => closeBrowserWindow());
  ipcMain.handle("browser:control", (_e, action: unknown) => controlBrowser(action === "take" ? "take" : "release"));
  // Messages vocaux (iOS) : la dictée, son texte et le niveau du micro au fur et à mesure (voice.ts).
  ipcMain.handle("voice:start", (_e, options: unknown) => startVoice((update) => send("orion:voice", update), voiceOptions(options)));
  ipcMain.handle("voice:stop", () => stopVoice());
  ipcMain.handle("voice:cancel", () => cancelVoice());
  // « Écouter » (iOS) : la voix d'iOS dit les morceaux d'une réponse, et prévient à la fin (speech.ts). La voix de l'agent,
  // la vitesse, et `append` pour une réponse lue pendant qu'elle s'écrit (ticket 23).
  ipcMain.handle("speech:speak", (_e, id: unknown, parts: unknown, options: unknown) =>
    speak(String(id), Array.isArray(parts) ? parts.filter((p): p is string => typeof p === "string") : [], speakOptions(options), (event) => send("orion:speech", event)),
  );
  ipcMain.handle("speech:stop", () => stopSpeaking());
  ipcMain.handle("speech:voices", () => speechVoices());
  // « Parler à Orion » (talk.ts) : la demande qui attend l'interface, et le raccourci du Mac pris par une autre app.
  ipcMain.handle("talk:take", () => takeTalk());
  ipcMain.handle("talk:shortcut-taken", () => talkShortcutTaken());
  ipcMain.handle("chat:answer", (_e, conversationId: string, messageId: string, approvalId: string, choice: ApprovalChoice) =>
    answer(conversationOrThrow(conversationId), messageId, approvalId, choice),
  );
  ipcMain.handle("chat:respond", (_e, conversationId: string, messageId: string, questionId: string, raw: unknown) =>
    respond(conversationOrThrow(conversationId), messageId, questionId, questionAnswer(raw)),
  );
  // « Configure-moi » (setup.ts) : la phrase d'accueil d'un agent vierge, sans run.
  ipcMain.handle("chat:setup", (_e, conversationId: string) => startSetup(conversationOrThrow(conversationId), publish));
  ipcMain.handle("aside:ask", (_e, conversationId: string, raw: unknown) => ask(conversationOrThrow(conversationId), asideInput(raw)));
  // Les envois en ton nom retenus par le serveur (sends.ts).
  ipcMain.handle("sends:list", () => listSends());
  ipcMain.handle("sends:decide", (_e, id: unknown, decision: unknown) => {
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id) || (decision !== "send" && decision !== "cancel")) throw new Error("Cet envoi n'existe plus.");
    return decideSend(id, decision);
  });
  // Le feu vert intelligent (ticket 42) : les lignes sous les réponses, et les règles des envois (sendRules.ts).
  ipcMain.handle("sends:lines", () => lineSends());
  ipcMain.handle("sendRules:available", () => serviceHas("sends-review"));
  ipcMain.handle("sendRules:list", () => listRules());
  ipcMain.handle("sendRules:add", (_e, input: unknown) => addRule(input));
  ipcMain.handle("sendRules:remove", (_e, id: unknown) => {
    if (typeof id !== "string" || !/^sr_[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("Cette règle n'existe plus.");
    removeRule(id);
  });
  // Les niveaux de confiance (trust.ts, ticket 7) : les niveaux, les cartes de lecture et de modification, les
  // autorisations, le journal.
  ipcMain.handle("trust:available", () => trustAvailable());
  ipcMain.handle("trust:set-agent", (_e, agentId: unknown, level: unknown) => {
    const value = trustValue(level);
    if (typeof agentId !== "string" || !value) throw new Error("Ce niveau n'existe pas.");
    const agent = setAgentTrust(agentId, value);
    agentsChanged();
    return agent;
  });
  ipcMain.handle("trust:set-conversation", (_e, conversationId: unknown, level: unknown) => {
    const value = level === null ? null : trustValue(level);
    if (typeof conversationId !== "string" || value === undefined) throw new Error("Ce niveau n'existe pas.");
    setConversationTrust(conversationId, value);
    send("orion:conversations", summaries());
  });
  ipcMain.handle("trust:requests", () => listRequests());
  ipcMain.handle("trust:answer", (_e, id: unknown, choice: unknown) => {
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id) || !["once", "conversation", "always", "deny"].includes(choice as string)) throw new Error("Cette demande n'existe plus.");
    return answerRequest(id, choice as AccessChoice);
  });
  ipcMain.handle("trust:grants", () => listGrants());
  ipcMain.handle("trust:allow-command", (_e, agentId: unknown, command: unknown) => {
    if (typeof agentId !== "string" || typeof command !== "string") throw new Error("Cette demande ne se retient pas.");
    return allowCommand(agentId, command);
  });
  ipcMain.handle("trust:remove-grant", (_e, id: unknown) => {
    if (typeof id !== "string" || !/^g_[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("Cette autorisation n'existe plus.");
    removeGrant(id);
  });
  ipcMain.handle("trust:journal", (_e, options: unknown) => {
    const o = (options ?? {}) as Record<string, unknown>;
    return journal({
      ...(typeof o.before === "number" ? { before: o.before } : {}),
      ...(typeof o.agentId === "string" ? { agentId: o.agentId } : {}),
      ...(typeof o.conversationId === "string" ? { conversationId: o.conversationId } : {}),
      ...(typeof o.limit === "number" ? { limit: o.limit } : {}),
    });
  });
  ipcMain.handle("trust:export", (_e, from: unknown, to: unknown) => {
    if (typeof from !== "number" || typeof to !== "number" || from >= to) throw new Error("Choisis des dates dans l'ordre.");
    return exportJournal(from, to);
  });
  ipcMain.handle("trust:clear-journal", () => clearJournal());
  // Les missions entre agents (missions.ts) : les arrêter depuis leur carte.
  ipcMain.handle("missions:stop", (_e, messageId: unknown, missionId: unknown) => {
    if (typeof messageId !== "string" || typeof missionId !== "string" || !messageId || !missionId) throw new Error("Cette mission n'existe plus.");
    return stopMission(messageId, missionId);
  });
  // La réponse à la question d'une mission, depuis sa carte (missions.ts).
  ipcMain.handle("missions:answer", (_e, messageId: unknown, missionId: unknown, text: unknown) => {
    if (typeof messageId !== "string" || typeof missionId !== "string" || !messageId || !missionId) throw new Error("Cette mission n'existe plus.");
    if (typeof text !== "string" || text.length > 8000) throw new Error("Cette réponse est trop longue.");
    return answerMission(messageId, missionId, text, publish, requester);
  });
  // Les équipes (teams.ts) : la galerie et les fichiers .orion.md, relus avant d'installer ; le partage d'un groupe.
  ipcMain.handle("teams:preview", (_e, source: unknown) => previewTeam(source));
  ipcMain.handle("teams:install", async (_e, previewId: unknown) => {
    try {
      return await installTeam(String(previewId));
    } finally {
      agentsChanged();
      send("orion:conversations", summaries());
    }
  });
  ipcMain.handle("teams:export-preview", (_e, groupId: unknown) => exportPreview(String(groupId)));
  ipcMain.handle("teams:export", (_e, groupId: unknown, choices: unknown) => {
    const { keep, apps } = (choices ?? {}) as { keep?: unknown; apps?: unknown };
    const strings = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.length <= 200).slice(0, 500) : []);
    return exportTeam(String(groupId), { keep: strings(keep), apps: strings(apps) });
  });
  // Le coffre du serveur (vault.ts) : le mot de passe part au service tel quel, sans être gardé ici.
  ipcMain.handle("vault:available", () => vaultAvailable());
  ipcMain.handle("vault:list", () => listVault());
  ipcMain.handle("vault:add", (_e, raw: unknown) => addToVault(vaultInput(raw)));
  ipcMain.handle("vault:replace", (_e, id: unknown, password: unknown) => {
    if (typeof password !== "string") throw new Error("Écris le nouveau mot de passe.");
    return replaceInVault(vaultId(id), password);
  });
  ipcMain.handle("vault:remove", (_e, id: unknown) => removeFromVault(vaultId(id)));
  // Les adresses : pareil, l'adresse part au service telle quelle, sans être gardée ici.
  ipcMain.handle("vault:addresses-available", () => addressesAvailable());
  ipcMain.handle("vault:addresses", () => listAddresses());
  ipcMain.handle("vault:add-address", (_e, raw: unknown) => addAddress(addressInput(raw)));
  ipcMain.handle("vault:replace-address", (_e, id: unknown, raw: unknown) => replaceAddress(vaultId(id, GONE_ADDRESS), addressInput(raw)));
  ipcMain.handle("vault:remove-address", (_e, id: unknown) => removeAddress(vaultId(id, GONE_ADDRESS)));
  ipcMain.handle("chat:cancel-wait", (_e, waitId: unknown, conversationId: unknown) => {
    // `<réponse>:0` pour un bloc de l'agent, `<réponse>:p-1a2b3c4d` pour une promesse suivie depuis le brief.
    if (typeof waitId !== "string" || !/^[A-Za-z0-9-]{1,64}:(\d{1,2}|p-[0-9a-f]{8})$/.test(waitId)) throw new Error("Cette attente n'existe plus.");
    const messageId = waitId.split(":")[0];
    // Depuis le brief, la conversation est connue même si la réponse n'est plus sur cet appareil.
    const conversation = allConversations().find((c) => c.messages.some((m) => m.id === messageId)) ?? (typeof conversationId === "string" ? getConversation(conversationId) : undefined);
    if (!conversation) throw new Error("Cette attente n'existe plus.");
    return cancelWait(conversation, waitId, publish);
  });
  // « C'est plutôt pour Gabrielle · Lui demander » (jev.ts) : le message part dans sa dernière conversation directe (ou
  // une nouvelle), qui s'ouvre.
  ipcMain.handle("chat:forward", async (_e, conversationId: string, messageId: unknown) => {
    const conversation = conversationOrThrow(conversationId);
    const message = conversation.messages.find((m) => m.id === messageId && m.role === "user");
    const agent = message?.hint && getAgent(message.hint.agentId);
    if (!message?.hint || !agent) throw new Error("Cet agent n'existe plus.");
    const target =
      allConversations()
        .filter((c) => c.kind === "direct" && c.agentIds[0] === agent.id && !c.mission && !c.parent)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? createConversation(agent.id);
    message.hint = { ...message.hint, used: true };
    publish(conversation, message);
    send("orion:open-conversation", target.id);
    await deliver(target, message.text);
  });

  // Les réactions (reactions.ts) : la tienne sur une réponse, sans rien envoyer à l'agent ; et « Lui faire répondre »
  // quand l'agent a réagi à ton message au lieu d'y répondre.
  ipcMain.handle("chat:react", (_e, conversationId: string, messageId: unknown, emoji: unknown) => {
    if (typeof messageId !== "string") throw new Error("Cette réponse n'existe plus.");
    react(conversationOrThrow(conversationId), messageId, typeof emoji === "string" ? emoji : null, publish);
  });
  ipcMain.handle("chat:answer-anyway", (_e, conversationId: string, messageId: unknown) => {
    const conversation = conversationOrThrow(conversationId);
    if (typeof messageId !== "string") throw new Error("Ce message n'existe plus.");
    if (conversation.kind === "group") throw new Error("Mentionne le membre qui doit répondre.");
    const agent = conversation.agentIds[0] ? getAgent(conversation.agentIds[0]) : undefined;
    if (conversation.agentIds[0] && !agent) throw new Error("Cet agent a été supprimé.");
    client(agent?.engine?.profile);
    answerAnyway(client, conversation, messageId, listAgents(), publish);
  });

  // Les vues dans la conversation (views.ts) : les gestes de l'utilisateur.
  ipcMain.handle("views:list", () => viewsSnapshot());
  ipcMain.handle("views:put-item", (_e, viewId: unknown, id: unknown, data: unknown) => {
    if (typeof viewId !== "string" || typeof id !== "string") throw new Error("Vue invalide.");
    if (data !== null && (typeof data !== "object" || Array.isArray(data))) throw new Error("Élément invalide.");
    putItem(viewId, id, data as Record<string, unknown> | null);
  });
  ipcMain.handle("views:pin", (_e, viewId: unknown, pinned: unknown) => {
    if (typeof viewId !== "string") throw new Error("Vue invalide.");
    pinView(viewId, pinned === true);
  });
  ipcMain.handle("views:undo", (_e, viewId: unknown) => {
    if (typeof viewId !== "string") throw new Error("Vue invalide.");
    undoView(viewId);
  });

  // La vue Mail sans l'agent (mailDirect.ts, ticket 29) : lire un fil, archiver, marquer comme lu, annuler.
  const mailRefOf = (raw: unknown): MailRef => {
    const o = (raw ?? {}) as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === "string" && v.length > 0 && v.length <= 300 ? v : undefined);
    const ref = { account: text(o.account), thread: text(o.thread), message: text(o.message) };
    if (!ref.thread && !ref.message) throw new Error("Quel mail ?");
    return Object.fromEntries(Object.entries(ref).filter(([, v]) => v)) as MailRef;
  };
  ipcMain.handle("mail:available", () => mailDirectAvailable());
  ipcMain.handle("mail:thread", (_e, ref: unknown, fresh: unknown) => readMailThread(mailRefOf(ref), fresh === true));
  ipcMain.handle("mail:action", (_e, kind: unknown, ref: unknown, context: unknown) => {
    if (kind !== "archive" && kind !== "read") throw new Error("Archiver, ou marquer comme lu.");
    const c = (context ?? {}) as Record<string, unknown>;
    const text = (v: unknown, max: number) => (typeof v === "string" && v ? v.slice(0, max) : undefined);
    return mailAction(kind, mailRefOf(ref), { from: text(c.from, 300), subject: text(c.subject, 300), conversationId: text(c.conversationId, 200) });
  });
  ipcMain.handle("mail:undo", (_e, id: unknown, ref: unknown) => {
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) throw new Error("Rien à annuler.");
    return undoMailAction(id, ref ? mailRefOf(ref) : undefined);
  });

  // La vraie semaine de Google Agenda dans la vue Agenda (agendaWeek.ts, ticket 30).
  ipcMain.handle("agenda:available", () => agendaWeekAvailable());
  ipcMain.handle("agenda:week", (_e, from: unknown, to: unknown) => {
    const day = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
    if (!day(from) || !day(to)) throw new Error("Choisis des jours.");
    return readAgendaWeek(from as string, to as string);
  });

  // La bibliothèque d'un agent ou d'un groupe (library.ts, ticket 48) : calculée ici, les épingles synchronisées.
  const libraryOwner = (raw: unknown): LibraryOwner => {
    const { agentId, groupId } = (raw ?? {}) as { agentId?: unknown; groupId?: unknown };
    if (typeof agentId === "string" && getAgent(agentId)) return { agentId };
    if (typeof groupId === "string" && getConversation(groupId)?.kind === "group") return { groupId };
    throw new Error("Cette bibliothèque n'existe plus.");
  };
  ipcMain.handle("library:list", (_e, owner: unknown) => libraryFor(libraryOwner(owner)));
  ipcMain.handle("library:pin", (_e, owner: unknown, key: unknown, pinned: unknown) => {
    if (typeof key !== "string" || !/^[a-z0-9]{1,20}$/.test(key)) throw new Error("Cet élément n'est plus dans la bibliothèque.");
    pinItem(libraryOwner(owner), key, pinned === true);
  });

  // Les routines des agents, tenues par le service du serveur (routines.ts).
  ipcMain.handle("routines:available", () => routinesAvailable());
  ipcMain.handle("routines:list", () => listRoutines());
  ipcMain.handle("routines:runs", (_e, key: unknown) => routineRuns(routineKeyOf(key)));
  ipcMain.handle("routines:create", (_e, input: unknown) => createRoutine(routineInput(input)));
  ipcMain.handle("routines:update", (_e, key: unknown, input: unknown) => updateRoutine(routineKeyOf(key), routineInput(input)));
  ipcMain.handle("routines:pause", (_e, key: unknown) => pauseRoutine(routineKeyOf(key)));
  ipcMain.handle("routines:resume", (_e, key: unknown) => resumeRoutine(routineKeyOf(key)));
  ipcMain.handle("routines:run", (_e, key: unknown) => runRoutine(routineKeyOf(key)));
  ipcMain.handle("routines:remove", (_e, key: unknown) => removeRoutine(routineKeyOf(key)));
  ipcMain.handle("routines:undo", (_e, key: unknown, messageId: unknown) => {
    if (typeof messageId !== "string" || !messageId) throw new Error("Réponse inconnue.");
    return undoRoutine(routineKeyOf(key), messageId);
  });
  // « Fait » et « Plus tard » d'un rappel, depuis la vue Rappels ou son message (tickets 31 et 8).
  const reminderMessageOf = (raw: unknown): string | undefined => {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== "string" || !raw || raw.length > 200) throw new Error("Ce rappel n'existe plus.");
    return raw;
  };
  ipcMain.handle("routines:done", (_e, key: unknown, done: unknown, messageId: unknown) => reminderDone(routineKeyOf(key), done !== false, reminderMessageOf(messageId)));
  ipcMain.handle("routines:later", (_e, key: unknown, at: unknown, messageId: unknown) => {
    if (typeof at !== "number" || !Number.isFinite(at)) throw new Error("Choisis une heure à venir.");
    return remindLater(routineKeyOf(key), Math.round(at), reminderMessageOf(messageId));
  });
  // Les routines sur événement (ticket 49) : l'adresse web, et les contacts pour « Quand un message arrive ».
  ipcMain.handle("routines:hook", (_e, key: unknown) => routineHook(routineKeyOf(key)));
  ipcMain.handle("routines:rotate-hook", (_e, key: unknown) => rotateRoutineHook(routineKeyOf(key)));
  ipcMain.handle("routines:contacts", (_e, query: unknown) => findContacts(typeof query === "string" ? query.slice(0, 100) : ""));
  ipcMain.handle("routines:sources", () => routineSources());
  // Les idées du rêve de nuit (apps/sync/src/ideas.ts).
  const ideaId = (id: unknown): string => {
    if (typeof id !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(id)) throw new Error("Cette idée n'est plus proposée.");
    return id;
  };
  // Le brief du matin (apps/sync/src/brief.ts).
  ipcMain.handle("brief:available", () => briefAvailable());
  ipcMain.handle("brief:today", () => todayBrief());
  ipcMain.handle("brief:refresh", () => refreshBrief());
  ipcMain.handle("brief:dismiss", (_e, item: unknown) => {
    if (typeof item !== "string" || !item || item.length > 300) throw new Error("Ce mail n'est plus dans le brief.");
    return dismissBriefMail(item);
  });
  // « Préparer une réponse » : Orion écrit un brouillon, dans une conversation à lui. Le fil du mail lui arrive en note.
  // « Répondre avec ce brouillon » (ticket #10) : le texte relu par l'utilisateur, qu'Orion envoie après le feu vert.
  ipcMain.handle("brief:reply", async (_e, item: unknown, draft: unknown) => {
    const mail = todayBrief()?.mail.find((m) => m.id === item);
    if (!mail) throw new Error("Ce mail n'est plus dans le brief.");
    const reply = draft == null ? null : replyText(draft);
    if (draft != null && !reply) throw new Error("Le brouillon est vide.");
    const conversation = createConversation(MASTER_ID);
    send("orion:conversations", summaries());
    const { text, note } = replyRequest(mail, reply);
    void deliver(conversation, text, [], { notes: [note] }).catch((e: Error) => console.error(e.message));
    return conversation.id;
  });
  // « Le suivre » : une promesse d'agent restée sans attente (promises.ts du service) devient une attente, dans sa
  // conversation ; l'app donne de quoi relancer l'agent, comme pour un bloc ```orion-wait```.
  ipcMain.handle("brief:follow", (_e, id: unknown) => {
    const promise = todayBrief()?.promises?.find((p) => p.id === id);
    if (!promise) throw new Error("Cette promesse n'est plus dans le brief.");
    const conversation = getConversation(promise.conversationId);
    if (!conversation) throw new Error("Cette conversation n'est plus sur cet appareil.");
    const agents = listAgents();
    const speaker = promise.agentId ? agents.find((a) => a.id === promise.agentId) : undefined;
    return followPromise(promise.id, {
      kind: conversation.kind,
      title: conversation.title,
      sessionId: speakerSession(conversation, speaker?.id, agents),
      agent: {
        ...(speaker ? { id: speaker.id } : {}),
        name: speaker?.name ?? promise.agent,
        instructions: speakerInstructions(conversation, speaker?.id, agents, conversation.kind === "group" && serviceHas("groups")),
        ...(speaker?.engine?.profile ? { profile: speaker.engine.profile } : {}),
      },
      names: agents.map(({ id, name }) => ({ id, name })),
    });
  });
  ipcMain.handle("brief:decline", (_e, id: unknown) => {
    if (typeof id !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(id)) throw new Error("Cette promesse n'est plus dans le brief.");
    return declinePromise(id);
  });
  ipcMain.handle("brief:drafts", () => draftsAvailable());
  ipcMain.handle("brief:discardDraft", (_e, item: unknown) => {
    if (typeof item !== "string" || !item || item.length > 300) throw new Error("Ce brouillon n'est plus dans le brief.");
    return discardBriefDraft(item);
  });
  ipcMain.handle("brief:learns", () => learnsAvailable());
  ipcMain.handle("brief:undoLearned", (_e, id: unknown) => {
    if (typeof id !== "string" || !/^nf_[0-9a-f]{12}$/.test(id)) throw new Error("Ce souvenir n'est plus dans le brief.");
    return undoLearned(id);
  });
  ipcMain.handle("routines:ideas", () => listIdeas());
  ipcMain.handle("routines:accept-idea", (_e, id: unknown) => acceptIdea(ideaId(id)));
  ipcMain.handle("routines:decline-idea", (_e, id: unknown) => declineIdea(ideaId(id)));
  ipcMain.handle("aside:stop", (_e, conversationId: string) => stopAside(conversationId));
  ipcMain.handle("aside:close", (_e, conversationId: string) => closeAside(conversationId));

  // Les applications connectées : directement avec ton serveur, sans l'agent (apps.ts, docs/connecteurs.md).
  ipcMain.handle("apps:catalog", () => appsCatalog(serverAccess()));
  ipcMain.handle("apps:accounts", async () => rememberApps(await appsAccounts(serverAccess())));
  ipcMain.handle("apps:connect", async (_e, toolkit: unknown, options: unknown) => {
    const { alias, replace, resume } = (options ?? {}) as { alias?: unknown; replace?: unknown; resume?: unknown };
    const access = serverAccess();
    // Reconnecter : l'ancien compte part, et le nouveau reprend son nom.
    if (replace !== undefined) await removeApp(access, appId(replace, "Compte"));
    const link = await linkApp(access, appId(toolkit, "Application"), alias === undefined ? undefined : aliasOf(alias), linkResume(resume));
    appsChanged();
    await shell.openExternal(link.url);
    return { id: link.id, expiresAt: link.expiresAt };
  });
  // La reprise après « Connecter » (ticket 4) : l'app ne relance l'agent que si le serveur ne l'a pas déjà fait.
  ipcMain.handle("apps:resuming", async (_e, id: unknown) => {
    if (!serviceHas("apps-resume")) return true;
    const linkId = appId(id, "Compte");
    // Une réponse perdue se redemande : le serveur rend la même réponse à l'app qui a pris la reprise.
    for (let attempt = 1; ; attempt++) {
      try {
        return await claimResume(serverAccess(), linkId);
      } catch (e) {
        if (attempt >= 3) throw e;
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
  });
  ipcMain.handle("apps:forget", async (_e, id: unknown) => {
    if (serviceHas("apps-resume")) await forgetResume(serverAccess(), appId(id, "Compte"));
  });
  ipcMain.handle("apps:rename", async (_e, id: unknown, alias: unknown) => {
    const renamed = await renameApp(serverAccess(), appId(id, "Compte"), aliasOf(alias));
    appsChanged();
    return renamed;
  });
  ipcMain.handle("apps:remove", async (_e, id: unknown) => {
    await removeApp(serverAccess(), appId(id, "Compte"));
    appsChanged();
  });
}

/**
 * Ce qui a changé sur un autre appareil vient d'être appliqué ici : l'interface suit, sans notification. Sauf pour
 * une réponse de groupe menée par le service : elle n'a pas d'appareil « à elle », chacun prévient et retient.
 */
function syncApplied(update: SyncUpdate): void {
  if (update.agents) send("orion:agents", listAgents());
  if (update.agents || update.conversations) send("orion:conversations", summaries());
  if (update.messages.length) ongoingChanged();
  // Une réponse partie d'ici dont le service a écrit la fin (saturée ?), une attente annulée ailleurs (busyRetry.ts).
  if (update.messages.length) noticeBusy();
  for (const { conversationId, message, after, led, before } of update.messages) {
    send("orion:message", { conversationId, message, after });
    // Une réponse partie d'ici et plus suivie ici, finie ailleurs (le service, l'app fermée ou tuée par iOS) : ce qui la
    // précède est vu, comme après un tour. Sans ça, l'agent recevait de nouveau la question avec le message suivant.
    if (before === "running" && message.status !== "running" && !isRunning(message.id) && startedHere(message.id)) {
      const where = getConversation(conversationId);
      if (where && seenThrough(where, message)) scheduleSave();
    }
    const conversation = led ? getConversation(conversationId) : undefined;
    if (!conversation) continue;
    notifyUser(notifier, conversation, message);
    if (message.status === "done" && before !== "done") {
      rememberLed(conversationId, message);
      // Les vues de la réponse (views.ts) : chaque appareil calcule les mêmes fiches, le relire ne change rien.
      noticeViews(conversationId, message);
      // Les missions qu'elle confie (missions.ts) : le service ne les lance qu'une fois, quel que soit l'appareil.
      void noticeGroupMissions(conversation, message, requester);
    }
  }
}

/** Une commande d'agent attend ton feu vert sur ce Mac : si Orion n'est pas devant toi, une notification et le Dock. */
function askOnMac(request: { command: string; agent?: { name: string } }): void {
  if (window?.isFocused()) return;
  app.dock?.bounce("critical");
  if (!Notification.isSupported()) return;
  const notice = new Notification({ title: `${request.agent?.name ?? "Un agent"} attend ton feu vert sur ce Mac`, body: request.command.slice(0, 200) });
  notice.on("click", () => focusWindow());
  notice.show();
}

/** Ce que les agents sans profil dédié ont choisi de retenir pendant un tour de groupe (`orion-memory`). */
function rememberLed(conversationId: string, message: ChatMessage): void {
  const parts = [{ agentId: message.agentId, text: message.text }, ...(message.deliberation ?? []).filter((c) => c.status === "done")];
  for (const { agentId, text } of parts) {
    const agent = agentId ? getAgent(agentId) : undefined;
    // Chaque appareil le fait : une réponse déjà appliquée ailleurs (son `messageId` est dans l'historique) ne se rejoue pas.
    if (agent && !agent.master && !agent.engine) rememberFrom(agent.id, text, { conversationId, messageId: message.id });
    describeFrom(text);
  }
}

/**
 * Reprend les tâches restées en cours à la fermeture précédente. Après la première synchro (20 s au plus) : une réponse
 * que le service a finie entre-temps n'est plus en cours ici, et sa fin n'est pas écrasée par une reprise vide.
 */
function resumeInterruptedRuns(): void {
  try {
    client();
  } catch {
    return;
  }
  for (const conversation of allConversations()) {
    for (const message of conversation.messages) {
      // Une réponse en cours sur un autre appareil : c'est lui qui la suit.
      if (message.role === "assistant" && message.status === "running" && !isRunning(message.id) && !runsElsewhere(message.id)) {
        void resumeRun(client, conversation, message, publish, speakerSession(conversation, message.agentId, listAgents())).then(() => {
          noticeBusy(conversation, message);
          afterResumed(conversation, message, listAgents(), publish);
          // Comme après un tour : ce qui la précède est vu, et ce qui attendait sa fin (« en file ») part maintenant.
          if (seenThrough(conversation, message)) scheduleSave();
          resumeQueued(client, conversation, message, listAgents(), publish);
        });
      }
    }
    // Des messages en file derrière une réponse partie d'ici, que le service a finie pendant que l'app était fermée (son
    // repère a avancé à la synchro, `syncApplied`). Seulement d'ici : un autre appareil les verrait aussi en file.
    const behind = queuedBehind(conversation);
    if (behind && startedHere(behind.id)) resumeQueued(client, conversation, behind, listAgents(), publish);
  }
  // Une réponse partie d'ici que le service a finie pendant que l'app était fermée : saturée, elle repartira seule.
  noticeBusy();
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 760,
    minHeight: 520,
    show: false,
    title: "Orion",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 18, y: 18 },
    // Le fond de la conversation (--bg dans styles.css) : la fenêtre s'ouvre sans éclair d'une autre teinte.
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0b1024" : "#f5f3ec",
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.once("ready-to-show", () => window?.show());
  // Taille du texte : le zoom se perd à chaque chargement de la page.
  window.webContents.on("did-finish-load", () => applyPreferences(window));
  window.on("closed", () => (window = null));
  // Retour dans Orion : ce qui a changé sur les autres appareils arrive tout de suite.
  window.on("focus", () => syncOnFocus());
  // Le réseau est peut-être revenu (l'iPhone sort du métro) : les messages qui attendent essaient de partir.
  window.on("focus", () => networkBack());
  // Les souvenirs dont la date de fin est passée ne partent plus avec les messages (ticket #19).
  window.on("focus", () => expireAgentMemories());
  // Une autorisation a pu changer dans les réglages du système ; sur iOS, le flux des demandes a pu tomber.
  window.on("focus", () => deviceAccessOnFocus());
  // Tant qu'Orion est devant toi, le service du serveur n'envoie pas de notification (push.ts).
  window.on("focus", () => setForeground(true));
  window.on("blur", () => setForeground(false));
  setForeground(window.isFocused());
  watchWindow(window);

  // Les liens s'ouvrent dans le navigateur, jamais dans l'app. Un numéro ou une adresse (vue Personne) : l'app qui sait.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?:\/\/|tel:|mailto:|sms:)/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (url !== window?.webContents.getURL()) event.preventDefault();
  });

  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void window.loadFile(join(import.meta.dirname, "../renderer/index.html"));
}

app.setName("Orion");
loadDevEnv();
// Un lien orion://parler peut lancer l'app : écouté avant qu'elle soit prête (talk.ts).
listenForTalkLinks();

app.whenReady().then(() => {
  // En développement, l'icône d'Orion remplace celle d'Electron dans le Dock.
  if (!app.isPackaged && process.platform === "darwin") app.dock?.setIcon(join(app.getAppPath(), "build/icon.png"));
  applyPreferences(); // le thème, avant de créer la fenêtre (sa couleur de fond en dépend)
  loadAgents();
  loadConversations();
  registerIpc();
  startSignIn(settingsChanged);
  createWindow();
  startSync({ applied: syncApplied, status: (next) => send("orion:sync", next) });
  // La boîte d'envoi : les messages écrits sans réseau partent seuls à son retour (ticket #15).
  startOutbox({
    dir: app.getPath("userData"),
    conversation: getConversation,
    conversations: allConversations,
    publish,
    remove: unpublish,
    reachable,
    send: (conversation, leaving) =>
      conversation.kind === "group" && groupsOnServer()
        ? resendToGroup(conversation, leaving[0], listAgents(), publish)
        : resendMessage(client, conversation, leaving, listAgents(), publish),
  });
  // Le service répond de nouveau (le flux de la synchro s'est rouvert) : le réseau est revenu.
  onServiceReady(networkBack);
  // Moteurs saturés (ticket 21) : une réponse menée ici repart toute seule quand l'agent peut de nouveau répondre.
  startBusyRetries({
    dir: app.getPath("userData"),
    conversation: getConversation,
    conversations: allConversations,
    publish,
    device: deviceId,
    ledByService: (conversation) => conversation.kind === "group" && groupsOnServer(),
    reachable: async () => {
      try {
        await client().health();
        return true;
      } catch {
        return false;
      }
    },
    retry: (conversation, reply) => retry(conversation, reply.id),
  });
  onRunStarted(noteStarted);
  onRunEnded(async (_client, conversation, reply) => noticeBusy(conversation, reply));
  // La mémoire des agents (ticket #19) : la fiche ouverte et les lignes sous les réponses suivent ; au lancement, les
  // dates de fin passées et le ménage.
  onAgentMemory((agentId) => send("orion:agent-memory", agentId));
  onMemoryNotes((messageId) => send("orion:agent-memory", `note:${messageId}`));
  expireAgentMemories();
  // La page Documents suit leurs fiches, et le service qui les garde (il annonce « documents » une fois joint).
  onDocuments((list) => send("orion:documents", list));
  onSkills((list) => send("orion:skills", list));
  onLessons((list) => send("orion:lessons", list));
  // Le cerveau (brain.ts) : ses pages, et le service qui l'annonce une fois joint.
  onBrain((pages) => send("orion:brain", pages));
  onServiceReady(() => send("orion:brain", listBrain()));
  // Le courrier des agents (agentMail.ts, ticket #50) : leurs adresses et leurs boîtes, et le service qui l'annonce.
  onAgentMail(() => send("orion:agentMail", null));
  onServiceReady(() => send("orion:agentMail", null));
  onRoutines((list) => send("orion:routines", list));
  onViews(() => send("orion:views", viewsSnapshot()));
  onLibrary(() => send("orion:library", null));
  onIdeas((list) => send("orion:ideas", list));
  onBrief((brief) => send("orion:brief", brief));
  // Un rendez-vous dans 10 minutes : le service en a envoyé le rappel, le Mac prévient aussi (le brief du matin).
  onMeetingReminder((meeting) => notifyMeeting(notifier, meeting));
  onSends((list) => send("orion:sends", list));
  onRules((list) => send("orion:sendRules", list));
  setRulesDevice(() => deviceId() ?? "");
  // Les niveaux de confiance (ticket 7) : une carte de lecture ou de modification attend, l'agent aussi.
  onTrust(() => send("orion:trust", null));
  setTrustDevice(() => deviceId() ?? "");
  // Les pauses des groupes (ticket 16) : le bandeau suit la fiche, et le service qui annonce « holds » une fois joint.
  onGroupState(() => send("orion:groupState", null));
  onServiceReady(() => send("orion:groupState", null));
  // iOS : le service envoie déjà la sienne (avec ses boutons) ; celle d'ici ferait doublon.
  onAccessAttention((request) => {
    if (window?.isFocused() || pushActive()) return;
    notifyRequest(request, focusWindow);
  });
  // Un envoi attend ta décision : l'agent attend aussi. La fenêtre au premier plan l'affiche ; sinon, une notification.
  onSendAttention((held) => {
    if (window?.isFocused() || pushActive()) return;
    notifySend(held, focusWindow);
  });
  onUploads((list) => send("orion:uploads", list));
  onServiceReady(() => {
    send("orion:documents", listDocuments());
    send("orion:skills", listSkills());
    send("orion:lessons", listLessons());
  });
  // Le serveur du créateur d'Orion : ses notifications nomment le moteur tel quel, comme ses réponses.
  onServiceReady(() => showEngine(serviceHas("creator")));
  // Ses applications connectées, pour que chaque agent sache où chercher avant de demander (connectedApps.ts).
  startConnectedApps();
  // Le profil de l'agent Dev, pour sa consigne et sa clé (projects.ts).
  startProjects();
  // Chaque réponse lancée ici est aussi suivie par le service, qui prévient l'iPhone (push.ts).
  onRunStarted(watchRun);
  // Les sous-tâches lancées en arrière-plan : suivies par le service, ou ici sans lui ; puis l'agent reprend la main.
  onRunEnded(noticeLaunches);
  // Un moteur de secours a-t-il fait la réponse ? (engines.ts)
  onRunEnded(noteRelay);
  startDelegations({
    connect: client,
    publish,
    instructions: (conversation, agentId, led) => speakerInstructions(conversation, agentId, listAgents(), led),
    resume: (conversation, agentId, since) => resumeAfterTasks(client, conversation, agentId, listAgents(), publish, since),
  });
  startMac({ changed: (state) => send("orion:mac", state), ask: askOnMac });
  startDeviceAccess({
    changed: (state) => send("orion:device-access", state),
    // Un code de connexion tapé par le Mac (ticket #41) : « Code tapé pour leboncoin.fr ».
    codeUsed: (used) => notifyLoginCode(notifier, used),
  });
  // Les routines sur événement : la consigne des agents au service, et sur le Mac, l'écoute des messages (ticket 49).
  startRoutineInstructions();
  startMessageTriggers(listRoutines);
  // Pendant qu'un agent navigue sur le Mac : une bande flottante et une icône dans la barre des menus (ticket #14).
  startBrowserBand({
    stop: (conversationId) => {
      const conversation = getConversation(conversationId);
      if (conversation) void stop(conversation).catch((e: Error) => console.error(e.message));
    },
    open: (conversationId) => {
      if (!window) createWindow();
      focusWindow();
      send("orion:open-conversation", conversationId);
    },
  });
  startBrowserControl({
    changed: (state) => {
      send("orion:browser", state);
      browserBandChanged(state);
    },
    window: () => window,
    // « Rendre la main » : comme après l'écran des agents, l'agent apprend qu'il peut continuer.
    resume: (conversationId) => {
      const conversation = getConversation(conversationId);
      if (conversation) void deliver(conversation, "C'est fait, tu peux continuer.").catch((e: Error) => console.error(e.message));
    },
  });
  onPushTap((conversationId) => {
    focusWindow();
    send("orion:open-conversation", conversationId);
  });
  onTodayTap(() => {
    focusWindow();
    send("orion:open-today", null);
  });
  // « Parler à Orion » : Orion passe devant (une fenêtre s'ouvre si on l'avait fermée), puis l'interface prend la demande.
  startTalk(() => {
    if (!window) createWindow();
    focusWindow();
    send("orion:talk", null);
  });
  void Promise.all([refreshStatus(), Promise.race([firstSyncDone(), new Promise((r) => setTimeout(r, 20_000))])]).then(resumeInterruptedRuns);
  setInterval(() => void refreshStatus(), 60_000);
  startUpdates((update) => send("orion:update", update));
  // La fenêtre d'Orion fermée : un clic sur le Dock la rouvre (la bande du navigateur du Mac ne compte pas).
  app.on("activate", () => {
    if (!window) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  flush();
  // Un mail supprimé il y a moins de quelques secondes : sa suppression part tout de suite (iOS : l'app passe derrière).
  void flushAgentMailRemovals();
});
