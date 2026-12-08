import { ArrowUp, Clock, FileText, Mic, PenLine, Plus, Square, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Extension, type Editor, type JSONContent } from "@tiptap/core";
import Mention from "@tiptap/extension-mention";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type NodeViewProps } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import type { SuggestionProps } from "@tiptap/suggestion";
import type { ReplyTo, VoiceNote, VoiceResult } from "@shared/types";
import { groupMembers, mentionName, useAgents } from "../lib/agents";
import { BrandLogo } from "../lib/brands";
import { clock } from "../lib/format";
import { haptic } from "../lib/gestures";
import { device, isIOS } from "../lib/platform";
import { mentionId, mentionLabel, type Mentionable } from "../lib/mentions";
import { quoteBlock, toMarkdown } from "../lib/richText";
import { stopListening } from "../lib/speech";
import { talkDictation } from "@shared/talk";
import { AgentAvatar, GroupAvatar } from "./AgentAvatar";
import { MentionChip, useMention } from "./Mention";
import { ipcError } from "./Modal";
import { ReplyPreview } from "./Reply";

/** Une pièce jointe prête à partir, avec son aperçu pour les images. */
export type Draft = { id: string; file: File; preview?: string };

/** Les brouillons des autres conversations (texte et pièces jointes), le temps que l'app est ouverte. */
const unsent = new Map<string, { doc: JSONContent; files: Draft[] }>();

type Props = {
  /** Un agent travaille dans cette conversation. */
  running: boolean;
  disabled: boolean;
  /**
   * `queue` (⌘ + Entrée, ou « Après » sur iOS) : si un agent travaille, le message attend la fin de sa réponse.
   * `voice` : un message vocal (iOS), dont `text` est la transcription. Faux : l'envoi n'a pas abouti, le message revient.
   */
  onSend: (text: string, files: File[], queue?: boolean, voice?: VoiceNote) => Promise<boolean> | void;
  onStop: () => void;
  autoFocusKey: string | null;
  placeholder?: string;
  /** Agents et groupes qu'on peut @mentionner, dans l'ordre où les proposer. */
  mentionables: Mentionable[];
  /** Fichiers déposés sur la conversation (glisser-déposer). */
  dropped?: File[];
  /** Clic sur la @mention d'un agent ou d'un groupe dans la conversation : on l'ajoute au message, là où est le curseur. */
  mention?: { target: Mentionable; at: number };
  /** « Mettre dans mon message » (la question à côté) : le texte s'ajoute au message, là où est le curseur. */
  insert?: { text: string; at: number };
  /** « Citer » un passage : il s'ajoute à la fin du message, en citation (avec son auteur dans un groupe), puis une ligne pour y répondre. */
  quote?: { text: string; author?: string; at: number };
  /** Le message auquel tu réponds (bouton « Répondre » ou passage sélectionné), affiché au-dessus du champ. */
  reply?: ReplyTo | null;
  onCancelReply?: () => void;
  /**
   * « Parler à Orion » (bouton Action, Siri, raccourci du Mac) : à chaque nouvel `id`, le micro s'ouvre de lui-même, et
   * le message part quand on se tait si `autoSend`. Sur Mac, sans dictée d'Orion, le curseur va dans le champ.
   */
  listen?: { id: string; autoSend: boolean };
};

const MAX_FILES = 10;

/** La dernière demande d'écoute traitée : un champ recréé (retour d'une autre page) ne rouvre pas le micro. */
let listened: string | null = null;

/** L'aide clavier, dans le champ vide (comme dans Claude Code). Le nom du destinataire sert d'étiquette au champ. */
const SHORTCUTS = isIOS
  ? "Entrée pour envoyer · Maj + Entrée pour aller à la ligne"
  : "Entrée pour envoyer · Maj + Entrée pour aller à la ligne · ⌘ + Entrée pour mettre en file";
const OFFLINE = "Connecte Orion à son serveur dans les réglages pour commencer";

/**
 * iPhone : la touche Retour du clavier va à la ligne, et c'est le bouton qui envoie. Pas de raccourcis à rappeler :
 * le champ vide dit à qui on écrit. Sur iPad, Entrée envoie, comme sur Mac.
 */
const RETURN_IS_NEWLINE = device === "iPhone";

/** À la ligne : dans un bloc de code, une nouvelle puce dans une liste, sinon un nouveau paragraphe. */
const newline = (editor: Editor) =>
  editor.commands.first(({ commands }) => [() => commands.newlineInCode(), () => commands.splitListItem("listItem"), () => commands.splitBlock()]);

/** Un texte en un paragraphe, comme le champ le garde (pas de HTML à interpréter, contrairement à `setContent(text)`). */
const textParagraph = (text: string): JSONContent => ({ type: "paragraph", content: [{ type: "text", text }] });

/**
 * Le texte dicté va à la fin du champ (à la place de sa dernière ligne si elle est vide) : un brouillon déjà écrit
 * reste. « Parler à Orion » peut ouvrir une conversation qui en a un.
 */
function appendText(editor: Editor | null, text: string): void {
  if (!editor || editor.isDestroyed || !text) return;
  const { doc } = editor.state;
  const last = doc.lastChild;
  const from = last?.type.name === "paragraph" && last.content.size === 0 ? doc.content.size - last.nodeSize : doc.content.size;
  editor.chain().insertContentAt({ from, to: doc.content.size }, textParagraph(text)).focus("end").run();
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

type MentionItem = { id: string; label: string };
type Suggest = SuggestionProps<Mentionable, MentionItem>;

const SHOWN = 6;

/** Le nom sous lequel on cherche ce qu'on mentionne : celui de l'agent, du groupe, ou de l'application et son slug. */
const searchName = (m: Mentionable) => fold(m.kind === "agent" ? m.agent.name : m.kind === "group" ? m.group.title : `${m.app.name} ${m.app.toolkit}`);

/**
 * Les propositions de la liste des @mentions : 6 au plus, dont 2 groupes et une application, pour qu'ils restent
 * visibles parmi beaucoup d'agents. Avec peu d'agents, les applications prennent la place qui reste ; « @Rep » trouve
 * Replicate parmi elles.
 */
function suggestions(mentionables: Mentionable[], query: string): Mentionable[] {
  const q = fold(query);
  const found = mentionables.filter((m) => {
    const name = searchName(m);
    return name.split(" ").some((part) => part.startsWith(q)) || name.includes(q);
  });
  const groups = found.filter((m) => m.kind === "group").slice(0, 2);
  const apps = found.filter((m) => m.kind === "app");
  const agents = found.filter((m) => m.kind === "agent").slice(0, SHOWN - groups.length - Math.min(1, apps.length));
  const kept = new Set<Mentionable>([...groups, ...agents, ...apps.slice(0, SHOWN - groups.length - agents.length)]);
  return found.filter((m) => kept.has(m));
}

const item = (target: Mentionable): MentionItem => ({ id: mentionId(target), label: mentionLabel(target) });

/**
 * Champ de saisie en texte riche (TipTap) : le gras, l'italique, le `code` et les listes se mettent en forme pendant
 * que tu tapes (**gras**, *italique*, `code`, « - », « 1. »), et les @mentions deviennent des pastilles. Le message
 * part en Markdown (`toMarkdown`).
 */
export function Composer({ running, disabled, onSend, onStop, autoFocusKey, placeholder, mentionables, dropped, mention, insert, quote, reply, onCancelReply, listen }: Props) {
  const [markdown, setMarkdown] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [suggest, setSuggest] = useState<Suggest | null>(null);
  const [pick, setPick] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  /**
   * Message vocal en cours (iOS) : depuis quand, ce qui est compris, le niveau du micro ; `stopping` : texte final attendu ;
   * `auto` : lancé d'un geste, il part quand on se tait.
   */
  const [voice, setVoice] = useState<{ since: number; text: string; level: number; stopping?: boolean; auto?: boolean } | null>(null);
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const sendRef = useRef(onSend);
  sendRef.current = onSend;
  /** La conversation du champ, relue quand un envoi revient en échec. */
  const keyRef = useRef("");
  keyRef.current = autoFocusKey ?? "";
  /**
   * L'envoi n'a pas abouti (un dossier joint, un fichier déplacé depuis : rien n'est arrivé dans la conversation) : le
   * message revient au lieu d'être perdu. Dans le champ (`restore`), s'il montre toujours sa conversation ; sinon dans
   * le brouillon de celle-ci, si elle n'en a pas déjà un. Écrit sans conversation ouverte (`key` vide), il revient dans
   * celle qui vient d'être créée pour lui.
   */
  const keepIfFailed = (sent: Promise<boolean> | void, key: string, kept: { doc: JSONContent; files: Draft[] }, restore: () => void) =>
    void Promise.resolve(sent).then((ok) => {
      if (ok !== false) return;
      if (key && key !== keyRef.current) {
        if (!unsent.has(key)) unsent.set(key, kept);
      } else restore();
    });
  /** Mac, après « Parler à Orion » : l'aide pour la dictée de macOS, jusqu'à ce que le champ se remplisse. */
  const [dictateHint, setDictateHint] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [, tick] = useState(0);

  // L'éditeur est créé une fois : ses raccourcis lisent les valeurs du moment dans cette référence.
  const live = useRef({ mentionables, disabled, placeholder, suggest, pick, reply, onCancelReply, recording: false, submit: (_queue: boolean) => {}, addFiles: (_files: File[]) => {} });
  Object.assign(live.current, { mentionables, disabled, placeholder, suggest, pick, reply, onCancelReply, recording: voice !== null });

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: false, horizontalRule: false, underline: false, trailingNode: false, link: { openOnClick: false, autolink: true } }),
      // Champ désactivé (serveur à configurer) : l'aide dit quoi faire, au lieu des raccourcis.
      Placeholder.configure({
        showOnlyWhenEditable: false,
        placeholder: () => (live.current.disabled ? OFFLINE : RETURN_IS_NEWLINE ? (live.current.placeholder ?? "Message") : SHORTCUTS),
      }),
      Mention.extend({ addNodeView: () => ReactNodeViewRenderer(MentionView) }).configure({
        suggestion: {
          char: "@",
          items: ({ query }) => suggestions(live.current.mentionables, query),
          render: () => ({
            onStart: (props: Suggest) => {
              setSuggest(props);
              setPick(0);
            },
            onUpdate: (props: Suggest) => {
              setSuggest(props);
              setPick(0);
            },
            onKeyDown: ({ event }) => {
              const { suggest: current, pick: index } = live.current;
              if (!current || current.items.length === 0) return false;
              const count = current.items.length;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                setPick((index + (event.key === "ArrowDown" ? 1 : count - 1)) % count);
                return true;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                current.command(item(current.items[index % count]));
                return true;
              }
              if (event.key === "Escape") {
                setSuggest(null);
                return true;
              }
              return false;
            },
            onExit: () => setSuggest(null),
          }),
        },
      }),
      // Entrée : envoyer · Maj + Entrée : à la ligne (nouvelle puce dans une liste) · ⌘ + Entrée : mettre en file.
      Extension.create({
        name: "orionKeys",
        priority: 1000,
        addKeyboardShortcuts() {
          return {
            Enter: ({ editor }) => {
              if (live.current.suggest?.items.length) return false; // la liste des @mentions choisit
              if (RETURN_IS_NEWLINE) return newline(editor);
              live.current.submit(false);
              return true;
            },
            // Échap : ferme la liste des @mentions s'il y en a une, sinon ne répond plus au message cité.
            Escape: () => {
              if (live.current.suggest?.items.length || !live.current.reply) return false;
              live.current.onCancelReply?.();
              return true;
            },
            "Mod-Enter": () => {
              live.current.submit(true);
              return true;
            },
            "Shift-Enter": ({ editor }) => newline(editor),
          };
        },
      }),
    ],
    editorProps: {
      attributes: () => ({
        class: "composer-editor selectable",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": live.current.placeholder ?? "Message",
        // Le libellé de la touche Retour du clavier iOS.
        ...(isIOS ? { enterkeyhint: RETURN_IS_NEWLINE ? "enter" : "send" } : {}),
      }),
      // Fichiers collés ou déposés : en pièces jointes, pas dans le texte.
      handlePaste: (_view, event) => {
        const files = [...(event.clipboardData?.files ?? [])];
        if (files.length === 0) return false;
        live.current.addFiles(files);
        return true;
      },
      handleDrop: (_view, event) => Boolean((event as DragEvent).dataTransfer?.files.length),
    },
    onUpdate: ({ editor }) => {
      // Écrire coupe la réponse qu'on écoutait.
      stopListening();
      setMarkdown(toMarkdown(editor.getJSON()));
    },
    editable: !disabled,
  });

  useEffect(() => {
    editor?.setEditable(!disabled);
  }, [editor, disabled]);

  // Message vocal : le texte et le niveau du micro au fur et à mesure. Arrêtée d'elle-même (silence, interruption), la
  // dictée met ce qu'elle a compris dans le champ, à relire avant d'envoyer. Lancée d'un geste qui envoie au silence,
  // elle part comme un message vocal, avec une petite vibration.
  const editorRef = useRef(editor);
  editorRef.current = editor;
  useEffect(
    () =>
      window.orion.onVoice((update) => {
        if (!update.ended) return setVoice((v) => v && { ...v, text: update.text ?? v.text, level: update.level ?? v.level });
        const v = voiceRef.current;
        setVoice(null);
        const text = (update.text ?? v?.text ?? "").trim();
        if (text && v?.auto && !update.error) {
          haptic("light");
          const sent = sendRef.current(text, [], false, { durationMs: update.durationMs ?? Date.now() - v.since });
          keepIfFailed(sent, keyRef.current, { doc: { type: "doc", content: [textParagraph(text)] }, files: [] }, () => appendText(editorRef.current, text));
        } else if (text) appendText(editorRef.current, text);
        else setVoiceError(update.error ?? "Je n'ai rien entendu. Réessaie en parlant près du micro.");
      }),
    [],
  );
  // Le chrono de l'enregistrement.
  const recording = voice !== null;
  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => tick((n) => n + 1), 250);
    return () => window.clearInterval(timer);
  }, [recording]);
  // Autre conversation, ou plus de champ : l'enregistrement en cours est abandonné, et le champ de la conversation
  // suivante ne montre plus « J'écoute » (sinon, envoyer y mettrait le texte dicté pour la précédente).
  useEffect(
    () => () => {
      if (live.current.recording) void window.orion.voice.cancel();
      voiceRef.current = null;
      setVoice(null);
    },
    [autoFocusKey],
  );
  useEffect(() => {
    if (!voiceError) return;
    const timer = window.setTimeout(() => setVoiceError(null), 5000);
    return () => window.clearTimeout(timer);
  }, [voiceError]);
  // L'aide de la dictée de macOS s'en va quand le champ se remplit, ou avec la conversation.
  useEffect(() => {
    if (markdown) setDictateHint(false);
  }, [markdown]);
  useEffect(() => setDictateHint(false), [autoFocusKey]);

  // Un brouillon par conversation : ce qu'on a tapé ou joint pour Léa reste chez Léa, au lieu de partir à Marc d'un
  // Entrée. Déclaré avant « Rapporter dans la conversation » (`insert`), qui écrit donc dans le bon brouillon.
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  useEffect(() => {
    if (!editor) return;
    const key = autoFocusKey ?? "";
    const kept = unsent.get(key);
    if (kept) {
      unsent.delete(key);
      editor.commands.setContent(kept.doc);
      setDrafts(kept.files);
    }
    return () => {
      if (editor.isDestroyed) return;
      const files = draftsRef.current;
      if (!editor.isEmpty || files.length) unsent.set(key, { doc: editor.getJSON(), files });
      editor.commands.clearContent(true);
      setDrafts([]);
    };
  }, [editor, autoFocusKey]);

  // Sur iOS, le clavier ne surgit pas à l'ouverture d'une conversation : seulement quand on touche le champ. L'aide du
  // champ vide (le destinataire, sur iPhone) est seulement redessinée.
  useEffect(() => {
    if (!editor) return;
    if (!isIOS) editor.commands.focus("end");
    else editor.view.dispatch(editor.state.tr);
  }, [editor, autoFocusKey]);

  // « Répondre » : on écrit tout de suite la réponse.
  useEffect(() => {
    if (reply) editor?.commands.focus();
  }, [editor, reply]);

  useEffect(() => {
    if (dropped?.length) addFiles(dropped);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dropped]);

  useEffect(() => {
    if (!mention || disabled || !editor) return;
    const { from } = editor.state.selection;
    const before = editor.state.doc.textBetween(Math.max(1, from - 1), from, "\n", "@");
    const content: JSONContent[] = [{ type: "mention", attrs: item(mention.target) }, { type: "text", text: " " }];
    editor
      .chain()
      .focus()
      .insertContent(before && !/\s/.test(before) ? [{ type: "text", text: " " }, ...content] : content)
      .run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mention]);

  // Un paragraphe par ligne : le texte garde ses retours à la ligne (un texte brut les perdrait).
  useEffect(() => {
    if (!insert || disabled || !editor) return;
    const lines = insert.text.trim().split("\n");
    const content: JSONContent[] = lines.map((line) => ({ type: "paragraph", content: line ? [{ type: "text", text: line }] : [] }));
    editor.chain().focus().insertContent(content).run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [insert]);

  // Une citation à la fin du message (à la place de sa dernière ligne si elle est vide), puis une ligne vide pour y
  // répondre : on peut en citer plusieurs, et répondre à chacune, avant d'envoyer. Sur iPhone, sans ouvrir le clavier,
  // pour pouvoir citer un autre passage d'abord.
  useEffect(() => {
    if (!quote || disabled || !editor) return;
    const { doc } = editor.state;
    const last = doc.lastChild;
    const from = last?.type.name === "paragraph" && last.content.size === 0 ? doc.content.size - last.nodeSize : doc.content.size;
    const chain = editor.chain().insertContentAt({ from, to: doc.content.size }, [quoteBlock(quote.text, quote.author), { type: "paragraph" }]);
    (isIOS ? chain : chain.focus("end")).run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quote]);

  function addFiles(files: File[]) {
    const next = files.slice(0, MAX_FILES).map((file) => ({ id: crypto.randomUUID(), file }) as Draft);
    setDrafts((d) => [...d, ...next].slice(0, MAX_FILES));
    for (const draft of next) {
      if (!draft.file.type.startsWith("image/")) continue;
      const reader = new FileReader();
      reader.onload = () => setDrafts((d) => d.map((x) => (x.id === draft.id ? { ...x, preview: String(reader.result) } : x)));
      reader.readAsDataURL(draft.file);
    }
    if (!isIOS) editor?.commands.focus();
  }

  const canSend = (markdown.length > 0 || drafts.length > 0) && !disabled;
  const submit = (queue = false) => {
    if (!editor || disabled) return;
    // Relu dans l'éditeur : la dernière frappe compte même si l'affichage n'a pas encore suivi.
    const doc = editor.getJSON();
    const text = toMarkdown(doc);
    const files = drafts;
    if (!text && files.length === 0) return;
    const sent = onSend(text, files.map((d) => d.file), queue);
    editor.commands.clearContent(true);
    setDrafts([]);
    keepIfFailed(sent, keyRef.current, { doc, files }, () => {
      // Pas par-dessus ce qu'on a retapé ou joint entre-temps.
      const added = draftsRef.current !== files && draftsRef.current.length > 0;
      if (editor.isDestroyed || !editor.isEmpty || added) return;
      editor.commands.setContent(doc);
      setDrafts(files);
    });
  };
  live.current.submit = submit;
  live.current.addFiles = addFiles;

  /**
   * Message vocal : le micro s'ouvre, et la reconnaissance vocale d'Apple écrit au fur et à mesure (iOS). `talk` : lancé
   * d'un geste (« Parler à Orion »), il s'arrête de lui-même au silence, ou si rien n'est dit.
   */
  const startVoice = async (talk?: { autoSend: boolean }) => {
    if (disabled || voiceRef.current) return;
    stopListening();
    setVoiceError(null);
    const auto = talk?.autoSend ? { auto: true } : {};
    // Mac : pas encore de dictée d'Orion (#23, étape 3). Le curseur va dans le champ, pour la dictée de macOS.
    if (talk && !isIOS) {
      try {
        await window.orion.voice.start(talkDictation(talk.autoSend));
      } catch {
        editor?.commands.focus("end");
        setDictateHint(true);
        return;
      }
      setVoice({ since: Date.now(), text: "", level: 0, ...auto });
      return;
    }
    (document.activeElement as HTMLElement | null)?.blur?.();
    setVoice({ since: Date.now(), text: "", level: 0, ...auto });
    haptic("light");
    try {
      await window.orion.voice.start(talk ? talkDictation(talk.autoSend) : undefined);
    } catch (e) {
      setVoice(null);
      setVoiceError(ipcError(e));
    }
  };
  // « Parler à Orion » : une seule fois par demande, quand le champ est prêt.
  useEffect(() => {
    if (!listen || listen.id === listened || !editor || disabled) return;
    listened = listen.id;
    void startVoice(listen);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listen, editor, disabled]);
  /** Fin de l'enregistrement : le message part (`send`), ou son texte va dans le champ pour être corrigé. */
  const finishVoice = async (send: boolean) => {
    if (!voice || voice.stopping) return;
    setVoice({ ...voice, stopping: true });
    let result: VoiceResult;
    try {
      result = await window.orion.voice.stop();
    } catch (e) {
      setVoice(null);
      setVoiceError(ipcError(e));
      return;
    }
    // La dictée s'est arrêtée d'elle-même entre-temps (événement « ended ») : son texte est déjà parti ou dans le champ.
    if (!voiceRef.current) return;
    setVoice(null);
    const text = result.text.trim();
    if (!text) return setVoiceError("Je n'ai rien entendu. Réessaie en parlant près du micro.");
    if (!send) return appendText(editor, text);
    haptic("light");
    const sent = onSend(text, [], false, { durationMs: result.durationMs });
    keepIfFailed(sent, keyRef.current, { doc: { type: "doc", content: [textParagraph(text)] }, files: [] }, () => appendText(editorRef.current, text));
  };
  const cancelVoice = () => {
    setVoice(null);
    void window.orion.voice.cancel();
  };

  const proposed = suggest?.items ?? [];
  const choose = (target: Mentionable) => suggest?.command(item(target));

  return (
    <div className="safe-bottom mx-auto w-full max-w-[820px] px-6 pb-5 phone:px-3">
      <div className="relative">
        {proposed.length > 0 && !disabled && (
          <ul className="fade-in absolute bottom-full left-0 z-10 mb-2 w-72 rounded-2xl border border-border bg-surface p-1.5 shadow-pop" role="listbox" aria-label="Mentionner un agent, un groupe ou une application">
            {proposed.map((target, i) => (
              <li key={mentionId(target)}>
                <button
                  role="option"
                  aria-selected={i === pick % proposed.length}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    choose(target);
                  }}
                  onMouseEnter={() => setPick(i)}
                  className={`flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left ${i === pick % proposed.length ? "bg-hover" : ""}`}
                >
                  <Suggestion target={target} />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div
          className="rounded-panel border border-border bg-surface focus-within:border-[color-mix(in_srgb,var(--border)_55%,var(--text))]"
        >
          {reply && <ReplyPreview reply={reply} onCancel={() => onCancelReply?.()} />}
          {drafts.length > 0 && (
            <ul className="flex flex-wrap gap-2 px-3 pt-3" aria-label="Pièces jointes">
              {drafts.map((d) => (
                <li key={d.id} className="group relative">
                  {d.preview ? (
                    <img src={d.preview} alt={d.file.name} className="size-16 rounded-xl border border-border object-cover" />
                  ) : (
                    <span className="flex h-16 w-44 items-center gap-2 rounded-xl border border-border bg-field px-3">
                      <FileText size={18} className="shrink-0 text-muted" />
                      <span className="min-w-0">
                        <span className="block truncate text-[12px] font-medium">{d.file.name}</span>
                        <span className="block text-[11px] text-faint">{size(d.file.size)}</span>
                      </span>
                    </span>
                  )}
                  <button
                    onClick={() => setDrafts((all) => all.filter((x) => x.id !== d.id))}
                    className="touch-show absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-button text-button-text opacity-0 group-hover:opacity-100 focus:opacity-100 ios:size-6 ios:after:absolute ios:after:-inset-2 ios:after:content-['']"
                    aria-label={`Retirer ${d.file.name}`}
                  >
                    <X size={11} strokeWidth={3} />
                  </button>
                </li>
              ))}
            </ul>
          )}

          {voice ? (
            // Message vocal en cours : le texte s'écrit pendant que tu parles. Envoyer, corriger, ou annuler.
            <div className="flex items-center gap-2 p-2" role="group" aria-label="Message vocal">
              <button onClick={cancelVoice} className="flex size-10 shrink-0 items-center justify-center rounded-full bg-field text-danger" aria-label="Annuler le message vocal">
                <Trash2 size={18} />
              </button>
              <div className="min-w-0 flex-1 px-1" aria-live="polite">
                <p className="flex items-center gap-2 text-[12px] text-muted">
                  <span className="size-2.5 shrink-0 rounded-full bg-danger transition-transform duration-100" style={{ transform: `scale(${1 + voice.level * 0.9})` }} />
                  <span className="tabular-nums">{clock(Date.now() - voice.since)}</span>
                  <span className="truncate">{voice.stopping ? "Transcription…" : "J'écoute"}</span>
                </p>
                <p className={`mt-0.5 line-clamp-3 text-[15px] leading-snug ${voice.text ? "" : "text-faint"}`}>{voice.text || "Parle : le texte s'écrit ici."}</p>
                {voice.auto && !voice.stopping && <p className="mt-0.5 text-[11px] text-faint">J'envoie quand tu te tais.</p>}
              </div>
              <button
                onClick={() => void finishVoice(false)}
                disabled={voice.stopping}
                className="flex size-10 shrink-0 items-center justify-center rounded-full bg-field text-muted disabled:opacity-40"
                aria-label="Corriger le texte avant de l'envoyer"
              >
                <PenLine size={17} />
              </button>
              <button
                onClick={() => void finishVoice(true)}
                disabled={voice.stopping}
                className="send-button flex size-10 shrink-0 items-center justify-center rounded-full disabled:opacity-40"
                aria-label="Envoyer le message vocal"
              >
                <ArrowUp size={18} strokeWidth={2.4} />
              </button>
            </div>
          ) : (
            <div className="flex items-end gap-2 p-2">
              <button
                onClick={() => picker.current?.click()}
                disabled={disabled}
                className="flex size-9 shrink-0 items-center justify-center rounded-full text-muted hover:bg-hover hover:text-text disabled:opacity-40 ios:size-10"
                aria-label="Joindre des fichiers ou des images"
                title="Joindre des fichiers ou des images"
              >
                <Plus size={18} />
              </button>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  addFiles([...(e.target.files ?? [])]);
                  e.target.value = "";
                }}
              />
              <EditorContent editor={editor} className="min-w-0 flex-1" />
              {/* iOS, sans ⌘ + Entrée : le message attend la fin de la réponse en cours. */}
              {isIOS && running && canSend && (
                <button
                  onClick={() => submit(true)}
                  className="flex h-10 shrink-0 items-center gap-1 rounded-full bg-field px-3 text-[13px] font-medium text-muted"
                  aria-label="Envoyer après sa réponse"
                >
                  <Clock size={14} /> Après
                </button>
              )}
              {/* iOS, champ vide : le micro, pour un message vocal (à côté de Stop si un agent travaille). */}
              {isIOS && !canSend && (
                <button
                  key="mic"
                  onClick={() => void startVoice()}
                  disabled={disabled}
                  className={`flex size-10 shrink-0 items-center justify-center rounded-full disabled:opacity-25 ${running ? "bg-field text-text" : "send-button"}`}
                  aria-label="Enregistrer un message vocal"
                >
                  <Mic size={18} />
                </button>
              )}
              {/* Deux clés : sans elles, WebKit (iOS) garde le carré de Stop dans le bouton Envoyer qui le remplace. */}
              {running && !canSend ? (
                <button key="stop" onClick={onStop} className="send-button flex size-9 shrink-0 items-center justify-center rounded-full ios:size-10" aria-label="Arrêter" title="Arrêter">
                  <Square size={13} fill="currentColor" />
                </button>
              ) : isIOS && !canSend ? null : (
                <button
                  key="send"
                  onClick={() => submit()}
                  disabled={!canSend}
                  className="send-button flex size-9 shrink-0 items-center justify-center rounded-full disabled:opacity-25 ios:size-10"
                  aria-label={running ? "Envoyer pendant qu'il travaille" : "Envoyer"}
                  title={running ? "Envoyer : l'agent en tiendra compte" : "Envoyer"}
                >
                  <ArrowUp size={18} strokeWidth={2.4} />
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      {voiceError && (
        <p role="alert" className="mt-2 text-center text-[12px] text-danger">
          {voiceError}
        </p>
      )}
      {dictateHint && !voiceError && <p className="mt-2 text-center text-[12px] text-muted">Dicte avec la touche 🌐 (ou Fn deux fois).</p>}
      {running && !voiceError && !dictateHint && (
        <p className="mt-2 text-center text-[11px] text-faint">
          {!isIOS
            ? "Tu peux continuer à écrire : Entrée pour qu'il en tienne compte tout de suite, ⌘ + Entrée pour qu'il le lise après sa réponse."
            : `Tu peux continuer à écrire : ${RETURN_IS_NEWLINE ? "envoie" : "Entrée"} pour qu'il en tienne compte tout de suite, « Après » pour qu'il le lise après sa réponse.`}
        </p>
      )}
    </div>
  );
}

/** Une ligne de la liste des @mentions : l'agent et son rôle, le groupe et ses membres, ou l'application et ses comptes. */
function Suggestion({ target }: { target: Mentionable }) {
  const agents = useAgents();
  if (target.kind === "app") {
    const { app } = target;
    const names = app.accounts.map((a) => a.alias || a.identity).filter(Boolean);
    const expired = app.accounts.every((a) => a.status === "expired");
    return (
      <>
        <BrandLogo brand={app.toolkit} name={app.name} src={app.logo} size={26} />
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-medium">{app.name}</span>
          <span className="block truncate text-xs text-muted">{expired ? "Application · à reconnecter" : ["Application", ...names].join(" · ")}</span>
        </span>
      </>
    );
  }
  if (target.kind === "agent") {
    const { agent } = target;
    return (
      <>
        <AgentAvatar agent={agent} size={26} />
        <span className="min-w-0">
          <span className="block text-[13px] font-medium">{agent.name}</span>
          <span className="block truncate text-xs text-muted">{agent.master ? "Agent maître" : agent.role || "Agent"}</span>
        </span>
      </>
    );
  }
  const members = groupMembers(target.group, agents);
  return (
    <>
      <GroupAvatar agents={members} size={26} />
      <span className="min-w-0">
        <span className="block truncate text-[13px] font-medium">{target.group.title}</span>
        <span className="block truncate text-xs text-muted">Groupe · {members.map(mentionName).join(", ")}</span>
      </span>
    </>
  );
}

/** @mention dans le champ de saisie : la même pastille que dans la conversation. */
function MentionView({ node }: NodeViewProps) {
  const target = useMention(node.attrs.id as string);
  return <NodeViewWrapper as="span">{target ? <MentionChip target={target} /> : `@${node.attrs.label as string}`}</NodeViewWrapper>;
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} Ko`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} Mo`;
}
