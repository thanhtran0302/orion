/// <reference types="vite/client" />
/// <reference path="./novnc.d.ts" />
import type { OrionApi } from "../../shared/types";

declare global {
  interface Window {
    orion: OrionApi;
  }
}
