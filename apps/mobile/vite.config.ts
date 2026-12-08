/**
 * Build de l'app iOS : l'interface ET le processus principal de l'app Mac (apps/desktop/src), dans la même webview.
 *
 * - `electron` et les modules `node:*` pointent vers des équivalents iOS (src/shims), branchés sur le plugin natif.
 * - Quelques modules du processus principal sont remplacés en entier (REPLACED) : ceux qui n'ont pas d'équivalent ici
 *   (images de nativeImage et textutil pour les pièces jointes, electron-updater pour les mises à jour, le terminal
 *   du Mac, le dossier Téléchargements remplacé par la feuille de partage, le nom de l'appareil, l'accès aux données
 *   de l'appareil pour les agents, l'écoute des messages pour les routines) ou qui n'existent
 *   qu'ici (la dictée des messages vocaux). Le raccourci global et les liens du Mac (talkNative) deviennent les prénoms
 *   des agents pour Siri.
 * Tout le reste (conversations, agents, groupes, runs, connexions, notifications…) est le code du Mac, tel quel.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const here = dirname(fileURLToPath(import.meta.url));
const desktop = join(here, "../desktop/src");
const shim = (name: string) => join(here, "src/shims", `${name}.ts`);

const REPLACED: Record<string, string> = {
  [join(desktop, "main/attachments.ts")]: join(here, "src/main/attachments.ts"),
  [join(desktop, "main/updates.ts")]: join(here, "src/main/updates.ts"),
  [join(desktop, "main/voice.ts")]: join(here, "src/main/voice.ts"),
  [join(desktop, "main/speech.ts")]: join(here, "src/main/speech.ts"),
  [join(desktop, "main/mac.ts")]: join(here, "src/main/mac.ts"),
  [join(desktop, "main/browserControl.ts")]: join(here, "src/main/browserControl.ts"),
  [join(desktop, "main/browserBand.ts")]: join(here, "src/main/browserBand.ts"),
  [join(desktop, "main/downloads.ts")]: join(here, "src/main/downloads.ts"),
  [join(desktop, "main/device.ts")]: join(here, "src/main/device.ts"),
  [join(desktop, "main/deviceNative.ts")]: join(here, "src/main/deviceNative.ts"),
  [join(desktop, "main/talkNative.ts")]: join(here, "src/main/talkNative.ts"),
  // Les routines « Quand un message arrive » : c'est le Mac qui lit les messages (ticket 49).
  [join(desktop, "main/messageTriggers.ts")]: join(here, "src/main/messageTriggers.ts"),
};

function replaceMainModules(): Plugin {
  return {
    name: "orion-ios-main-modules",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer?.startsWith(join(desktop, "main"))) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return resolved && REPLACED[resolved.id] ? REPLACED[resolved.id] : null;
    },
  };
}

/** Tailwind cherche les classes sous la racine de Vite (apps/mobile) : on lui montre aussi l'interface du Mac. */
function scanRenderer(): Plugin {
  const styles = join(desktop, "renderer/src/styles.css");
  return {
    name: "orion-ios-tailwind-sources",
    enforce: "pre",
    transform(code, id) {
      return id === styles ? `${code}\n@source "${join(desktop, "renderer")}";\n` : null;
    },
  };
}

export default defineConfig({
  plugins: [replaceMainModules(), scanRenderer(), react(), tailwindcss()],
  // L'adresse d'orionspace.ai (main/account.ts), fixée au build. En développement, un faux (apps/desktop/test/fakes.ts) :
  // `ORION_ACCOUNT_URL=… pnpm build`. Sans elle, l'adresse de l'app.
  define: { "process.env.ORION_ACCOUNT_URL": JSON.stringify(process.env.ORION_ACCOUNT_URL ?? "") },
  resolve: {
    // pdf.js sert à l'app iOS (texte des pièces jointes) et à l'interface du Mac (aperçu des documents) : une seule copie.
    dedupe: ["pdfjs-dist"],
    alias: [
      { find: /^electron$/, replacement: shim("electron") },
      { find: /^node:fs$/, replacement: shim("fs") },
      { find: /^node:fs\/promises$/, replacement: shim("fs-promises") },
      { find: /^node:path$/, replacement: shim("path") },
      { find: /^node:crypto$/, replacement: shim("crypto") },
      { find: "@shared", replacement: join(desktop, "shared") },
    ],
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "safari17",
    // pdfjs pèse lourd, et rien ne se télécharge : tout est dans l'app.
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      output: {
        // Le worker de pdfjs (.mjs) : la webview d'iOS ne le servirait pas comme du JavaScript, et le refuserait.
        assetFileNames: (asset) => (asset.names[0]?.endsWith(".mjs") ? "assets/[name]-[hash].js" : "assets/[name]-[hash][extname]"),
      },
    },
  },
  server: { port: 5299, fs: { allow: [join(here, ".."), here] } },
});
