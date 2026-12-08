import {
  ArrowUpRight,
  Ban,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileText,
  FolderInput,
  KeyRound,
  Loader2,
  Mail,
  MailCheck,
  MailOpen,
  Paperclip,
  Pin,
  PinOff,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { Agent, AgentMail, AgentMailAttachment, AgentMailRead, MailAddress } from "@shared/types";
import { AGENT_MAIL_UNDO_MS, inbox, receivedLabel, senderDomain, senderName, tagsOf, unreadCount } from "@shared/agentMail";
import { fileSize, mailTime } from "@shared/mailDirect";
import { ofName } from "@shared/lessons";
import { useAgent } from "../lib/agents";
import { useAgentMail, useInbox } from "../lib/agentMail";
import { copy } from "../lib/copy";
import { useDocuments } from "../lib/documents";
import { openLink } from "../lib/views";
import { AgentAvatar } from "./AgentAvatar";
import { BackButton } from "./BackButton";
import { ipcError } from "./Modal";
import { Action } from "./views/Frame";

const orion = window.orion;

type Props = {
  agentId: string;
  onClose: () => void;
  /** Sur iPhone : revenir à la liste, à la place de la croix. */
  onBack?: () => void;
  /** La fiche de l'agent, onglet Courrier : créer, couper ou rouvrir son adresse, les expéditeurs bloqués. */
  onManage: (agent: Agent) => void;
};

/** Un mail qu'on vient de supprimer : « Annuler » le fait revenir, quelques secondes. */
type Removed = { id: string; label: string; until: number };

/**
 * La page « Courrier de Léa » (ticket #50, phase 1), dessinée comme la vue Mail (ticket 29) : la boîte de l'agent (les
 * fiches `agentMail`), « Non lus » et un filtre par étiquette, « Copier le code », « Lire » (le texte à la demande, jamais
 * gardé), « Ranger » une pièce jointe dans Documents, « Bloquer l'expéditeur », « Épingler », « Supprimer » avec
 * « Annuler ». Rien ne part de cette adresse : ni réponse, ni transfert. En page plein écran sur iPhone.
 */
export function AgentMailPage({ agentId, onClose, onBack, onManage }: Props) {
  const agent = useAgent(agentId);
  const { available, addresses, ready } = useAgentMail();
  const address = addresses.find((a) => a.agentId === agentId);
  const mails = useInbox(agentId);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [tag, setTag] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [removed, setRemoved] = useState<Removed[]>([]);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = agent?.name ?? "ton agent";

  // « Annuler » disparaît après quelques secondes : la suppression part alors au serveur (main/agentMail.ts).
  useEffect(() => {
    if (!removed.length) return;
    const next = Math.min(...removed.map((r) => r.until));
    const timer = setTimeout(() => setRemoved((list) => list.filter((r) => r.until > Date.now())), Math.max(0, next - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [removed]);

  const list = mails ?? [];
  const tags = tagsOf(address, list);
  const filtered = inbox(list, { unread: unreadOnly, tag });
  // Le mail ouvert reste là même s'il ne passe plus le filtre : « Lire » le marque lu, et sous « Non lus » il
  // disparaissait avec son texte avant qu'on ait pu le lire.
  const kept = open && !filtered.some((m) => m.id === open) ? list.find((m) => m.id === open && (!tag || m.tag === tag)) : undefined;
  const shown = kept ? inbox([...filtered, kept]) : filtered;
  const unread = unreadCount(list);

  const remove = (mail: AgentMail) => {
    setError(null);
    void orion.agentMail.remove(mail.id).then(
      () => setRemoved((r) => [...r, { id: mail.id, label: `Mail de ${senderName(mail)} supprimé.`, until: Date.now() + AGENT_MAIL_UNDO_MS }]),
      (e: unknown) => setError(ipcError(e)),
    );
  };
  const undo = async (r: Removed) => {
    setRemoved((list) => list.filter((x) => x.id !== r.id));
    const back = await orion.agentMail.undoRemove(r.id).catch(() => false);
    if (!back) setError("Trop tard : ce mail est déjà supprimé.");
  };

  return (
    <main className="relative flex min-w-0 flex-1 flex-col bg-bg">
      <header className="drag safe-top flex h-[64px] shrink-0 items-center gap-2 px-6 phone:h-[52px] phone:gap-1 phone:px-2">
        {onBack && <BackButton onClick={onBack} />}
        {agent && <AgentAvatar agent={agent} size={24} />}
        <h1 className="display min-w-0 truncate text-[17px] font-semibold">Courrier {ofName(name)}</h1>
        {agent && address && (
          <button
            onClick={() => onManage(agent)}
            className="no-drag ml-auto flex shrink-0 items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-[13px] font-medium text-muted hover:bg-hover hover:text-text"
            title={`L'onglet Courrier de la fiche ${ofName(name)}`}
          >
            <Settings2 size={14} /> <span className="phone:hidden">Son adresse</span>
          </button>
        )}
        {!onBack && (
          <button
            onClick={onClose}
            className={`touch-target no-drag rounded-full p-2 text-muted hover:bg-hover hover:text-text ${agent && address ? "" : "ml-auto"}`}
            aria-label="Fermer"
            title="Fermer (Échap)"
          >
            <X size={18} />
          </button>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[680px] px-6 pb-12 phone:px-4">
          {!ready ? null : !available ? (
            <p className="mt-6 rounded-2xl border border-border bg-surface px-4 py-6 text-center text-[13px] text-muted">
              Ton serveur ne donne pas encore d'adresse aux agents. Il faut mettre à jour son service Orion.
            </p>
          ) : !address || !agent ? (
            <div className="mt-10 flex flex-col items-center px-6 text-center">
              <Mail size={28} className="text-faint" />
              <p className="mt-3 text-[14px] font-medium">{name} n'a pas encore d'adresse</p>
              <p className="mt-1 max-w-[420px] text-[13px] text-muted">Avec la sienne, {name} s'inscrit sur les sites et reçoit les codes, les devis et les factures sans passer par ta boîte.</p>
              {agent && (
                <button onClick={() => onManage(agent)} className="send-button mt-4 rounded-full px-4 py-2 text-[13px] font-medium">
                  Créer son adresse
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[13px]">
                <span className={`selectable font-medium ${address.state === "closed" ? "text-muted line-through decoration-faint" : ""}`}>{address.email}</span>
                <button
                  onClick={() => void copy(address.email).then((ok) => ok && (setCopied(true), setTimeout(() => setCopied(false), 1500)))}
                  className="flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[12px] font-medium text-accent hover:bg-hover"
                >
                  {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? "Copiée" : "Copier"}
                </button>
              </div>
              {address.state === "closed" && (
                <p className="mt-3 rounded-xl border border-warn-border bg-warn-bg px-3.5 py-2.5 text-[13px] text-warn-text">
                  Cette adresse est coupée : plus aucun mail n'y arrive. Tu peux la rouvrir dans la fiche {ofName(name)}.
                </p>
              )}

              {list.length > 0 && (
                <div className="no-scrollbar mt-4 flex gap-1.5 overflow-x-auto" role="toolbar" aria-label="Filtres">
                  <Chip on={!unreadOnly && !tag} onClick={() => (setUnreadOnly(false), setTag(null))}>
                    Tout
                  </Chip>
                  <Chip on={unreadOnly} onClick={() => setUnreadOnly((u) => !u)}>
                    Non lus{unread ? <span className="tabular-nums opacity-70"> {unread}</span> : null}
                  </Chip>
                  {tags.map((t) => (
                    <Chip key={t} on={tag === t} onClick={() => setTag(tag === t ? null : t)}>
                      +{t}
                    </Chip>
                  ))}
                </div>
              )}

              {error && <p className="mt-3 px-1 text-[13px] text-danger">{error}</p>}

              <div className="mt-3 overflow-hidden rounded-2xl border border-border bg-surface">
                {removed.map((r) => (
                  <p key={r.id} className="flex items-center gap-1.5 border-b border-border px-4 py-2.5 text-[13px] text-muted last:border-0" role="status">
                    <Check size={13} /> {r.label}
                    <button onClick={() => void undo(r)} className="font-medium text-accent hover:underline">
                      Annuler
                    </button>
                  </p>
                ))}
                {mails === null ? (
                  <p className="flex items-center justify-center gap-1.5 px-4 py-6 text-[13px] text-muted">
                    <Loader2 size={13} className="animate-spin" /> Ouverture de la boîte…
                  </p>
                ) : shown.length === 0 ? (
                  removed.length ? null : (
                    <p className="px-4 py-8 text-center text-[13px] text-muted">
                      {list.length === 0
                        ? `Rien pour l'instant. ${name} reçoit ici ce qu'on envoie à ${address.email}.`
                        : unreadOnly && !tag
                          ? "Tout est lu."
                          : `Aucun mail${unreadOnly ? " non lu" : ""}${tag ? ` avec l'étiquette +${tag}` : ""}.`}
                    </p>
                  )
                ) : (
                  shown.map((m) => (
                    <MailRow
                      key={m.id}
                      mail={m}
                      agentName={name}
                      address={address}
                      expanded={open === m.id}
                      onToggle={() => setOpen(open === m.id ? null : m.id)}
                      onRemove={() => remove(m)}
                      onError={setError}
                    />
                  ))
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </main>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={on}
      className={`shrink-0 rounded-full px-3 py-1 text-[13px] font-medium transition-colors ${on ? "bg-accent-soft text-accent" : "border border-border text-muted hover:bg-hover hover:text-text"}`}
    >
      {children}
    </button>
  );
}

type ReadState = { loading?: true; value?: AgentMailRead; error?: string };

/** Un mail de la boîte : replié, son expéditeur, son sujet, son aperçu et son code ; déplié, ce qu'on peut en faire. */
function MailRow({
  mail: m,
  agentName,
  address,
  expanded,
  onToggle,
  onRemove,
  onError,
}: {
  mail: AgentMail;
  agentName: string;
  address: MailAddress;
  expanded: boolean;
  onToggle: () => void;
  onRemove: () => void;
  onError: (error: string | null) => void;
}) {
  const [read, setRead] = useState<ReadState | null>(null);
  const [showRead, setShowRead] = useState(false);
  const [codeCopied, setCodeCopied] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const domain = senderDomain(m.from);
  const sender = m.from.trim().toLowerCase();
  const blocked = address.blocked.find((b) => b === sender || (domain && b === `@${domain}`));

  const run = async (key: string, task: () => Promise<unknown>) => {
    setBusy(key);
    onError(null);
    try {
      await task();
    } catch (e) {
      onError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };

  /** « Lire » : le texte, lu à la demande (le serveur le marque lu) ; une seconde fois, il se replie. */
  const toggleRead = () => {
    if (showRead) return setShowRead(false);
    setShowRead(true);
    if (read?.value || read?.loading) return;
    setRead({ loading: true });
    void orion.agentMail.read(m.id).then(
      (value) => setRead({ value }),
      (e: unknown) => setRead({ error: ipcError(e) }),
    );
  };

  const block = (who: string) =>
    run(`block:${who}`, async () => {
      await orion.agentMail.block(address.address, who);
      setBlocking(false);
      setNotice(`Les mails ${who.startsWith("@") ? `de ${who.slice(1)}` : ofName(senderName(m))} n'arriveront plus chez ${agentName}.`);
    });

  return (
    <div className="flex flex-col gap-1 border-b border-border px-4 py-3 last:border-0">
      <button type="button" onClick={onToggle} className="flex items-start gap-2.5 text-left" aria-expanded={expanded}>
        <span className={`mt-1.5 size-2 shrink-0 rounded-full ${m.read ? "bg-transparent" : "bg-accent"}`} aria-label={m.read ? undefined : "Non lu"} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className={`truncate text-[14px] ${m.read ? "font-medium" : "font-semibold"}`}>{senderName(m)}</span>
            {m.pinned && <Pin size={12} className="shrink-0 self-center text-faint" aria-label="Épinglé" />}
            <span className="ml-auto shrink-0 text-[12px] text-faint">{receivedLabel(m.at)}</span>
          </span>
          <span className="block truncate text-[13px]">{m.subject || "(sans objet)"}</span>
          {m.preview && !(showRead && read?.value) && <span className={`text-[13px] text-muted ${expanded ? "block" : "line-clamp-1"}`}>{m.preview}</span>}
          {(m.tag || m.attachments.length > 0 || !m.verified) && (
            <span className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-muted">
              {m.tag && <span className="rounded-full bg-accent-soft px-2 py-0.5 font-medium text-accent">+{m.tag}</span>}
              {m.attachments.map((a) => (
                <span key={a.n} className="inline-flex max-w-[220px] items-center gap-1 rounded-full bg-field px-2 py-0.5">
                  <Paperclip size={11} className="shrink-0" /> <span className="truncate">{a.name}</span>
                </span>
              ))}
              {!m.verified && (
                <span className="inline-flex items-center gap-1 rounded-full bg-warm-soft px-2 py-0.5 font-medium text-warm">
                  <ShieldAlert size={11} /> Expéditeur non vérifié
                </span>
              )}
            </span>
          )}
        </span>
        {expanded ? <ChevronUp size={14} className="mt-1 shrink-0 text-faint" /> : <ChevronDown size={14} className="mt-1 shrink-0 text-faint" />}
      </button>

      {/* Le code n'est repéré que dans un mail d'un expéditeur vérifié (le service ne le donne pas sinon). */}
      {m.verified && m.code && (
        <p className="flex flex-wrap items-center gap-2 pl-[18px] text-[13px]">
          <KeyRound size={13} className="text-accent" />
          <span className="text-muted">Code :</span>
          <span className="selectable font-mono text-[14px] font-semibold">{m.code}</span>
          <button
            type="button"
            onClick={() => void copy(m.code!.replace(/[\s-]/g, "")).then((ok) => ok && (setCodeCopied(true), setTimeout(() => setCodeCopied(false), 1500)))}
            className="inline-flex items-center gap-1 rounded-full border border-border px-2.5 py-0.5 text-[12px] font-medium hover:bg-hover"
          >
            {codeCopied ? <Check size={12} /> : <Copy size={12} />} {codeCopied ? "Code copié" : "Copier le code"}
          </button>
        </p>
      )}

      {notice && (
        <p className="flex items-center gap-1.5 pl-[18px] text-[12px] text-muted" role="status">
          <Check size={12} /> {notice}
        </p>
      )}

      {expanded && (
        <div className="flex flex-col gap-2 pt-1 pl-[18px]">
          {showRead && read && <ReadPanel state={read} mail={m} />}
          {blocking ? (
            <div className="rounded-xl border border-warn-border bg-warn-bg px-3 py-2.5">
              <p className="text-[13px] text-warn-text">
                Les mails {ofName(senderName(m))} n'arriveront plus chez {agentName}.
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {sender.includes("@") && (
                  <Action icon={Ban} disabled={busy !== null} onClick={() => void block(sender)}>
                    Bloquer {sender}
                  </Action>
                )}
                {domain && (
                  <Action icon={Ban} disabled={busy !== null} onClick={() => void block(`@${domain}`)}>
                    Tout {domain}
                  </Action>
                )}
                <Action onClick={() => setBlocking(false)}>Garder</Action>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              <Action icon={showRead ? ChevronUp : MailOpen} onClick={toggleRead}>
                {showRead ? "Replier" : "Lire"}
              </Action>
              {!m.read && (
                <Action icon={MailCheck} disabled={busy !== null} onClick={() => void run("read", () => orion.agentMail.mark(m.id, { read: true }))}>
                  Marquer comme lu
                </Action>
              )}
              <Action icon={m.pinned ? PinOff : Pin} disabled={busy !== null} onClick={() => void run("pin", () => orion.agentMail.mark(m.id, { pinned: !m.pinned }))}>
                {m.pinned ? "Désépingler" : "Épingler"}
              </Action>
              {blocked ? (
                <Action icon={Ban} disabled={busy !== null} onClick={() => void run("unblock", () => orion.agentMail.unblock(address.address, blocked))}>
                  Débloquer l'expéditeur
                </Action>
              ) : (
                (sender.includes("@") || domain) && (
                  <Action icon={Ban} onClick={() => setBlocking(true)}>
                    Bloquer l'expéditeur
                  </Action>
                )
              )}
              <Action icon={Trash2} onClick={onRemove}>
                Supprimer
              </Action>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Le mail lu : l'expéditeur (vérifié ou non), le texte seul, ses liens (ceux d'un autre domaine signalés), ses pièces jointes. */
function ReadPanel({ state, mail }: { state: ReadState; mail: AgentMail }) {
  if (state.loading) {
    return (
      <p className="flex items-center gap-1.5 text-[13px] text-muted">
        <Loader2 size={13} className="animate-spin" /> Lecture du mail…
      </p>
    );
  }
  if (state.error || !state.value) return <p className="text-[13px] text-danger">{state.error ?? "Ce mail ne se lit pas pour le moment."}</p>;
  const r = state.value;
  const paragraphs = r.text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  return (
    <div className="flex flex-col gap-2 rounded-xl bg-field px-3 py-2.5">
      <div className="flex flex-col gap-0.5 text-[12px] text-muted">
        <p className="selectable truncate">
          De <span className="font-medium text-text">{r.fromName ? `${r.fromName} <${r.from}>` : r.from}</span>
        </p>
        {r.to && <p className="selectable truncate">À {r.to}</p>}
        {r.at > 0 && <p>{mailTime(r.at)}</p>}
        {r.verified ? (
          <p className="flex items-center gap-1 text-ok">
            <ShieldCheck size={12} /> Expéditeur vérifié
          </p>
        ) : (
          <p className="flex items-start gap-1 text-warm">
            <ShieldAlert size={12} className="mt-0.5 shrink-0" /> Expéditeur non vérifié : son adresse a pu être imitée. Méfie-toi de ses liens.
          </p>
        )}
      </div>
      <div className="selectable flex flex-col gap-1.5 text-[14px] leading-relaxed break-words whitespace-pre-line">
        {paragraphs.length ? paragraphs.map((p, i) => <p key={i}>{p}</p>) : <p className="text-muted">Ce mail n'a pas de texte.</p>}
      </div>
      {r.links.length > 0 && (
        <div className="flex flex-col gap-1 border-t border-border pt-2">
          <p className="section-label">Liens</p>
          {r.links.map((l, i) => (
            <LinkLine key={`${l.url}-${i}`} url={l.url} text={l.text} foreign={l.foreign} />
          ))}
        </div>
      )}
      {(r.attachments.length ? r.attachments : mail.attachments).length > 0 && (
        <div className="flex flex-col gap-1 border-t border-border pt-2">
          <p className="section-label">Pièces jointes</p>
          {(r.attachments.length ? r.attachments : mail.attachments).map((a) => (
            <AttachmentLine key={a.n} mailId={mail.id} attachment={mail.attachments.find((x) => x.n === a.n) ?? a} />
          ))}
        </div>
      )}
    </div>
  );
}

function LinkLine({ url, text, foreign }: { url: string; text: string; foreign: boolean }) {
  const host = new URL(url).hostname.replace(/^www\./, "");
  return (
    <button type="button" onClick={() => openLink(url)} title={url} className="flex min-w-0 items-center gap-1.5 rounded-lg py-0.5 text-left text-[13px] hover:bg-hover">
      <ArrowUpRight size={13} className={`shrink-0 ${foreign ? "text-warm" : "text-accent"}`} />
      <span className={`min-w-0 truncate ${foreign ? "" : "text-accent"}`}>{text.trim() || host}</span>
      <span className="shrink-0 text-[12px] text-faint">{host}</span>
      {foreign && <span className="shrink-0 rounded-full bg-warm-soft px-1.5 py-px text-[11px] font-medium text-warm">autre domaine que l'expéditeur</span>}
    </button>
  );
}

/** « devis-4821.pdf · 220 Ko » : « Ranger » la met dans Documents ; rangée, « Ouvrir » l'aperçu. */
function AttachmentLine({ mailId, attachment: a }: { mailId: string; attachment: AgentMailAttachment }) {
  const documents = useDocuments();
  const [documentId, setDocumentId] = useState(a.documentId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const file = async () => {
    setBusy(true);
    setError(null);
    try {
      setDocumentId((await orion.agentMail.file(mailId, a.n)).documentId);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  const id = a.documentId ?? documentId;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
      <Paperclip size={13} className="shrink-0 text-faint" />
      <span className="min-w-0 truncate">{a.name}</span>
      {a.size > 0 && <span className="shrink-0 text-[12px] text-faint">{fileSize(a.size)}</span>}
      {id ? (
        <button type="button" onClick={() => documents.open(id)} className="inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline">
          <FileText size={12} /> Ouvrir
        </button>
      ) : (
        <button type="button" onClick={() => void file()} disabled={busy} className="inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline disabled:opacity-50">
          {busy ? <Loader2 size={12} className="animate-spin" /> : <FolderInput size={12} />} Ranger dans Documents
        </button>
      )}
      {error && <span className="basis-full text-[12px] text-danger">{error}</span>}
    </div>
  );
}
