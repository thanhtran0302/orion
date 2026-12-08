import { useEffect, useState } from "react";
import type { AgentMail, MailAddress } from "@shared/types";

const orion = window.orion;

/**
 * Le courrier des agents (main/agentMail.ts, ticket #50), suivi en direct : le serveur donne-t-il des adresses
 * (« agent-mail »), et lesquelles. `ready` : la première lecture est faite (rien ne s'affiche avant).
 */
export function useAgentMail(): { available: boolean; addresses: MailAddress[]; ready: boolean } {
  const [available, setAvailable] = useState(false);
  const [addresses, setAddresses] = useState<MailAddress[]>([]);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    const reread = () =>
      void Promise.all([orion.agentMail.available(), orion.agentMail.addresses()]).then(
        ([a, list]) => {
          if (!live) return;
          setAvailable(a);
          setAddresses(list);
          setReady(true);
        },
        () => live && setReady(true),
      );
    reread();
    // Une fiche a changé, ou le service se fait connaître (il annonce peut-être « agent-mail »).
    const offs = [orion.onAgentMail(reread), orion.onSync(reread)];
    return () => {
      live = false;
      offs.forEach((off) => off());
    };
  }, []);
  return { available, addresses, ready };
}

/** L'adresse d'un agent, s'il en a une et que le serveur a « agent-mail » (le menu de sa conversation). */
export function useMailAddress(agentId: string | undefined): MailAddress | undefined {
  const { available, addresses } = useAgentMail();
  return available && agentId ? addresses.find((a) => a.agentId === agentId) : undefined;
}

/** La boîte d'un agent, suivie en direct ; null avant la première lecture. */
export function useInbox(agentId: string): AgentMail[] | null {
  const [mails, setMails] = useState<AgentMail[] | null>(null);
  useEffect(() => {
    let live = true;
    const reread = () => void orion.agentMail.list(agentId).then((list) => live && setMails(list), () => live && setMails([]));
    reread();
    const offs = [orion.onAgentMail(reread), orion.onSync(reread)];
    return () => {
      live = false;
      offs.forEach((off) => off());
    };
  }, [agentId]);
  return mails;
}

const OPEN = "orion:open-agent-mail";

/** « Ouvrir sa boîte » (la fiche de l'agent, le menu de sa conversation, Réglages) : la page « Courrier de Léa » (App.tsx l'écoute). */
export function openAgentMail(agentId: string): void {
  window.dispatchEvent(new CustomEvent(OPEN, { detail: agentId }));
}

export function onOpenAgentMail(listener: (agentId: string) => void): () => void {
  const handler = (e: Event) => listener((e as CustomEvent<string>).detail);
  window.addEventListener(OPEN, handler);
  return () => window.removeEventListener(OPEN, handler);
}
