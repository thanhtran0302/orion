/**
 * La mémoire des agents, côté interface (ticket #19) : les lignes sous une réponse (« Retenu », « Oublié », « Mis à
 * jour »…) et « Voir sa mémoire », qui ouvre la fiche de l'agent sur l'onglet Mémoire (App.tsx l'écoute).
 *
 * Les lignes d'une réponse viennent, dans l'ordre : du message (`memoryNotes`, écrit à la fin du tour par l'appareil
 * qui l'a mené) ; de l'historique de sa mémoire propre (une réponse de groupe menée par le service) ; de la fiche
 * `memoryNote` écrite par le service (mémoire de Hermes, fonction « memory-journal ») ; sinon du bloc ```orion-memory```
 * (Proposals.tsx, `MemoryNote`), comme avant. La mémoire propre d'un agent est lue une fois pour toute la conversation,
 * et relue quand elle change (ici, sur un autre appareil).
 */
import { useEffect, useState } from "react";
import type { Agent, AgentMemory, ChatMessage, MemoryJournalRow, MemoryNoteItem } from "@shared/types";
import { notesOf, wantsMemory } from "@shared/agentMemory";

const OPEN = "orion:open-agent-memory";

/** « Voir sa mémoire » : la fiche de l'agent, onglet Mémoire. */
export function openAgentMemory(agentId: string): void {
  window.dispatchEvent(new CustomEvent(OPEN, { detail: agentId }));
}

export function onOpenAgentMemory(listener: (agentId: string) => void): () => void {
  const handler = (e: Event) => listener((e as CustomEvent<string>).detail);
  window.addEventListener(OPEN, handler);
  return () => window.removeEventListener(OPEN, handler);
}

/** Mémoire propre : un agent sans profil dédié, qui n'est pas Orion. */
export const hasOwnMemory = (agent: Agent | undefined): agent is Agent => !!agent && !agent.master && !agent.engine;

const memories = new Map<string, AgentMemory | null>();
const pending = new Set<string>();
/** Les lignes écrites par le service, par réponse (`null` : aucune). */
const serviceNotes = new Map<string, MemoryNoteItem[] | null>();
const subscribers = new Set<() => void>();
let listening = false;

function changed(): void {
  for (const subscriber of subscribers) subscriber();
}

function listen(): void {
  if (listening) return;
  listening = true;
  window.orion.onAgentMemory((id) => {
    if (id.startsWith("note:")) serviceNotes.delete(id.slice(5));
    else memories.delete(id);
    changed();
  });
}

function useRefresh(): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    listen();
    const subscriber = () => setTick((n) => n + 1);
    subscribers.add(subscriber);
    return () => void subscribers.delete(subscriber);
  }, []);
}

/** La mémoire propre de l'agent (sa liste de souvenirs et son historique), ou null tant qu'elle n'est pas lue. */
export function useOwnMemory(agent: Agent | undefined): AgentMemory | null {
  useRefresh();
  const id = hasOwnMemory(agent) ? agent.id : null;
  if (!id) return null;
  if (!memories.has(id) && !pending.has(id)) {
    pending.add(id);
    void window.orion.agents
      .cachedMemory(id)
      .then((memory) => memories.set(id, memory))
      .catch(() => memories.set(id, null))
      .finally(() => {
        pending.delete(id);
        changed();
      });
  }
  return memories.get(id) ?? null;
}

/** Les lignes que le service a écrites pour cette réponse (mémoire de Hermes), ou null. */
function useServiceNotes(message: ChatMessage, wanted: boolean): MemoryNoteItem[] | null {
  useRefresh();
  const id = message.id;
  if (!wanted) return null;
  if (!serviceNotes.has(id)) {
    serviceNotes.set(id, null);
    void window.orion.agents
      .memoryNoteOf(id)
      .then((items) => {
        if (!items?.length) return;
        serviceNotes.set(id, items);
        changed();
      })
      .catch(() => {});
  }
  return serviceNotes.get(id) ?? null;
}

/** Après un « Annuler » de la mémoire de Hermes : les lignes et la fiche se relisent. */
export function memoryNotesStale(agentId?: string): void {
  if (agentId) memories.delete(agentId);
  serviceNotes.clear();
  changed();
}

export type ResolvedNotes = {
  notes: MemoryNoteItem[];
  /** L'historique où regarder si une ligne a déjà été annulée (mémoire propre). */
  journal: MemoryJournalRow[] | null;
  /** D'où viennent les lignes ; null : on retombe sur le bloc ```orion-memory```. */
  source: "message" | "journal" | "service" | null;
};

/** Les lignes à montrer sous une réponse (voir en tête du fichier). */
export function useMemoryNotes(message: ChatMessage, agent: Agent | undefined): ResolvedNotes {
  const own = useOwnMemory(agent);
  const finished = message.role === "assistant" && message.status !== "running";
  // La mémoire de Hermes (Orion, les profils dédiés, et la mémoire générale qu'un autre agent aurait touchée) : le
  // service écrit ses lignes.
  const service = useServiceNotes(message, finished && !!agent);
  if (message.memoryNotes) return { notes: message.memoryNotes, journal: own?.journal ?? null, source: "message" };
  if (own?.journal && message.status === "done" && wantsMemory(message.text)) {
    const fromJournal = notesOf(own.journal, message.id);
    if (fromJournal.length) return { notes: fromJournal, journal: own.journal, source: "journal" };
  }
  if (service?.length) return { notes: service, journal: null, source: "service" };
  return { notes: [], journal: own?.journal ?? null, source: null };
}
