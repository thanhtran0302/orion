import { resolve } from "node:path";
import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  main: {},
  preload: {
    build: {
      // Preload en CommonJS : obligatoire avec le bac à sable d'Electron (sandbox: true).
      // `band` : celui de la bande du navigateur du Mac (main/browserBand.ts), qui n'a pas l'API de l'app.
      rollupOptions: {
        input: { index: resolve("src/preload/index.ts"), band: resolve("src/preload/band.ts") },
        output: { format: "cjs", entryFileNames: "[name].cjs" },
      },
    },
  },
  renderer: {
    resolve: { alias: { "@shared": resolve("src/shared") } },
    plugins: [react(), tailwindcss()],
    // La fenêtre d'Orion, et la bande du navigateur du Mac (band.html).
    build: { rollupOptions: { input: { index: resolve("src/renderer/index.html"), band: resolve("src/renderer/band.html") } } },
  },
});
