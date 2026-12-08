import { ArrowUp, CornerDownLeft, MessageCircleQuestion, MessageSquareShare, Square, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Agent, AsideInput, AsideUpdate, Conversation } from "@shared/types";
import { friendlyError } from "@shared/errors";
import { useAgents, useGroups } from "../lib/agents";
import { useMentionApps } from "../lib/connections";
import { remarkMentions } from "../lib/mentions";
import { device, usePhoneLayout } from "../lib/platform";
import { Link, Table } from "./MessageItem";
import { ipcError } from "./Modal";
import { CopyButton, TONE_LABELS } from "./Reply";
import { Sheet } from "./Sheet";

const orion = window.orion;

/** Une demande venue d'ailleurs (un passage sélectionné) : le panneau la pose dès qu'elle arrive. */
export type AsideRequest = { input: AsideInput; at: number };

type Exchange = { key: string; id?: string; input: AsideInput; status: AsideUpdate["status"]; text: string; error?: string };

type Props = {
  conversation: Conversation;
  /** Un agent travaille dans la conversation. */
  running: boolean;
  request?: AsideRequest;
  /** « Mettre dans mon message » : le texte va dans le champ de la conversation. */
  onInsert: (text: string) => void;
  /** « Poser dans la conversation » : la question y part, et le panneau se ferme. */
  onAsk: (text: string) => void;
  onClose: () => void;
};

/** iPhone : la touche Retour va à la ligne, c'est le bouton qui envoie (comme dans le champ de la conversation). */
const RETURN_IS_NEWLINE = device === "iPhone";

/**
 * La question à côté (src/main/aside.ts) : un panneau à droite sur Mac, une feuille sur iPhone. On y pose une question
 * sur la conversation, ou on y explique, raccourcit ou réécrit un passage sélectionné. Rien n'entre dans la
 * conversation ; le panneau fermé, tout est effacé. Dans un groupe, on choisit le membre interrogé.
 */
export function AsidePanel({ conversation, running, request, onInsert, onAsk, onClose }: Props) {
  const phone = usePhoneLayout();
  const agents = useAgents();
  const conversationId = conversation.id;
  const group = conversation.kind === "group";
  const members = conversation.agentIds.map((id) => agents.find((a) => a.id === id)).filter((a): a is Agent => Boolean(a));
  const [chosen, setChosen] = useState(() => (group ? defaultMember(conversation, members)?.id : undefined));
  const speaker = group ? (members.find((m) => m.id === chosen) ?? members[0]) : members[0];
  const name = speaker?.name ?? "Orion";
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [draft, setDraft] = useState("");
  const busy = exchanges.some((e) => e.status === "running");
  /** Les réponses arrivées avant que `ask` ait rendu leur identifiant. */
  const early = useRef(new Map<string, AsideUpdate>());
  const known = useRef(new Set<string>());
  const list = useRef<HTMLDivElement>(null);

  useEffect(
    () =>
      orion.onAside((update) => {
        if (update.conversationId !== conversationId) return;
        if (!known.current.has(update.id)) return void early.current.set(update.id, update);
        setExchanges((all) => all.map((e) => (e.id === update.id ? { ...e, status: update.status, text: update.text, error: update.error } : e)));
      }),
    [conversationId],
  );

  // Le panneau se ferme : tout est oublié, ici et dans le processus principal. Un tour plus tard : React, en
  // développement, démonte et remonte aussitôt chaque composant, et la question qui vient de partir doit survivre.
  const closing = useRef<number | undefined>(undefined);
  useEffect(() => {
    window.clearTimeout(closing.current);
    return () => {
      closing.current = window.setTimeout(() => void orion.aside.close(conversationId).catch(() => {}), 0);
    };
  }, [conversationId]);

  const ask = useCallback(
    async (input: AsideInput) => {
      const key = crypto.randomUUID();
      setExchanges((all) => [...all, { key, input, status: "running", text: "" }]);
      try {
        const { id } = await orion.aside.ask(conversationId, { ...input, agentId: input.agentId ?? speaker?.id ?? null });
        known.current.add(id);
        const first = early.current.get(id);
        early.current.delete(id);
        setExchanges((all) => all.map((e) => (e.key === key ? { ...e, id, ...(first && { status: first.status, text: first.text, error: first.error }) } : e)));
      } catch (e) {
        setExchanges((all) => all.map((x) => (x.key === key ? { ...x, status: "error", error: ipcError(e) } : x)));
      }
    },
    [conversationId, speaker?.id],
  );

  // Un passage sélectionné : dans un groupe, c'est son auteur qui répond (et le panneau le suit pour la suite).
  // Une seule fois par demande, même si l'effet repasse.
  const handled = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!request || handled.current === request.at) return;
    handled.current = request.at;
    const author = group ? members.find((m) => m.id === request.input.agentId) : undefined;
    if (author) setChosen(author.id);
    void ask({ ...request.input, agentId: author?.id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.at]);

  // On suit la réponse qui s'écrit.
  const last = exchanges.at(-1);
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [exchanges.length, last?.text, last?.status]);

  useEffect(() => {
    if (phone) return;
    // Un Échap qui sert déjà à autre chose ne ferme pas le panneau (tout ce qu'il contient serait effacé) : fermer une
    // fenêtre ou un menu, la liste des @mentions ou « Répondre à » dans le champ (`defaultPrevented`), annuler une
    // saisie japonaise.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || document.querySelector('[aria-modal="true"], [role="menu"]')) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phone, onClose]);

  const submit = () => {
    const question = draft.trim();
    if (!question || busy) return;
    setDraft("");
    void ask({ question });
  };

  const body = (close: () => void) => (
    <>
      <header className={`flex shrink-0 items-center gap-2 px-4 ${phone ? "pt-1 pb-2" : "drag safe-top h-[64px]"}`}>
        <MessageCircleQuestion size={phone ? 19 : 16} className="shrink-0 text-accent" />
        <h2 className="no-drag flex min-w-0 flex-1 items-center gap-1 text-[14px] font-semibold phone:text-[17px]">
          <span className="shrink-0">Question à côté · à</span>
          {group && members.length > 1 ? (
            <select
              value={speaker?.id}
              onChange={(e) => setChosen(e.target.value)}
              disabled={busy}
              aria-label="Le membre à qui tu poses la question"
              className="min-w-0 truncate rounded-lg bg-transparent py-0.5 font-semibold text-accent hover:bg-hover focus:outline-none"
            >
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="truncate">{name}</span>
          )}
        </h2>
        <button onClick={close} className="no-drag touch-target shrink-0 rounded-full p-1.5 text-faint hover:bg-hover hover:text-text" aria-label="Fermer la question à côté" title={phone ? undefined : "Fermer (Échap)"}>
          <X size={phone ? 19 : 15} />
        </button>
      </header>

      <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-4 pb-3">
        <p className="text-[12px] text-muted phone:text-[14px]">Ta question et sa réponse restent ici : la conversation n'en saura rien.</p>
        {exchanges.length === 0 && (
          <p className="mt-4 text-[13px] text-faint phone:text-[15px]">
            Un mot que tu ne connais pas, un résumé, un avis : demande à {name}. Sélectionne aussi un passage d'une réponse pour l'expliquer, le raccourcir ou changer son ton.
          </p>
        )}
        {exchanges.map((e) => (
          <ExchangeView key={e.key} exchange={e} name={name} onInsert={onInsert} onAsk={onAsk} />
        ))}
      </div>

      <div className="shrink-0 px-3 pb-3">
        {running && <p className="mb-2 px-1 text-[12px] text-muted phone:text-[13px]">{name} travaille encore dans la conversation : la réponse part de ce qui s'est passé jusqu'ici.</p>}
        <div className="flex items-end gap-2 rounded-panel border border-border bg-surface p-1.5 focus-within:border-[color-mix(in_srgb,var(--border)_55%,var(--text))]">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // keyCode 229 : l'Entrée qui valide un mot (japonais, chinois…) ; Safari a déjà fini la composition.
              if (e.key !== "Enter" || e.shiftKey || RETURN_IS_NEWLINE || e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              submit();
            }}
            autoFocus={!phone}
            rows={1}
            placeholder={`Demander à ${name}`}
            enterKeyHint={RETURN_IS_NEWLINE ? "enter" : "send"}
            className="max-h-32 min-h-9 min-w-0 flex-1 resize-none bg-transparent px-2 py-1.5 text-[14px] leading-6 outline-none [field-sizing:content] phone:text-[16px]"
          />
          {busy ? (
            <button onClick={() => void orion.aside.stop(conversationId)} className="send-button flex size-9 shrink-0 items-center justify-center rounded-full" aria-label="Arrêter" title="Arrêter">
              <Square size={13} fill="currentColor" />
            </button>
          ) : (
            <button onClick={submit} disabled={!draft.trim()} className="send-button flex size-9 shrink-0 items-center justify-center rounded-full disabled:opacity-25" aria-label="Demander" title="Demander">
              <ArrowUp size={17} strokeWidth={2.4} />
            </button>
          )}
        </div>
        <p className="mt-1.5 px-1 text-[11px] text-faint phone:text-[12px]">La question à côté est effacée quand tu fermes le panneau.</p>
      </div>
    </>
  );

  if (phone)
    return (
      <Sheet label="Question à côté" onClose={onClose}>
        {(close) => (
          <div className="flex flex-col" style={{ height: "calc(100dvh - env(safe-area-inset-top) - 40px)" }}>
            {body(close)}
          </div>
        )}
      </Sheet>
    );
  return <aside className="flex w-[380px] shrink-0 flex-col border-l border-border bg-bg" aria-label="Question à côté">{body(onClose)}</aside>;
}

/** Dans un groupe : l'auteur de la dernière réponse aboutie, sinon l'agent maître. */
function defaultMember(conversation: Conversation, members: Agent[]): Agent | undefined {
  const last = conversation.messages.findLast((m) => m.role === "assistant" && m.status === "done" && !m.reminder);
  return members.find((m) => m.id === last?.agentId) ?? members.find((m) => m.master) ?? members[0];
}

const ACTION = "flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium text-muted hover:bg-hover hover:text-text phone:py-2 phone:text-[14px]";

/** Une question (ou un passage et ce qu'il faut en faire), puis sa réponse et ce qu'on peut en faire. */
function ExchangeView({ exchange, name, onInsert, onAsk }: { exchange: Exchange; name: string; onInsert: (text: string) => void; onAsk: (text: string) => void }) {
  const agents = useAgents();
  const groups = useGroups();
  const apps = useMentionApps();
  const plugins = useMemo(() => [remarkGfm, remarkMentions(agents, groups, apps)], [agents, groups, apps]);
  const { input, status, text } = exchange;
  const selection = input.selection;
  // Une question, ou « Expliquer » : elle a du sens dans la conversation. Un texte réécrit, non.
  const askable = selection ? (selection.action === "explain" ? `Explique-moi plus simplement ce passage :\n\n${quote(selection.text)}` : null) : (input.question ?? null);

  return (
    <div className="mt-5">
      {selection ? (
        <div className="ml-6 rounded-bubble bg-bubble px-3.5 py-2 text-[13px] phone:text-[15px]">
          <p className="font-medium">{selection.action === "explain" ? "Expliquer ce passage" : selection.action === "shorten" ? "Raccourcir ce passage" : TONE_LABELS[selection.tone ?? "simple"]}</p>
          <p className="mt-0.5 line-clamp-3 border-l-2 border-accent pl-2 text-muted">{selection.text}</p>
        </div>
      ) : (
        <p className="ml-auto w-fit max-w-[85%] rounded-bubble bg-user px-3.5 py-2 text-[14px] whitespace-pre-line text-user-text phone:text-[16px]">{input.question}</p>
      )}

      <div className="mt-2.5">
        {status === "running" && !text ? (
          <span className="typing text-muted" aria-label={`${name} écrit`}>
            <i />
            <i />
            <i />
          </span>
        ) : text ? (
          <div className={`md selectable text-[14px] phone:text-[16px] ${status === "running" ? "caret" : ""}`}>
            <Markdown remarkPlugins={plugins} components={{ a: Link, table: Table }}>
              {text}
            </Markdown>
          </div>
        ) : null}

        {status === "needs_action" && <p className="mt-2 text-[13px] text-muted phone:text-[15px]">Pour ça, {name} doit agir : pose la question dans la conversation.</p>}
        {status === "error" && <p className="mt-1 text-[13px] text-danger phone:text-[15px]">{friendlyError(exchange.error, "La question n'a pas abouti. Réessaie dans un instant.")}</p>}
        {status === "stopped" && <p className="mt-1 text-[12px] text-faint">Arrêté.</p>}

        {status !== "running" && (
          <div className="mt-1.5 -ml-2 flex flex-wrap items-center gap-0.5">
            {text && status === "done" && (
              <>
                <CopyButton text={text} rich />
                <button onClick={() => onInsert(text)} className={ACTION} title="Mettre la réponse dans le champ de la conversation">
                  <CornerDownLeft size={14} /> Mettre dans mon message
                </button>
              </>
            )}
            {askable && status !== "error" && (
              <button onClick={() => onAsk(askable)} className={ACTION} title="Poser la question dans la conversation">
                <MessageSquareShare size={14} /> Poser dans la conversation
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function quote(text: string): string {
  return text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}
