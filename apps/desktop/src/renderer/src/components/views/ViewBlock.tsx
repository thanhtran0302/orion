import {
  Calendar, CheckSquare, ClipboardList, FolderOpen, Image, LayoutGrid, ListChecks, Loader2, Mail, MapPin, Navigation, Package, PenLine, Plug, Search, AlarmClock, Undo2, UserRound, type LucideIcon,
} from "lucide-react";
import { useContext, useMemo, useState } from "react";
import { changeText, describe, listEntries, ofName, parseView, shortSummary, viewId, type ViewItem, type ViewType } from "@shared/views";
import { plainText, viewMarkdown } from "@shared/copy";
import { hidePaths } from "@shared/paths";
import { MessageContext } from "../../lib/screen";
import { undoView, useChange, useConversationId, useItems, useLiveView, type Items, type LiveView } from "../../lib/views";
import { Modal } from "../Modal";
import { AgendaBody } from "./Agenda";
import { AppBody } from "./AppView";
import { CardsBody } from "./Cards";
import { ChangeBar, ChangeUndo } from "./Change";
import { ComposeBody } from "./Compose";
import { FilesBody, ImagesBody } from "./Files";
import { FormBody } from "./Form";
import { Frame, iconFor, UpdateLine } from "./Frame";
import { listText, ListBody } from "./List";
import { DraftBody, MailBody } from "./Mail";
import { OrderBody } from "./Order";
import { PersonBody } from "./Person";
import { PlacesBody, TripBody } from "./Places";
import { RemindersBody } from "./Reminders";
import { ResearchBody } from "./Research";
import type { Body, ViewData } from "./types";

const ICON: Record<ViewType, LucideIcon> = {
  list: ListChecks,
  form: ClipboardList,
  cards: LayoutGrid,
  ui: LayoutGrid,
  mail: Mail,
  draft: PenLine,
  agenda: Calendar,
  reminders: AlarmClock,
  research: Search,
  places: MapPin,
  trip: Navigation,
  order: Package,
  person: UserRound,
  files: FolderOpen,
  images: Image,
  app: Plug,
};

const DEFAULT_TITLE: Record<ViewType, string> = {
  list: "Liste",
  form: "Quelques informations",
  cards: "Fiches",
  ui: "",
  mail: "Tes mails",
  draft: "Brouillon",
  agenda: "Agenda",
  reminders: "Tes rappels",
  research: "Recherche",
  places: "Lieux",
  trip: "Programme",
  order: "Commande",
  person: "",
  files: "Fichiers",
  images: "Images",
  app: "",
};

const BODIES: Record<ViewType, (props: Body) => React.ReactNode> = {
  list: ListBody,
  form: FormBody,
  cards: CardsBody,
  ui: ComposeBody,
  mail: MailBody,
  draft: DraftBody,
  agenda: AgendaBody,
  reminders: RemindersBody,
  research: ResearchBody,
  places: PlacesBody,
  trip: TripBody,
  order: OrderBody,
  person: PersonBody,
  files: FilesBody,
  images: ImagesBody,
  app: AppBody,
};

/** Les éléments d'une liste encore dans le bloc (pas encore rangée) : pour la lire en attendant. */
function staticItems(id: string, spec: Record<string, unknown>): Items {
  const items = (spec.items as { text: string; done?: boolean; group?: string; due?: string; note?: string; who?: string }[] | undefined) ?? [];
  return items.map((it, i) => ({ id: `${id}_s${i}`, data: { viewId: id, by: "agent", at: 0, ...it, done: it.done === true, order: i } as ViewItem }));
}

/**
 * Un bloc de vue d'une réponse (ticket 27) : la fiche vivante quand elle existe (src/main/views.ts l'a rangée), sinon
 * le bloc lu tel quel, en lecture seule. Un bloc qui modifie une liste existante devient une ligne discrète.
 */
export function ViewBlock({ language, json }: { language: string; json: string }) {
  const conversationId = useConversationId();
  const parsed = useMemo(() => parseView(language, json), [language, json]);
  const id = parsed ? (parsed.type === "app" ? parsed.showId : conversationId ? viewId(conversationId, parsed.key) : undefined) : undefined;
  const live = useLiveView(id);
  const liveItems = useItems(id);
  const [open, setOpen] = useState(false);
  // Le dernier changement d'un agent sur la vue (ticket 27), et la réponse où l'on est : la sienne ?
  const change = useChange(live?.id);
  const message = useContext(MessageContext);

  if (!parsed) {
    return (
      <p className="not-prose my-2 flex items-center gap-2 text-[13px] text-muted">
        <Loader2 size={14} className="animate-spin" /> Préparation de la vue…
      </p>
    );
  }
  if (parsed.type === "app" && !live) return <UpdateLine icon={Plug} text="Ce résultat n'est plus disponible." />;

  const view: ViewData & { updatedAt?: number } = live
    ? { id: live.id, type: live.type, key: live.key, title: live.title, spec: live.spec, history: live.history, agentId: live.agentId, pinned: live.pinned, updatedAt: live.updatedAt }
    : { id: id ?? parsed.key, type: parsed.type, key: parsed.key, title: parsed.title, spec: parsed.spec };
  const items = live ? liveItems : view.type === "list" ? staticItems(view.id, parsed.spec) : [];
  const editOnly = parsed.type === "list" && !!parsed.edit && !((parsed.spec.items as unknown[] | undefined) ?? []).length;
  const props = { view, items, live: !!live, conversationId };
  const Body = BODIES[view.type];
  const title = view.title || (view.type === "person" ? String(view.spec.name ?? "") : DEFAULT_TITLE[view.type]);
  const icon = view.type === "ui" ? iconFor(view.spec.icon, LayoutGrid) : ICON[view.type];

  const fromHere = !!change && change.messageId === message?.id;
  const changeBar = live && change?.fresh ? <ChangeBar viewId={live.id} change={change} list={view.type === "list"} /> : undefined;

  if (editOnly) {
    const what = fromHere && change.canUndo ? changeText(change) : "";
    return (
      <>
        <div className="not-prose flex flex-wrap items-center gap-x-3">
          <UpdateLine icon={CheckSquare} text={`Liste mise à jour · ${title}${what ? ` · ${what}` : ""}`} onOpen={live ? () => setOpen(true) : undefined} />
          {live && fromHere && <ChangeUndo viewId={live.id} change={change} />}
        </div>
        {open && live && (
          <Modal title={title} subtitle={shortSummary(live, liveItems)} onClose={() => setOpen(false)} width="max-w-2xl">
            <Body {...props} large />
            {changeBar && <div className="mt-1 border-t border-border pt-2.5">{changeBar}</div>}
          </Modal>
        )}
      </>
    );
  }

  return (
    <Frame
      icon={icon}
      title={title}
      summary={live ? shortSummary(live, liveItems) : view.type === "list" ? `${listEntries(items).length} choses` : undefined}
      pinned={view.pinned}
      onPin={live ? (pinned) => void window.orion.views.pin(live.id, pinned) : undefined}
      text={() => (view.type === "list" ? listText(title, items) : textOf(live ?? null, view, items))}
      canExpand={view.type !== "person"}
      footer={changeBar}
      more={
        live && change?.canUndo
          ? [{ icon: Undo2, label: `Annuler le changement ${ofName(change.name)}`, onClick: () => void undoView(live.id).catch((e: Error) => console.error("Annuler :", e.message)) }]
          : undefined
      }
    >
      {(large) => <Body {...props} large={large} />}
    </Frame>
  );
}

/**
 * « Copier en texte » : l'état de la vue en clair. Une vue composée, une recherche, un agenda… : tout son contenu (ses
 * chiffres, ses tableaux, son texte, ticket 47), pas seulement son résumé ; un brouillon tel qu'il a été retouché.
 * Sinon, sa phrase.
 */
function textOf(live: LiveView | null, view: ViewData, items: Items): string {
  const base = live ?? ({ ...view, conversationId: "", messageId: "", lastMessageId: "", createdAt: 0, updatedAt: 0 } as LiveView);
  return plainText(hidePaths(viewMarkdown(base, items))) || describe(base, items);
}

/** Les langages de bloc qui deviennent des vues ; ```orion-cards``` seulement avec une `key` (ticket 40). */
export function isViewBlock(language: string | undefined, text: string): boolean {
  if (!language) return false;
  if (language === "orion-cards") return /"key"\s*:/.test(text);
  return /^orion-(list|form|ui|mail|draft|agenda|reminders|research|places|trip|order|person|files|images|show)$/.test(language);
}


/** Une vue vivante en grand, hors de son message (la vue épinglée). */
export function ViewBlockFor({ view, conversationId }: { view: LiveView; conversationId: string | null }) {
  const items = useItems(view.id);
  const Body = BODIES[view.type];
  const data: ViewData & { updatedAt?: number } = { id: view.id, type: view.type, key: view.key, title: view.title, spec: view.spec, history: view.history, agentId: view.agentId, pinned: view.pinned, updatedAt: view.updatedAt };
  return <Body view={data} items={items} live large conversationId={conversationId} />;
}
