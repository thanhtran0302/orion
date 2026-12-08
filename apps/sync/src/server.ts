/**
 * Service de synchronisation d'Orion, à côté de Hermes sur ton serveur (voir README.md).
 *
 *   GET  /orion/v1/health           sans clé : le service est là
 *   POST /orion/v1/auth/device      sans clé, avec une attestation d'orionspace.ai : { assertion, device, name, platform }
 *                                    contre une clé d'appareil ord_… (auth.ts)
 *   POST /orion/v1/auth/key         sans compte, avec la clé de Hermes : { key, device, name, platform } contre une clé
 *                                    d'appareil ord_… (l'auto-hébergement, auth.ts)
 *   GET  /orion/v1/devices          les appareils connectés, le plus récemment vu d'abord
 *   DELETE /orion/v1/devices/:id    déconnecter un appareil (ou soi-même)
 *   GET  /orion/v1/profiles         les profils dédiés dont le service a la clé (les noms, jamais les clés)
 *   PUT  /orion/v1/profiles/:nom    { key } : la clé d'un profil dédié, essayée auprès de Hermes avant d'être gardée
 *   DELETE /orion/v1/profiles/:nom  l'oublier
 *   GET  /orion/v1/changes?since=N  ce qui a changé depuis la révision N, par pages
 *   POST /orion/v1/changes          { device, changes } : ce qu'un appareil a changé
 *   GET  /orion/v1/events           flux SSE : { rev } à chaque changement, pour aller chercher la suite
 *   POST /orion/v1/groups/turn      un message de l'utilisateur dans un groupe : le service mène le tour (groups.ts) ;
 *                                    avec `retry`, il refait une réponse qui n'a pas abouti, dans la même bulle
 *   POST /orion/v1/groups/stop      { conversationId } : bouton Stop
 *   POST /orion/v1/groups/approve   { conversationId, messageId, approvalId, choice } : feu vert pendant un tour
 *   POST /orion/v1/groups/answer    { conversationId, messageId, questionId, answer } : réponse à une question de l'agent
 *   POST /orion/v1/groups/hold      { conversationId, agentId, held } : « Arrêter Léa » (true) et « Reprendre » (false),
 *                                    comme « stop @Léa » et « reprends @Léa » (fonction « holds », ticket 16)
 *   POST /orion/v1/runs/watch      une réponse lancée par un appareil : le service la suit pour prévenir (watch.ts)
 *   POST /orion/v1/delegations/watch  des sous-tâches lancées en arrière-plan : le service les suit et relance l'agent
 *                                    à leur retour (delegations.ts)
 *   POST /orion/v1/delegations/stop   les arrêter (c'est l'agent qui le fait)
 *   POST /orion/v1/missions/start   { conversationId, messageId, kind, title, from, missions, request?, names, ask? } :
 *                                    les missions qu'un agent confie à d'autres (missions.ts) → { missions }
 *   POST /orion/v1/missions/stop    { messageId, missionId } : l'arrêter
 *   POST /orion/v1/missions/answer  { messageId, missionId, user, kind, title, from, to, names } : la réponse de
 *                                    l'utilisateur à la question d'une mission ; le destinataire reprend → { missions }
 *                                    (409 si elle n'attend plus de réponse ; fonction « mission-questions »)
 *   GET  /orion/v1/files?path=P&profile=X  un fichier qu'un agent donne à l'utilisateur (files.ts)
 *   GET  /orion/v1/memory?profile=X la mémoire de l'agent : { memory, user }, lue sans le faire travailler (memory.ts) ;
 *                                    avec &journal=1 et « memory-journal », aussi { entries, journal } (memoryJournal.ts)
 *   GET  /orion/v1/memory/journal?profile=X&limit=50  l'historique de la mémoire de Hermes → { rows }
 *   POST /orion/v1/memory/journal/:id/undo  { profile } : annuler une ligne → la mémoire, comme GET /memory
 *   POST /orion/v1/memory/remove    { profile, target, text, deny? } : retirer un souvenir (`deny` : aucun agent ne le
 *                                    remet) → la mémoire ; POST /orion/v1/memory/add { profile, target, text } : en ajouter un
 *   GET  /orion/v1/memory/denied?profile=X  ce que l'utilisateur a retiré, pour la consigne → { items }
 *   GET  /orion/v1/skills/hub?q=Q   la bibliothèque des savoir-faire (skills.ts) : sans q, les officiels de tous les jours ;
 *                                    avec q, tous les catalogues → { skills } ; les fiches `skill` arrivent par la synchro
 *   GET  /orion/v1/skills/hub/preview?id=ID  l'aperçu d'un savoir-faire d'un catalogue, avec la vérification de Hermes
 *   POST /orion/v1/skills/install   { id } : l'installer → 201 { skill }
 *   POST /orion/v1/skills           { title, summary, method } : en écrire un → 201 { skill }
 *   POST /orion/v1/skills/refresh   relire la bibliothèque (au plus toutes les 30 s) → { count }
 *   GET  /orion/v1/skills/:nom      sa méthode → { method } ; PATCH { title?, summary?, method? } → { skill } ; DELETE
 *   GET  /orion/v1/skills/hub/updates  les mises à jour des catalogues (fiches marquées `update`), avec la vérification
 *                                    de chaque nouvelle version → { updates } (« skills-update »)
 *   POST /orion/v1/skills/hub/update   { accept? } : les installer toutes → { updated, left } ; 409 `needs_approval`
 *                                    (des programmes ou des points à lire, sans accept), `unsafe`, `up_to_date`, `busy`
 *   GET  /orion/v1/vault/logins    les connexions du coffre (vault.ts) : le site et l'identifiant, jamais le mot de passe
 *   POST /orion/v1/vault/logins     { origin, username, password, label? } : en ranger une → 201 { login }
 *   POST /orion/v1/vault/logins/:id/password  { password } : remplacer son mot de passe → { login }
 *   DELETE /orion/v1/vault/logins/:id  la retirer
 *   GET  /orion/v1/vault/addresses  les adresses du coffre (« vault-addresses ») : leur nom et leur site, jamais leur contenu
 *   POST /orion/v1/vault/addresses  { origin, label?, line1, line2?, postalCode, city, country } : en ranger une → 201 { address }
 *   POST /orion/v1/vault/addresses/:id  la même chose, en entier : la modifier (une nouvelle, l'ancienne retirée) → { address }
 *   DELETE /orion/v1/vault/addresses/:id  la retirer
 *   POST /orion/v1/routines         { name, prompt | reminder, schedule, conversationId, agentId? } : créer une routine
 *                                    (routines.ts) ; les fiches `routine` arrivent par la synchro
 *   PATCH /orion/v1/routines/:clé   { name?, prompt? | reminder?, schedule?, conversationId?, agentId? } : la modifier
 *   POST /orion/v1/routines/:clé/pause, /resume, /run (lancer maintenant), /undo { messageId } (annuler, depuis la
 *                                    carte, ce qu'un agent vient de faire) ; DELETE : la supprimer
 *   GET  /orion/v1/routines/:clé/runs  ses derniers passages
 *   POST /orion/v1/routines/:clé/done  { done?, messageId? } : « Fait » sur le dernier passage d'un rappel, ou plus
 *                                    (reminders.ts) → { routine } ; 409 `settled` si son message est déjà réglé
 *   POST /orion/v1/routines/:clé/later { at, messageId? } : « Plus tard », le rappel revient une fois à `at` (ms)
 *                                    → { routine, at }
 *   Les routines sur événement (triggers.ts, clé @trigger:…) : `trigger` au lieu de `schedule` (avec `perHour`,
 *                                    `instructions`, et `messageId`, `source` pour celles d'un agent) ; /run : « Essayer »
 *   GET  /orion/v1/routines/:clé/hook  son adresse web entière → { url } ; POST …/hook/rotate : une nouvelle
 *   POST /orion/v1/routines/instructions  { agentId, instructions } : la consigne d'un agent, pour ses routines sur événement
 *   POST /orion/v1/triggers/message { key, guid, from, text, at, try? } : un message reconnu par un Mac
 *   POST /orion/v1/sends/:id        { decision: send | cancel } : un envoi retenu (sends.ts) part tel quel, ou pas ; un
 *                                    message du Mac (device_send_message) aussi ; « cancel » pendant les 10 secondes
 *                                    d'un envoi parti sans fenêtre (review.ts, ticket 42) l'annule
 *   POST /orion/v1/access/:id       { decision: once | conversation | always | deny } : une lecture ou une modification
 *                                    qu'un agent attend (access.ts, ticket 7) ; « conversation » et « always » écrivent
 *                                    une autorisation (`grant`) ; aussi un site en ligne que l'agent Dev veut toucher
 *                                    (projectsApi.ts : `once` ou `deny` seulement)
 *   GET  /orion/v1/projects         les projets du serveur, leurs sites en ligne et les copies de l'agent Dev
 *                                    (projectsApi.ts) → { profile, projects, devProcesses, prodError?, devError? }
 *   GET  /orion/v1/projects/:id/diff  les changements de la copie → { files, truncated }
 *   POST /orion/v1/projects/:id/revert { path }, /commit { message }, /push, /deploy (→ 202, la suite dans GET)
 *   POST /orion/v1/projects/:id/processes/:nom/start|stop|restart → { process } ; GET …/logs?lines=200 → { out, err }
 *   POST /mcp/projets               les outils de l'agent Dev (projets_liste, projet_journal, projet_site,
 *                                    projet_mettre_en_ligne), pour Hermes seulement (ORION_MCP_TOKEN, projectsApi.ts)
 *   GET  /orion/v1/journal?before=<id>&limit=50&agent=<id>&conversation=<id>  ce que tes agents ont fait (journal.ts)
 *                                    → { entries, more }
 *   GET  /orion/v1/journal.csv?from=<ms>&to=<ms>  le même, en tableur (CSV, `;`, UTF-8) ; DELETE /orion/v1/journal : l'effacer
 *   POST /orion/v1/waits            { id, conversationId, messageId, kind, title, sessionId, agent, names, wait } : une
 *                                    attente d'un agent (waits.ts), surveillée par le service → { waits }
 *   POST /orion/v1/waits/:id/cancel  ne plus l'attendre → { waits }
 *   POST /orion/v1/ideas/:id/accept   une idée de routine du rêve de nuit (ideas.ts) devient une routine → 201 { routine }
 *   POST /orion/v1/ideas/:id/decline  l'écarte pour de bon → 204
 *   POST /orion/v1/dream/undo/:id   « Retirer » un fait appris par le rêve de nuit, ou « Annuler » sa correction
 *                                    (facts.ts) : défait tout de suite, aucun agent ne le remet → { brief } ;
 *                                    409 `changed_since` si le souvenir a changé depuis
 *   POST /orion/v1/lessons          { agentId, mistake, why, rule, skill?, conversationId? } : « Retenir » une leçon du
 *                                    carnet d'erreurs (lessons.ts), proposée par un agent dans la conversation → 201 { lesson }
 *   POST /orion/v1/lessons/:id/keep    « Oui » à une leçon proposée la nuit → { lesson }
 *   DELETE /orion/v1/lessons/:id    « Non merci » à une leçon proposée, ou « Oublier » une leçon gardée : elle ne revient
 *                                    plus → 204 ; les fiches `lesson` arrivent par la synchro
 *   POST /orion/v1/brief/refresh    relire les mails et l'agenda pour le brief du matin (brief.ts), au plus toutes les
 *                                    2 minutes → { brief } ; la fiche `brief` du jour arrive aussi par la synchro
 *   POST /orion/v1/brief/dismiss    { item } : « Ignorer » un mail du brief → { brief }
 *   POST /orion/v1/brief/drafts/discard  { item } : « Jeter » le brouillon de réponse d'un mail du brief (drafts.ts) ;
 *                                    ce mail n'en aura plus → { brief }
 *   POST /orion/v1/brief/promises/:id/follow  { kind, title, sessionId, agent, names } : « Le suivre », une promesse
 *                                    d'agent restée sans attente en devient une (promises.ts) → { brief }
 *   POST /orion/v1/brief/promises/:id/decline  « Non merci » : elle ne revient plus → { brief }
 *   POST /orion/v1/jev/route        { agentId, members, recent, text, conversationId, messageId } : en conversation
 *                                    directe, l'agent à proposer à la place (jev.ts) → { suggest: { agentId } | null }
 *   POST /orion/v1/jev/aside        { recent, question, conversationId } : la question à côté demande-t-elle d'agir ?
 *                                    → { acts: true | null }
 *   POST /orion/v1/jev/ack          { recent, text, conversationId, messageId } : un message court n'appelle-t-il aucune
 *                                    réponse ? L'agent y réagit sans travailler (reactions) → { reply: false | null }
 *   GET  /orion/v1/documents        les documents de l'utilisateur : la place prise et le plafond (documents.ts)
 *   POST /orion/v1/documents/uploads  { name, mime, size, text?, preview?, source?, replace? } : commencer l'envoi d'un
 *                                    document par morceaux, de n'importe quelle taille sous le plafond ; `replace` :
 *                                    une nouvelle version de ce document
 *   PUT  /orion/v1/documents/uploads/:id?offset=N  un morceau (8 Mo au plus), en octets
 *   POST /orion/v1/documents/uploads/:id  le finir : le document est gardé ; DELETE : l'abandonner
 *   POST /orion/v1/documents        { name, mime, data (base64), text?, preview?, source? } : garder un document envoyé
 *                                    d'un bloc, 25 Mo au plus (les apps d'avant)
 *   PUT  /orion/v1/documents/:id    la même chose : une nouvelle version du document
 *   PATCH /orion/v1/documents/:id   { name?, category?, description?, date? } : le renommer, le décrire
 *   DELETE /orion/v1/documents/:id  le supprimer
 *   GET  /orion/v1/documents/:id/file[?download=1]  le fichier ; /text : le texte qui en a été tiré
 *   POST /orion/v1/push/register    { device, token, platform } : un iPhone ou iPad à prévenir (push.ts)
 *   POST /orion/v1/push/unregister  { device } : ne plus le prévenir
 *   POST /orion/v1/push/action      { device, ref, action, choice?, text? } : un bouton touché sur une notification,
 *                                    avec la clé de cet appareil (actions.ts) → { state: "done", text, label? } ;
 *                                    `done`, ou `later` avec `at` : celle d'un rappel (reminders.ts), `ref` = son message
 *   POST /orion/v1/presence         { device, foreground } : Orion est au premier plan sur cet appareil (ou plus)
 *   GET  /orion/v1/mac/channel      l'app Mac attend les commandes des agents (flux SSE, mac.ts)
 *   POST /orion/v1/mac/result       { id, device, status, … } : ce qu'a donné une commande sur le Mac
 *   POST /mcp/mac                   le serveur MCP de l'outil mac_terminal et des outils device_* (device.ts), pour Hermes ;
 *                                    ceux qui changent quelque chose (device_reminder_add…) passent par une carte `access`
 *                                    seulement (127.0.0.1, ORION_MCP_TOKEN) ; avec « agent-mail », aussi agent_mail_*
 *                                    (le courrier de l'agent, courrier.ts)
 *   GET  /orion/v1/device/channel?device=D&name=N&model=mac|iphone|ipad&kinds=location,contacts…  un appareil attend les
 *                                    demandes des agents sur ses données (flux SSE, device.ts)
 *   POST /orion/v1/device/result    { id, device, ok, text, image? | error } : ce qu'il a lu
 *   POST /orion/v1/codes/mail       { request } : le Mac, avec sa clé d'appareil seulement, demande le code (ou le lien)
 *                                    d'un mail reçu pour la connexion en cours (codes.ts, ticket #41) → { found, code |
 *                                    link, sender, address, account, at } ou { refused } ; 409 si plus personne ne l'attend
 *   GET  /orion/v1/mail/thread?account=&thread=&message=  la vue Mail lit un fil entier dans Gmail, sans l'agent, avec
 *                                    la clé d'un appareil seulement (mailDirect.ts, ticket 29) → { thread }
 *   POST /orion/v1/mail/actions     { kind: archive | read, account?, thread?, message?, from?, subject?, conversationId? } :
 *                                    archiver ou marquer comme lu dans Gmail, tout de suite → { action: { id, kind, until } }
 *   POST /orion/v1/mail/actions/:id/undo  « Annuler », dans les 2 minutes → { undone: true } ; 409 `too_late`
 *   GET  /orion/v1/agenda/week?from=AAAA-MM-JJ&to=AAAA-MM-JJ  la vue Agenda lit les rendez-vous déjà pris dans Google
 *                                    Agenda, 14 jours au plus, à l'heure de l'utilisateur, avec la clé d'un appareil
 *                                    seulement (agendaView.ts, ticket 30) → { events, zone, calendars, trouble }
 *   Le courrier des agents (courrier.ts, ticket 50, la réception seule), avec la clé d'un appareil seulement :
 *   GET  /orion/v1/agent-mail       { domain, handle, suggestion, addresses }, relu chez orionspace.ai
 *   POST /orion/v1/agents/:agentId/address  { name, display, handle? } : son adresse → Address ; 409 { error:
 *                                    handle_needed (avec suggestion) | taken | too_many, message } à montrer tel quel
 *   PATCH /orion/v1/agents/:agentId/address { state: open | closed } : la couper, la rouvrir → Address
 *   GET  /orion/v1/agent-mail/:id   le mail entier (texte nettoyé, liens, pièces jointes, verified, code), marqué lu ;
 *                                    PATCH { read?, pinned? } → 204 ; DELETE : l'effacer (ligne, fichiers, fiche) → 204
 *   POST /orion/v1/agent-mail/:id/file  { n } : ranger la pièce jointe n dans Documents → { documentId }
 *   POST, DELETE /orion/v1/agent-mail/block  { address, sender } : bloquer, débloquer un expéditeur → 204
 *   GET  /orion/v1/agent-mail/usage  le mois en cours, relu chez orionspace.ai
 *   GET  /orion/v1/browser          le navigateur du Mac : Hermes le permet-il, le Mac à l'écoute, les réponses liées,
 *                                    le journal (browser.ts)
 *   GET  /orion/v1/browser/channel  l'app Mac attend les commandes du navigateur (flux SSE)
 *   POST /orion/v1/browser/result   { id, device, ok, result | code, error } : ce qu'a donné une commande
 *   POST /orion/v1/browser/bind     { sessionId, conversationId, agentId, agentName, runId } : cette réponse navigue
 *                                    sur le Mac, jusqu'à la fin du run
 *   POST /orion/v1/browser/unbind   { sessionId } : elle repart sur le navigateur du serveur
 *   GET  /orion/v1/apps/catalog     les applications à connecter (Gmail, Slack…), relayé vers orionspace.ai (apps.ts)
 *   GET  /orion/v1/apps/accounts    les comptes connectés
 *   POST /orion/v1/apps/link        { toolkit, alias?, resume? } : un lien d'autorisation à ouvrir dans le navigateur ;
 *                                    `resume` (une carte « Connecter » : { conversationId, messageId, app, kind, title,
 *                                    sessionId, agent, names }) reste ici : le service relance l'agent une fois le compte
 *                                    actif si l'app ne l'a pas fait (appLinks.ts)
 *   POST /orion/v1/apps/links/:id/resume  l'app a vu le compte actif et va relancer l'agent → { resume } (false : le
 *                                    service l'a déjà fait) ; /cancel : « Annuler », personne ne relance → { ok }
 *   PATCH, DELETE /orion/v1/apps/accounts/:id   renommer, déconnecter
 *   POST /mcp/apps                  les outils des applications connectées, pour Hermes seulement (ORION_MCP_TOKEN),
 *                                    relayé en flux vers orionspace.ai
 *   POST /mcp/documents             l'outil document_text (le texte des documents de l'utilisateur), pour Hermes
 *                                    seulement (ORION_MCP_TOKEN) : l'agent n'a pas d'accès aux fichiers (documents.ts)
 *   POST /mcp/skills                l'outil skill_read (la méthode d'un savoir-faire), pour Hermes seulement
 *                                    (ORION_MCP_TOKEN) : les outils de savoir-faire de Hermes restent coupés (skills.ts)
 *   POST /mcp/brain                 les outils du cerveau (brain_search, brain_page, brain_note, brain_done,
 *                                    brain_correct, brain_pending), pour Hermes seulement (ORION_MCP_TOKEN ; brain.ts)
 *   PATCH /orion/v1/brain/pages/:id { summary } : « Modifier le résumé » → { page } ; DELETE : « Supprimer la page »
 *   POST /orion/v1/brain/pages/:id/entries/:ligne/strike|restore|done|undone  « Oublier », « Annuler », « Fait » et
 *                                    son retour → { page } ; les fiches `brainPage` arrivent par la synchro
 *   GET  /orion/v1/brain/export     le cerveau en dossier Markdown (zip), une page par fichier
 *   POST /mcp/memory                l'outil memory_search (le reste de la mémoire propre d'un agent), pour Hermes
 *                                    seulement (ORION_MCP_TOKEN, memorySearch.ts)
 *   POST /orion/v1/relay/push       les notifications des serveurs clients, sur le serveur qui a la clé APNs (relay.ts)
 *   GET  /orion/v1/screen?viewer=V  l'écran des agents : allumé ou non, et qui a la main (screen.ts)
 *   POST /orion/v1/screen/watch     { viewer? } : de quoi regarder l'écran (ticket à usage unique)
 *   POST /orion/v1/screen/take      { viewer } : prendre la main
 *   POST /orion/v1/screen/release   { viewer } : rendre la main à l'agent
 *   /v1/…, /p/<profil>/v1/…, …      tout le reste : relayé vers Hermes, avec la clé de Hermes ou du profil (proxy.ts) ;
 *                                    /v1/health sans clé
 *
 * La clé d'une requête est celle d'un appareil (ord_…), ou celle de Hermes tant que ACCEPT_HERMES_KEY le permet
 * (auth.ts). Le relais des notifications a ses propres clés, une par serveur client. Les erreurs ont la forme
 * { error: { code, message } } (errors.ts).
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { perform, startActions, validAction } from "./actions.ts";
import { appsAvailable, handleAppsMcp, relayApps, sendsAvailable } from "./apps.ts";
import { decide, startSends } from "./sends.ts";
import { startAppViews } from "./appviews.ts";
import { appsResumeAvailable, startAppLinks } from "./appLinks.ts";
import { bindBrowser, browserAvailable, browserResult, browserState, openBrowserChannel, startBrowser, unbindAll, unbindBrowser, type BrowserReply } from "./browser.ts";
import { cronsAvailable, startCrons } from "./crons.ts";
import { reminderAction, reminderDone, reminderLater, startReminders } from "./reminders.ts";
import {
  createRoutine,
  deleteRoutine,
  pauseRoutine,
  resumeRoutine,
  routineRuns,
  routinesAvailable,
  runRoutine,
  setZone,
  startRoutines,
  undoRoutine,
  updateRoutine,
  zoneOf,
  type RoutineInput,
  type Schedule,
} from "./routines.ts";
import { accountsAvailable, attempt, authorize, checkProfileKey, devicesAvailable, forget, isHermesKey, keyFor, keySignInAvailable, newDevice, verifyAssertion, type Caller } from "./auth.ts";
import { activeDevices, changesSince, close, dropProfile, KINDS, latest, linkDevice, migrate, profileList, putProfile, revokeDevice, write, type Change, type Device } from "./db.ts";
import { startDelegations, stopDelegation, watchDelegation, type DelegationWatch } from "./delegations.ts";
import { answerMission, launchMissions, startMissions, stopMission, type MissionAnswer, type MissionStart } from "./missions.ts";
import { answerTurn, approveTurn, busyGroups, drainGroups, holdMember, interruptGroups, startGroups, startTurn, stopTurn, type Member, type TurnRequest } from "./groups.ts";
import {
  addDocument,
  cancelUpload,
  deleteDocument,
  DocumentError,
  documentsAvailable,
  documentsUsage,
  finishUpload,
  handleDocumentsMcp,
  MAX_START_BODY,
  MAX_UPLOAD_BODY,
  replaceDocument,
  sendDocument,
  sendDocumentText,
  startDocuments,
  startUpload,
  updateDocument,
  writeChunk,
  type Details,
  type Upload,
  type UploadInfo,
} from "./documents.ts";
import { codeOf, HttpError } from "./errors.ts";
import { acceptIdea, ideasAvailable, rejectIdea, startIdeas } from "./ideas.ts";
import { factsAvailable, undoFact } from "./facts.ts";
import { createLesson, dropLesson, keepLesson, useLessonsDeps } from "./lessons.ts";
import { cancelWait, registerWait, startWaits, waitsAvailable, type WaitRequest } from "./waits.ts";
import { briefAvailable, discardDraft, dismissBrief, rebuild as rebuildBrief, rebuildIfOn as rebuildBriefIfOn, refreshBrief, startBrief } from "./brief.ts";
import { draftsAvailable } from "./drafts.ts";
import { declinePromise, followPromise, type FollowContext } from "./promises.ts";
import { jevAck, jevAside, jevMode, jevRoute, noteJev, type TriageLine, type TriageMember } from "./jev.ts";
import { memoryAvailable, MemoryError, readMemory } from "./memory.ts";
import { handleMemoryMcp, memorySearchAvailable } from "./memorySearch.ts";
import { addEntry, deniedFor, journalRows, memoryJournalAvailable, memoryView, removeEntry, startMemoryJournal, undoRow } from "./memoryJournal.ts";
import { addVaultAddress, addVaultLogin, removeVaultAddress, removeVaultLogin, replaceVaultAddress, replaceVaultPassword, startVault, vaultAddresses, vaultAvailable, vaultLogins } from "./vault.ts";
import { FileError, filesAvailable, sendFile } from "./files.ts";
import { HERMES_URL as HERMES } from "./hermes/api.ts";
import { handleMcp, macAvailable, macResult, openChannel, type MacResult } from "./mac.ts";
import { DEVICE_KINDS, deviceAvailable, deviceResult, openDeviceChannel, validReply, type DeviceKind, type DeviceModel } from "./device.ts";
import { proxy } from "./proxy.ts";
import { creatorRepo } from "./guard.ts";
import { announce, apnsKeyLoaded, pushAvailable, registerDevice, setPresence, unregisterDevice } from "./push.ts";
import { handleRelay, RelayError } from "./relay.ts";
import { startReports } from "./report.ts";
import { releaseScreen, screenAvailable, ScreenError, screenState, takeScreen, watchScreen } from "./screen.ts";
import { createSkill, deleteSkill, handleSkillsMcp, hubSkills, installSkill, previewSkill, refreshSkills, skillMethod, skillsAvailable, startSkills, updateSkill } from "./skills.ts";
import { applyUpdates, skillUpdates, skillUpdatesAvailable } from "./skills.ts";
import { startWatching, watchRun, type WatchRequest } from "./watch.ts";
import { brainAvailable, deletePage, editSummary, entryAction, handleBrainMcp, sendExport, startBrain, type EntryAction } from "./brain.ts";
import { brainMailAvailable } from "./brainMail.ts";
import { receiveMessage, setTriggerInstructions, hookOf, rotateTriggerHook, startTriggers, triggerSources, triggersAvailable, type TriggerInput } from "./triggers.ts";
import { ACCESS_CHOICES, answerAccess, type AccessChoice } from "./access.ts";
import { projectsAvailable } from "./projects.ts";
import { handleProjectsMcp, projectsRoute } from "./projectsApi.ts";
import { clearJournal, journalCsv, journalList, log, startJournal } from "./journal.ts";
import { commandWord, grantOf, LEVEL_NAMES, levelValue, startTrust, trustAvailable } from "./trust.ts";
import { record } from "./db.ts";
import { codesMailAvailable, mailCodeFor } from "./codes.ts";
import { mailAction, mailDirectAvailable, readThread, refOf, undoMailAction } from "./mailDirect.ts";
import { agendaWeek, agendaWeekAvailable } from "./agendaView.ts";
import { agentMailAvailable, agentMailRoute, startCourrier } from "./courrier.ts";

const PORT = Number(process.env.PORT ?? 8650);
const HOST = process.env.HOST ?? "127.0.0.1";
const VERSION = "0.50.0";
/**
 * Ce que le service sait faire en plus de la synchro : les apps s'y fient pour lui confier les groupes, lui signaler
 * leurs réponses (« watch ») et les sous-tâches de leurs agents (« delegations »), lui faire refaire une réponse de
 * groupe qui n'a pas abouti (« retry »), lui donner leur jeton de
 * notifications (« push »), montrer l'écran et télécharger les fichiers des agents (« files »), garder les documents
 * de l'utilisateur (« documents »), envoyés par morceaux, sans plafond par fichier (« uploads »). « relay » : il relaie les notifications d'autres serveurs (l'installation d'un
 * client le vérifie). « devices » : il donne une clé à chaque appareil et relaie vers Hermes avec la sienne ;
 * « accounts » : un appareil peut s'y inscrire avec son compte d'orionspace.ai (docs/comptes.md). « apps » : il relaie
 * les applications connectées vers orionspace.ai (docs/connecteurs.md). « crons » : les tâches planifiées des agents
 * reviennent dans la conversation où elles ont été créées, avec une notification (crons.ts). « browser » : les agents
 * peuvent naviguer dans le navigateur du Mac ; il dépend du réglage de Hermes, relu en marche (browser.ts). « memory » :
 * il lit la mémoire de l'agent pour les apps, sans le faire travailler (memory.ts). « routines » : il tient les fiches des
 * tâches planifiées et les gère pour les apps (routines.ts). « missions » : un agent confie une partie de son travail à un
 * autre, dans un fil à part, et le compte rendu lui revient (missions.ts). « brief » : il prépare le brief du matin, une fiche par
 * jour, quand l'utilisateur l'a allumé (brief.ts). « brief-meetings » : la fiche porte la préparation des rendez-vous
 * proches (`prep`) et le rappel parti 10 minutes avant (`remindedAt`), que l'iPhone reçoit par APNs (meetings.ts).
 * « brief-drafts » : avec « Prépare les brouillons tout seul » (fiche « me », `briefDrafts`), un mail retenu qui attend
 * une réponse a son brouillon (`draft`), du texte gardé par le service, jamais envoyé ni écrit dans Gmail ; « Jeter »
 * l'efface (drafts.ts, ticket #10).
 * « vault » : il range les connexions de l'utilisateur dans le coffre
 * de Hermes ; il dépend de la version de Hermes, relue en marche (vault.ts). « vault-addresses » : il y range aussi ses
 * adresses, chacune liée au site où l'agent la remplit (vault.ts, ticket 6). « device » : les agents lisent les données
 * que l'utilisateur autorise sur son Mac et son iPhone (position, contacts, agenda, rappels, photos, fichiers, notes ;
 * device.ts). « device-write » : ils y ajoutent, modifient et suppriment aussi un événement, un rappel ou un contact,
 * avec la carte de lecture et de modification quand leur niveau de confiance le demande (device.ts, ticket 13).
 * « creator » : ce serveur est celui du créateur d'OrionSpace (`CREATOR_REPO`) ; ses agents parlent des
 * coulisses avec lui, et l'app lui montre le vrai nom du moteur (guard.ts). « skills » : il tient la bibliothèque des savoir-faire et donne leur méthode aux agents (skills.ts).
 * « skills-update » : il cherche les mises à jour des savoir-faire ajoutés depuis un catalogue (fiches `skill` marquées
 * `update`), et les installe après la vérification de chaque nouvelle version (skills.ts, ticket #22).
 * « lessons » : il tient le carnet d'erreurs des agents (lessons.ts) ; la nuit, il propose des leçons si le rêve de nuit
 * est allumé (« ideas »). « promises » : le brief montre ce qui est en cours, et les promesses des agents restées sans
 * attente, que l'utilisateur peut suivre (promises.ts) ; la nuit les cherche si le rêve de nuit est allumé.
 * « library » : il garde les épingles de la bibliothèque d'un agent ou d'un groupe (fiches `libraryPin`, db.ts) ; sans
 * elle, l'app les garde sur l'appareil.
 * « triggers » : les routines partent aussi quand quelque chose arrive (triggers.ts), avec les sources que le serveur
 * sait écouter : « triggers-mail » (Gmail), « triggers-message » (les messages du Mac), « triggers-hook » (l'adresse
 * web d'une routine, quand compte.orionspace.app garde les appels : annoncé une fois sa file joignable).
 * « push-actions » : les notifications ont des boutons (« Autoriser une fois », « Refuser », « Ne pas envoyer ») auxquels
 * l'iPhone répond avec sa clé d'appareil, sans ouvrir l'app (actions.ts) ; l'app lui confie alors sa clé dans le Trousseau.
 * « reminder-actions » : un rappel qui arrive a « Fait » et « Plus tard », sur son message, dans la vue Rappels et dans
 * sa notification (`/routines/:clé/done`, `/later`, et `/push/action` ; reminders.ts, tickets 31 et 8) ; le message
 * garde ce qu'on en a fait (`reminder.done`, `reminder.later`), la fiche `doneAt`.
 * « brain » : il tient le cerveau d'Orion, une page par personne, entreprise et projet, que les agents remplissent par le
 * serveur MCP orion-brain (brain.ts) ; sans lui, ni la page Cerveau, ni ses outils, ni sa consigne.
 * « brain-mail » : la nuit, les mails du jour remplissent aussi le cerveau, quand l'utilisateur l'a allumé (fiche « me »,
 * `brainMail`) avec le brief (brainMail.ts, ticket #25, phase 2) ; le brief le dit le matin (`brain`), et l'app montre
 * l'interrupteur « Remplir le cerveau avec mes mails » dans la page Cerveau et les Réglages.
 * « memory-search » : Hermes a l'outil memory_search (serveur MCP orion-memory, memorySearch.ts) ; l'essentiel de la
 * mémoire propre d'un agent part avec chaque message, le reste se cherche (ticket #19). « memory-journal » : il tient
 * l'historique de la mémoire de Hermes, défait ce qu'a ajouté une tâche arrêtée et l'annule à la demande (memoryJournal.ts).
 * « night-facts » : la nuit, le rêve retient aussi dans la mémoire d'Orion ce qui revient dans les conversations, et
 * corrige ce qui est devenu faux, quand le brief est allumé (facts.ts, ticket #11) ; le brief le montre (`learned`) avec
 * « Retirer » et « Annuler », et l'app montre l'interrupteur « Apprendre de mes conversations » (fiche « me », `dream`).
 * « sends-review » : le feu vert intelligent (review.ts, ticket 42, `JEV_SENDS=on`) : ce que l'utilisateur a demandé
 * lui-même part sans fenêtre, avec 10 secondes pour l'annuler ; l'app montre l'interrupteur et les règles (fiches
 * `sendRule`) dans ses Réglages, et ne les envoie qu'à un service qui l'annonce.
 * « trust » : les niveaux de confiance (trust.ts, ticket 7) : le service décide de chaque lecture, modification, envoi et
 * approbation de Hermes selon le niveau de l'agent ou de la conversation et les autorisations (fiches `grant`), tient le
 * journal de ce que les agents ont fait (journal.ts) ; l'app montre les niveaux, les cartes de lecture et de
 * modification (fiches `access`), les autorisations et le journal, et n'envoie ses `grant` qu'à un service qui l'annonce.
 * « holds » : les pauses des groupes (« stop @Léa », ticket 16) sont gardées dans la base (fiches `groupState`, que l'app
 * montre en bandeau), et `/groups/hold` met en pause ou fait revenir un membre d'un bouton.
 * « busy-retry » : un tour de groupe qui échoue parce que tous les moteurs sont saturés repart tout seul, plus tard,
 * dans la même bulle (busy.ts, ticket 21) ; l'app n'a rien à vérifier : la réponse porte son état (`busy`).
 * « codes-mail » : pendant device_login_code, le Mac cherche aussi le code (ou le lien de connexion) dans les mails
 * reçus depuis 5 minutes, par `/codes/mail` ; le service lit Gmail et ne le rend qu'au Mac (codes.ts, ticket #41).
 * « projects » : l'agent Dev code sur les projets du serveur (projects.ts, projectsApi.ts) : l'app montre les projets,
 * leurs sites en ligne et les changements de ses copies (`GET /orion/v1/projects`, qui donne aussi le profil de l'agent
 * Dev), et ses outils demandent l'accord de l'utilisateur pour toucher à un site. Sur le serveur du propriétaire
 * seulement : il faut /etc/orion-projets.json et les clés SSH (PROJECTS_*).
 * « apps-resume » : après « Connecter » sur une carte (ticket 4), le service relance l'agent une fois le compte actif si
 * l'app qui a cliqué ne l'a pas fait (fermée pendant l'autorisation) ; une seule reprise, l'app la demande d'abord
 * (`/apps/links/:id/resume`). L'app ne donne la conversation avec le lien qu'à un service qui l'annonce (appLinks.ts).
 * « mail-direct » : la vue Mail lit le fil entier, archive et marque comme lu dans Gmail par le service, sans l'agent,
 * avec « Annuler » (`/mail/…`, mailDirect.ts, ticket 29) ; sans elle, ces gestes partent en message à l'agent.
 * « agenda-week » : la vue Agenda montre les rendez-vous déjà pris dans Google Agenda autour des créneaux que l'agent
 * propose (`/agenda/week`, agendaView.ts, ticket 30) ; sans elle, seulement ce que l'agent a mis dans son bloc.
 * « agent-mail » : chaque agent peut avoir sa propre adresse et la recevoir ici (courrier.ts, ticket 50, la réception
 * seule) : l'onglet Courrier de sa fiche, sa boîte (fiches `mailAddress` et `agentMail`), ses outils agent_mail_*.
 * Ajoutée en marche (`/health`), une fois qu'orionspace.ai a répondu ; il faut MAIL_KEY, sauf AGENT_MAIL=off.
 */
const FEATURES = [
  "groups",
  "retry",
  "watch",
  "delegations",
  "missions",
  // Ticket 17 : le destinataire d'une mission pose une question à l'utilisateur (« BESOIN DE TOI : »), la mission
  // l'attend jusqu'à 24 heures, et sa réponse (`/missions/answer`, depuis la carte ou le fil) le fait reprendre (missions.ts).
  "mission-questions",
  "views",
  "lessons",
  "library",
  "holds",
  "busy-retry",
  ...(pushAvailable() ? ["push"] : []),
  // Les boutons des notifications (actions.ts, ticket 8) : l'iPhone y répond avec sa clé d'appareil.
  ...(pushAvailable() ? ["push-actions"] : []),
  // « Fait » et « Plus tard » sur un rappel (reminders.ts, tickets 31 et 8).
  ...(routinesAvailable() ? ["reminder-actions"] : []),
  ...(screenAvailable() ? ["screen"] : []),
  ...(filesAvailable() ? ["files"] : []),
  ...(documentsAvailable() ? ["documents", "uploads"] : []),
  ...(macAvailable() ? ["mac"] : []),
  ...(deviceAvailable() ? ["device"] : []),
  // Ticket 13 : les agents ajoutent, modifient et suppriment dans l'agenda, les rappels et les contacts, après la carte.
  ...(deviceAvailable() && trustAvailable() ? ["device-write"] : []),
  ...(apnsKeyLoaded() ? ["relay"] : []),
  ...(devicesAvailable() ? ["devices"] : []),
  ...(accountsAvailable() ? ["accounts"] : []),
  // Se connecter avec l'adresse du serveur et la clé de Hermes, sans compte (POST /orion/v1/auth/key).
  ...(keySignInAvailable() ? ["key-signin"] : []),
  ...(appsAvailable() ? ["apps"] : []),
  // Ticket 4 : la reprise après « Connecter », menée par le service quand l'app n'est plus là (appLinks.ts).
  ...(appsResumeAvailable() ? ["apps-resume"] : []),
  ...(cronsAvailable() ? ["crons"] : []),
  ...(memoryAvailable() ? ["memory"] : []),
  ...(routinesAvailable() ? ["routines"] : []),
  ...(ideasAvailable() ? ["ideas"] : []),
  ...(waitsAvailable() ? ["waits"] : []),
  // Ticket 12 : les attentes des réponses que le service écrit lui-même (un tour de groupe, une relance), waits.ts.
  ...(waitsAvailable() ? ["waits-led"] : []),
  ...(sendsAvailable() ? ["sends"] : []),
  ...(briefAvailable() ? ["brief", "brief-meetings"] : []),
  // Les brouillons de réponse du brief (drafts.ts, ticket #10), sauf BRIEF_DRAFTS=off.
  ...(draftsAvailable() ? ["brief-drafts"] : []),
  ...(briefAvailable() && waitsAvailable() ? ["promises"] : []),
  ...(skillsAvailable() ? ["skills"] : []),
  // « Mise à jour disponible » sur un savoir-faire d'un catalogue, et « Mettre à jour » (skills.ts, ticket #22).
  ...(skillUpdatesAvailable() ? ["skills-update"] : []),
  ...(jevMode("route") === "on" ? ["jev-route"] : []),
  ...(jevMode("aside") === "on" ? ["jev-aside"] : []),
  // Un « ok » qui n'appelle pas de réponse : l'agent y réagit sans travailler (jev.ts, `ack`).
  ...(jevMode("ack") === "on" ? ["jev-ack"] : []),
  // Le feu vert intelligent (review.ts, ticket 42) : sur les envois des applications et les messages du Mac.
  ...(jevMode("sends") === "on" && (sendsAvailable() || deviceAvailable()) ? ["sends-review"] : []),
  ...(creatorRepo() ? ["creator"] : []),
  // Le cerveau d'Orion (brain.ts, ticket #25).
  ...(brainAvailable() ? ["brain"] : []),
  // Ticket #19 : l'outil memory_search, déclaré chez Hermes (ORION_MEMORY_MCP=true, écrit par l'installation).
  ...(memorySearchAvailable() ? ["memory-search"] : []),
  ...(memoryJournalAvailable() ? ["memory-journal"] : []),
  // « Appris cette nuit » (facts.ts, ticket #11) : la nuit des idées, avec le brief et l'historique de la mémoire.
  ...(ideasAvailable() && briefAvailable() && factsAvailable() ? ["night-facts"] : []),
  // Le cerveau rempli la nuit avec les mails du jour (brainMail.ts, ticket #25, phase 2) : la nuit des idées, le brief.
  ...(ideasAvailable() && brainMailAvailable() ? ["brain-mail"] : []),
  // Les routines sur événement (ticket 49) ; « triggers-hook » s'ajoute en marche (`/health`).
  ...(triggersAvailable() ? ["triggers", ...triggerSources().filter((s) => s !== "hook").map((s) => `triggers-${s}`)] : []),
  // Les niveaux de confiance (trust.ts, ticket 7), sauf TRUST=off.
  ...(trustAvailable() ? ["trust"] : []),
  // Les codes de connexion reçus par mail, que le Mac demande pendant device_login_code (codes.ts, ticket #41).
  ...(codesMailAvailable() ? ["codes-mail"] : []),
  // Les projets de l'agent Dev (projects.ts), sur le serveur du propriétaire seulement.
  ...(projectsAvailable() ? ["projects"] : []),
  // La vue Mail sans l'agent : lire un fil, archiver, marquer comme lu, annuler (mailDirect.ts, ticket 29).
  ...(mailDirectAvailable() ? ["mail-direct"] : []),
  // La vue Agenda lit la vraie semaine de Google Agenda (agendaView.ts, ticket 30).
  ...(agendaWeekAvailable() ? ["agenda-week"] : []),
];
const MAX_BODY = 12 * 1024 * 1024;
const PAGE = 500;
/** À l'arrêt, les tours de groupe en cours ont au plus 10 minutes pour finir (TimeoutStopSec de deploy/orion-sync.service). */
const DRAIN_MS = Number(process.env.DRAIN_MS ?? 10 * 60_000);
/** Le nom d'un profil dédié, comme dans l'app (`profileNameError`, apps/desktop/src/main/agents.ts). */
const PROFILE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

// ---------------------------------------------------------------- Écritures, une à la fois

/** Les révisions deviennent visibles dans l'ordre : un appareil qui lit « depuis N » n'en saute aucune. */
let queue: Promise<unknown> = Promise.resolve();

function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task);
  queue = run.catch(() => {});
  return run;
}

// ---------------------------------------------------------------- Flux des changements

const listeners = new Set<ServerResponse>();

/** Les requêtes en cours de chaque appareil (dont ses flux, qui durent) : fermées quand l'appareil est déconnecté. */
const streamsOf = new Map<string, Set<ServerResponse>>();

function held(device: string, res: ServerResponse): void {
  const set = streamsOf.get(device) ?? new Set<ServerResponse>();
  streamsOf.set(device, set);
  set.add(res);
  res.once("close", () => {
    set.delete(res);
    if (set.size === 0 && streamsOf.get(device) === set) streamsOf.delete(device);
  });
}

function broadcast(rev: number): void {
  for (const res of listeners) res.write(`data: ${JSON.stringify({ rev })}\n\n`);
}

// Cloudflare coupe un flux silencieux au bout de 100 s.
setInterval(() => {
  for (const res of listeners) res.write(": keepalive\n\n");
}, 15_000).unref();

// Un appareil déconnecté d'ailleurs que par l'app (`scripts/device-key.ts revoke`, une réinscription qui le remplace) :
// ses flux déjà ouverts se ferment dans la minute. Sinon le Mac déconnecté recevait encore les commandes des agents.
setInterval(() => {
  if (streamsOf.size === 0) return;
  void activeDevices()
    .then((devices) => {
      const active = new Set(devices.map((d) => d.id));
      for (const [device, streams] of streamsOf) if (!active.has(device)) for (const stream of streams) stream.destroy();
    })
    .catch(() => {
      /* la base injoignable un instant : le prochain tour */
    });
}, 60_000).unref();

// ---------------------------------------------------------------- Requêtes

async function body(req: IncomingMessage, max = MAX_BODY): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) throw new HttpError(413, "Envoi trop gros.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "JSON illisible.");
  }
}

/** Une routine à créer ou à modifier, telle qu'une app l'envoie (routines.ts vérifie le reste). */
/** Une attente confiée par l'app : la conversation, l'agent (sa consigne, sa session) et ce qu'il attend. */
function validWait(input: unknown): WaitRequest {
  const raw = (input ?? {}) as Record<string, unknown>;
  const agent = (raw.agent ?? {}) as Record<string, unknown>;
  const wait = (raw.wait ?? {}) as Record<string, unknown>;
  const str = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : undefined);
  if (!isText(raw.id, 100) || !/^[A-Za-z0-9:_-]+$/.test(raw.id)) throw new HttpError(400, "Attente invalide.");
  if (!isText(raw.conversationId) || !isText(raw.messageId) || !isText(raw.sessionId, 200)) throw new HttpError(400, "Conversation invalide.");
  if (raw.kind !== "direct" && raw.kind !== "group") throw new HttpError(400, "Conversation invalide.");
  if (!isText(agent.name, 80) || typeof agent.instructions !== "string" || agent.instructions.length > 60_000) throw new HttpError(400, "Agent invalide.");
  if (agent.profile !== undefined && !(typeof agent.profile === "string" && PROFILE.test(agent.profile))) throw new HttpError(400, "Profil invalide.");
  const names = Array.isArray(raw.names) ? raw.names.filter((n): n is { id: string; name: string } => isText((n as { id?: unknown })?.id) && isText((n as { name?: unknown })?.name, 80)).slice(0, 50) : [];
  return {
    id: raw.id,
    conversationId: raw.conversationId,
    messageId: raw.messageId,
    kind: raw.kind,
    title: str(raw.title, 200) ?? "",
    sessionId: raw.sessionId,
    agent: { ...(isText(agent.id, 100) ? { id: agent.id } : {}), name: agent.name, instructions: agent.instructions, ...(agent.profile ? { profile: agent.profile as string } : {}) },
    names,
    wait: { what: str(wait.what, 400) ?? "", then: str(wait.then, 2000) ?? "", ...(str(wait.from, 200) ? { from: wait.from as string } : {}), ...(str(wait.until, 40) ? { until: wait.until as string } : {}) },
  };
}

/** Ce que l'app envoie avec « Le suivre » : de quoi relancer l'agent, vérifié comme pour une attente. */
function validFollow(input: unknown): FollowContext {
  const raw = (input ?? {}) as Record<string, unknown>;
  const { kind, title, sessionId, agent, names } = validWait({ ...raw, id: "suivre", conversationId: "suivre", messageId: "suivre", wait: { what: "suivre", then: "suivre" } });
  return { kind, title, sessionId, agent, names };
}

/** Ce que l'app envoie à Jev : les membres (nom, rôle), la fin de la conversation, le texte. Coupé à ce que Jev lit. */
function validJev(input: unknown): { members: TriageMember[]; recent: TriageLine[]; text: string; agentId: string; conversationId: string; messageId: string } {
  const raw = (input ?? {}) as Record<string, unknown>;
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  const members = (Array.isArray(raw.members) ? raw.members : []).slice(0, 30).flatMap((m): TriageMember[] => {
    const r = (m ?? {}) as Record<string, unknown>;
    return isText(r.id, 100) && isText(r.name, 80) ? [{ id: r.id, name: r.name, role: str(r.role, 600), ...(r.master === true ? { master: true } : {}) }] : [];
  });
  const recent = (Array.isArray(raw.recent) ? raw.recent : []).slice(-6).flatMap((l): TriageLine[] => {
    const r = (l ?? {}) as Record<string, unknown>;
    return isText(r.from, 80) && typeof r.text === "string" ? [{ from: r.from, text: r.text.replace(/\s+/g, " ").slice(0, 300) }] : [];
  });
  const text = str(raw.text ?? raw.question, 4000).trim();
  if (!text) throw new HttpError(400, "Il manque le message.");
  return { members, recent, text, agentId: str(raw.agentId, 100), conversationId: str(raw.conversationId, 100), messageId: str(raw.messageId, 100) };
}

function validRoutine(input: unknown): RoutineInput {
  const raw = (input ?? {}) as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : undefined);
  const out: RoutineInput = {};
  if (raw.name !== undefined) out.name = text(raw.name, 200) ?? "";
  if (raw.prompt !== undefined) out.prompt = text(raw.prompt, 8000) ?? "";
  if (raw.reminder !== undefined) out.reminder = text(raw.reminder, 4000) ?? "";
  if (raw.conversationId !== undefined) {
    if (!isText(raw.conversationId)) throw new HttpError(400, "Conversation invalide.");
    out.conversationId = raw.conversationId;
  }
  if (raw.agentId !== undefined && raw.agentId !== null) {
    if (!isText(raw.agentId)) throw new HttpError(400, "Agent invalide.");
    out.agentId = raw.agentId;
  }
  if (raw.schedule !== undefined) {
    const s = raw.schedule as Record<string, unknown> | null;
    let schedule: Schedule | undefined;
    if (s?.kind === "cron" && isText(s.expr, 100)) schedule = { kind: "cron", expr: s.expr };
    else if (s?.kind === "interval" && typeof s.minutes === "number") schedule = { kind: "interval", minutes: s.minutes };
    else if (s?.kind === "once" && isText(s.at, 40)) schedule = { kind: "once", at: s.at };
    if (!schedule) throw new HttpError(400, "Choisis quand.");
    out.schedule = schedule;
  }
  // Une routine sur événement (triggers.ts vérifie la condition).
  if (raw.trigger !== undefined) {
    const t = raw.trigger as Record<string, unknown> | null;
    if (!t || !["mail", "message", "hook"].includes(t.kind as string)) throw new HttpError(400, "Choisis ce qui lance la routine.");
    if (JSON.stringify(t).length > 20_000) throw new HttpError(400, "Condition trop longue.");
    out.trigger = t as unknown as TriggerInput;
  }
  if (raw.perHour !== undefined) {
    if (typeof raw.perHour !== "number") throw new HttpError(400, "De 1 à 12 passages par heure.");
    out.perHour = raw.perHour;
  }
  if (raw.instructions !== undefined) {
    if (typeof raw.instructions !== "string" || raw.instructions.length > 200_000) throw new HttpError(400, "Consigne invalide.");
    out.instructions = raw.instructions;
  }
  if (raw.messageId !== undefined) {
    if (!isText(raw.messageId)) throw new HttpError(400, "Réponse invalide.");
    out.messageId = raw.messageId;
  }
  if (raw.source !== undefined) {
    if (!isText(raw.source, 300)) throw new HttpError(400, "Bloc invalide.");
    out.source = raw.source;
  }
  return out;
}

function validChanges(input: unknown): { device: string; changes: Change[] } {
  const { device, changes } = (input ?? {}) as { device?: unknown; changes?: unknown };
  if (typeof device !== "string" || !device || device.length > 100) throw new HttpError(400, "Appareil manquant.");
  if (!Array.isArray(changes) || changes.length > 2000) throw new HttpError(400, "Liste de changements invalide.");
  for (const c of changes as Change[]) {
    const ok =
      c &&
      typeof c === "object" &&
      KINDS.has(c.kind) &&
      typeof c.id === "string" &&
      c.id.length > 0 &&
      c.id.length <= 200 &&
      (c.parent === undefined || c.parent === null || (typeof c.parent === "string" && c.parent.length <= 200)) &&
      (c.data === null || (typeof c.data === "object" && !Array.isArray(c.data))) &&
      typeof c.at === "number" &&
      Number.isFinite(c.at);
    if (!ok) throw new HttpError(400, "Changement invalide.");
  }
  return { device, changes: changes as Change[] };
}

const isText = (v: unknown, max = 200): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const isList = (v: unknown, max: number): v is unknown[] => Array.isArray(v) && v.length <= max;

function validTurn(input: unknown): TurnRequest {
  const { conversation, user, members, addressed, payload, retry } = (input ?? {}) as Partial<Record<keyof TurnRequest, unknown>>;
  const c = conversation as TurnRequest["conversation"] | undefined;
  if (!c || !isText(c.id) || !isText(c.sessionId) || typeof c.title !== "string" || typeof c.updatedAt !== "number") {
    throw new HttpError(400, "Conversation invalide.");
  }
  const u = user as TurnRequest["user"] | undefined;
  if (!u || !isText(u.id) || u.role !== "user" || typeof u.text !== "string" || typeof u.createdAt !== "number") throw new HttpError(400, "Message invalide.");
  const okMember = (m: Member) => m && isText(m.id) && isText(m.name) && typeof m.instructions === "string" && (m.profile === undefined || isText(m.profile));
  if (!isList(members, 30) || members.length === 0 || !(members as Member[]).every(okMember)) throw new HttpError(400, "Membres invalides.");
  if (!isList(addressed, 30) || !addressed.every((id) => isText(id))) throw new HttpError(400, "Destinataires invalides.");
  const p = payload as TurnRequest["payload"] | undefined;
  if (!p || !isList(p.images, 50) || !isList(p.documents, 50) || ![...p.images, ...p.documents].every((v) => typeof v === "string")) {
    throw new HttpError(400, "Pièces jointes invalides.");
  }
  if (retry !== undefined && !isText(retry)) throw new HttpError(400, "Réponse à relancer invalide.");
  return { conversation: c, user: u, members: members as Member[], addressed: addressed as string[], payload: p, ...(retry ? { retry } : {}) };
}

function validWatch(input: unknown): WatchRequest {
  const w = (input ?? {}) as Partial<WatchRequest>;
  const ok =
    isText(w.conversationId) &&
    isText(w.messageId) &&
    isText(w.runId) &&
    isText(w.agentName) &&
    (w.title === undefined || typeof w.title === "string") &&
    (w.profile === undefined || isText(w.profile)) &&
    (w.key === undefined || isText(w.key, 500));
  if (!ok) throw new HttpError(400, "Suivi invalide.");
  // L'agent qui répond (ticket 7) : de quoi régler ses approbations selon son niveau. Une app d'avant ne l'envoie pas.
  const agentId = isText((input as { agentId?: unknown } | null)?.agentId, 100) ? (input as { agentId: string }).agentId : undefined;
  return { conversationId: w.conversationId!, messageId: w.messageId!, runId: w.runId!, agentName: w.agentName!, title: w.title, profile: w.profile, key: w.key, ...(agentId ? { agentId } : {}) };
}

// ---------------------------------------------------------------- Le journal des réglages (ticket 7)

type Before = Map<string, unknown>;

/** Le niveau et les autorisations tels qu'ils étaient, avant l'écriture d'un appareil. */
async function settingsBefore(changes: Change[]): Promise<Before | null> {
  const watched = changes.filter((c) => c.kind === "agent" || c.kind === "conversation" || c.kind === "grant");
  if (watched.length === 0) return null;
  const before: Before = new Map();
  for (const c of watched) before.set(`${c.kind}:${c.id}`, (await record(c.kind, c.id))?.data ?? null);
  return before;
}

/** « Tu as passé Mariage à « Lire sans demander » », « Tu as retiré l'autorisation « … » ». */
async function journalSettings(changes: Change[], applied: boolean[], before: Before, device?: string): Promise<void> {
  const where = device ? { device } : {};
  for (const [i, c] of changes.entries()) {
    if (!applied[i] || !before.has(`${c.kind}:${c.id}`)) continue;
    const old = before.get(`${c.kind}:${c.id}`) as Record<string, unknown> | null;
    const now = c.data as Record<string, unknown> | null;
    if (c.kind === "grant") {
      const gone = old && !now ? grantOf(c.id, old) : null;
      const added = !old && now ? grantOf(c.id, now) : null;
      const grant = gone ?? added;
      if (!grant) continue;
      void log({
        agentId: grant.agentId,
        ...(grant.conversationId ? { conversationId: grant.conversationId } : {}),
        area: "settings",
        action: "grant",
        summary: gone ? `Tu as retiré l'autorisation « ${grant.label} »` : `Tu as autorisé toujours : « ${grant.label} »`,
        decision: "changed",
        ...where,
        detail: { ruleLabel: grant.label },
      });
      continue;
    }
    if (!now || !old) continue;
    const was = levelValue(old.trust);
    const is = levelValue(now.trust);
    if (was === is) continue;
    const named = c.kind === "agent" ? (typeof now.name === "string" ? now.name : "cet agent") : `la conversation « ${typeof now.title === "string" ? now.title : ""} »`;
    void log({
      ...(c.kind === "agent" ? { agentId: c.id } : { conversationId: c.id }),
      area: "settings",
      action: "level",
      summary: `Tu as passé ${named} à « ${is ? LEVEL_NAMES[is] : c.kind === "conversation" ? "Comme dans sa fiche" : LEVEL_NAMES.read} »`,
      decision: "changed",
      ...(is ? { rule: `level:${is}` } : {}),
      ...where,
    });
  }
}

/** Une commande du terminal du Mac : ce qu'il a décidé (`decision`, `agentName` de son journal), le programme seulement. */
async function journalMac(result: Record<string, unknown>, device?: string): Promise<void> {
  const decision = typeof result.decision === "string" ? result.decision : undefined;
  const word = typeof result.program === "string" ? commandWord(result.program) : "";
  if (!decision) return;
  const agentName = typeof result.agentName === "string" ? result.agentName.slice(0, 80) : undefined;
  const agentId = typeof result.agentId === "string" ? result.agentId.slice(0, 100) : undefined;
  const conversationId = typeof result.conversationId === "string" ? result.conversationId.slice(0, 200) : undefined;
  const read = decision === "lecture";
  const ran = result.status === "done";
  const map: Record<string, "auto" | "approved" | "denied" | "expired" | "failed"> = { lecture: "auto", toujours: "auto", "une fois": "approved", refusée: "denied", "sans réponse": "expired", erreur: "failed" };
  void log({
    ...(agentId ? { agentId } : {}),
    ...(agentName ? { agentName } : {}),
    ...(conversationId ? { conversationId } : {}),
    area: "mac",
    action: read ? "read" : "command",
    summary: `${ran ? "a lancé" : "voulait lancer"} ${word ? `« ${word} »` : "une commande"} sur ton Mac${read ? " (lecture)" : ""}`,
    decision: map[decision] ?? "auto",
    rule: decision === "lecture" || decision === "toujours" ? "mac" : "card",
    ...(device ? { device } : {}),
  });
}

const STATES = ["running", "stopping", "done", "stopped", "lost"];
const TASK_STATES = ["running", "done", "error", "stopped"];

/** Les missions d'une réponse, telles que l'app les envoie : qui confie (sa consigne et sa session), à qui, et quoi. */
function validMissions(input: unknown): MissionStart {
  const r = (input ?? {}) as Partial<MissionStart>;
  const okAgent = (a: Partial<Member> | undefined) =>
    a && typeof a.id === "string" && a.id.length <= 100 && isText(a.name, 80) && typeof a.instructions === "string" && a.instructions.length <= 200_000 && (a.profile === undefined || PROFILE.test(a.profile)) && (a.key === undefined || isText(a.key, 500));
  const okMission = (m: MissionStart["missions"][number]) =>
    m && isText(m.id, 200) && okAgent(m.to) && isText(m.to.id) && isText(m.brief, 4000) && (m.doneWhen === undefined || isText(m.doneWhen, 1000)) && (m.why === undefined || isText(m.why, 200));
  const ok =
    isText(r.conversationId) &&
    isText(r.messageId) &&
    (r.kind === "direct" || r.kind === "group") &&
    typeof r.title === "string" &&
    r.title.length <= 200 &&
    okAgent(r.from) &&
    isText(r.from!.sessionId, 200) &&
    isList(r.missions, 10) &&
    r.missions!.length > 0 &&
    r.missions!.every(okMission) &&
    (r.request === undefined || (typeof r.request === "string" && r.request.length <= 8000)) &&
    isList(r.names, 100) &&
    r.names!.every((n) => n && isText(n.id) && isText(n.name, 80)) &&
    (r.ask === undefined || typeof r.ask === "boolean");
  if (!ok) throw new HttpError(400, "Missions invalides.");
  return r as MissionStart;
}

/** La réponse de l'utilisateur à la question d'une mission, avec les consignes pour relancer chacun (missions.ts). */
function validMissionAnswer(input: unknown): MissionAnswer {
  const r = (input ?? {}) as Partial<MissionAnswer>;
  const okAgent = (a: Partial<Member> | undefined) =>
    a && typeof a.id === "string" && a.id.length <= 100 && isText(a.name, 80) && typeof a.instructions === "string" && a.instructions.length <= 200_000 && (a.profile === undefined || PROFILE.test(a.profile)) && (a.key === undefined || isText(a.key, 500));
  const u = r.user;
  const ok =
    isText(r.messageId) &&
    isText(r.missionId, 200) &&
    u &&
    isText(u.id) &&
    isText(u.text, 8000) &&
    u.text.trim() !== "" &&
    typeof u.createdAt === "number" &&
    (r.kind === "direct" || r.kind === "group") &&
    typeof r.title === "string" &&
    r.title.length <= 200 &&
    okAgent(r.from) &&
    isText(r.from!.sessionId, 200) &&
    okAgent(r.to) &&
    isText(r.to!.id) &&
    isList(r.names, 100) &&
    r.names!.every((n) => n && isText(n.id) && isText(n.name, 80));
  if (!ok) throw new HttpError(400, "Réponse invalide.");
  return { ...(r as MissionAnswer), user: { id: u.id, text: u.text, createdAt: u.createdAt } };
}

function validDelegation(input: unknown): DelegationWatch {
  const w = (input ?? {}) as Partial<DelegationWatch>;
  const a = w.agent;
  const d = w.delegation;
  const okAgent =
    a &&
    (a.id === undefined || isText(a.id)) &&
    isText(a.name) &&
    typeof a.instructions === "string" &&
    a.instructions.length <= 200_000 &&
    (a.profile === undefined || isText(a.profile)) &&
    (a.key === undefined || isText(a.key, 500));
  const okTasks = d && isList(d.tasks, 50) && d.tasks.length > 0 && d.tasks.every((t) => t && isText(t.goal, 2000) && TASK_STATES.includes(t.status));
  const okDelegation =
    d && isText(d.id) && isText(d.sessionId) && (d.agentId === undefined || isText(d.agentId)) && STATES.includes(d.state) && typeof d.startedAt === "number" && okTasks;
  const okNames = w.names === undefined || (isList(w.names, 300) && w.names.every((n) => n && isText(n.id) && isText(n.name)));
  const ok =
    isText(w.conversationId) && isText(w.messageId) && (w.kind === "direct" || w.kind === "group") && typeof w.title === "string" && okAgent && okDelegation && okNames;
  if (!ok) throw new HttpError(400, "Sous-tâches invalides.");
  return w as DelegationWatch;
}

function validInfo(input: unknown): UploadInfo {
  const u = (input ?? {}) as Partial<Record<keyof UploadInfo, unknown>>;
  // L'app ne donne que le message d'où vient le fichier ; une pièce jointe d'un mail d'agent, seul le service l'écrit.
  const s = u.source as { conversationId?: unknown; messageId?: unknown } | undefined;
  const ok =
    isText(u.name, 1000) &&
    typeof u.mime === "string" &&
    u.mime.length <= 200 &&
    (u.text === undefined || typeof u.text === "string") &&
    (u.preview === undefined || typeof u.preview === "string") &&
    (s === undefined || (s && isText(s.conversationId) && isText(s.messageId)));
  if (!ok) throw new HttpError(400, "Document invalide.");
  return { name: u.name as string, mime: u.mime as string, text: u.text as string | undefined, preview: u.preview as string | undefined, ...(s ? { source: { conversationId: s.conversationId as string, messageId: s.messageId as string } } : {}) };
}

function validUpload(input: unknown): Upload {
  const data = (input as { data?: unknown } | null)?.data;
  if (typeof data !== "string" || !data) throw new HttpError(400, "Document invalide.");
  return { ...validInfo(input), data };
}

/** Le début d'un envoi par morceaux : la description du fichier, sa taille, et le document qu'il remplace s'il y en a un. */
function validStart(input: unknown): [UploadInfo, number, string?] {
  const { size, replace } = (input ?? {}) as { size?: unknown; replace?: unknown };
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) throw new HttpError(400, "Taille du fichier invalide.");
  if (replace !== undefined && typeof replace !== "string") throw new HttpError(400, "Document à remplacer invalide.");
  return [validInfo(input), size, replace];
}

function validDetails(input: unknown): Details {
  const d = (input ?? {}) as Record<string, unknown>;
  const optional = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v.length <= 1000);
  const ok = (d.name === undefined || isText(d.name, 1000)) && optional(d.category) && optional(d.description) && optional(d.date);
  if (!ok) throw new HttpError(400, "Détails invalides.");
  return d as Details;
}

/** Un nouvel appareil (`/auth/device`, `/auth/key`) : le nom qu'il se donne, 1 à 60 caractères. */
function validEnrollment(input: unknown, secret: "assertion" | "key" = "assertion"): { secret: string; device: string; name: string; platform: "mac" | "ios" | "web" } {
  const fields = (input ?? {}) as Record<string, unknown>;
  const { device, name, platform } = fields;
  const label = typeof name === "string" ? name.trim() : "";
  const ok = isText(fields[secret], 8000) && isText(device, 100) && label.length > 0 && [...label].length <= 60 && (platform === "mac" || platform === "ios" || platform === "web");
  if (!ok) throw new HttpError(400, "Inscription invalide : il manque un champ, ou il est trop long.");
  return { secret: fields[secret] as string, device: device as string, name: label, platform: platform as "mac" | "ios" | "web" };
}

/** Un appareil tel que l'API le montre ; `current` : celui qui fait la requête. */
function shown(device: Device, caller: Caller) {
  const { id, name, platform, createdAt, lastSeenAt } = device;
  return { id, name, platform, createdAt, lastSeenAt, current: caller.device?.id === device.id };
}

/** Un morceau d'adresse décodé (`m1%3A0` → `m1:0`) ; null s'il est mal encodé. */
function decodedSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function send(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(data));
}

const done = (res: ServerResponse) => void res.writeHead(204, { "Cache-Control": "no-store" }).end();

/**
 * Origines du client web (apps/web). Les apps Mac et iOS n'envoient pas Origin : rien ne change pour elles.
 * WEB_ORIGINS ajoute les siennes (séparées par des virgules) : Orion Web hébergé ailleurs qu'app.orionspace.app.
 */
const WEB_ORIGINS = new Set([
  "http://localhost:5298",
  "http://127.0.0.1:5298",
  "https://app.orionspace.app",
  ...(process.env.WEB_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean),
]);

function allowBrowser(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (typeof origin !== "string" || !WEB_ORIGINS.has(origin)) return;
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Idempotency-Key");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Max-Age", "86400");
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  allowBrowser(req, res);
  if (req.method === "OPTIONS" && typeof req.headers.origin === "string" && WEB_ORIGINS.has(req.headers.origin)) {
    res.writeHead(204).end();
    return;
  }
  // `URL` lit « \ » comme « / » et résout « .. » : `/x\..\mcp/mac` deviendrait `/mcp/mac`, alors que Caddy et nginx,
  // qui ne publient pas /mcp/, l'ont laissé passer comme une autre adresse.
  if (req.url?.split("?")[0].includes("\\")) throw new HttpError(400, "Adresse invalide.");
  const url = new URL(req.url ?? "/", "http://localhost");
  const path = url.pathname.replace(/\/+$/, "");

  if (req.method === "GET" && path === "/orion/v1/health") {
    return send(res, 200, {
      status: "ok",
      service: "orion-sync",
      version: VERSION,
      features: [
        ...FEATURES,
        ...(browserAvailable() ? ["browser"] : []),
        ...(vaultAvailable() ? ["vault", "vault-addresses"] : []),
        ...(triggerSources().includes("hook") ? ["triggers-hook"] : []),
        // Le courrier des agents (courrier.ts, ticket 50) : annoncé une fois qu'orionspace.ai a répondu.
        ...(agentMailAvailable() ? ["agent-mail"] : []),
      ],
    });
  }
  // Hermes seulement, avec sa propre clé : Caddy et nginx ne publient pas /mcp/.
  if (path === "/mcp/mac") return handleMcp(req, res, () => body(req));
  if (path === "/mcp/apps") return handleAppsMcp(req, res);
  if (path === "/mcp/documents") return handleDocumentsMcp(req, res, () => body(req));
  if (path === "/mcp/skills") return handleSkillsMcp(req, res, () => body(req));
  if (path === "/mcp/brain") return handleBrainMcp(req, res, () => body(req));
  if (path === "/mcp/memory") return handleMemoryMcp(req, res, () => body(req));
  if (path === "/mcp/projets") return handleProjectsMcp(req, res, () => body(req));
  if (path.startsWith("/mcp/")) throw new HttpError(404, "Introuvable.");
  // Les serveurs clients, avec leur clé de relais (pas celle de Hermes).
  if (path === "/orion/v1/relay/push") return handleRelay(req, res, () => body(req));
  // Un nouvel appareil, avec l'attestation d'orionspace.ai au lieu d'une clé.
  if (req.method === "POST" && path === "/orion/v1/auth/device") return enroll(req, res);
  // Ou avec la clé de Hermes, sans compte (l'auto-hébergement).
  if (req.method === "POST" && path === "/orion/v1/auth/key") return enrollWithKey(req, res);
  // Tout le reste est pour Hermes (/v1/…, /p/<profil>/v1/…, /api/…).
  if (path !== "/orion" && !path.startsWith("/orion/")) return proxy(req, res, path);
  if (!path.startsWith("/orion/v1/")) throw new HttpError(404, "Introuvable.");
  const caller = await authorize(req);
  const token = caller.token;
  if (caller.device) held(caller.device.id, res);

  if (path === "/orion/v1/apps" || path.startsWith("/orion/v1/apps/")) return relayApps(req, res, path);

  if (req.method === "GET" && path === "/orion/v1/devices") {
    return send(res, 200, { devices: (await activeDevices()).map((d) => shown(d, caller)) });
  }

  const deviceId = /^\/orion\/v1\/devices\/([^/]+)$/.exec(path)?.[1];
  if (req.method === "DELETE" && deviceId) {
    const gone = await revokeDevice(decodeURIComponent(deviceId));
    if (!gone) throw new HttpError(404, "Cet appareil n'existe pas, ou il est déjà déconnecté.", "not_found");
    forget(gone.id);
    // Ses flux ouverts (terminal du Mac, navigateur, données de l'appareil, changements) se ferment avec lui : sinon le
    // Mac déconnecté restait celui qui reçoit les commandes des agents.
    for (const stream of streamsOf.get(gone.id) ?? []) if (stream !== res) stream.destroy();
    console.log(`Appareil déconnecté : « ${gone.name} » (${gone.id}).`);
    return done(res);
  }

  if (req.method === "GET" && path === "/orion/v1/profiles") {
    return send(res, 200, { profiles: await profileList() });
  }

  const profile = /^\/orion\/v1\/profiles\/([^/]+)$/.exec(path)?.[1];
  if (profile && (req.method === "PUT" || req.method === "DELETE")) {
    const name = decodeURIComponent(profile);
    if (!PROFILE.test(name) || name === "default") throw new HttpError(400, "Nom de profil invalide.");
    if (req.method === "DELETE") {
      await dropProfile(name);
      return done(res);
    }
    const { key } = (await body(req)) as { key?: unknown };
    if (!isText(key, 500)) throw new HttpError(400, "Clé du profil manquante.");
    await checkProfileKey(name, key);
    await putProfile(name, key);
    return done(res);
  }

  if (req.method === "GET" && path === "/orion/v1/changes") {
    const since = Math.max(0, Number(url.searchParams.get("since") ?? 0) || 0);
    const { changes, more } = await changesSince(since, PAGE);
    return send(res, 200, { changes, more, latest: await latest() });
  }

  if (req.method === "POST" && path === "/orion/v1/changes") {
    const { device, changes } = validChanges(await body(req));
    // Les niveaux de confiance (ticket 7) : un niveau changé, une autorisation donnée ou retirée vont au journal.
    const before = trustAvailable() ? await settingsBefore(changes) : null;
    const result = await serialized(() => write(device, changes));
    if (changes.length > 0) broadcast(result.rev);
    if (before) void journalSettings(changes, result.applied, before, caller.device?.name);
    // Le fuseau de l'utilisateur (sa fiche « me ») : celui où Hermes lit les heures des routines.
    const me = changes.find((c, i) => c.kind === "profile" && c.id === "me" && result.applied[i]);
    const zone = me && zoneOf(me.data);
    if (zone) void setZone(zone).catch((e: unknown) => console.error("Fuseau des routines :", e));
    return send(res, 200, result);
  }

  if (req.method === "POST" && path === "/orion/v1/groups/turn") {
    if (stopping) throw new HttpError(503, "Le service du serveur redémarre : réessaie dans un instant.");
    if (!(await startTurn(token, validTurn(await body(req))))) throw new HttpError(409, "Cette réponse ne peut plus être relancée.");
    return send(res, 202, { accepted: true });
  }

  if (req.method === "POST" && path === "/orion/v1/groups/stop") {
    const { conversationId } = (await body(req)) as { conversationId?: unknown };
    if (!isText(conversationId)) throw new HttpError(400, "Conversation manquante.");
    return send(res, 200, { stopped: await stopTurn(conversationId) });
  }

  if (req.method === "POST" && path === "/orion/v1/groups/approve") {
    const { conversationId, messageId, approvalId, choice } = (await body(req)) as Record<string, unknown>;
    if (!isText(conversationId) || !isText(messageId) || !isText(approvalId) || !["once", "session", "always", "deny"].includes(choice as string)) {
      throw new HttpError(400, "Approbation invalide.");
    }
    if (!(await approveTurn(conversationId, messageId, approvalId, choice as string, undefined, caller.device?.name))) throw new HttpError(409, "Cette demande n'attend plus de réponse.");
    return send(res, 200, { ok: true });
  }

  if (req.method === "POST" && path === "/orion/v1/groups/answer") {
    const { conversationId, messageId, questionId, answer } = (await body(req)) as Record<string, unknown>;
    // Un texte, ou 1 à 4 choix (Hermes refuse plus de 16 384 caractères).
    const valid = (v: unknown) => isText(v, 4000) && v.trim() !== "";
    const ok = Array.isArray(answer) ? answer.length >= 1 && answer.length <= 4 && answer.every(valid) : valid(answer);
    if (!isText(conversationId) || !isText(messageId) || !isText(questionId) || !ok) throw new HttpError(400, "Réponse invalide.");
    if (!(await answerTurn(conversationId, messageId, questionId, answer as string | string[]))) throw new HttpError(409, "Cette question n'attend plus de réponse.");
    return send(res, 200, { ok: true });
  }

  if (req.method === "POST" && path === "/orion/v1/groups/hold") {
    const { conversationId, agentId, held } = (await body(req)) as Record<string, unknown>;
    if (!isText(conversationId) || !isText(agentId) || typeof held !== "boolean") throw new HttpError(400, "Pause invalide.");
    if (!(await holdMember(token, conversationId, agentId, held))) throw new HttpError(404, "Ce membre n'est pas dans ce groupe.", "not_found");
    return send(res, 200, { ok: true });
  }

  if (req.method === "POST" && path === "/orion/v1/runs/watch") {
    const watch = validWatch(await body(req));
    // Le service a la clé (celle du profil, ou envoyée par une app d'avant les comptes) : sinon, le suivi ne mènerait à rien.
    await keyFor(watch.profile, watch.profile ? watch.key : token);
    watchRun(token, watch);
    return send(res, 202, { watching: true });
  }

  if (req.method === "POST" && path === "/orion/v1/delegations/watch") {
    watchDelegation(token, validDelegation(await body(req)));
    return send(res, 202, { watching: true });
  }

  if (req.method === "POST" && path === "/orion/v1/delegations/stop") {
    await stopDelegation(token, validDelegation(await body(req)));
    return send(res, 202, { stopping: true });
  }

  if (req.method === "POST" && path === "/orion/v1/missions/start") {
    return send(res, 200, { missions: await launchMissions(token, validMissions(await body(req, 600_000))) });
  }

  if (req.method === "POST" && path === "/orion/v1/missions/stop") {
    const { messageId, missionId } = (await body(req)) as { messageId?: unknown; missionId?: unknown };
    if (!isText(messageId) || !isText(missionId, 200)) throw new HttpError(400, "Mission invalide.");
    return send(res, 200, { stopped: await stopMission(messageId, missionId) });
  }

  if (req.method === "POST" && path === "/orion/v1/missions/answer") {
    const missions = await answerMission(token, validMissionAnswer(await body(req, 600_000)));
    if (!missions) throw new HttpError(409, "Cette mission n'attend plus de réponse.");
    return send(res, 200, { missions });
  }

  if (req.method === "GET" && path === "/orion/v1/files") {
    const file = url.searchParams.get("path");
    const profile = url.searchParams.get("profile");
    if (!isText(file, 2000)) throw new HttpError(400, "Fichier manquant.");
    return sendFile(req, res, file, isText(profile) ? profile : undefined);
  }

  if (req.method === "GET" && path === "/orion/v1/memory") {
    if (!memoryAvailable()) throw new HttpError(404, "La mémoire ne se lit pas par ce serveur.");
    const profile = url.searchParams.get("profile");
    // Avec l'historique (ticket #19), pour une app qui le demande : chaque souvenir daté, avec qui l'a ajouté, et les dernières lignes.
    if (memoryJournalAvailable() && url.searchParams.get("journal") === "1") return send(res, 200, await memoryView(isText(profile) ? profile : ""));
    return send(res, 200, await readMemory(isText(profile) ? profile : undefined));
  }

  // L'historique de la mémoire de Hermes (memoryJournal.ts, ticket #19).
  if (path.startsWith("/orion/v1/memory/")) {
    if (!memoryJournalAvailable()) throw new HttpError(404, "Ce serveur ne tient pas l'historique de la mémoire.");
    const profileOf = (v: unknown) => (isText(v) ? v : "");
    if (req.method === "GET" && path === "/orion/v1/memory/journal") {
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 50));
      return send(res, 200, { rows: await journalRows(profileOf(url.searchParams.get("profile")), limit) });
    }
    if (req.method === "GET" && path === "/orion/v1/memory/denied") return send(res, 200, { items: await deniedFor(profileOf(url.searchParams.get("profile"))) });
    const undo = /^\/orion\/v1\/memory\/journal\/([^/]+)\/undo$/.exec(path);
    if (req.method === "POST" && (undo || path === "/orion/v1/memory/remove" || path === "/orion/v1/memory/add")) {
      const input = ((await body(req)) ?? {}) as { profile?: unknown; target?: unknown; text?: unknown; deny?: unknown };
      const profile = profileOf(input.profile);
      if (undo) await undoRow(profile, decodeURIComponent(undo[1]));
      else {
        const target = input.target === "user" ? "user" : input.target === "memory" ? "memory" : null;
        if (!target || !isText(input.text, 2000)) throw new HttpError(400, "Il faut la mémoire (target) et le texte du souvenir.");
        if (path.endsWith("/remove")) await removeEntry(profile, { target, text: input.text.trim() }, input.deny === true);
        else await addEntry(profile, { target, text: input.text.trim().replace(/§/g, "") });
      }
      return send(res, 200, await memoryView(profile));
    }
    throw new HttpError(404, "Introuvable.");
  }

  if (path === "/orion/v1/skills" || path.startsWith("/orion/v1/skills/")) {
    if (!skillsAvailable()) throw new HttpError(404, "Ce serveur n'a pas de bibliothèque de savoir-faire.");
    if (req.method === "GET" && path === "/orion/v1/skills/hub") return send(res, 200, { skills: await hubSkills(url.searchParams.get("q") ?? "") });
    if (req.method === "GET" && path === "/orion/v1/skills/hub/preview") return send(res, 200, await previewSkill(url.searchParams.get("id") ?? ""));
    if (path === "/orion/v1/skills/hub/updates" || path === "/orion/v1/skills/hub/update") {
      if (!skillUpdatesAvailable()) throw new HttpError(404, "Ce serveur ne sait pas mettre à jour les savoir-faire.");
      if (req.method === "GET" && path === "/orion/v1/skills/hub/updates") return send(res, 200, { updates: await skillUpdates() });
      if (req.method === "POST" && path === "/orion/v1/skills/hub/update") {
        const { accept } = ((await body(req)) ?? {}) as { accept?: unknown };
        return send(res, 200, await applyUpdates(accept === true));
      }
    }
    if (req.method === "POST" && path === "/orion/v1/skills/install") {
      const { id } = (await body(req)) as { id?: unknown };
      return send(res, 201, { skill: await installSkill(isText(id, 300) ? id : "") });
    }
    if (req.method === "POST" && path === "/orion/v1/skills/refresh") return send(res, 200, { count: await refreshSkills() });
    if (req.method === "POST" && path === "/orion/v1/skills") return send(res, 201, { skill: await createSkill(await body(req, 64_000)) });
    const named = /^\/orion\/v1\/skills\/([^/]+)$/.exec(path)?.[1];
    const name = named ? decodeURIComponent(named) : "";
    if (name && name.length <= 200) {
      if (req.method === "GET") return send(res, 200, await skillMethod(name));
      if (req.method === "PATCH") return send(res, 200, { skill: await updateSkill(name, await body(req, 64_000)) });
      if (req.method === "DELETE") {
        await deleteSkill(name);
        return done(res);
      }
    }
    throw new HttpError(404, "Route inconnue.");
  }

  if (path.startsWith("/orion/v1/vault/")) {
    // 16 Ko au plus : un site, un identifiant, un mot de passe. Le corps n'est jamais journalisé (vault.ts).
    if (path === "/orion/v1/vault/logins" && req.method === "GET") return send(res, 200, { logins: await vaultLogins() });
    if (path === "/orion/v1/vault/logins" && req.method === "POST") {
      const login = await addVaultLogin(await body(req, 16_384));
      if (trustAvailable()) void log({ area: "vault", action: "write", summary: `Tu as rangé une connexion pour ${new URL(login.origin).host} dans le coffre`, decision: "changed", ...(caller.device ? { device: caller.device.name } : {}) });
      return send(res, 201, { login });
    }
    const login = /^\/orion\/v1\/vault\/logins\/(vault_[a-f0-9]{1,64})(\/password)?$/.exec(path);
    if (login?.[2] && req.method === "POST") return send(res, 200, { login: await replaceVaultPassword(login[1], await body(req, 16_384)) });
    if (login && !login[2] && req.method === "DELETE") {
      await removeVaultLogin(login[1]);
      return done(res);
    }
    // Les adresses : le service n'en connaît que le nom et le site ; le contenu va à Hermes, sans être gardé ni journalisé.
    if (path === "/orion/v1/vault/addresses" && req.method === "GET") return send(res, 200, { addresses: await vaultAddresses() });
    if (path === "/orion/v1/vault/addresses" && req.method === "POST") {
      const address = await addVaultAddress(await body(req, 16_384));
      if (trustAvailable()) void log({ area: "vault", action: "write", summary: `Tu as rangé une adresse pour ${new URL(address.origin).host} dans le coffre`, decision: "changed", ...(caller.device ? { device: caller.device.name } : {}) });
      return send(res, 201, { address });
    }
    const address = /^\/orion\/v1\/vault\/addresses\/(vault_[a-f0-9]{1,64})$/.exec(path)?.[1];
    if (address && req.method === "POST") return send(res, 200, { address: await replaceVaultAddress(address, await body(req, 16_384)) });
    if (address && req.method === "DELETE") {
      await removeVaultAddress(address);
      return done(res);
    }
    throw new HttpError(404, "Route inconnue.");
  }

  const sendPath = /^\/orion\/v1\/sends\/([0-9a-f-]{36})$/.exec(path);
  if (sendPath && req.method === "POST") {
    // Les envois des applications, ou les messages du Mac (device.ts).
    if (!sendsAvailable() && !deviceAvailable()) throw new HttpError(404, "Les envois ne sont pas retenus sur ce serveur.");
    const decision = ((await body(req)) as { decision?: unknown } | null)?.decision;
    if (decision !== "send" && decision !== "cancel") throw new HttpError(400, "Envoyer, ou ne pas envoyer.");
    return send(res, 200, { send: await decide(sendPath[1], decision, caller.device?.name) });
  }

  // Les niveaux de confiance (ticket 7) : une lecture ou une modification qui attend, et le journal.
  const accessPath = /^\/orion\/v1\/access\/([0-9a-f-]{36})$/.exec(path);
  if (accessPath && req.method === "POST") {
    // Les cartes de l'agent Dev (projectsApi.ts) attendent leur réponse même avec TRUST=off.
    if (!trustAvailable() && !projectsAvailable()) throw new HttpError(404, "Les niveaux de confiance ne sont pas installés sur ce serveur.");
    const decision = ((await body(req)) as { decision?: unknown } | null)?.decision;
    if (!ACCESS_CHOICES.includes(decision as AccessChoice)) throw new HttpError(400, "Autoriser, ou refuser.");
    return send(res, 200, { access: await answerAccess(accessPath[1], decision as AccessChoice, caller.device?.name) });
  }
  if (path === "/orion/v1/journal" || path === "/orion/v1/journal.csv") {
    if (!trustAvailable()) throw new HttpError(404, "Le journal n'est pas installé sur ce serveur.");
    if (req.method === "GET" && path === "/orion/v1/journal") return send(res, 200, await journalList(url.searchParams));
    if (req.method === "DELETE" && path === "/orion/v1/journal") {
      await clearJournal();
      return done(res);
    }
    if (req.method === "GET") {
      const to = Number(url.searchParams.get("to")) || Date.now();
      const from = Number(url.searchParams.get("from")) || to - 30 * 24 * 3600_000;
      if (from >= to) throw new HttpError(400, "Choisis des dates dans l'ordre.");
      res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store", "Content-Disposition": 'attachment; filename="journal-orion.csv"' });
      return void res.end(await journalCsv(from, to));
    }
    throw new HttpError(404, "Route inconnue.");
  }

  // Les projets de l'agent Dev (projectsApi.ts) : ce que l'utilisateur lance lui-même ne demande rien de plus.
  if (path === "/orion/v1/projects" || path.startsWith("/orion/v1/projects/")) {
    if (!projectsAvailable()) throw new HttpError(404, "Les projets ne sont pas installés sur ce serveur.");
    const { status, data } = await projectsRoute(req.method ?? "GET", path, url.searchParams, () => body(req, 16_384), caller.device?.name);
    return send(res, status, data);
  }

  if (path === "/orion/v1/waits" || path.startsWith("/orion/v1/waits/")) {
    if (!waitsAvailable()) throw new HttpError(404, "Les attentes ne sont pas installées sur ce serveur.");
    if (req.method === "POST" && path === "/orion/v1/waits") return send(res, 201, { waits: await registerWait(validWait(await body(req))) });
    // L'identifiant porte un « : » (`<réponse>:<n>`), que les apps envoient encodé (`%3A`) : il est décodé avant d'être
    // vérifié. Sans ça, « Annuler » répondait 404 et l'attente relançait l'agent quand même.
    const cancel = /^\/orion\/v1\/waits\/([A-Za-z0-9:%_-]{1,300})\/cancel$/.exec(path);
    const waitId = cancel ? decodedSegment(cancel[1]) : null;
    if (waitId && /^[A-Za-z0-9:_-]{1,100}$/.test(waitId) && req.method === "POST") return send(res, 200, { waits: await cancelWait(waitId) });
    throw new HttpError(404, "Route inconnue.");
  }

  if ((path === "/orion/v1/brief/refresh" || path === "/orion/v1/brief/dismiss") && req.method === "POST") {
    if (!briefAvailable()) throw new HttpError(404, "Le brief du matin n'est pas installé sur ce serveur.");
    if (path.endsWith("/refresh")) return send(res, 200, { brief: await refreshBrief() });
    const item = ((await body(req)) as { item?: unknown } | null)?.item;
    if (!isText(item, 300)) throw new HttpError(400, "Quel mail ?");
    return send(res, 200, { brief: await dismissBrief(item) });
  }
  if (path === "/orion/v1/brief/drafts/discard" && req.method === "POST") {
    if (!draftsAvailable()) throw new HttpError(404, "Les brouillons du brief ne sont pas installés sur ce serveur.");
    const item = ((await body(req)) as { item?: unknown } | null)?.item;
    if (!isText(item, 300)) throw new HttpError(400, "Quel mail ?");
    return send(res, 200, { brief: await discardDraft(item) });
  }

  const promise = /^\/orion\/v1\/brief\/promises\/([A-Za-z0-9-]{1,64})\/(follow|decline)$/.exec(path);
  if (promise && req.method === "POST") {
    if (!briefAvailable() || !waitsAvailable()) throw new HttpError(404, "Les promesses à suivre ne sont pas installées sur ce serveur.");
    if (promise[2] === "follow") await followPromise(promise[1], validFollow(await body(req)));
    else await declinePromise(promise[1]);
    return send(res, 200, { brief: await rebuildBrief() });
  }

  // Le cerveau d'Orion (brain.ts) : le résumé, Oublier, Annuler, Fait, Supprimer la page, l'export. Le brief du matin
  // suit tout de suite (une promesse tenue en sort).
  if (path === "/orion/v1/brain" || path.startsWith("/orion/v1/brain/")) {
    if (!brainAvailable()) throw new HttpError(404, "Le cerveau n'est pas installé sur ce serveur.");
    if (req.method === "GET" && path === "/orion/v1/brain/export") return sendExport(res);
    const brain = /^\/orion\/v1\/brain\/pages\/(brp_[0-9a-f]{10})(?:\/entries\/(bre_[0-9a-f]{10})\/(strike|restore|done|undone))?$/.exec(path);
    if (!brain) throw new HttpError(404, "Route inconnue.");
    const [, pageId, entryId, action] = brain;
    if (entryId && req.method === "POST") {
      const page = await entryAction(pageId, entryId, action as EntryAction);
      void rebuildBriefIfOn().catch((e: unknown) => console.error("Brief :", e));
      return send(res, 200, { page });
    }
    if (!entryId && req.method === "PATCH") return send(res, 200, { page: await editSummary(pageId, ((await body(req, 16_384)) as { summary?: unknown } | null)?.summary) });
    if (!entryId && req.method === "DELETE") {
      await deletePage(pageId);
      void rebuildBriefIfOn().catch((e: unknown) => console.error("Brief :", e));
      return done(res);
    }
    throw new HttpError(405, "Action inconnue.");
  }

  const idea = /^\/orion\/v1\/ideas\/([A-Za-z0-9-]{1,64})\/(accept|decline)$/.exec(path);
  if (idea && req.method === "POST") {
    if (!ideasAvailable()) throw new HttpError(404, "Les idées de routines ne sont pas allumées sur ce serveur.");
    if (idea[2] === "accept") return send(res, 201, { routine: await acceptIdea(idea[1]) });
    await rejectIdea(idea[1]);
    return done(res);
  }

  // « Appris cette nuit » (facts.ts) : la fiche du jour suit tout de suite.
  const learned = /^\/orion\/v1\/dream\/undo\/(nf_[0-9a-f]{12})$/.exec(path);
  if (learned && req.method === "POST") {
    if (!factsAvailable()) throw new HttpError(404, "Le rêve de nuit ne retient rien sur ce serveur.");
    await undoFact(learned[1]);
    return send(res, 200, { brief: briefAvailable() ? await rebuildBrief() : null });
  }

  // Le carnet d'erreurs (lessons.ts).
  if (path === "/orion/v1/lessons" && req.method === "POST") return send(res, 201, { lesson: await createLesson(await body(req, 16_000)) });
  const lesson = /^\/orion\/v1\/lessons\/([A-Za-z0-9-]{1,64})(\/keep)?$/.exec(path);
  if (lesson && lesson[2] && req.method === "POST") return send(res, 200, { lesson: await keepLesson(lesson[1]) });
  if (lesson && !lesson[2] && req.method === "DELETE") {
    await dropLesson(lesson[1]);
    return done(res);
  }

  // Jev, pour les décisions rapides des apps (jev.ts). Une erreur de Jev ne remonte jamais : rien n'est proposé.
  if ((path === "/orion/v1/jev/route" || path === "/orion/v1/jev/aside") && req.method === "POST") {
    const decision = path.endsWith("/route") ? "route" : "aside";
    const mode = jevMode(decision);
    if (mode === "off") throw new HttpError(404, "Cette décision n'est pas confiée à Jev sur ce serveur.");
    const input = validJev(await body(req));
    const where = { conversationId: input.conversationId, messageId: input.messageId || "aside" };
    const used = mode === "on" ? "jev" : "reference";
    if (decision === "route") {
      if (input.members.length < 2 || !input.agentId) return send(res, 200, { suggest: null });
      const r = await jevRoute(input.members, input.recent, input.text, input.agentId).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
      if ("error" in r) {
        noteJev("route", where, { decision: null, error: r.error }, null, "reference");
        return send(res, 200, { suggest: null });
      }
      noteJev("route", where, { decision: r.agentId, asked: r.asked }, null, used);
      return send(res, 200, { suggest: mode === "on" && r.agentId ? { agentId: r.agentId } : null });
    }
    const r = await jevAside(input.recent, input.text).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
    if ("error" in r) {
      noteJev("aside", where, { decision: null, error: r.error }, null, "reference");
      return send(res, 200, { acts: null });
    }
    noteJev("aside", where, { decision: r.acts, asked: r.asked }, null, used);
    return send(res, 200, { acts: mode === "on" && r.acts ? true : null });
  }

  // Un message court qui n'appelle peut-être pas de réponse (jev.ts, `ack`) : l'app ne fait réagir l'agent qu'à un
  // « non » sûr. Une erreur de Jev ne remonte jamais : la réponse part comme avant.
  if (path === "/orion/v1/jev/ack" && req.method === "POST") {
    const mode = jevMode("ack");
    if (mode === "off") throw new HttpError(404, "Cette décision n'est pas confiée à Jev sur ce serveur.");
    const input = validJev(await body(req));
    const where = { conversationId: input.conversationId, messageId: input.messageId || "ack" };
    const r = await jevAck(input.recent, input.text).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
    if ("error" in r) {
      noteJev("ack", where, { decision: null, error: r.error }, null, "reference");
      return send(res, 200, { reply: null });
    }
    noteJev("ack", where, { decision: r.reply, asked: r.asked }, null, mode === "on" ? "jev" : "reference");
    return send(res, 200, { reply: mode === "on" && r.reply === false ? false : null });
  }

  if (path === "/orion/v1/routines" || path.startsWith("/orion/v1/routines/")) {
    if (!routinesAvailable() && !triggersAvailable()) throw new HttpError(404, "Les routines ne sont pas installées sur ce serveur.");
    if (req.method === "POST" && path === "/orion/v1/routines") return send(res, 201, { routine: await createRoutine(validRoutine(await body(req, 600_000))) });
    // La consigne d'un agent, calculée par l'app, pour ses routines sur événement (triggers.ts).
    if (req.method === "POST" && path === "/orion/v1/routines/instructions") {
      const { agentId, instructions } = (await body(req, 600_000)) as { agentId?: unknown; instructions?: unknown };
      if ((agentId !== null && agentId !== "" && !isText(agentId)) || typeof instructions !== "string" || !instructions.trim() || instructions.length > 200_000) throw new HttpError(400, "Consigne invalide.");
      return send(res, 200, { updated: await setTriggerInstructions(agentId ? (agentId as string) : null, instructions) });
    }
    const hook = /^\/orion\/v1\/routines\/([^/]+)\/hook(\/rotate)?$/.exec(path);
    if (hook) {
      const key = decodeURIComponent(hook[1]);
      if (req.method === "GET" && !hook[2]) return send(res, 200, await hookOf(key));
      if (req.method === "POST" && hook[2]) return send(res, 200, await rotateTriggerHook(key));
      throw new HttpError(405, "Action inconnue.");
    }
    // « Fait » et « Plus tard » d'un rappel, depuis la vue Rappels ou son message (reminders.ts, tickets 31 et 8).
    const reminder = /^\/orion\/v1\/routines\/([^/]+)\/(done|later)$/.exec(path);
    if (reminder && req.method === "POST") {
      const key = decodeURIComponent(reminder[1]);
      const raw = (await body(req)) as Record<string, unknown>;
      if (raw.messageId !== undefined && !isText(raw.messageId)) throw new HttpError(400, "Message inconnu.");
      const messageId = raw.messageId as string | undefined;
      if (reminder[2] === "done") return send(res, 200, { routine: await reminderDone(key, raw.done !== false, messageId) });
      if (!Number.isSafeInteger(raw.at)) throw new HttpError(400, "Choisis une heure à venir.");
      return send(res, 200, await reminderLater(key, raw.at as number, messageId));
    }
    const match = /^\/orion\/v1\/routines\/([^/]+)(?:\/(pause|resume|run|undo|runs))?$/.exec(path);
    if (!match) throw new HttpError(404, "Route inconnue.");
    const key = decodeURIComponent(match[1]);
    const action = match[2];
    if (req.method === "GET" && action === "runs") return send(res, 200, { runs: await routineRuns(key) });
    if (req.method === "PATCH" && !action) return send(res, 200, { routine: await updateRoutine(key, validRoutine(await body(req, 600_000))) });
    if (req.method === "DELETE" && !action) {
      await deleteRoutine(key);
      return done(res);
    }
    if (req.method === "POST" && action === "pause") return send(res, 200, { routine: await pauseRoutine(key) });
    if (req.method === "POST" && action === "resume") return send(res, 200, { routine: await resumeRoutine(key) });
    if (req.method === "POST" && action === "run") {
      await runRoutine(key);
      return send(res, 202, { started: true });
    }
    if (req.method === "POST" && action === "undo") {
      const { messageId } = (await body(req)) as { messageId?: unknown };
      if (!isText(messageId)) throw new HttpError(400, "Réponse manquante.");
      await undoRoutine(key, messageId);
      return done(res);
    }
    throw new HttpError(405, "Action inconnue.");
  }

  // Un message reconnu par un Mac, pour une routine qui écoute les messages (triggers.ts) : seulement ceux qui correspondent.
  if (req.method === "POST" && path === "/orion/v1/triggers/message") {
    if (!triggerSources().includes("message")) throw new HttpError(404, "Ce serveur n'écoute pas les messages.");
    const raw = (await body(req, 32_000)) as Record<string, unknown>;
    const from = (raw.from ?? {}) as Record<string, unknown>;
    const ok = isText(raw.key, 200) && isText(raw.guid, 200) && typeof raw.text === "string" && typeof raw.at === "number" && Number.isFinite(raw.at) && (from.handle === undefined || isText(from.handle, 200)) && (from.name === undefined || isText(from.name, 200));
    if (!ok) throw new HttpError(400, "Message invalide.");
    const message = { key: raw.key as string, guid: raw.guid as string, from: { ...(from.name ? { name: from.name as string } : {}), ...(from.handle ? { handle: from.handle as string } : {}) }, text: raw.text as string, at: raw.at as number, try: raw.try === true };
    return send(res, 202, await receiveMessage(message));
  }

  if (path === "/orion/v1/documents" || path.startsWith("/orion/v1/documents/")) {
    if (!documentsAvailable()) throw new HttpError(404, "Les documents ne sont pas installés sur ce serveur.");
    const chunked = /^\/orion\/v1\/documents\/uploads(?:\/([0-9a-f]{24}))?$/.exec(path);
    if (chunked) {
      const upload = chunked[1];
      if (!upload && req.method === "POST") return send(res, 201, { upload: await startUpload(...validStart(await body(req, MAX_START_BODY))) });
      if (upload && req.method === "PUT") {
        const offset = url.searchParams.get("offset") ?? "";
        if (!/^\d{1,15}$/.test(offset)) throw new HttpError(400, "Position du morceau manquante.");
        return send(res, 200, await writeChunk(upload, Number(offset), req));
      }
      if (upload && req.method === "POST") return send(res, 201, { document: await finishUpload(upload) });
      if (upload && req.method === "DELETE") {
        await cancelUpload(upload);
        return send(res, 200, { ok: true });
      }
      throw new HttpError(404, "Introuvable.");
    }
    const [, id, part] = /^\/orion\/v1\/documents(?:\/([^/]+)(?:\/(file|text))?)?$/.exec(path) ?? [];
    if (!id && req.method === "GET") return send(res, 200, await documentsUsage());
    if (!id && req.method === "POST") return send(res, 201, { document: await addDocument(validUpload(await body(req, MAX_UPLOAD_BODY))) });
    if (id && part === "file" && req.method === "GET") return sendDocument(res, id, url.searchParams.get("download") === "1");
    if (id && part === "text" && req.method === "GET") return sendDocumentText(res, id);
    if (id && !part && req.method === "PUT") return send(res, 200, { document: await replaceDocument(id, validUpload(await body(req, MAX_UPLOAD_BODY))) });
    if (id && !part && req.method === "PATCH") return send(res, 200, { document: await updateDocument(id, validDetails(await body(req))) });
    if (id && !part && req.method === "DELETE") {
      await deleteDocument(id);
      return send(res, 200, { ok: true });
    }
    throw new HttpError(404, "Introuvable.");
  }

  if (req.method === "POST" && path === "/orion/v1/push/register") {
    const { device, token: apns, platform } = (await body(req)) as Record<string, unknown>;
    if (!isText(device, 100) || typeof apns !== "string" || !/^[0-9a-f]{32,200}$/i.test(apns) || !isText(platform, 20)) {
      throw new HttpError(400, "Appareil ou jeton invalide.");
    }
    await registerDevice(device, apns, platform);
    // Une clé créée par device-key.ts se relie ici à son appareil : la déconnecter arrête aussi ses notifications.
    if (caller.device && caller.device.device === null) await linkDevice(caller.device.id, device);
    return send(res, 200, { ok: true, push: pushAvailable() });
  }

  if (req.method === "POST" && path === "/orion/v1/push/action") {
    if (!pushAvailable()) throw new HttpError(404, "Les notifications ne sont pas installées sur ce serveur.");
    const input = validAction(await body(req, 16_384));
    // Seulement avec la clé de l'appareil qui a reçu la notification : la référence seule ne donne aucun droit.
    if (!caller.device || caller.device.device !== input.device) throw new HttpError(403, "Cet appareil ne peut pas répondre depuis ses notifications : reconnecte-toi.", "wrong_device");
    // « Fait » et « Plus tard » sur la notification d'un rappel (reminders.ts).
    if (input.action === "done" || input.action === "later") return send(res, 200, await reminderAction({ ...input, action: input.action }));
    return send(res, 200, await perform(caller.device, input));
  }

  if (req.method === "POST" && path === "/orion/v1/push/unregister") {
    const { device } = (await body(req)) as Record<string, unknown>;
    if (!isText(device, 100)) throw new HttpError(400, "Appareil manquant.");
    await unregisterDevice(device);
    return send(res, 200, { ok: true });
  }

  if (req.method === "POST" && path === "/orion/v1/presence") {
    const { device, foreground } = (await body(req)) as Record<string, unknown>;
    if (!isText(device, 100) || typeof foreground !== "boolean") throw new HttpError(400, "Présence invalide.");
    setPresence(device, foreground);
    return send(res, 200, { ok: true });
  }

  if (req.method === "GET" && path === "/orion/v1/mac/channel") {
    if (!macAvailable()) throw new HttpError(404, "Le terminal du Mac n'est pas installé sur ce serveur.");
    const device = url.searchParams.get("device");
    if (!isText(device, 100)) throw new HttpError(400, "Appareil manquant.");
    return openChannel(req, res, device, (url.searchParams.get("name") ?? "Mac").slice(0, 100));
  }

  if (req.method === "POST" && path === "/orion/v1/mac/result") {
    const { id, device, ...result } = (await body(req)) as { id?: unknown; device?: unknown } & MacResult;
    const statuses = ["done", "denied", "timeout", "error"];
    if (!isText(id) || !isText(device, 100) || !statuses.includes(result.status)) throw new HttpError(400, "Résultat invalide.");
    const clip = (v: unknown) => (typeof v === "string" ? v.slice(0, 200_000) : undefined);
    const clean: MacResult = {
      status: result.status,
      exitCode: typeof result.exitCode === "number" ? result.exitCode : null,
      stdout: clip(result.stdout),
      stderr: clip(result.stderr),
      truncated: result.truncated === true,
      error: clip(result.error),
    };
    if (!macResult(id, device, clean)) throw new HttpError(409, "Plus personne n'attend cette commande.");
    // Le journal (ticket 7) : ce que le Mac a décidé, et pour quel agent. Jamais la commande entière.
    if (trustAvailable()) void journalMac(result as unknown as Record<string, unknown>, caller.device?.name);
    return send(res, 200, { ok: true });
  }

  if (req.method === "GET" && path === "/orion/v1/device/channel") {
    if (!deviceAvailable()) throw new HttpError(404, "Les données des appareils ne sont pas installées sur ce serveur.");
    const device = url.searchParams.get("device");
    const model = url.searchParams.get("model") ?? "";
    if (!isText(device, 100) || !["mac", "iphone", "ipad"].includes(model)) throw new HttpError(400, "Appareil manquant.");
    const kinds = (url.searchParams.get("kinds") ?? "").split(",").filter((k): k is DeviceKind => (DEVICE_KINDS as readonly string[]).includes(k));
    return openDeviceChannel(req, res, device, (url.searchParams.get("name") ?? model).slice(0, 100), model as DeviceModel, kinds);
  }

  if (req.method === "POST" && path === "/orion/v1/device/result") {
    const { id, device, ...rest } = (await body(req)) as { id?: unknown; device?: unknown } & Record<string, unknown>;
    const reply = validReply(rest);
    if (!isText(id) || !isText(device, 100) || !reply) throw new HttpError(400, "Résultat invalide.");
    if (!deviceResult(id, device, reply)) throw new HttpError(409, "Plus personne n'attend cette demande.");
    return send(res, 200, { ok: true });
  }

  // Le code d'un mail pour la connexion en cours : au Mac seulement, jamais à l'agent (codes.ts, ticket #41).
  if (req.method === "POST" && path === "/orion/v1/codes/mail") {
    if (!codesMailAvailable()) throw new HttpError(404, "Ce serveur ne lit pas les codes de connexion reçus par mail.");
    if (!caller.device) throw new HttpError(403, "Seul un appareil connecté avec son compte peut demander un code de connexion.", "device_only");
    const { request } = (await body(req)) as Record<string, unknown>;
    if (!isText(request, 100)) throw new HttpError(400, "Demande manquante.");
    const reply = await mailCodeFor(request);
    if (!reply) throw new HttpError(409, "Plus personne n'attend ce code.");
    return send(res, 200, reply);
  }

  // La vue Mail sans l'agent (mailDirect.ts, ticket 29) : un geste de l'utilisateur, avec la clé d'un appareil.
  if (path === "/orion/v1/mail/thread" || path === "/orion/v1/mail/actions" || path.startsWith("/orion/v1/mail/actions/")) {
    if (!mailDirectAvailable()) throw new HttpError(404, "Ce serveur ne lit pas Gmail lui-même.");
    if (!caller.device) throw new HttpError(403, "Seul un appareil connecté avec son compte peut lire et ranger tes mails ici.", "device_only");
    if (req.method === "GET" && path === "/orion/v1/mail/thread") return send(res, 200, { thread: await readThread(refOf(Object.fromEntries(url.searchParams))) });
    if (req.method === "POST" && path === "/orion/v1/mail/actions") {
      const input = (await body(req, 16_384)) as Record<string, unknown> | null;
      const kind = input?.kind;
      if (kind !== "archive" && kind !== "read") throw new HttpError(400, "Archiver, ou marquer comme lu.");
      const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
      const context = { from: text(input?.from, 300), subject: text(input?.subject, 300), conversationId: text(input?.conversationId, 200) };
      return send(res, 200, { action: await mailAction(kind, refOf(input), context, caller.device.name) });
    }
    const undo = /^\/orion\/v1\/mail\/actions\/([0-9a-f-]{36})\/undo$/.exec(path);
    if (undo && req.method === "POST") return send(res, 200, await undoMailAction(undo[1], caller.device.name));
    throw new HttpError(404, "Route inconnue.");
  }

  // Le courrier des agents (courrier.ts, ticket 50) : leur boîte vaut un coffre, avec la clé d'un appareil seulement.
  if (path === "/orion/v1/agent-mail" || path.startsWith("/orion/v1/agent-mail/") || /^\/orion\/v1\/agents\/[^/]+\/address$/.test(path)) {
    if (!agentMailAvailable()) throw new HttpError(404, "Ce serveur ne reçoit pas de courrier pour les agents.");
    if (!caller.device) throw new HttpError(403, "Seul un appareil connecté avec son compte peut ouvrir le courrier des agents.", "device_only");
    const reply = await agentMailRoute(req.method ?? "GET", path, () => body(req, 16_384));
    if (!reply) throw new HttpError(404, "Route inconnue.");
    return reply.status === 204 ? done(res) : send(res, reply.status, reply.data);
  }

  // La vraie semaine de Google Agenda pour la vue Agenda (agendaView.ts, ticket 30).
  if (req.method === "GET" && path === "/orion/v1/agenda/week") {
    if (!agendaWeekAvailable()) throw new HttpError(404, "Ce serveur ne lit pas Google Agenda lui-même.");
    if (!caller.device) throw new HttpError(403, "Seul un appareil connecté avec son compte peut lire ton agenda ici.", "device_only");
    return send(res, 200, await agendaWeek(url.searchParams.get("from"), url.searchParams.get("to")));
  }

  if (req.method === "GET" && path === "/orion/v1/browser") return send(res, 200, browserState());

  if (req.method === "GET" && path === "/orion/v1/browser/channel") {
    if (!browserAvailable()) throw new HttpError(404, "Le navigateur du Mac n'est pas activé sur ce serveur.");
    const device = url.searchParams.get("device");
    if (!isText(device, 100)) throw new HttpError(400, "Appareil manquant.");
    const label = (key: string, fallback: string) => (url.searchParams.get(key) ?? fallback).slice(0, 100);
    return openBrowserChannel(req, res, device, label("name", "Mac"), label("browser", "le navigateur du Mac"));
  }

  if (req.method === "POST" && path === "/orion/v1/browser/result") {
    const { id, device, ok, result, code, error } = (await body(req)) as Record<string, unknown>;
    if (!isText(id) || !isText(device, 100) || typeof ok !== "boolean" || (!ok && !isText(code, 50))) throw new HttpError(400, "Résultat invalide.");
    const size = result === undefined ? 0 : JSON.stringify(result).length;
    if (size > 300_000) throw new HttpError(413, "Résultat trop gros.");
    const reply: BrowserReply = ok ? { ok, result } : { ok, code: code as string, ...(typeof error === "string" ? { error: error.slice(0, 2000) } : {}) };
    if (!browserResult(id, device, reply)) throw new HttpError(409, "Plus personne n'attend cette commande.");
    return send(res, 200, { ok: true });
  }

  if (req.method === "POST" && path === "/orion/v1/browser/bind") {
    const { sessionId, conversationId, agentId, agentName, runId } = (await body(req)) as Record<string, unknown>;
    if (!isText(sessionId) || !isText(conversationId) || !isText(agentId) || !isText(agentName) || !isText(runId)) throw new HttpError(400, "Liaison invalide.");
    return send(res, 200, await bindBrowser({ sessionId, conversationId, agentId, agentName, runId }));
  }

  if (req.method === "POST" && path === "/orion/v1/browser/unbind") {
    const { sessionId } = (await body(req)) as Record<string, unknown>;
    if (!isText(sessionId)) throw new HttpError(400, "Session manquante.");
    return send(res, 200, { unbound: unbindBrowser(sessionId) });
  }

  if (req.method === "GET" && path === "/orion/v1/screen") {
    const viewer = url.searchParams.get("viewer");
    return send(res, 200, await screenState(isText(viewer) ? viewer : undefined));
  }

  if (req.method === "POST" && path === "/orion/v1/screen/watch") {
    const { viewer } = (await body(req)) as { viewer?: unknown };
    return send(res, 200, await watchScreen(isText(viewer) ? viewer : undefined));
  }

  if (req.method === "POST" && (path === "/orion/v1/screen/take" || path === "/orion/v1/screen/release")) {
    const { viewer } = (await body(req)) as { viewer?: unknown };
    if (!isText(viewer)) throw new HttpError(400, "Spectateur manquant.");
    return send(res, 200, await (path.endsWith("/take") ? takeScreen(viewer) : releaseScreen(viewer)));
  }

  if (req.method === "GET" && path === "/orion/v1/events") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "X-Accel-Buffering": "no" });
    // Inscrit avant d'attendre la base : une app partie pendant la lecture ne reste pas écoutée pour toujours.
    listeners.add(res);
    req.on("close", () => listeners.delete(res));
    const rev = await latest();
    if (!res.destroyed) res.write(`data: ${JSON.stringify({ rev })}\n\n`);
    return;
  }

  throw new HttpError(404, "Introuvable.");
}

/**
 * `POST /orion/v1/auth/device` : l'attestation d'orionspace.ai contre une clé d'appareil. Les autres appareils sont
 * prévenus : « Nouvel appareil connecté ».
 */
async function enroll(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!accountsAvailable()) throw new HttpError(404, "Ce serveur n'est pas relié à un compte Orion.", "accounts_disabled");
  const wait = attempt();
  if (wait !== null) throw new HttpError(429, "Trop d'essais de connexion : réessaie dans une minute.", "rate_limited", { "Retry-After": String(wait) });
  const input = validEnrollment(await body(req, 16_384));
  const account = await verifyAssertion(input.secret);
  await welcome(res, input, `compte ${account.sub}`);
}

/**
 * `POST /orion/v1/auth/key` : la clé de Hermes (API_SERVER_KEY, la même que HERMES_API_KEY ici) contre une clé
 * d'appareil. Pour qui héberge son serveur sans compte Orion : l'app ne garde que la clé de l'appareil.
 */
async function enrollWithKey(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!keySignInAvailable()) throw new HttpError(404, "Ce serveur n'accepte pas la connexion avec la clé de Hermes.", "key_signin_disabled");
  const wait = attempt();
  if (wait !== null) throw new HttpError(429, "Trop d'essais de connexion : réessaie dans une minute.", "rate_limited", { "Retry-After": String(wait) });
  const input = validEnrollment(await body(req, 16_384), "key");
  if (!isHermesKey(input.secret.trim())) {
    console.error("Inscription d'un appareil refusée : ce n'est pas la clé de Hermes.");
    throw new HttpError(401, "Cette clé ne correspond pas à celle de Hermes sur ce serveur.", "wrong_server_key");
  }
  await welcome(res, input, "avec la clé de Hermes");
}

/** L'appareil inscrit reçoit sa clé ; les autres sont prévenus : « Nouvel appareil connecté ». */
async function welcome(res: ServerResponse, input: { device: string; name: string; platform: "mac" | "ios" | "web" }, how: string): Promise<void> {
  const { device, key } = await newDevice({ name: input.name, platform: input.platform, device: input.device });
  console.log(`Nouvel appareil connecté : « ${device.name} » (${device.platform}, ${device.id}), ${how}.`);
  void announce(
    { id: `appareil:${device.id}`, title: "Nouvel appareil connecté", body: `${device.name}. Si ce n'est pas toi, déconnecte-le dans les Réglages d'Orion, « Appareils ».` },
    input.device,
  );
  send(res, 201, { device: shown(device, { device }), key });
}

const server = createServer((req, res) => {
  handle(req, res).catch((e: unknown) => {
    const status = e instanceof HttpError || e instanceof ScreenError || e instanceof RelayError || e instanceof FileError || e instanceof DocumentError || e instanceof MemoryError ? e.status : 500;
    if (status === 500) console.error(`${req.method} ${req.url} :`, e);
    const code = e instanceof HttpError ? e.code : codeOf(status);
    if (!res.headersSent) {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...(e instanceof HttpError ? e.headers : {}) });
      // Une erreur imprévue reste dans le journal : son texte (chemins, ports, base) ne sort pas du serveur.
      const message = status === 500 ? "Erreur du serveur. Réessaie dans un instant." : e instanceof Error ? e.message : String(e);
      res.end(JSON.stringify({ error: { code, message } }));
    } else res.end();
  });
});

await migrate();
await startGroups({ hermesUrl: HERMES, serialize: serialized, broadcast });
startWatching({ hermesUrl: HERMES, serialize: serialized, broadcast });
startDelegations({ hermesUrl: HERMES, serialize: serialized, broadcast });
startMissions({ serialize: serialized, broadcast });
startDocuments({ serialize: serialized, broadcast });
startCrons({ hermesUrl: HERMES, serialize: serialized, broadcast });
startRoutines({ serialize: serialized, broadcast });
startTriggers({ serialize: serialized, broadcast });
useLessonsDeps({ serialize: serialized, broadcast });
startIdeas({ serialize: serialized, broadcast });
startSkills({ serialize: serialized, broadcast });
startWaits({ serialize: serialized, broadcast });
startSends({ serialize: serialized, broadcast });
startActions({ serialize: serialized, broadcast });
startReminders({ serialize: serialized, broadcast });
// Les niveaux de confiance (trust.ts, ticket 7) : les réponses du service, ses autorisations, le journal d'un an.
startTrust({ serialize: serialized, broadcast });
if (trustAvailable()) startJournal();
// Le courrier des agents (ticket 50) : après startTrust, dont il se sert pour écrire ses fiches.
startCourrier();
startAppViews({ serialize: serialized, broadcast });
startAppLinks();
startBrief({ serialize: serialized, broadcast });
startBrain({ serialize: serialized, broadcast });
startMemoryJournal({ serialize: serialized, broadcast });
void startBrowser();
startVault();
startReports(VERSION, FEATURES);
server.listen(PORT, HOST, () => console.log(`orion-sync ${VERSION} sur http://${HOST}:${PORT} (Hermes : ${HERMES})`));

// ---------------------------------------------------------------- Arrêt

/**
 * Arrêt (`systemctl restart`, SIGTERM) : plus de nouveau tour de groupe, mais ceux en cours vont au bout, au plus
 * DRAIN_MS ; la synchro et le flux continuent pendant ce temps, pour que les appareils voient la fin. Un second signal
 * arrête tout de suite. Ce qui reste inachevé est marqué interrompu (ici, ou au démarrage suivant après un arrêt brutal).
 */
let stopping = false;

async function shutdown(): Promise<void> {
  if (stopping) {
    console.log("Second signal : arrêt immédiat.");
    await interruptGroups();
    return finish();
  }
  stopping = true;
  const busy = busyGroups();
  if (busy > 0) console.log(`Arrêt demandé : ${busy} tour(s) de groupe en cours, attente de leur fin (au plus ${Math.round(DRAIN_MS / 1000)} s).`);
  if (!(await drainGroups(DRAIN_MS))) console.log("Délai dépassé : les tours restants sont arrêtés et marqués interrompus.");
  finish();
}

let finishing = false;

function finish(): void {
  if (finishing) return;
  finishing = true;
  unbindAll();
  for (const res of listeners) res.end();
  // Sortie naturelle, sans process.exit : le journal part en entier (vers un pipe, il s'écrit en différé).
  server.close(() => void close());
  // Une connexion qui traîne n'empêche pas l'arrêt.
  setTimeout(() => process.exit(0), 5000).unref();
}

for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => void shutdown());

// Une promesse lancée sans attendre (une écriture en base pendant que Postgres redémarre, une tâche de fond) qui échoue
// ne doit pas arrêter le service : Node l'arrêterait, et avec lui les tours de groupe, les envois en attente de ton
// feu vert et les flux des appareils, tous en mémoire. L'erreur est notée dans le journal.
process.on("unhandledRejection", (reason) => console.error("Erreur non rattrapée (le service continue) :", reason));
