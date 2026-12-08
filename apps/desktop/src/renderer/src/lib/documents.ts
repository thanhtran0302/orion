import { createContext, useContext } from "react";
import type { UserDocument } from "@shared/types";

/**
 * Les documents de l'utilisateur (gardés sur le serveur), et de quoi en ouvrir un : l'aperçu s'affiche par-dessus tout
 * (App), depuis la page Documents comme depuis une pièce jointe d'une conversation.
 */
export type DocumentsAccess = { list: UserDocument[]; open: (id: string) => void };

export const DocumentsContext = createContext<DocumentsAccess>({ list: [], open: () => {} });

export function useDocuments(): DocumentsAccess {
  return useContext(DocumentsContext);
}

/** « 245 Ko », « 1,2 Mo », « 5 Go ». */
export function fileSize(bytes: number): string {
  const units = ["octets", "Ko", "Mo", "Go"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const digits = unit > 0 && value < 10 ? 1 : 0;
  return `${value.toLocaleString("fr-FR", { maximumFractionDigits: digits })} ${units[unit]}`;
}

/** « 3 mars 2026 ». */
export function day(ms: number): string {
  return new Date(ms).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
}

/** Au-delà, l'aperçu ne charge pas le fichier (il peut peser des Go) : le texte qu'Orion en a tiré, ou rien. */
const MAX_PREVIEW_BYTES = 100 * 1024 * 1024;

/** Ce que l'aperçu sait montrer : l'image, les pages d'un PDF, ou le texte tiré du document. */
export function previewKind(doc: UserDocument): "image" | "pdf" | "text" | "none" {
  if (doc.size <= MAX_PREVIEW_BYTES) {
    if (doc.mime.startsWith("image/")) return "image";
    if (doc.mime === "application/pdf" || /\.pdf$/i.test(doc.name)) return "pdf";
  }
  return doc.textChars > 0 ? "text" : "none";
}
