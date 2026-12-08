import { useSyncExternalStore } from "react";
import type { UploadProgress } from "@shared/types";

/**
 * Les fichiers qui partent vers les documents, par morceaux (main/documents.ts) : la bulle d'un message montre où en est
 * sa pièce jointe, la page Documents tous les envois en cours.
 */
let current: UploadProgress[] = [];
let heard = false;
const listeners = new Set<() => void>();

function set(list: UploadProgress[]): void {
  heard = true;
  current = list;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0 && !heard) {
    window.orion.onUploads(set);
    void window.orion.documents.uploads().then((list) => !heard && set(list), () => {});
  }
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useUploads(): UploadProgress[] {
  return useSyncExternalStore(subscribe, () => current);
}

/** « 42 % ». */
export function percent(upload: UploadProgress): string {
  return `${Math.floor((upload.sent / Math.max(1, upload.size)) * 100)} %`;
}
