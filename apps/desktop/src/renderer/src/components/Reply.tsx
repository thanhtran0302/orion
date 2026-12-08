import { Check, ChevronDown, ChevronLeft, CirclePause, CircleStop, Copy, Ellipsis, GitBranch, Hash, Lightbulb, MessageCircleQuestion, Reply, Shrink, TextQuote, TextSelect, Volume2, X } from "lucide-react";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { stripSpeakerName } from "@shared/text";
import type { AsideAction, AsideInput, AsideTone, ChatMessage, ReplyTo } from "@shared/types";
import { useAgent } from "../lib/agents";
import { flashMessage } from "../lib/flash";
import { EASE, EDGE, haptic, rubber, scrollsSideways, useSwipe } from "../lib/gestures";
import { isIOS } from "../lib/platform";
import { listen, stopListening, useReading } from "../lib/speech";
import { copy, useCopy } from "../lib/copy";
import { learnFrom, useLearnIn } from "../lib/learn";
import { LearnButton, LEARN_ICON, LEARN_LABEL } from "./Learn";
import { Menu, MenuItem, MenuLabel } from "./Menu";
import { ReactButton, ReactionPicker } from "./Reactions";
import { Sheet } from "./Sheet";

/** Fourni par la conversation : répondre à un message d'agent tout entier. */
export const ReplyContext = createContext<((target: ReplyTo) => void) | null>(null);

/** Un passage cité : le texte sélectionné, et l'agent qui l'a écrit. */
export type Quoted = { text: string; agentId?: string };

/**
 * Fourni par la conversation : « Citer » met le passage dans ton message, en citation, avec une ligne pour y répondre.
 * On en cite autant qu'on veut avant d'envoyer, et l'on répond à chacun sous sa citation.
 */
export const QuoteContext = createContext<((quoted: Quoted) => void) | null>(null);

/** Fourni par la conversation : ouvrir la question à côté, ou y poser tout de suite une question sur un passage. */
export const AsideContext = createContext<{ open: () => void; ask: (input: AsideInput) => void } | null>(null);

/** Fourni par une conversation directe (ticket #24) : « Continuer dans un fil » à partir de ce message. */
export const ThreadContext = createContext<((messageId: string) => void) | null>(null);

export const TONE_LABELS: Record<AsideTone, string> = { simple: "Plus simple", polite: "Plus poli", direct: "Plus direct", warm: "Plus chaleureux" };
const TONES = Object.keys(TONE_LABELS) as AsideTone[];

const EXCERPT = 600;

/** Extrait lisible d'une réponse : sans blocs de code ni signes de Markdown, 600 caractères au plus. */
export function excerptOf(text: string): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, "[…]")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(#{1,6}|>|[-*+]|\|)\s?/gm, "")
    .replace(/[*_`|~]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return plain.length > EXCERPT ? `${plain.slice(0, EXCERPT).trimEnd()}…` : plain;
}

const ACTION = "touch-target rounded-full p-1.5 text-faint hover:bg-hover hover:text-text";

/**
 * À côté d'une réponse d'agent, au survol (ou au clavier ; toujours sur un écran tactile) : y répondre, la copier ou
 * l'écouter ; pour une démarche aboutie, « Apprendre ceci » (shared/skills.ts, ticket #22).
 * `text` : ce que la bulle affiche (dans un groupe, sans le « Prénom : » du début).
 */
export function MessageActions({ message, text = message.text }: { message: ChatMessage; text?: string }) {
  const reply = useContext(ReplyContext);
  const learnIn = useLearnIn(message, Boolean(reply));
  return (
    <div className="touch-show flex shrink-0 items-center gap-0.5 self-center opacity-0 transition-opacity group-hover/message:opacity-100 focus-within:opacity-100 ios:gap-0">
      {reply && (
        <button
          onClick={() => reply({ messageId: message.id, agentId: message.agentId, excerpt: excerptOf(message.text) })}
          className={ACTION}
          aria-label="Répondre à ce message"
          title="Répondre"
        >
          <Reply size={15} />
        </button>
      )}
      <ReactButton message={message} className={ACTION} />
      <CopyButton text={text} rich />
      <ListenButton message={message} text={text} />
      {learnIn && <LearnButton className={ACTION} onLearn={() => learnFrom(learnIn, message, excerptOf(message.text))} />}
    </div>
  );
}

/** Écouter une réponse avec la voix de l'appareil (celle de son agent) ; pendant la lecture, l'arrêter. */
function ListenButton({ message, text }: { message: ChatMessage; text: string }) {
  const reading = useReading()?.messageId === message.id;
  const voice = useAgent(message.agentId)?.voice;
  return (
    <button
      onClick={() => (reading ? stopListening() : listen(message, text, voice))}
      className={ACTION}
      aria-label={reading ? "Arrêter la lecture" : "Écouter ce message"}
      title={reading ? "Arrêter la lecture" : "Écouter"}
    >
      {reading ? <CircleStop size={15} /> : <Volume2 size={15} />}
    </button>
  );
}

/**
 * Copier un message : la coche dit que c'est fait (et l'iPhone vibre un peu). `rich` (une réponse, ton message, la
 * question à côté) : mis en forme, les blocs d'Orion réécrits, sans chemin de fichier (ticket 47).
 */
export function CopyButton({ text, rich = false, className = ACTION }: { text: string; rich?: boolean; className?: string }) {
  const [copied, setCopied] = useState(false);
  const copier = useCopy();
  return (
    <button
      onClick={async () => {
        if (!(await (rich ? copier.rich(text) : copy(text)))) return;
        haptic("selection");
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      className={className}
      aria-label={copied ? "Message copié" : "Copier le message"}
      title={copied ? "Copié" : "Copier"}
    >
      {copied ? <Check size={15} /> : <Copy size={15} />}
    </button>
  );
}

type Selected = { text: string; messageId: string; agentId?: string; assistant: boolean; left: number; top: number; below: boolean };

/**
 * Texte sélectionné dans un message : une petite barre au-dessus pour citer ce passage dans ton message, ou le copier.
 * Sur iOS, la sélection se fait au doigt (ni `mouseup` ni `keyup`) : on suit `selectionchange`, et la barre se place
 * sous le passage, car iOS affiche son propre menu au-dessus.
 */
export function SelectionToolbar({ container }: { container: RefObject<HTMLElement | null> }) {
  const quote = useContext(QuoteContext);
  const aside = useContext(AsideContext);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [copied, setCopied] = useState(false);
  /** Mac : « Ton » remplace les actions de la barre par les tons. */
  const [tones, setTones] = useState(false);
  /** iPhone : le passage dont « Plus… » montre les actions. */
  const [more, setMore] = useState<{ text: string; agentId?: string } | null>(null);

  useEffect(() => {
    const messageOf = (node: Node | null) => (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>("[data-message-id]");
    const read = () => {
      const selection = window.getSelection();
      const text = selection?.toString().trim() ?? "";
      if (!selection || selection.isCollapsed || !text || selection.rangeCount === 0) return setSelected(null);
      const range = selection.getRangeAt(0);
      const message = messageOf(range.startContainer);
      if (!message || message !== messageOf(range.endContainer) || !container.current?.contains(message)) return setSelected(null);
      const rect = range.getBoundingClientRect();
      const below = isIOS || rect.top < 72;
      setCopied(false);
      setTones(false);
      // La barre d'une réponse d'agent, sur Mac, a cinq actions : elle reste entière dans la fenêtre.
      const half = !isIOS && message.dataset.role === "assistant" ? 260 : 120;
      setSelected({
        text,
        messageId: message.dataset.messageId ?? "",
        agentId: message.dataset.agentId,
        assistant: message.dataset.role === "assistant",
        left: Math.min(Math.max(rect.left + rect.width / 2, half), window.innerWidth - half),
        top: below ? (isIOS ? Math.min(rect.bottom + 14, window.innerHeight - 64) : rect.bottom + 8) : rect.top - 8,
        below,
      });
    };
    const inToolbar = (e: Event) => e.target instanceof Element && Boolean(e.target.closest("[data-selection-toolbar]"));
    // Après le relâchement : la sélection est alors terminée (souris, ou Maj + flèches au clavier). Un clic dans la barre n'en est pas une.
    const settle = (e: Event) => {
      if (!inToolbar(e)) setTimeout(read, 0);
    };
    const close = (e: Event) => {
      if (!inToolbar(e)) setSelected(null);
    };
    const hide = () => setSelected(null);
    if (isIOS) {
      // On relit la sélection un peu après son dernier changement : la poignée a fini de bouger, et un appui sur la barre
      // (qui efface la sélection) arrive avant que la barre ne disparaisse.
      let timer: number | undefined;
      const changed = () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(read, 300);
      };
      document.addEventListener("selectionchange", changed);
      window.addEventListener("scroll", hide, true);
      return () => {
        window.clearTimeout(timer);
        document.removeEventListener("selectionchange", changed);
        window.removeEventListener("scroll", hide, true);
      };
    }
    document.addEventListener("mouseup", settle);
    document.addEventListener("keyup", settle);
    document.addEventListener("mousedown", close);
    window.addEventListener("scroll", hide, true);
    return () => {
      document.removeEventListener("mouseup", settle);
      document.removeEventListener("keyup", settle);
      document.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", hide, true);
    };
  }, [container]);

  // iPhone : « Plus… » garde le passage dans une feuille (toucher la barre efface la sélection).
  const moreSheet = more && aside && (
    <Sheet label="Passage sélectionné" role="menu" onClose={() => setMore(null)}>
      {(close) => (
        <div className="px-2 pb-1">
          <p className="mb-2 line-clamp-2 px-3 text-[13px] text-muted">{more.text}</p>
          <MenuItem
            icon={Shrink}
            label="Raccourcir"
            onClick={() => {
              aside.ask({ agentId: more.agentId, selection: { text: more.text, action: "shorten" } });
              close();
            }}
          />
          <MenuLabel>Changer le ton</MenuLabel>
          {TONES.map((tone) => (
            <MenuItem
              key={tone}
              label={TONE_LABELS[tone]}
              onClick={() => {
                aside.ask({ agentId: more.agentId, selection: { text: more.text, action: "tone", tone } });
                close();
              }}
            />
          ))}
          <MenuItem
            icon={Copy}
            label="Copier"
            onClick={() => {
              void copy(more.text).then((ok) => ok && haptic("selection"));
              close();
            }}
          />
        </div>
      )}
    </Sheet>
  );

  if (!selected) return moreSheet || null;
  const done = () => {
    window.getSelection()?.removeAllRanges();
    setSelected(null);
  };
  /** Sur un passage d'une réponse d'agent : la question à côté l'explique, le raccourcit ou change son ton. */
  const act = (action: AsideAction, tone?: AsideTone) => {
    aside?.ask({ agentId: selected.agentId, selection: { text: selected.text, action, ...(tone ? { tone } : {}) } });
    done();
  };
  const withAside = Boolean(aside && selected.assistant);
  const item = "flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px] font-medium whitespace-nowrap hover:bg-hover ios:py-2.5";
  // Sur Mac, appuyer sur la barre ne doit pas effacer la sélection.
  const keep = (e: { preventDefault(): void }) => e.preventDefault();
  return createPortal(
    <>
      <div
        data-selection-toolbar
        role="toolbar"
        aria-label="Texte sélectionné"
        style={{ left: selected.left, top: selected.top, transform: `translate(-50%, ${selected.below ? "0" : "-100%"})` }}
        className="pop-in fixed z-50 flex items-center gap-0.5 rounded-full bg-surface p-1 text-text shadow-pop"
      >
        {tones ? (
          <>
            <button onMouseDown={keep} onClick={() => setTones(false)} className="touch-target rounded-full p-1.5 text-muted hover:bg-hover hover:text-text" aria-label="Retour">
              <ChevronLeft size={15} />
            </button>
            {TONES.map((tone) => (
              <button key={tone} onMouseDown={keep} onClick={() => act("tone", tone)} className={item}>
                {TONE_LABELS[tone]}
              </button>
            ))}
          </>
        ) : (
          <>
            {quote && selected.assistant && (
              <button
                onMouseDown={keep}
                onClick={() => {
                  quote({ text: selected.text, agentId: selected.agentId });
                  haptic("selection");
                  done();
                }}
                className={item}
                title="Mettre ce passage dans ton message, pour y répondre"
              >
                <TextQuote size={14} /> Citer
              </button>
            )}
            {withAside && (
              <button onMouseDown={keep} onClick={() => act("explain")} className={item}>
                <Lightbulb size={14} /> Expliquer
              </button>
            )}
            {withAside && isIOS ? (
              <button
                onMouseDown={keep}
                onClick={() => {
                  setMore({ text: selected.text, agentId: selected.agentId });
                  done();
                }}
                className={item}
                aria-label="Plus d'actions sur ce passage"
              >
                <Ellipsis size={14} /> Plus…
              </button>
            ) : (
              <>
                {withAside && (
                  <>
                    <button onMouseDown={keep} onClick={() => act("shorten")} className={item}>
                      <Shrink size={14} /> Raccourcir
                    </button>
                    <button onMouseDown={keep} onClick={() => setTones(true)} className={item} aria-haspopup="menu">
                      Ton <ChevronDown size={13} />
                    </button>
                  </>
                )}
                <button
                  onMouseDown={keep}
                  onClick={async () => {
                    if (!(await copy(selected.text))) return;
                    setCopied(true);
                    setTimeout(done, 700);
                  }}
                  className={item}
                >
                  {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copié" : "Copier"}
                </button>
              </>
            )}
          </>
        )}
      </div>
      {moreSheet}
    </>,
    document.body,
  );
}

/** Au-dessus du champ de saisie : le message auquel tu réponds, avec de quoi l'enlever. */
export function ReplyPreview({ reply, onCancel }: { reply: ReplyTo; onCancel: () => void }) {
  const agent = useAgent(reply.agentId);
  return (
    <div className="flex items-start gap-2.5 px-4 pt-3">
      <Reply size={15} className="mt-0.5 shrink-0 text-accent" />
      <div className="min-w-0 flex-1 border-l-2 border-accent pl-2.5">
        <p className="text-[12px] font-medium text-muted">Répondre à {agent?.name ?? "Orion"}</p>
        <p className="line-clamp-2 text-[13px] whitespace-pre-line text-muted">{reply.excerpt}</p>
      </div>
      <button onClick={onCancel} className="touch-target shrink-0 rounded-full p-1 text-faint hover:bg-hover hover:text-text ios:-mt-2.5 ios:-mr-2" aria-label="Ne plus répondre à ce message" title="Annuler (Échap)">
        <X size={14} />
      </button>
    </div>
  );
}

/** Au-dessus de ta bulle : le passage auquel tu as répondu. Un clic ramène au message d'origine. */
export function ReplyQuote({ reply }: { reply: ReplyTo }) {
  const agent = useAgent(reply.agentId);
  const show = () => void flashMessage(reply.messageId);
  return (
    <button onClick={show} className="flex max-w-[75%] items-start gap-1.5 rounded-2xl px-3 py-1.5 text-left text-[12px] text-muted hover:bg-hover" title="Voir le message">
      <Reply size={13} className="mt-0.5 shrink-0" />
      <span className="line-clamp-2 min-w-0">
        <span className="font-medium text-text">{agent?.name ?? "Orion"}</span> · {reply.excerpt}
      </span>
    </button>
  );
}

/** Glissement (en pixels) au-delà duquel lâcher la réponse y répond. */
const REPLY_AT = 56;
const REPLY_ICON =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 18v-2a4 4 0 0 0-4-4H4"/><path d="m9 17-5-5 5-5"/></svg>';

/**
 * Écran tactile : glisser une réponse d'agent vers la droite pour y répondre, comme dans Messages. Une flèche apparaît
 * à gauche, sous le doigt ; passé le seuil, une petite vibration, et lâcher met la réponse dans le champ de saisie.
 * Le bord gauche reste au retour à la liste, et un tableau ou un bloc de code qui défile de côté garde son défilement.
 */
export function useSwipeToReply(container: RefObject<HTMLElement | null>, messages: ChatMessage[], onReply: ((target: ReplyTo) => void) | null): void {
  const latest = useRef(messages);
  latest.current = messages;
  const drag = useRef<{ row: HTMLElement; message: ChatMessage; y: number; icon?: HTMLElement; armed: boolean } | null>(null);

  useSwipe(
    container,
    isIOS && onReply
      ? {
          axis: "x",
          direction: 1,
          begin: (touch, target) => {
            const root = container.current;
            const row = target?.closest<HTMLElement>("[data-message-id]");
            const message = row && latest.current.find((m) => m.id === row.dataset.messageId);
            if (!root || !row || !message || message.role !== "assistant" || !message.text.trim()) return false;
            if (touch.clientX - root.getBoundingClientRect().left < EDGE || scrollsSideways(target, row) || window.getSelection()?.toString()) return false;
            drag.current = { row, message, y: touch.clientY, armed: false };
            return true;
          },
          move: (delta) => {
            const d = drag.current;
            if (!d) return;
            const shift = rubber(Math.max(0, delta), REPLY_AT + 16);
            d.row.style.transition = "";
            d.row.style.transform = `translate3d(${shift}px, 0, 0)`;
            d.icon ??= replyIcon(container.current?.getBoundingClientRect().left ?? 0, d.y);
            const progress = Math.min(1, shift / REPLY_AT);
            d.icon.style.opacity = String(progress);
            d.icon.style.transform = `scale(${0.5 + progress * 0.5})`;
            const armed = shift >= REPLY_AT;
            if (armed !== d.armed) {
              d.armed = armed;
              if (armed) haptic("light");
              d.icon.style.background = armed ? "var(--accent)" : "var(--bubble)";
              d.icon.style.color = armed ? "#fff" : "var(--muted)";
            }
          },
          end: (delta) => {
            const d = drag.current;
            drag.current = null;
            if (!d) return;
            if (d.armed && delta > 0) onReply({ messageId: d.message.id, agentId: d.message.agentId, excerpt: excerptOf(d.message.text) });
            d.row.style.transition = `transform 250ms ${EASE}`;
            d.row.style.transform = "";
            const icon = d.icon;
            if (!icon) return;
            icon.style.transition = "opacity 200ms ease-out";
            icon.style.opacity = "0";
            window.setTimeout(() => icon.remove(), 200);
          },
        }
      : null,
  );
}

/** La flèche « Répondre » du glissement, à gauche du fil, à la hauteur du doigt. Hors de React : elle ne vit qu'un geste. */
function replyIcon(left: number, y: number): HTMLElement {
  const icon = document.createElement("span");
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = REPLY_ICON;
  Object.assign(icon.style, {
    position: "fixed",
    zIndex: "30",
    left: `${left + 14}px`,
    top: `${y - 16}px`,
    width: "32px",
    height: "32px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: "999px",
    background: "var(--bubble)",
    color: "var(--muted)",
    opacity: "0",
    pointerEvents: "none",
  });
  document.body.append(icon);
  return icon;
}

/**
 * iPhone : les actions d'une réponse d'agent, après un appui long sur sa bulle (leurs boutons ne tiennent pas à côté).
 * « Sélectionner le texte » rend la réponse sélectionnable et la sélectionne toute : on ajuste avec les poignées, puis
 * la barre de sélection propose de citer ce passage dans ton message, ou de le copier.
 */
export function MessageSheet({
  message,
  onReply,
  onSelectText,
  onPause,
  onClose,
}: {
  message: ChatMessage;
  onReply: ((target: ReplyTo) => void) | null;
  onSelectText: () => void;
  /** Une réponse de groupe en cours : « Arrêter Léa » (ticket 16). */
  onPause?: () => void;
  onClose: () => void;
}) {
  const agent = useAgent(message.agentId);
  const aside = useContext(AsideContext);
  const thread = useContext(ThreadContext);
  const reading = useReading()?.messageId === message.id;
  const copier = useCopy();
  const learnIn = useLearnIn(message, Boolean(onReply));
  const name = agent?.name ?? "Orion";
  // Dans un groupe, la copie ne commence pas par « Léa : », comme l'affichage.
  const shown = stripSpeakerName(message.text, agent?.name);
  // Une réponse qui n'a pas encore de texte : seulement « Arrêter ».
  const written = Boolean(message.text.trim());
  return (
    <Sheet label={`Réponse de ${name}`} role="menu" onClose={onClose}>
      {(close) => (
        <div className="px-2 pb-1">
          {/* Une marge, pas un espacement intérieur : la troisième ligne se verrait dans l'espacement. */}
          <p className="mb-2 line-clamp-2 px-3 text-[13px] text-muted">
            <span className="font-medium text-text">{name}</span> · {written ? excerptOf(message.text) : "en train de répondre"}
          </p>
          {/* Réagir sans rien écrire : rien ne part à l'agent sur le moment. */}
          {written && message.status !== "running" && <ReactionPicker message={message} onDone={close} className="mb-1 justify-between px-1" />}
          {onPause && (
            <MenuItem
              icon={CirclePause}
              label={`Arrêter ${name}`}
              onClick={() => {
                onPause();
                close();
              }}
            />
          )}
          {written && (
            <>
              <MenuItem
                icon={reading ? CircleStop : Volume2}
                label={reading ? "Arrêter la lecture" : "Écouter"}
                onClick={() => {
                  if (reading) stopListening();
                  else listen(message, shown, agent?.voice);
                  close();
                }}
              />
              {onReply && (
                <MenuItem
                  icon={Reply}
                  label="Répondre"
                  onClick={() => {
                    onReply({ messageId: message.id, agentId: message.agentId, excerpt: excerptOf(message.text) });
                    close();
                  }}
                />
              )}
              <MenuItem
                icon={Copy}
                label="Copier"
                onClick={() => {
                  void copier.rich(shown).then((ok) => ok && haptic("selection"));
                  close();
                }}
              />
              <MenuItem
                icon={Hash}
                label="Copier en Markdown"
                onClick={() => {
                  void copier.markdown(shown).then((ok) => ok && haptic("selection"));
                  close();
                }}
              />
              <MenuItem
                icon={TextSelect}
                label="Sélectionner le texte"
                onClick={() => {
                  onSelectText();
                  close();
                }}
              />
              {learnIn && (
                <MenuItem
                  icon={LEARN_ICON}
                  label={LEARN_LABEL}
                  onClick={() => {
                    learnFrom(learnIn, message, excerptOf(message.text));
                    haptic("selection");
                    close();
                  }}
                />
              )}
            </>
          )}
          {aside && (
            <MenuItem
              icon={MessageCircleQuestion}
              label="Question à côté…"
              onClick={() => {
                aside.open();
                close();
              }}
            />
          )}
          {thread && written && message.status !== "running" && (
            <MenuItem
              icon={GitBranch}
              label="Continuer dans un fil"
              onClick={() => {
                thread(message.id);
                close();
              }}
            />
          )}
        </div>
      )}
    </Sheet>
  );
}

/**
 * Mac : le clic droit sur un message (sans passage sélectionné : la barre de sélection reste) ouvre ses actions, là où
 * est le pointeur. Une réponse d'agent : Copier, Copier en Markdown, Répondre, Écouter, Question à côté… ; ton message :
 * les deux premières. Dans une conversation directe, les deux : Continuer dans un fil (ticket #24). Une démarche
 * aboutie : Apprendre ceci (ticket #22).
 */
export function MessageMenu({ message, x, y, onReply, onClose }: { message: ChatMessage; x: number; y: number; onReply: ((target: ReplyTo) => void) | null; onClose: () => void }) {
  const agent = useAgent(message.agentId);
  const aside = useContext(AsideContext);
  const thread = useContext(ThreadContext);
  const reading = useReading()?.messageId === message.id;
  const copier = useCopy();
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: x, top: y });
  const assistant = message.role === "assistant";
  const learnIn = useLearnIn(message, Boolean(onReply));
  const shown = assistant ? stripSpeakerName(message.text, agent?.name) : message.text;
  // Le menu reste entier dans la fenêtre : au bord, il s'ouvre à gauche du pointeur, ou au-dessus.
  useLayoutEffect(() => {
    const menu = box.current?.firstElementChild?.getBoundingClientRect();
    if (!menu) return;
    setAt({ left: x + menu.width > window.innerWidth - 8 ? Math.max(8, x - menu.width) : x, top: y + menu.height > window.innerHeight - 8 ? Math.max(8, y - menu.height) : y });
  }, [x, y]);
  useEffect(() => {
    const close = () => onClose();
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [onClose]);
  const act = (fn: () => void) => () => {
    fn();
    onClose();
  };
  return createPortal(
    <div ref={box} className="fixed z-50" style={at}>
      <Menu onClose={onClose} className="top-0 left-0" label={assistant ? `Réponse de ${agent?.name ?? "Orion"}` : "Ton message"}>
        {assistant && message.text.trim() && message.status !== "running" && <ReactionPicker message={message} onDone={onClose} className="mb-1 justify-between border-b border-border pb-1" />}
        <MenuItem icon={Copy} label="Copier" onClick={act(() => void copier.rich(shown))} />
        <MenuItem icon={Hash} label="Copier en Markdown" onClick={act(() => void copier.markdown(shown))} />
        {assistant && onReply && <MenuItem icon={Reply} label="Répondre" onClick={act(() => onReply({ messageId: message.id, agentId: message.agentId, excerpt: excerptOf(message.text) }))} />}
        {assistant && <MenuItem icon={reading ? CircleStop : Volume2} label={reading ? "Arrêter la lecture" : "Écouter"} onClick={act(() => (reading ? stopListening() : listen(message, shown, agent?.voice)))} />}
        {assistant && aside && <MenuItem icon={MessageCircleQuestion} label="Question à côté…" onClick={act(() => aside.open())} />}
        {learnIn && <MenuItem icon={LEARN_ICON} label={LEARN_LABEL} onClick={act(() => learnFrom(learnIn, message, excerptOf(message.text)))} />}
        {thread && !message.outbox && <MenuItem icon={GitBranch} label="Continuer dans un fil" onClick={act(() => thread(message.id))} />}
      </Menu>
    </div>,
    document.body,
  );
}
