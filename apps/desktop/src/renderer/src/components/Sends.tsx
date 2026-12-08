import { Mail, MessageSquare, Paperclip, Send } from "lucide-react";
import { useEffect, useState } from "react";
import { MASTER_ID, type HeldSend, type SendPreview } from "@shared/types";
import { personOf, reasonText, ruleFromSend } from "@shared/sendRules";
import { useSendRules } from "../lib/sends";
import { ipcError, Modal } from "./Modal";
import { RuleEditor } from "./SendRules";

/**
 * Les envois en ton nom (ticket 5) : ce qu'un agent veut envoyer par tes applications, retenu par ton serveur jusqu'à
 * ta décision. L'aperçu exact (compte, destinataires, sujet, texte, pièce jointe), puis « Envoyer » ou « Ne pas
 * envoyer ». La fenêtre s'ouvre d'elle-même quand un envoi attend ; la pastille « 1 envoi à valider » la rouvre.
 * Le feu vert intelligent (ticket 42) y ajoute, quand c'est utile, la raison de la fenêtre au-dessus des boutons, la
 * proposition (une fois) de laisser partir ce que tu as demandé toi-même, et sous « Envoyer quand même », « Toujours
 * laisser partir ce genre de message à … ». Les envois partis sans fenêtre ont leur ligne sous la réponse (SendRules.tsx).
 */
export function useHeldSends(): HeldSend[] {
  const [list, setList] = useState<HeldSend[]>([]);
  useEffect(() => {
    const refresh = () => void window.orion.sends.list().then(setList, () => {});
    refresh();
    const offSends = window.orion.onSends(setList);
    const offSync = window.orion.onSync(() => refresh());
    return () => {
      offSends();
      offSync();
    };
  }, []);
  return list;
}

export function SendsPrompt({ sends, onClose }: { sends: HeldSend[]; onClose: () => void }) {
  useEffect(() => {
    if (sends.length === 0) onClose();
  }, [sends.length, onClose]);
  if (sends.length === 0) return null;
  return (
    <Modal title={sends.length > 1 ? `${sends.length} messages to approve` : "Before it goes out"} subtitle="Nothing goes out without your go-ahead: here is exactly what would be sent." onClose={onClose} width="max-w-lg">
      <div className="mt-4 space-y-4">
        {sends.map((s) => (
          <SendCard key={s.id} send={s} />
        ))}
      </div>
    </Modal>
  );
}

const ACTIONS: Record<SendPreview["action"], string> = {
  mail: "an email",
  reply: "a reply",
  forward: "a forwarded email",
  message: "a message",
  post: "a post",
  other: "something",
};

function SendCard({ send }: { send: HeldSend }) {
  const [busy, setBusy] = useState<"send" | "cancel" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (send.state !== "pending") return;
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, [send.state]);
  const first = send.previews[0];
  const left = Math.max(0, Math.floor((send.holdUntil - now) / 60_000));
  // Le feu vert intelligent (ticket 42).
  const review = useSendRules();
  const [offered, setOffered] = useState(false);
  const [ruling, setRuling] = useState<"closed" | "open" | "done">("closed");
  const reason = reasonText(send.reason);
  const offer = Boolean(send.offer) && review.available && !offered;
  const ruleDraft = send.state === "late" && review.available ? ruleFromSend(send, MASTER_ID) : null;
  /** La proposition de laisser partir ce que tu as écrit toi-même : faite une fois, quelle que soit la réponse. */
  const answerOffer = async (auto: boolean) => {
    setOffered(true);
    try {
      const prefs = await window.orion.preferences.get();
      await window.orion.preferences.set({ sends: { auto: auto || prefs.sends?.auto === true, offeredAt: Date.now() } });
    } catch (e) {
      setError(ipcError(e));
    }
  };
  const decide = async (decision: "send" | "cancel") => {
    setBusy(decision);
    setError(null);
    if (offer) void answerOffer(false);
    try {
      await window.orion.sends.decide(send.id, decision);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="rounded-2xl border border-border bg-surface p-4">
      <p className="flex items-center gap-2 text-[14px] font-medium">
        {first?.action === "message" ? <MessageSquare size={16} className="text-accent" /> : <Mail size={16} className="text-accent" />}
        {send.agentName ?? "Your agent"} wants to send {ACTIONS[first?.action ?? "other"]}
      </p>
      {send.previews.map((p, i) => (
        <PreviewBlock key={i} preview={p} />
      ))}
      <p className="mt-3 text-[12px] text-muted">
        {send.state === "pending"
          ? left > 0
            ? `Your agent is waiting for your answer for ${left} more min.`
            : "Your agent is waiting for your answer, less than a minute left."
          : "Nothing went out: you didn't answer in time. You can still send it, as is."}
      </p>
      {reason && <p className="mt-2 text-[13px] font-medium text-warn-text">{reason}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <button onClick={() => void decide("send")} disabled={busy !== null} className="send-button flex items-center gap-1.5 rounded-full px-4 py-2 text-[13px] font-medium disabled:opacity-50">
          <Send size={14} /> {busy === "send" ? "Sending…" : send.state === "late" ? "Send anyway" : "Send"}
        </button>
        <button onClick={() => void decide("cancel")} disabled={busy !== null} className="rounded-full bg-field px-4 py-2 text-[13px] font-medium hover:bg-hover disabled:opacity-50">
          Don't send
        </button>
      </div>
      {offer && (
        <div className="mt-3 rounded-xl bg-field px-3 py-2.5 text-[13px]">
          <p>Next time, let what you wrote yourself go out without asking?</p>
          <p className="mt-0.5 text-[12px] text-muted">You'll have 10 seconds to cancel it. Never for a routine, another agent, or text that came from an email.</p>
          <div className="mt-2 flex gap-2">
            <button onClick={() => void answerOffer(true)} className="send-button rounded-full px-3 py-1 text-[12px] font-medium">
              Yes
            </button>
            <button onClick={() => void answerOffer(false)} className="rounded-full bg-surface px-3 py-1 text-[12px] font-medium hover:bg-hover">
              No thanks
            </button>
          </div>
        </div>
      )}
      {ruleDraft && ruling === "closed" && (
        <button onClick={() => setRuling("open")} className="mt-2 text-left text-[12px] text-accent hover:underline">
          Always let this kind of message go out to {personOf(first?.to[0] ?? "")}…
        </button>
      )}
      {ruleDraft && ruling === "open" && (
        <div className="-mx-4 mt-2 border-t border-border">
          <RuleEditor initial={ruleDraft} onDone={() => setRuling("done")} onCancel={() => setRuling("closed")} />
        </div>
      )}
      {ruling === "done" && <p className="mt-2 text-[12px] text-ok">Rule added: you can see and remove it in Settings.</p>}
      {error && <p className="mt-2 text-[12px] text-danger">{error}</p>}
    </div>
  );
}

function PreviewBlock({ preview: p }: { preview: SendPreview }) {
  const line = (label: string, value: string | undefined) =>
    value ? (
      <p className="flex gap-2 text-[13px]">
        <span className="w-14 shrink-0 text-muted">{label}</span>
        <span className="min-w-0 break-words">{value}</span>
      </p>
    ) : null;
  return (
    <div className="mt-3 space-y-1">
      {line("From", p.account)}
      {/* Un message de Messages part à une personne ; un message Slack ou une publication, dans un canal. */}
      {line(p.app !== "messages" && (p.action === "message" || p.action === "post") ? "Where" : "To", p.to.join(", ") || undefined)}
      {line("Cc", p.cc.join(", ") || undefined)}
      {line("Subject", p.subject)}
      {p.body && <div className="selectable mt-2 max-h-64 overflow-y-auto rounded-xl bg-field px-3 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap">{p.body}</div>}
      {p.attachments.map((a) => (
        <p key={a} className="mt-1 flex items-center gap-1.5 text-[12px] text-muted">
          <Paperclip size={12} /> {a}
        </p>
      ))}
    </div>
  );
}
