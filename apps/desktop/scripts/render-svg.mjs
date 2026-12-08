// Rend un SVG ou une page HTML en PNG avec Chromium (via Electron), fond transparent.
//   pnpm exec electron scripts/render-svg.mjs build/icon.svg build/icon.png 1024
//   pnpm exec electron scripts/render-svg.mjs apercu.html apercu.png 1200 600
//   --mac : icône d'app macOS (logo de 824 px centré sur 1 024, avec ombre)
import { app, BrowserWindow } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const mac = process.argv.includes("--mac");
const [input, output, w = "1024", h] = process.argv.slice(2).filter((a) => a !== "--mac");
const width = Number(w);
const height = Number(h ?? w);

app.dock?.hide();
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    transparent: true,
    frame: false,
    useContentSize: true,
    webPreferences: { offscreen: true },
  });
  if (extname(input) === ".svg") {
    const svg = readFileSync(input, "utf8");
    const art = mac ? Math.round(width * 0.805) : width;
    const pad = (width - art) / 2;
    const sized = svg.replace(/<svg /, `<svg style="display:block;width:${art}px;height:${art}px" `);
    const body = mac
      ? `<div style="position:absolute;left:${pad}px;top:${pad * 0.85}px;border-radius:${art * 0.234}px;box-shadow:0 ${art * 0.02}px ${art * 0.045}px rgba(0,0,0,.35)">${sized}</div>`
      : sized;
    const html = `<html><body style="margin:0;background:transparent;position:relative;width:${width}px;height:${height}px">${body}</body></html>`;
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  } else {
    await win.loadURL(pathToFileURL(resolve(input)).href);
  }
  await new Promise((r) => setTimeout(r, 400));
  const image = await win.webContents.capturePage({ x: 0, y: 0, width, height });
  writeFileSync(output, image.toPNG());
  console.log(`${output} (${image.getSize().width}×${image.getSize().height})`);
  app.quit();
});
