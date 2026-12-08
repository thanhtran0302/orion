/**
 * Les fichiers que les agents donnent à l'utilisateur (un PDF, un tableur…) : ils sont sur l'ordinateur de l'agent.
 * L'app les télécharge par le service du serveur (apps/sync/src/files.ts, fonction « files »), puis les enregistre
 * (downloads.ts). Leur emplacement sur le serveur ne s'affiche jamais : l'interface montre seulement leur nom.
 */
import { saveFromService } from "./downloads";
import { serviceHas, serviceRequest } from "./sync";

/**
 * Télécharge le fichier `path` de l'agent (`profile` : son profil dédié). Renvoie le nom sous lequel il est rangé. Il
 * s'écrit au fil de l'eau (sur iPhone, iOS le télécharge lui-même, comme un document) : un fichier d'agent peut peser
 * 200 Mo, et le garder en entier en mémoire, puis en base64 pour la feuille de partage, faisait fermer l'app par iOS.
 */
export async function downloadFile(path: string, profile?: string): Promise<{ saved: string | null }> {
  if (!serviceHas("files")) throw new Error("Le téléchargement des fichiers n'est pas disponible pour le moment.");
  const query = new URLSearchParams({ path, ...(profile ? { profile } : {}) });
  // Le nom que le service donne aussi (files.ts, shareableName) : la fin du chemin.
  const name = path.split("/").pop() || "Fichier";
  return { saved: await saveFromService(name, serviceRequest(`/files?${query}`)) };
}
