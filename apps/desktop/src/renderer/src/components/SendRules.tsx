import { ArrowUpRight, Ban, Check, ShieldCheck, Undo2 } from "lucide-react";
import { useContext, useEffect, useState } from "react";
import { MASTER_ID, type HeldSend, type SendRuleInput } from "@shared/types";
import { appName, excerptOf, parseRuleBlock, personOf, RULE_APPS, ruleLabel, sameRule, sendLine, sendSummary, whyText } from "@shared/sendRules";
import { useAgents } from "../lib/agents";
import { MessageContext } from "../lib/screen";
import { useSendLines, useSendRules } from "../lib/sends";
import { fieldClass, ipcError } from "./Modal";

/**
 * Le feu vert intelligent (ticket 42) dans l'interface : la ligne sous la réponse d'un envoi parti sans fenêtre
 * (`SendLines`), le petit formulaire d'une règle des envois (`RuleEditor` : Réglages, fenêtre restée sans réponse), et
 * la carte d'une règle qu'un agent propose (bloc ```orion-rule```, `RuleProposal`). Une règle n'existe qu'après un
 * toucher de l'utilisateur.
 */

const hour = (at: number) => new Date(at).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

// ---------------------------------------------------------------- Sous la réponse

/** Les envois de cette réponse partis (ou refusés) sans fenêtre : « Part dans 10 s… Annuler », « Parti… Pourquoi ? ». */
export function SendLines({ messageId, className = "" }: { messageId: string; className?: string }) {
  const mine = useSendLines().filter((s) => s.messageId === messageId && sendLine(s, Date.now()) !== null);
  if (mine.length === 0) return null;
  return (
    <div className={`space-y-1.5 ${className}`}>
      {mine.map((s) => (
        <SendLineItem key={s.id} send={s} />
      ))}
    </div>
  );
}

function SendLineItem({ send }: { send: HeldSend }) {
  const [now, setNow] = useState(Date.now());
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  const { available } = useSendRules();
  useEffect(() => {
    if (send.state !== "leaving") return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [send.state]);
  const line = sendLine(send, now);
  if (!line) return null;
  const first = send.previews[0];
  const cancel = async () => {
    setBusy(true);
    setError(null);
    try {
      await window.orion.sends.decide(send.id, "cancel");
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  // « Me demander la prochaine fois pour Paul » : une règle « Toujours me demander » pour cette personne.
  const askNextTime = async () => {
    if (!first?.to[0]) return;
    try {
      await window.orion.sendRules.add({ effect: "ask", to: first.to[0], toLabel: personOf(first.to[0]) });
      setAsked(true);
    } catch (e) {
      setError(ipcError(e));
    }
  };
  const tone = line.kind === "failed" ? "text-danger" : line.kind === "blocked" || line.kind === "cancelled" ? "text-muted" : "text-text";
  return (
    <div className="text-[12px]" data-send-line={line.kind}>
      <p className={`flex flex-wrap items-center gap-x-1.5 gap-y-0.5 ${tone}`}>
        {line.kind === "leaving" ? <ArrowUpRight size={13} className="shrink-0 text-accent" /> : line.kind === "sent" ? <Check size={13} className="shrink-0 text-ok" /> : <Ban size={12} className="shrink-0" />}
        <span>{line.text}</span>
        {line.kind === "sent" && send.decidedAt && <span className="text-faint">· {hour(send.decidedAt)}</span>}
        {line.kind === "leaving" && (
          <button onClick={() => void cancel()} disabled={busy} className="ml-1 rounded-full bg-field px-2.5 py-0.5 font-medium hover:bg-hover disabled:opacity-50">
            {busy ? "Un instant…" : "Annuler"}
          </button>
        )}
        {line.kind === "sent" && (
          <button onClick={() => setOpen((o) => !o)} className="text-faint underline-offset-2 hover:text-text hover:underline" aria-expanded={open}>
            Pourquoi ?
          </button>
        )}
      </p>
      {first && line.kind !== "blocked" && (
        <p className="mt-0.5 truncate pl-[19px] text-faint">
          {sendSummary(first)}
          {excerptOf(first) && ` · « ${excerptOf(first)} »`}
        </p>
      )}
      {open && (
        <div className="mt-1 pl-[19px] text-muted">
          <p>{whyText(send, hour)}</p>
          {available && first?.to.length === 1 && (
            <p className="mt-1">
              {asked ? (
                <span className="text-ok">La prochaine fois, je te demande avant d'écrire à {personOf(first.to[0])}.</span>
              ) : (
                <button onClick={() => void askNextTime()} className="text-accent hover:underline">
                  Me demander la prochaine fois pour {personOf(first.to[0])}
                </button>
              )}
            </p>
          )}
        </div>
      )}
      {error && <p className="mt-0.5 pl-[19px] text-danger">{error}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- Le formulaire d'une règle

/** Des sortes de message, à toucher plutôt qu'à écrire. */
const KINDS = ["un merci court", "un « bien reçu »", "un « d'accord »"];

/**
 * Une règle à ajouter : l'agent, l'application, le compte, la personne, et pour « Laisser partir » la sorte de message.
 * `initial` : ce qui est déjà connu (une fenêtre restée sans réponse donne l'agent, l'application et la personne).
 * `heading` : le nom de la liste, quand rien au-dessus ne le dit déjà (la fenêtre, pas les Réglages).
 */
export function RuleEditor({ initial, onDone, onCancel, heading = true }: { initial: SendRuleInput; onDone: () => void; onCancel: () => void; heading?: boolean }) {
  const agents = useAgents();
  const [rule, setRule] = useState<SendRuleInput>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const allow = rule.effect === "allow";
  const set = (patch: Partial<SendRuleInput>) => setRule((r) => ({ ...r, ...patch }));
  const agentName = agents.find((a) => a.id === rule.agentId)?.name;
  const apps = RULE_APPS.some(([k]) => k === rule.app) || !rule.app ? RULE_APPS : [...RULE_APPS, [rule.app, appName(rule.app)] as [string, string]];
  const ready = allow ? Boolean(rule.agentId && rule.app && rule.to?.trim() && rule.content?.trim()) : Boolean(rule.agentId || rule.app || rule.account?.trim() || rule.to?.trim());
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await window.orion.sendRules.add({ ...rule, ...(rule.to && rule.to !== initial.to ? { toLabel: personOf(rule.to) } : {}) });
      onDone();
    } catch (e) {
      setError(ipcError(e));
      setBusy(false);
    }
  };
  const select = "selectable mt-1 w-full rounded-xl border border-transparent bg-field px-2.5 py-2 text-[14px] outline-none focus:border-accent focus:bg-surface";
  return (
    <div className="space-y-2.5 px-4 py-3" data-rule-editor={rule.effect}>
      {heading && <p className="text-[13px] font-medium">{allow ? "Laisser partir sans me demander" : "Toujours me demander"}</p>}
      <div className="grid grid-cols-2 gap-2 phone:grid-cols-1">
        <label className="text-[12px] text-muted">
          Agent
          <select value={rule.agentId ?? ""} onChange={(e) => set({ agentId: e.target.value || undefined })} className={select}>
            {!allow && <option value="">Tous tes agents</option>}
            {allow && !rule.agentId && <option value="">Choisis un agent</option>}
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-[12px] text-muted">
          Application
          <select value={rule.app ?? ""} onChange={(e) => set({ app: e.target.value || undefined })} className={select}>
            {!allow && <option value="">Toutes</option>}
            {allow && !rule.app && <option value="">Choisis une application</option>}
            {apps.map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-[12px] text-muted">
          Personne{allow ? "" : " (facultatif)"}
          <input value={rule.to ?? ""} onChange={(e) => set({ to: e.target.value, toLabel: undefined })} placeholder="Paul Martin, une adresse, un numéro" maxLength={200} className={fieldClass("mt-1")} />
        </label>
        <label className="text-[12px] text-muted">
          Compte (facultatif)
          <input value={rule.account ?? ""} onChange={(e) => set({ account: e.target.value || undefined })} placeholder="Travail, ou une adresse" maxLength={200} className={fieldClass("mt-1")} />
        </label>
      </div>
      {allow && (
        <div>
          <label className="text-[12px] text-muted">
            Sorte de message, sans chiffre ni lien
            <input value={rule.content ?? ""} onChange={(e) => set({ content: e.target.value })} placeholder="un merci court" maxLength={200} className={fieldClass("mt-1")} />
          </label>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {KINDS.map((k) => (
              <button key={k} onClick={() => set({ content: k })} className={`rounded-full px-2.5 py-0.5 text-[12px] ${rule.content === k ? "bg-accent-soft text-accent" : "bg-field hover:bg-hover"}`}>
                {k}
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-[12px] text-faint">Jamais pour une publication, une pièce jointe, un transfert, plusieurs personnes.</p>
        </div>
      )}
      {ready && <p className="text-[12px] text-muted">« {ruleLabel({ ...rule, ...(rule.to ? { toLabel: rule.toLabel ?? personOf(rule.to) } : {}) }, agentName)} »</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={() => void save()} disabled={!ready || busy} className="send-button rounded-full px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-50">
          {busy ? "Un instant…" : "Ajouter la règle"}
        </button>
        <button onClick={onCancel} className="rounded-full bg-field px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover">
          Annuler
        </button>
      </div>
      {error && <p className="text-[12px] text-danger">{error}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- La règle qu'un agent propose

const dismissedKey = (messageId: string, json: string) => `orion.rule.dismissed.${messageId}.${json.length}.${json.slice(0, 40)}`;

function dismissed(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

/** Bloc ```orion-rule``` : « Orion te propose une règle ». Rien ne change avant « Ajouter la règle ». */
export function RuleProposal({ json }: { json: string }) {
  const message = useContext(MessageContext);
  const agents = useAgents();
  const { list, available } = useSendRules();
  const [state, setState] = useState<"idle" | "saving" | "done" | "no">(() => (message && dismissed(dismissedKey(message.id, json)) ? "no" : "idle"));
  const [error, setError] = useState<string | null>(null);
  const agentId = message?.agentId ?? MASTER_ID;
  const agent = agents.find((a) => a.id === agentId);
  const proposal = parseRuleBlock(json, agentId);
  if (proposal === "pending") return null;
  if (!proposal) return null;
  const target = proposal.kind === "add" ? undefined : list.find((r) => r.id === proposal.id);
  const rule = proposal.kind === "remove" ? undefined : { ...proposal.rule, label: proposal.rule.label ?? ruleLabel(proposal.rule, agent?.name) };
  const already = proposal.kind === "add" && rule ? list.some((r) => sameRule(r, rule)) : false;
  const title = proposal.kind === "add" ? `${agent?.name ?? "Orion"} te propose une règle` : proposal.kind === "remove" ? `${agent?.name ?? "Orion"} propose de retirer une règle` : `${agent?.name ?? "Orion"} propose de changer une règle`;
  const confirm = async () => {
    setState("saving");
    setError(null);
    try {
      // La nouvelle d'abord : refusée, l'ancienne reste (sinon on se retrouvait sans aucune règle).
      if (rule) await window.orion.sendRules.add(rule);
      if (proposal.kind !== "add") await window.orion.sendRules.remove(proposal.id);
      setState("done");
    } catch (e) {
      setError(ipcError(e));
      setState("idle");
    }
  };
  const decline = () => {
    try {
      if (message) localStorage.setItem(dismissedKey(message.id, json), "1");
    } catch {
      /* l'écart ne tient que le temps de l'écran */
    }
    setState("no");
  };
  return (
    <div className="not-prose my-3 rounded-2xl border border-border bg-surface p-4" data-rule-proposal={proposal.kind}>
      <p className="flex items-center gap-2 text-xs font-semibold tracking-wide text-warm uppercase">
        <ShieldCheck size={13} />
        {title}
      </p>
      {proposal.kind !== "add" && <p className={`mt-3 text-[14px] ${proposal.kind === "replace" ? "text-muted line-through" : "font-medium"}`}>{target ? target.label : "Cette règle n'existe plus."}</p>}
      {rule && (
        <>
          <p className="display mt-3 text-[15px] font-semibold">
            {rule.effect === "allow" ? "Laisser partir sans te demander : " : "Toujours te demander : "}
            {rule.label}
          </p>
          {rule.effect === "allow" && <p className="mt-1 text-[13px] text-muted">Seulement {rule.content} : sans chiffre, sans lien, sans pièce jointe.</p>}
        </>
      )}
      {!available ? (
        <p className="mt-3 text-[13px] text-muted">Ton serveur ne sait pas encore laisser partir un envoi sans te demander : il faut mettre à jour son service Orion.</p>
      ) : state === "done" || already ? (
        <p className="mt-3 flex items-center gap-1.5 text-[13px] font-medium text-ok">
          <Check size={14} /> {proposal.kind === "remove" ? "Règle retirée" : proposal.kind === "replace" ? "Règle changée" : "Règle ajoutée"} · elle se voit dans Réglages
        </p>
      ) : state === "no" ? (
        <p className="mt-3 flex items-center gap-1.5 text-[13px] text-muted">
          <Undo2 size={13} /> Rien n'a changé.
        </p>
      ) : proposal.kind !== "add" && !target ? null : (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button onClick={() => void confirm()} disabled={state === "saving"} className="send-button rounded-xl px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-50">
            {state === "saving" ? "Un instant…" : proposal.kind === "add" ? "Ajouter la règle" : proposal.kind === "remove" ? "Retirer la règle" : "Changer la règle"}
          </button>
          <button onClick={decline} className="rounded-xl bg-field px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover">
            Non merci
          </button>
        </div>
      )}
      {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
    </div>
  );
}
