import { Archive, ArrowUpRight, Check, ChevronDown, ChevronUp, Loader2, MailCheck, MailOpen, Paperclip, PenLine, Reply, Save, Send, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MAIL_DONE, MAIL_UNDO_MS, fileSize, mailRef, mailTime, personName, stillUnread, type MailAction, type MailActionKind, type MailParagraph, type MailRef, type MailThread, type MailThreadMessage } from "@shared/mailDirect";
import { mailKey, stableHash, type MailSpec } from "@shared/views";
import { openLink, putItem, say } from "../../lib/views";
import { ipcError } from "../Modal";
import { Action, whenLabel } from "./Frame";
import type { Body } from "./types";

type Mail = MailSpec;
/**
 * L'état d'un mail dans la vue (une fiche `viewItem` par mail) : `read`, déplié dans la vue (sans le service) ; `asked`,
 * demandé à l'agent ; `archived` et `gmailRead`, faits dans Gmail par le service (ticket 29), défaits par « Annuler ».
 */
type MailState = { read?: boolean; asked?: "reply" | "archive" | "read"; at?: number; archived?: boolean; gmailRead?: boolean };

const fromName = personName;
/** Le fil dans Gmail : son identifiant de fil, à défaut une recherche par sujet. */
const gmailLink = (m: Mail) => m.url ?? (m.thread ? `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(m.thread)}` : m.subject ? `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(`subject:(${m.subject})`)}` : undefined);
const who = (m: Mail) => `${fromName(m.from)} « ${m.subject} »${m.account ? ` (compte ${m.account})` : ""}`;
const READ_ASK = (m: Mail) => `Lis-moi en entier le mail de ${who(m)}, et dis-moi ce qu'il demande.`;

/** Le serveur lit et range les mails lui-même (fonction « mail-direct ») ; relu à chaque vue. */
function useMailDirect(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    void window.orion.mail
      .available()
      .then((v) => alive && setOn(v))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return on;
}

/**
 * Vue Mail (ticket 29) : les mails que l'agent a trouvés, avec leur raison. Avec un serveur qui annonce « mail-direct »
 * et un mail de Gmail (ses identifiants), « Lire en entier » ouvre le fil dans la vue, et « Archiver » et « Marquer
 * comme lu » se font tout de suite dans Gmail, avec « Annuler » quelques secondes : c'est l'utilisateur qui touche, par
 * le service, sans l'agent ni carte. Sinon (un serveur d'avant, Outlook, pas de Gmail connecté), ces gestes demandent à
 * l'agent dans la conversation, comme avant. « Répondre avec Orion » passe toujours par l'agent, et le feu vert du
 * ticket 5 retient tout envoi. « Ouvrir dans Gmail » ouvre le fil.
 */
export function MailBody({ view, items, live, large, conversationId }: Body) {
  const mails = (view.spec.mails as Mail[] | undefined) ?? [];
  const state = new Map(items.map((x) => [String(x.data.mail ?? ""), x.data as MailState]));
  const direct = useMailDirect();
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Ce qu'on vient d'écrire, en attendant que la fiche revienne : « Marquer comme lu » puis « Archiver » vite, la
  // seconde écriture partait de l'état d'avant la première et effaçait le « lu ».
  const written = useRef(new Map<string, { state: MailState; at: number }>());
  const mark = (m: Mail, patch: MailState) => {
    if (!live) return;
    const key = mailKey(m);
    const mine = written.current.get(key);
    const next = { ...state.get(key), ...(mine && Date.now() - mine.at < 10_000 ? mine.state : {}), ...patch };
    written.current.set(key, { state: next, at: Date.now() });
    void putItem(view.id, `${view.id}_m${stableHash(key)}`, { mail: key, ...next }).catch((e) => setError(ipcError(e)));
  };
  const ask = (m: Mail, what: MailState["asked"], text: string) => {
    mark(m, { asked: what, at: Date.now() });
    void say(conversationId, text).catch((e) => setError(ipcError(e)));
  };

  return (
    <div className="flex flex-col">
      {mails.map((m) => {
        const key = mailKey(m);
        return (
          <MailRow
            key={key}
            mail={m}
            saved={state.get(key) ?? {}}
            expanded={open === key || large}
            onToggle={() => setOpen(open === key ? null : key)}
            mark={(patch) => mark(m, patch)}
            ask={(what, text) => ask(m, what, text)}
            direct={direct ? mailRef(m) : null}
            conversationId={conversationId}
            onError={setError}
          />
        );
      })}
      {error && <p className="pt-1 text-[12px] text-danger">{error}</p>}
    </div>
  );
}

/** Un geste en cours ou fait : « Annuler » le défait tant que `until` n'est pas passé. */
/** `stop.cancelled` : « Annuler » touché ; si le service renvoie à l'agent (pas de Gmail), on ne lui demande plus rien. */
type Undo = { kind: MailActionKind; until: number; action: Promise<MailAction | null>; busy?: boolean; stop: { cancelled: boolean } };
type ThreadState = { loading?: true; value?: MailThread; error?: string };

function MailRow({
  mail: m,
  saved,
  expanded,
  onToggle,
  mark,
  ask,
  direct,
  conversationId,
  onError,
}: {
  mail: Mail;
  saved: MailState;
  expanded: boolean;
  onToggle: () => void;
  mark: (patch: MailState) => void;
  ask: (what: MailState["asked"], text: string) => void;
  /** Ce qu'il faut pour le lire et le ranger sans l'agent ; null : par l'agent, comme avant. */
  direct: MailRef | null;
  conversationId: string | null;
  onError: (error: string | null) => void;
}) {
  // Ce que la vue montre tout de suite, avant que le service ait répondu (puis gardé dans la fiche).
  const [overlay, setOverlay] = useState<MailState>({});
  const [undo, setUndo] = useState<Undo | null>(null);
  const [thread, setThread] = useState<ThreadState | null>(null);
  const [showThread, setShowThread] = useState(false);
  const s: MailState = { ...saved, ...overlay };

  // « Annuler » disparaît après quelques secondes.
  useEffect(() => {
    if (!undo || undo.busy) return;
    const timer = setTimeout(() => setUndo((u) => (u === undo ? null : u)), Math.max(0, undo.until - Date.now()));
    return () => clearTimeout(timer);
  }, [undo]);

  const unread = direct ? stillUnread(m, thread?.value, s.gmailRead) : m.unread === true && !s.read;
  const archived = s.archived === true;
  const threadShown = showThread && !!thread?.value;

  const readAll = () => {
    if (!direct) return ask("read", READ_ASK(m));
    if (showThread) return setShowThread(false);
    setShowThread(true);
    if (thread?.value || thread?.loading) return;
    setThread({ loading: true });
    void window.orion.mail
      .thread(direct)
      .then((r) => {
        if (r.ok) return setThread({ value: r.value });
        if (!r.fallback) return setThread({ error: r.error });
        // Pas sans l'agent (Outlook, pas de Gmail connecté…) : comme avant, on le lui demande.
        setThread(null);
        setShowThread(false);
        ask("read", READ_ASK(m));
      })
      .catch((e: unknown) => setThread({ error: ipcError(e) }));
  };

  /** Archiver ou marquer comme lu : la vue le montre tout de suite, le service le fait dans Gmail. */
  const act = (kind: MailActionKind) => {
    if (!direct) return;
    onError(null);
    const done: MailState = kind === "archive" ? { archived: true } : { gmailRead: true, read: true };
    const before: MailState = kind === "archive" ? { archived: saved.archived } : { gmailRead: saved.gmailRead, read: saved.read };
    setOverlay((o) => ({ ...o, ...done }));
    const stop = { cancelled: false };
    const action = window.orion.mail
      .action(kind, direct, { from: m.from, subject: m.subject, ...(conversationId ? { conversationId } : {}) })
      .then((r): MailAction | null => {
        if (r.ok) {
          mark({ ...done, at: Date.now() });
          return r.value;
        }
        setOverlay((o) => ({ ...o, ...before }));
        setUndo(null);
        if (!r.fallback) onError(r.error);
        else if (stop.cancelled) return null;
        else if (kind === "archive") ask("archive", `Archive le mail de ${who(m)}.`);
        else ask("read", `Marque comme lu le mail de ${who(m)}.`);
        return null;
      })
      .catch((e: unknown) => {
        setOverlay((o) => ({ ...o, ...before }));
        setUndo(null);
        onError(ipcError(e));
        return null;
      });
    setUndo({ kind, until: Date.now() + MAIL_UNDO_MS, action, stop });
  };

  /** « Annuler » : attend que le geste soit fait, puis le défait dans Gmail. */
  const cancel = async () => {
    if (!undo || undo.busy) return;
    undo.stop.cancelled = true;
    const current: Undo = { ...undo, busy: true };
    setUndo(current);
    const done = await current.action;
    if (!done) return setUndo(null);
    const r = await window.orion.mail.undo(done.id, direct ?? undefined).catch((e: unknown) => ({ ok: false as const, error: ipcError(e), fallback: false }));
    setUndo(null);
    if (!r.ok) return onError(`Ça n'a pas pu être annulé : ${r.error}`);
    const back: MailState = current.kind === "archive" ? { archived: false } : { gmailRead: false, read: false };
    setOverlay((o) => ({ ...o, ...back }));
    mark({ ...back, at: Date.now() });
    // Le fil gardé disait « lu » : il sera relu.
    if (current.kind === "read" && thread?.value) {
      setThread(null);
      setShowThread(false);
    }
  };

  const status = undo ? MAIL_DONE[undo.kind] : archived && direct ? MAIL_DONE.archive : null;

  return (
    <div className="flex flex-col gap-1 border-b border-border py-2.5 last:border-0">
      <button
        type="button"
        onClick={() => {
          onToggle();
          // Sans le service, déplier marque comme lu dans la vue seulement ; avec lui, c'est « Marquer comme lu ».
          if (!direct && unread) mark({ read: true });
        }}
        className={`flex items-start gap-2.5 text-left ${archived || s.asked === "archive" ? "opacity-50" : ""}`}
      >
        <span className={`mt-1.5 size-2 shrink-0 rounded-full ${unread ? "bg-accent" : "bg-transparent"}`} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className={`truncate text-[14px] ${unread ? "font-semibold" : "font-medium"}`}>{fromName(m.from)}</span>
            {m.at && <span className="ml-auto shrink-0 text-[12px] text-faint">{whenLabel(m.at)}</span>}
          </span>
          <span className="block truncate text-[13px]">{m.subject}</span>
          {m.preview && !threadShown && <span className={`block text-[13px] text-muted ${expanded ? "" : "line-clamp-1"}`}>« {m.preview} »</span>}
          {m.why && <span className="mt-0.5 block text-[12px] font-medium text-warm">{m.why}</span>}
        </span>
        {expanded ? <ChevronUp size={14} className="mt-1 text-faint" /> : <ChevronDown size={14} className="mt-1 text-faint" />}
      </button>
      {status && (
        <p className="flex items-center gap-1.5 pl-[18px] text-[12px] text-muted" role="status">
          <Check size={12} /> {status}
          {undo && (
            <button type="button" disabled={undo.busy} onClick={() => void cancel()} className="font-medium text-accent hover:underline disabled:opacity-50">
              {undo.busy ? "Annulation…" : "Annuler"}
            </button>
          )}
        </p>
      )}
      {expanded && (
        <div className="flex flex-col gap-2 pl-[18px]">
          {showThread && thread && <ThreadPanel state={thread} onAsk={() => ask("read", READ_ASK(m))} />}
          {(m.attachments?.length ?? 0) > 0 && !threadShown && (
            <p className="flex flex-wrap gap-1.5 text-[12px] text-muted">
              {m.attachments!.map((a) => (
                <span key={a} className="inline-flex items-center gap-1 rounded-full bg-field px-2 py-0.5">
                  <Paperclip size={11} /> {a}
                </span>
              ))}
            </p>
          )}
          <div className="flex flex-wrap gap-1.5">
            <Action icon={Reply} onClick={() => ask("reply", `Prépare une réponse au mail de ${who(m)}. Montre-la-moi en brouillon avant de l'envoyer.`)}>
              Répondre avec Orion
            </Action>
            <Action icon={showThread ? ChevronUp : MailOpen} onClick={readAll}>
              {showThread ? "Replier le fil" : "Lire en entier"}
            </Action>
            {direct && unread && !archived && (
              <Action icon={MailCheck} disabled={!!undo?.busy} onClick={() => act("read")}>
                Marquer comme lu
              </Action>
            )}
            {!archived && (
              <Action icon={Archive} disabled={!!undo?.busy} onClick={() => (direct ? act("archive") : ask("archive", `Archive le mail de ${who(m)}.`))}>
                Archiver
              </Action>
            )}
            {gmailLink(m) && (
              <Action icon={ArrowUpRight} onClick={() => openLink(gmailLink(m))}>
                Ouvrir dans Gmail
              </Action>
            )}
          </div>
          {s.asked && (
            <p className="flex items-center gap-1 text-[12px] text-muted">
              <Check size={12} /> {s.asked === "reply" ? "Orion prépare la réponse." : s.asked === "archive" ? "Archivage demandé à Orion." : "Orion le lit pour toi."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** Le fil lu par le service : le chargement, une erreur (avec « Demander à Orion »), ou ses messages. */
function ThreadPanel({ state, onAsk }: { state: ThreadState; onAsk: () => void }) {
  if (state.loading) {
    return (
      <p className="flex items-center gap-1.5 text-[13px] text-muted">
        <Loader2 size={13} className="animate-spin" /> Lecture du fil dans Gmail…
      </p>
    );
  }
  if (state.error || !state.value) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <span className="text-danger">{state.error ?? "Ce fil ne se lit pas pour le moment."}</span>
        <Action icon={MailOpen} onClick={onAsk}>
          Demander à Orion
        </Action>
      </div>
    );
  }
  const t = state.value;
  return (
    <div className="flex flex-col rounded-xl bg-field px-3 py-1">
      {t.more > 0 && (
        <p className="pt-2 text-[12px] text-faint">
          {t.more} message{t.more > 1 ? "s" : ""} plus ancien{t.more > 1 ? "s" : ""}, dans Gmail.
        </p>
      )}
      {t.messages.map((x, i) => (
        <ThreadMessage key={x.id} message={x} last={i === t.messages.length - 1} />
      ))}
    </div>
  );
}

/** Un message du fil : replié sur une ligne, sauf le dernier ; son texte, ce qu'il cite (replié), ses pièces jointes. */
function ThreadMessage({ message: x, last }: { message: MailThreadMessage; last: boolean }) {
  const [open, setOpen] = useState(last);
  const [quote, setQuote] = useState(false);
  // Le début du texte, sur une ligne (« Bonjour Camille, Voici le devis… ») : plus que la formule de politesse.
  const first = x.parts
    .slice(0, 3)
    .map((p) => p.map((s) => s.text).join(""))
    .join(" ")
    .replace(/\s+/g, " ");
  const to = [...x.to, ...x.cc].map(personName);
  return (
    <div className="flex flex-col gap-1.5 border-b border-border py-2 last:border-0">
      <button type="button" onClick={() => setOpen(!open)} className="flex items-baseline gap-2 text-left" aria-expanded={open}>
        <span className={`shrink-0 truncate text-[13px] ${x.unread ? "font-semibold" : "font-medium"}`}>{personName(x.from)}</span>
        {!open && first && <span className="min-w-0 flex-1 truncate text-[12px] text-muted">{first}</span>}
        <span className="ml-auto shrink-0 text-[12px] text-faint">{mailTime(x.at)}</span>
      </button>
      {open && (
        <>
          {to.length > 0 && <p className="truncate text-[12px] text-faint">À {to.join(", ")}</p>}
          <Paragraphs list={x.parts} />
          {x.truncated && <p className="text-[12px] text-faint">La suite est dans Gmail.</p>}
          {x.quote.length > 0 && (
            <>
              <button type="button" onClick={() => setQuote(!quote)} className="self-start text-[12px] font-medium text-muted hover:text-text">
                {quote ? "Masquer le texte cité" : "Voir le texte cité"}
              </button>
              {quote && (
                <div className="border-l-2 border-border pl-3 text-muted">
                  <Paragraphs list={x.quote} />
                </div>
              )}
            </>
          )}
          {x.attachments.length > 0 && (
            <p className="flex flex-wrap gap-1.5 pt-0.5 text-[12px] text-muted">
              {x.attachments.map((a, i) => (
                <span key={`${a.name}-${i}`} className="inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--text)_6%,transparent)] px-2 py-0.5">
                  <Paperclip size={11} /> {a.name}
                  {a.size ? <span className="text-faint">· {fileSize(a.size)}</span> : null}
                </span>
              ))}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** Des paragraphes de texte ; un lien (https seulement) s'ouvre dans le navigateur. Jamais de HTML. */
function Paragraphs({ list }: { list: MailParagraph[] }) {
  return (
    <div className="flex flex-col gap-1.5 text-[14px] leading-relaxed break-words whitespace-pre-line">
      {list.map((p, i) => (
        <p key={i}>
          {p.map((seg, j) =>
            seg.url ? (
              <a
                key={j}
                href={seg.url}
                title={seg.url}
                onClick={(e) => {
                  e.preventDefault();
                  openLink(seg.url);
                }}
                className="text-accent underline decoration-[color-mix(in_srgb,var(--accent)_40%,transparent)] underline-offset-2 hover:decoration-current"
              >
                {seg.text}
              </a>
            ) : (
              <span key={j}>{seg.text}</span>
            ),
          )}
        </p>
      ))}
    </div>
  );
}

type Draft = { to: string; cc: string; subject: string; body: string };
type DraftState = { draft?: Draft; sentAt?: number; savedAt?: number };

/**
 * Vue Brouillon (ticket 29) : le mail que l'agent propose, retouchable à la main. « Envoyer » demande à l'agent de
 * l'envoyer tel quel ; la fenêtre « Avant que ça parte » (ticket 5) montre alors exactement ce qui part.
 */
export function DraftBody({ view, items, live, conversationId }: Body) {
  const s = view.spec;
  const list = (v: unknown) => (Array.isArray(v) ? (v as string[]).join(", ") : "");
  const stored = items.find((x) => x.id === `${view.id}_draft`);
  const fromAgent: Draft = { to: list(s.to), cc: list(s.cc), subject: String(s.subject ?? ""), body: String(s.body ?? "") };
  const viewAt = (view as { updatedAt?: number }).updatedAt ?? 0;
  // La version la plus récente l'emporte : celle de l'utilisateur, ou celle que l'agent vient de réécrire.
  const current = stored && (stored.data.at ?? 0) > viewAt && (stored.data as DraftState).draft ? (stored.data as DraftState).draft! : fromAgent;
  const [draft, setDraft] = useState<Draft>(current);
  const [touched, setTouched] = useState(false);
  const [retouch, setRetouch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sentAt = (stored?.data as DraftState | undefined)?.sentAt;
  useEffect(() => {
    if (!touched) setDraft(current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current.to, current.cc, current.subject, current.body]);

  // Ce qui a été retouché depuis le dernier enregistrement. Il se fait au blur ; sur iPhone, fermer la vue en grand (la
  // croix de la feuille) ne fait pas quitter le champ : les retouches partaient avec elle. Elles sont gardées en partant.
  const unsaved = useRef<{ draft: Draft; live: boolean } | null>(null);
  const change = (patch: Partial<Draft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    setTouched(true);
    unsaved.current = { draft: next, live };
  };
  const keep = async (extra: Partial<DraftState> = {}) => {
    unsaved.current = null;
    if (live) await putItem(view.id, `${view.id}_draft`, { draft, ...extra });
  };
  useEffect(
    () => () => {
      const left = unsaved.current;
      if (left?.live) void putItem(view.id, `${view.id}_draft`, { draft: left.draft }).catch(() => {});
    },
    [view.id],
  );
  const asText = () => `À : ${draft.to}${draft.cc ? `\nCc : ${draft.cc}` : ""}\nObjet : ${draft.subject}\n\n${draft.body}`;
  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  const send = () =>
    run(async () => {
      await keep({ sentAt: Date.now() });
      await say(conversationId, `Envoie ce mail tel quel, sans rien y changer${s.account ? ` (depuis ${String(s.account)})` : ""}${s.replyTo ? ", en réponse au mail d'origine" : ""} :\n\n${asText()}`);
      setTouched(false);
    });
  const save = () =>
    run(async () => {
      await keep({ savedAt: Date.now() });
      await say(conversationId, `Enregistre ce mail en brouillon dans Gmail, tel quel, sans l'envoyer :\n\n${asText()}`);
    });
  const rewrite = () =>
    run(async () => {
      await keep();
      await say(conversationId, `Retouche le brouillon « ${draft.subject} » (key ${view.key}) : ${retouch.trim()}. Voici sa version actuelle :\n\n${asText()}`);
      setRetouch("");
      setTouched(false);
    });

  const field = "min-w-0 flex-1 bg-transparent py-1 text-[14px] outline-none";
  return (
    <div className="flex flex-col">
      {typeof s.from === "string" && (
        <p className="flex gap-3 border-b border-border py-1.5 text-[13px]">
          <span className="w-12 shrink-0 text-muted">De</span>
          {s.from}
        </p>
      )}
      <label className="flex items-center gap-3 border-b border-border text-[13px]">
        <span className="w-12 shrink-0 text-muted">À</span>
        <input value={draft.to} onChange={(e) => change({ to: e.target.value })} className={field} aria-label="Destinataires" />
      </label>
      {(draft.cc || touched) && (
        <label className="flex items-center gap-3 border-b border-border text-[13px]">
          <span className="w-12 shrink-0 text-muted">Cc</span>
          <input value={draft.cc} onChange={(e) => change({ cc: e.target.value })} className={field} aria-label="Copie" />
        </label>
      )}
      <label className="flex items-center gap-3 border-b border-border text-[13px]">
        <span className="w-12 shrink-0 text-muted">Objet</span>
        <input value={draft.subject} onChange={(e) => change({ subject: e.target.value })} className={`${field} font-medium`} aria-label="Objet" />
      </label>
      <textarea
        value={draft.body}
        onChange={(e) => change({ body: e.target.value })}
        onBlur={() => touched && void keep()}
        rows={Math.min(16, Math.max(5, draft.body.split("\n").length + 1))}
        aria-label="Texte du mail"
        className="mt-2 w-full resize-y rounded-xl bg-field p-3 text-[14px] leading-relaxed outline-none focus:ring-1 focus:ring-accent"
      />
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <Action icon={Send} primary disabled={busy || !draft.to.trim() || !conversationId} onClick={() => void send()}>
          Envoyer
        </Action>
        <Action icon={Save} disabled={busy || !conversationId} onClick={() => void save()}>
          Enregistrer dans Gmail
        </Action>
        <span className="flex min-w-[200px] flex-1 items-center gap-1.5 rounded-full border border-border px-3 py-1">
          <Sparkles size={13} className="shrink-0 text-accent" />
          <input value={retouch} onChange={(e) => setRetouch(e.target.value)} onKeyDown={(e) => e.key === "Enter" && retouch.trim() && void rewrite()} placeholder="Plus court, plus poli…" className="min-w-0 flex-1 bg-transparent text-[13px] outline-none" aria-label="Retoucher avec Orion" />
          {retouch.trim() && (
            <button type="button" onClick={() => void rewrite()} className="shrink-0 text-[12px] font-medium text-accent">
              <PenLine size={13} />
            </button>
          )}
        </span>
      </div>
      {sentAt && <p className="mt-2 text-[12px] text-muted">Envoi demandé à {new Date(sentAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })} : rien ne part sans ton feu vert.</p>}
      {error && <p className="mt-1 text-[12px] text-danger">{error}</p>}
    </div>
  );
}
