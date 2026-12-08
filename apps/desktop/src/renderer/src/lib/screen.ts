import { createContext, useContext } from "react";
import type { ChatMessage, ReplyTo } from "@shared/types";

/**
 * L'écran des agents, pour la carte « À toi de jouer » d'une réponse (bloc ```orion-screen```) : `take` l'ouvre en
 * grand et te donne la main. `request` : la demande de l'agent, à laquelle Orion répond quand tu rends la main.
 * `null` : pas d'écran ici (iPhone, iPad, ou serveur sans écran).
 */
export type ScreenAccess = { take: (request: ReplyTo) => void };

export const ScreenContext = createContext<ScreenAccess | null>(null);

export function useScreen(): ScreenAccess | null {
  return useContext(ScreenContext);
}

/** La réponse dont on affiche le texte : la carte « À toi de jouer » y répond. */
export const MessageContext = createContext<ChatMessage | null>(null);
