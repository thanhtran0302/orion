import type { ViewType } from "@shared/views";
import type { Items } from "../../lib/views";

/** Une vue telle qu'un corps la reçoit : la fiche, ou à défaut la description du bloc (pas encore rangée). */
export type ViewData = {
  id: string;
  type: ViewType;
  key: string;
  title: string;
  spec: Record<string, unknown>;
  history?: Record<string, unknown>[];
  agentId?: string;
  pinned?: boolean;
};

export type Body = {
  view: ViewData;
  items: Items;
  /** La vue est une fiche : les gestes sont gardés et synchronisés. Sinon, elle se lit seulement. */
  live: boolean;
  /** En grand (Ouvrir en grand), ou dans le fil. */
  large: boolean;
  conversationId: string | null;
};
