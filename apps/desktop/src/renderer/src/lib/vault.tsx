import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import type { ReplyTo, VaultAddress, VaultAddressInput, VaultLogin, VaultLoginInput } from "@shared/types";
import { addressSavedText, hostOf, loginSavedText } from "@shared/vault";
import { ipcError } from "../components/Modal";

export { hostOf };

/**
 * Les cartes du coffre dans les réponses (bloc ```orion-secret```, Proposals.tsx) : l'agent doit se connecter à un site,
 * ou remplir une adresse, et le coffre n'a rien pour ce site. Elles partagent ici la liste du coffre, lue quand une carte
 * s'affiche. Ranger depuis une carte relance l'agent dans la conversation de la carte, même si tu en as changé
 * entre-temps. Une carte affichée ailleurs (un autre appareil, la conversation rouverte) ne relance rien toute seule :
 * elle propose « Continuer » sous la dernière réponse.
 */
export type VaultAccess = {
  /** Le serveur garde les connexions ; `null` tant qu'on ne le sait pas. */
  available: boolean | null;
  logins: VaultLogin[] | null;
  /** Le serveur garde aussi les adresses (fonction « vault-addresses ») ; `null` tant qu'on ne le sait pas. */
  addressesAvailable: boolean | null;
  addresses: VaultAddress[] | null;
  /** Comme pour les cartes « Connecter » : « Continuer » n'a de sens que sous la dernière réponse. */
  lastMessageId: string | undefined;
  /** À appeler par chaque carte affichée : relit le coffre. */
  load: () => void;
  /** Range la connexion, puis dit à l'agent de continuer (la réponse `request`). */
  save: (input: VaultLoginInput, request: ReplyTo) => Promise<void>;
  /** Range l'adresse, puis dit à l'agent de continuer. */
  saveAddress: (input: VaultAddressInput, request: ReplyTo) => Promise<void>;
  /** Cette carte a déjà relancé l'agent. */
  resumed: (messageId: string) => boolean;
  /** Relance l'agent avec ce texte (`loginSavedText`, `addressSavedText`) : jamais un secret. */
  resume: (text: string, request: ReplyTo) => void;
};

export const VaultContext = createContext<VaultAccess | null>(null);

export function useVault(): VaultAccess | null {
  return useContext(VaultContext);
}

export function VaultProvider({
  conversationId,
  lastMessageId,
  onError,
  children,
}: {
  conversationId: () => string | null;
  lastMessageId: string | undefined;
  onError: (text: string) => void;
  children: ReactNode;
}) {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [logins, setLogins] = useState<VaultLogin[] | null>(null);
  const [addressesAvailable, setAddressesAvailable] = useState<boolean | null>(null);
  const [addresses, setAddresses] = useState<VaultAddress[] | null>(null);
  const [done, setDone] = useState<Record<string, true>>({});
  const loading = useRef(false);

  const load = useCallback(() => {
    if (loading.current) return;
    loading.current = true;
    void (async () => {
      const yes = await window.orion.vault.available();
      setAvailable(yes);
      const withAddresses = yes && (await window.orion.vault.addressesAvailable());
      setAddressesAvailable(withAddresses);
      if (!yes) return;
      const [nextLogins, nextAddresses] = await Promise.all([window.orion.vault.list(), withAddresses ? window.orion.vault.addresses() : Promise.resolve([])]);
      setLogins(nextLogins);
      setAddresses(nextAddresses);
    })()
      .catch(() => {
        setLogins((current) => current ?? []);
        setAddresses((current) => current ?? []);
      })
      .finally(() => (loading.current = false));
  }, []);

  const send = useCallback(
    (target: string, text: string, request: ReplyTo) => {
      setDone((all) => ({ ...all, [request.messageId]: true }));
      void window.orion.chat.send(target, text, [], { replyTo: request }).catch((e) => onError(ipcError(e)));
    },
    [onError],
  );

  const access = useMemo<VaultAccess>(
    () => ({
      available,
      logins,
      addressesAvailable,
      addresses,
      lastMessageId,
      load,
      save: async (input, request) => {
        // La conversation de la carte, prise avant l'envoi : celle où l'agent attend.
        const target = conversationId();
        const login = await window.orion.vault.add(input);
        setLogins((all) => [login, ...(all ?? [])]);
        if (target) send(target, loginSavedText(login), request);
      },
      saveAddress: async (input, request) => {
        const target = conversationId();
        const address = await window.orion.vault.addAddress(input);
        setAddresses((all) => [address, ...(all ?? [])]);
        if (target) send(target, addressSavedText(address), request);
      },
      resumed: (messageId) => messageId in done,
      resume: (text, request) => {
        const target = conversationId();
        if (target) send(target, text, request);
      },
    }),
    [available, logins, addressesAvailable, addresses, lastMessageId, load, done, conversationId, send],
  );

  return <VaultContext.Provider value={access}>{children}</VaultContext.Provider>;
}
