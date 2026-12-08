import { createContext, useContext } from "react";

/** Ouvrir une conversation depuis une carte (le fil d'une mission) : celle-ci s'affiche, comme depuis la liste. */
export const OpenContext = createContext<((conversationId: string) => void) | null>(null);

export function useOpenConversation(): ((conversationId: string) => void) | null {
  return useContext(OpenContext);
}
