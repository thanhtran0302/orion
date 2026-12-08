/**
 * La bande flottante et l'icône de la barre des menus du navigateur du Mac, version iOS (remplace
 * apps/desktop/src/main/browserBand.ts) : l'iPhone et l'iPad ne pilotent pas de navigateur, et n'ont ni bande ni barre
 * des menus.
 */
import type { BrowserState } from "@shared/types";

export function startBrowserBand(_deps: unknown): void {}

export function browserBandChanged(_state: BrowserState): void {}
