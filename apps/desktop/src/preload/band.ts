/**
 * Le preload de la bande du navigateur du Mac (main/browserBand.ts) : sa page reçoit ce qu'elle affiche, et rend le
 * bouton choisi. Rien d'autre : pas d'accès à l'API de l'app (window.orion).
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { BandAction, BandApi, BandPage } from "../shared/browserBand";

const api: BandApi = {
  onView: (listener) => {
    ipcRenderer.on("band:view", (_event: IpcRendererEvent, page: BandPage) => listener(page));
  },
  act: (action: BandAction) => ipcRenderer.send("band:act", action),
};

contextBridge.exposeInMainWorld("band", api);
