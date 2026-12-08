import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CatalogApp, ConnectedApp, ReplyTo } from "@shared/types";
import { ipcError } from "../components/Modal";
import { continueText, linkedAccount, mentionApps, type MentionApp } from "./connect";

/**
 * Les cartes « Connecter » des réponses (bloc ```orion-connect```, voir connect.ts et Proposals.tsx). Elles partagent
 * ici le catalogue et les comptes de ton serveur, lus seulement quand une carte s'affiche, et le suivi des
 * autorisations. Le suivi vit au niveau de l'app, pas dans la carte : si tu changes de conversation pendant
 * l'autorisation, l'agent est quand même relancé, dans la conversation de la carte.
 *
 * Seul l'appareil qui a cliqué relance l'agent, et seulement pour le compte créé par ce clic. Une carte affichée
 * ailleurs (un autre appareil, la même conversation rouverte) ne relance rien toute seule : elle propose « Continuer ».
 *
 * Avec Orion Sync 0.47.0 (fonction « apps-resume »), le serveur reçoit la conversation avec le lien, et relance l'agent
 * si l'app a été fermée pendant l'autorisation. Une seule reprise : avant de relancer, l'app demande au serveur si c'est
 * encore à elle (`resuming`) ; il ne relance lui-même qu'après lui avoir laissé quelques secondes (apps/sync/src/appLinks.ts).
 */

/** Une autorisation est suivie 10 minutes au plus (la durée du lien), comme dans la fenêtre Applications. */
const POLL_MS = 2000;
const MAX_WAIT_MS = 10 * 60_000;

/** Une autorisation en cours, lancée depuis la carte de la réponse `request.messageId`, depuis `since`. */
type Waiting = { conversationId: string; request: ReplyTo; app: CatalogApp; accountId: string; since: number; until: number };

/** Ce qu'est devenue une autorisation lancée depuis une carte, par réponse. */
export type Outcome = { kind: "connected"; account: ConnectedApp } | { kind: "failed" } | { kind: "resumed" };

export type ConnectionsAccess = {
  catalog: CatalogApp[] | null;
  accounts: ConnectedApp[] | null;
  /** Le catalogue ou les comptes n'ont pas pu être lus (serveur trop ancien, hors ligne…). */
  error: string | null;
  /**
   * Le dernier message de la conversation affichée, sans les « PASS » masqués ni les rappels (comme « Réessayer »,
   * shared/retry.ts) : « Continuer » n'a de sens que sous la dernière réponse.
   */
  lastMessageId: string | undefined;
  /** À appeler par chaque carte affichée : lit le catalogue la première fois, et relit les comptes. */
  load: () => void;
  /** L'autorisation en cours de la carte de cette réponse, ou ce qu'elle est devenue. */
  waitingFor: (messageId: string) => boolean;
  outcomeOf: (messageId: string) => Outcome | undefined;
  /** Ouvre l'autorisation (`replace` : le compte expiré à reconnecter, qui garde son nom) et la suit. */
  connect: (app: CatalogApp, request: ReplyTo, options?: { alias?: string; replace?: string }) => Promise<void>;
  cancel: (messageId: string) => void;
  /** « Continuer » : relance l'agent après une connexion faite ailleurs (fenêtre Applications, autre appareil). */
  resume: (app: CatalogApp, request: ReplyTo, account?: ConnectedApp) => void;
  /** La fenêtre Applications, la recherche remplie. */
  openApps: (query: string) => void;
};

export const ConnectionsContext = createContext<ConnectionsAccess | null>(null);

export function useConnections(): ConnectionsAccess | null {
  return useContext(ConnectionsContext);
}

/** Les applications connectées qu'on peut @mentionner (connect.ts). Aucune tant que la conversation ne les a pas lues. */
export function useMentionApps(): MentionApp[] {
  const connections = useConnections();
  const accounts = connections?.accounts ?? null;
  const catalog = connections?.catalog ?? null;
  return useMemo(() => mentionApps(accounts, catalog), [accounts, catalog]);
}

export function ConnectionsProvider({
  conversationId,
  lastMessageId,
  onOpenApps,
  onError,
  children,
}: {
  /** La conversation affichée : celle des cartes qu'on voit. */
  conversationId: () => string | null;
  lastMessageId: string | undefined;
  onOpenApps: (query: string) => void;
  onError: (text: string) => void;
  children: ReactNode;
}) {
  const [catalog, setCatalog] = useState<CatalogApp[] | null>(null);
  const [accounts, setAccounts] = useState<ConnectedApp[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<Record<string, Waiting>>({});
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const loading = useRef(false);
  const waitingRef = useRef(waiting);
  waitingRef.current = waiting;

  const send = useCallback(
    (target: string, app: CatalogApp, request: ReplyTo, account?: ConnectedApp) =>
      void window.orion.chat.send(target, continueText(app, account), [], { replyTo: request }).catch((e) => onError(ipcError(e))),
    [onError],
  );

  /**
   * Le compte d'un clic est actif : l'agent reprend, s'il n'a pas déjà repris par le serveur. Si le serveur ne répond pas,
   * l'app ne relance pas : c'est lui qui le fera, s'il n'a pas reçu la demande.
   */
  const resumeOnce = useCallback(
    (w: Waiting, account: ConnectedApp) =>
      void window.orion.apps
        .resuming(w.accountId)
        .then((mine) => mine && send(w.conversationId, w.app, w.request, account))
        .catch((e) => console.error("Reprise après la connexion :", ipcError(e))),
    [send],
  );

  /** Relit les comptes, et règle les autorisations suivies : connecté (l'agent est relancé), pas abouti, ou abandonné. */
  const refresh = useCallback(async () => {
    let next: ConnectedApp[];
    try {
      next = await window.orion.apps.accounts();
    } catch (e) {
      setError(ipcError(e));
      return;
    }
    setAccounts(next);
    setError(null);
    const settled: Record<string, Outcome | null> = {};
    const resumes: [Waiting, ConnectedApp][] = [];
    for (const [messageId, w] of Object.entries(waitingRef.current)) {
      const account = linkedAccount({ accountId: w.accountId, toolkit: w.app.toolkit, since: w.since }, next);
      if (account?.status === "active") {
        settled[messageId] = { kind: "connected", account };
        resumes.push([w, account]);
      } else if (account?.status === "failed" || account?.status === "expired") settled[messageId] = { kind: "failed" };
      else if (!account || Date.now() > w.until) settled[messageId] = null; // lien abandonné : la carte revient à « Connecter »
    }
    if (Object.keys(settled).length === 0) return;
    // Tout de suite, avant le prochain rendu : une relecture qui se croise avec celle-ci ne relance pas l'agent deux fois.
    const keep = (all: Record<string, Waiting>) => Object.fromEntries(Object.entries(all).filter(([id]) => !(id in settled)));
    waitingRef.current = keep(waitingRef.current);
    setWaiting(keep);
    for (const [w, account] of resumes) resumeOnce(w, account);
    setOutcomes((all) => {
      const copy = { ...all };
      for (const [id, outcome] of Object.entries(settled)) {
        if (outcome) copy[id] = outcome;
        else delete copy[id];
      }
      return copy;
    });
  }, [resumeOnce]);

  const load = useCallback(() => {
    if (loading.current) return;
    loading.current = true;
    void Promise.all([catalog ? Promise.resolve(catalog) : window.orion.apps.catalog(), refresh()])
      .then(([apps]) => setCatalog(apps))
      .catch((e) => setError(ipcError(e)))
      .finally(() => (loading.current = false));
  }, [catalog, refresh]);

  // Pendant une autorisation : on relit les comptes toutes les 2 secondes, et dès le retour dans l'app.
  const pending = Object.keys(waiting).length > 0;
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [pending, refresh]);

  const connect = useCallback(
    async (app: CatalogApp, request: ReplyTo, options?: { alias?: string; replace?: string }) => {
      const target = conversationId();
      if (!target) return;
      const since = Date.now();
      // La conversation part avec le lien : le serveur relancera l'agent si l'app est fermée pendant l'autorisation.
      const { id, expiresAt } = await window.orion.apps.connect(app.toolkit, { ...options, resume: { conversationId: target, messageId: request.messageId, app: app.name } });
      setOutcomes((all) => {
        const { [request.messageId]: _, ...rest } = all;
        return rest;
      });
      setWaiting((all) => ({
        ...all,
        [request.messageId]: { conversationId: target, request, app, accountId: id, since, until: Math.min(expiresAt, Date.now() + MAX_WAIT_MS) },
      }));
      await refresh();
    },
    [conversationId, refresh],
  );

  const access = useMemo<ConnectionsAccess>(
    () => ({
      catalog,
      accounts,
      error,
      lastMessageId,
      load,
      waitingFor: (messageId) => messageId in waiting,
      outcomeOf: (messageId) => outcomes[messageId],
      connect,
      cancel: (messageId) => {
        // « Annuler » : le serveur non plus ne relancera pas l'agent si l'autorisation aboutit quand même.
        const w = waitingRef.current[messageId];
        if (w) void window.orion.apps.forget(w.accountId).catch(() => {});
        setWaiting(({ [messageId]: _, ...rest }) => rest);
      },
      resume: (app, request, account) => {
        const target = conversationId();
        if (!target) return;
        setOutcomes((all) => ({ ...all, [request.messageId]: { kind: "resumed" } }));
        send(target, app, request, account);
      },
      openApps: onOpenApps,
    }),
    [catalog, accounts, error, lastMessageId, load, waiting, outcomes, connect, conversationId, send, onOpenApps],
  );

  return <ConnectionsContext.Provider value={access}>{children}</ConnectionsContext.Provider>;
}
