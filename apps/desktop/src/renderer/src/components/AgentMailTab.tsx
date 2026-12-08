import { AtSign, Check, Copy, Inbox, Loader2, MailX } from "lucide-react";
import { useEffect, useState } from "react";
import type { Agent, AgentMailAccount, MailAddress } from "@shared/types";
import { DEFAULT_MAIL_DOMAIN, addressPreview, cleanHandle, taggedShort, validHandle } from "@shared/agentMail";
import { copy } from "../lib/copy";
import { openAgentMail, useAgentMail } from "../lib/agentMail";
import { thatName } from "@shared/text";
import { ipcError } from "./Modal";

const orion = window.orion;

/** « 3 nov. », l'année si ce n'est pas celle-ci. */
const day = (ms: number) => {
  const d = new Date(ms);
  return d.toLocaleDateString("fr-FR", { day: "numeric", month: "short", ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
};

/**
 * L'onglet Courrier de la fiche d'un agent (ticket #50, phase 1), Orion compris : avant, « Créer son adresse » (et une
 * fois, la fin des adresses à choisir) ; après, son adresse avec Copier, « Ouvrir sa boîte », les étiquettes vues, les
 * expéditeurs bloqués, les mails du mois, et « Couper l'adresse » ou « Rouvrir ». Seulement avec « agent-mail ».
 */
export function AgentMailTab({ agent }: { agent: Agent }) {
  const { addresses, ready } = useAgentMail();
  const address = addresses.find((a) => a.agentId === agent.id);
  if (!ready) return null;
  return address ? <AddressPanel agent={agent} address={address} /> : <CreatePanel agent={agent} />;
}

function CreatePanel({ agent }: { agent: Agent }) {
  const [account, setAccount] = useState<AgentMailAccount | null>(null);
  /** La fin des adresses à choisir : demandée une fois, quand le serveur n'en a pas et n'en propose pas de libre. */
  const [handle, setHandle] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void orion.agentMail.account().then(
      (a) => live && setAccount(a),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);

  const domain = account?.domain ?? DEFAULT_MAIL_DOMAIN;
  // Pendant qu'on choisit la fin des adresses, l'adresse suit ce qu'on tape.
  const preview = addressPreview(agent.name, agent.id, account && handle !== null ? { ...account, handle: validHandle(handle) ? handle : null, suggestion: null } : account);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      // La première fois, la fin proposée d'après le nom du serveur (libre et valable) : sans rien demander.
      const chosen = handle ?? (account && !account.handle ? (account.suggestion ?? undefined) : undefined);
      const result = await orion.agentMail.create(agent.id, chosen);
      if (result.ok) return;
      if (result.code === "handle_needed" || result.code === "taken" || result.code === "invalid" || result.code === "already") {
        setHandle((h) => h ?? result.suggestion ?? account?.suggestion ?? "");
        if (result.code !== "handle_needed") setError(result.error);
        // La fin a pu être posée entre-temps (un autre appareil) : on la relit.
        if (result.code === "already") void orion.agentMail.account().then(setAccount, () => {});
        return;
      }
      setError(result.error);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-5">
      <p className="flex items-center gap-2 text-[14px] font-medium">
        <AtSign size={15} className="text-accent" /> Une adresse pour {agent.name}
      </p>
      <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
        {agent.name} recevra tes codes d'inscription, tes factures et tes confirmations de réservation à{" "}
        {preview ? <span className="selectable font-medium text-text">{preview}</span> : `sa propre adresse en @${domain}`}. Ta boîte reste à toi.
      </p>

      {handle !== null && (
        <div className="mt-4 rounded-2xl border border-border bg-surface px-4 py-3">
          <label htmlFor="mail-handle" className="text-[13px] font-medium">
            Choisis la fin des adresses de tes agents
          </label>
          <div className="mt-2 flex items-center gap-1 rounded-xl bg-field px-3 py-2 text-[14px] focus-within:ring-1 focus-within:ring-accent">
            <span className="shrink-0 text-faint">…</span>
            <input
              id="mail-handle"
              value={handle}
              onChange={(e) => (setHandle(cleanHandle(e.target.value)), setError(null))}
              onKeyDown={(e) => e.key === "Enter" && validHandle(handle) && !busy && void create()}
              placeholder="exemple"
              maxLength={30}
              autoFocus
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              className="selectable min-w-0 flex-1 bg-transparent font-medium outline-none"
            />
            <span className="shrink-0 text-faint">@{domain}</span>
          </div>
          <p className="mt-1.5 text-[12px] text-muted">La même pour tous tes agents. Elle ne changera plus.</p>
        </div>
      )}

      {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}
      <button
        onClick={() => void create()}
        disabled={busy || (handle !== null && !validHandle(handle))}
        className="send-button mt-4 flex items-center gap-1.5 rounded-full px-4 py-2 text-[13px] font-medium disabled:opacity-40"
      >
        {busy && <Loader2 size={14} className="animate-spin" />}
        Créer son adresse
      </button>
    </div>
  );
}

function AddressPanel({ agent, address }: { agent: Agent; address: MailAddress }) {
  const [copied, setCopied] = useState(false);
  const [received, setReceived] = useState<number | null>(null);
  const [managing, setManaging] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const closed = address.state === "closed";

  // Les mails du mois : relus à l'ouverture, puis quand la boîte change (un mail arrive), au plus toutes les 3 secondes.
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reread = () => void orion.agentMail.usage().then((u) => live && u && setReceived(u.addresses[address.address]?.received ?? 0), () => {});
    reread();
    const off = orion.onAgentMail(() => {
      clearTimeout(timer);
      timer = setTimeout(reread, 3000);
    });
    return () => {
      live = false;
      clearTimeout(timer);
      off();
    };
  }, [address.address]);

  const run = async (key: string, task: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await task();
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };

  const setState = (state: "open" | "closed") =>
    run(state, async () => {
      await orion.agentMail.setState(agent.id, state);
      setConfirming(false);
    });

  return (
    <div className="mt-5">
      <p className="text-[13px] font-medium">{closed ? "Son adresse, coupée" : "Son adresse"}</p>
      <div className="mt-1.5 flex items-center gap-2 rounded-xl bg-field px-3 py-2">
        <span className={`selectable min-w-0 flex-1 truncate text-[14px] font-medium ${closed ? "text-muted line-through decoration-faint" : ""}`}>{address.email}</span>
        <button
          onClick={() => void copy(address.email).then((ok) => ok && (setCopied(true), setTimeout(() => setCopied(false), 1500)))}
          className="flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-medium text-accent hover:bg-hover"
        >
          {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? "Copiée" : "Copier"}
        </button>
      </div>
      <p className="mt-1.5 text-[12px] leading-relaxed text-muted">
        {closed
          ? `Coupée${address.closedAt ? ` le ${day(address.closedAt)}` : ""} : plus aucun mail n'y arrive. Ce ${thatName(agent.name)} a reçu reste dans sa boîte, et cette adresse ne sera jamais donnée à quelqu'un d'autre.`
          : "Pour tes inscriptions, tes factures et tes réservations. Ce qui arrive ici reste sur ton serveur, et rien ne part de cette adresse."}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button onClick={() => openAgentMail(agent.id)} className="send-button flex items-center gap-1.5 rounded-full px-4 py-2 text-[13px] font-medium">
          <Inbox size={14} /> Ouvrir sa boîte
        </button>
        {closed && (
          <button onClick={() => void setState("open")} disabled={busy !== null} className="flex items-center gap-1.5 rounded-full border border-border px-4 py-2 text-[13px] font-medium hover:bg-hover disabled:opacity-40">
            {busy === "open" && <Loader2 size={14} className="animate-spin" />} Rouvrir
          </button>
        )}
      </div>

      <div className="mt-5 divide-y divide-border rounded-2xl border border-border bg-surface text-[13px]">
        <div className="px-4 py-2.5">
          <span className="text-muted">Étiquettes : </span>
          {address.tags.length ? (
            <>
              <span className="selectable">{address.tags.map((t) => taggedShort(address.address, t)).join(" · ")}</span>
              <span className="text-faint"> (elles se créent toutes seules)</span>
            </>
          ) : (
            <span className="text-muted">
              ajoute <span className="selectable font-medium text-text">+devis</span> ou <span className="selectable font-medium text-text">+factures</span> avant le @ ({taggedShort(address.address, "devis")}) pour classer ce{" "}
              {thatName(agent.name)} reçoit. Elles se créent toutes seules.
            </span>
          )}
        </div>
        <div className="px-4 py-2.5">
          <div className="flex items-center gap-2">
            <span className="text-muted">Expéditeurs bloqués : {address.blocked.length}</span>
            {address.blocked.length > 0 && (
              <button onClick={() => setManaging((m) => !m)} className="font-medium text-accent hover:underline">
                {managing ? "Fermer" : "Gérer"}
              </button>
            )}
          </div>
          {managing &&
            address.blocked.map((sender) => (
              <div key={sender} className="mt-1.5 flex items-center gap-2">
                <MailX size={13} className="shrink-0 text-faint" />
                <span className="selectable min-w-0 flex-1 truncate">{sender}</span>
                <button
                  onClick={() => void run(`unblock:${sender}`, () => orion.agentMail.unblock(address.address, sender))}
                  disabled={busy !== null}
                  className="shrink-0 font-medium text-accent hover:underline disabled:opacity-40"
                >
                  {busy === `unblock:${sender}` ? "…" : "Débloquer"}
                </button>
              </div>
            ))}
        </div>
        {received !== null && <p className="px-4 py-2.5 text-muted">Ce mois-ci : {received === 0 ? "aucun mail reçu" : `${received} mail${received > 1 ? "s" : ""} reçu${received > 1 ? "s" : ""}`}</p>}
      </div>

      {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}

      {!closed &&
        (confirming ? (
          <div className="mt-4 rounded-2xl border border-warn-border bg-warn-bg px-4 py-3">
            <p className="text-[13px] leading-relaxed text-warn-text">
              Plus aucun mail n'arrivera à {address.email}. Les sites où {agent.name} a ouvert un compte ne pourront plus lui écrire, même pour un mot de passe oublié. Ce {thatName(agent.name)} a reçu reste dans sa boîte.
            </p>
            <div className="mt-3 flex gap-2">
              <button onClick={() => void setState("closed")} disabled={busy !== null} className="flex items-center gap-1.5 rounded-full border border-danger px-4 py-1.5 text-[13px] font-medium text-danger hover:bg-hover disabled:opacity-40">
                {busy === "closed" && <Loader2 size={14} className="animate-spin" />} Couper
              </button>
              <button onClick={() => setConfirming(false)} className="rounded-full border border-border px-4 py-1.5 text-[13px] font-medium hover:bg-hover">
                Garder
              </button>
            </div>
          </div>
        ) : (
          <button onClick={() => setConfirming(true)} className="mt-4 rounded-full px-3 py-2 text-[13px] font-medium text-danger hover:bg-hover">
            Couper l'adresse
          </button>
        ))}
    </div>
  );
}
