/**
 * La page de la bande du navigateur du Mac (band.html, main/browserBand.ts) : une ligne et deux boutons. Pas de React
 * ici : la page reste minuscule, et le processus principal lui dit quoi afficher. La fenêtre ne prend jamais le
 * clavier : tout se fait à la souris, ou par le menu de l'icône dans la barre des menus.
 */
import "@fontsource-variable/instrument-sans/wght.css";
import "@fontsource/ibm-plex-mono/400.css";
import "./band.css";
import type { BandApi, BandPage } from "@shared/browserBand";

const band = (window as unknown as { band: BandApi }).band;
const root = document.querySelector<HTMLElement>(".band")!;
const title = root.querySelector<HTMLElement>(".title")!;
const site = root.querySelector<HTMLElement>(".site")!;
const primary = root.querySelector<HTMLButtonElement>(".primary")!;
const stop = root.querySelector<HTMLButtonElement>(".stop")!;
let held = false;

band.onView((page: BandPage) => {
  held = page.held;
  root.dataset.held = String(page.held);
  title.textContent = page.title;
  site.textContent = page.site ?? "";
  site.hidden = !page.site;
  primary.textContent = page.held ? "Rendre la main" : "Prendre la main";
  stop.hidden = !page.canStop;
  root.hidden = false;
});

primary.addEventListener("click", () => band.act(held ? "release" : "take"));
stop.addEventListener("click", () => band.act("stop"));
