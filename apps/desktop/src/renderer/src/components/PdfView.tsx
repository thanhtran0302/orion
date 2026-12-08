import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import pdfWorker from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

/** Au plus autant de pages dans l'aperçu : au-delà, on télécharge le document. */
const MAX_PAGES = 40;

/**
 * Les pages d'un PDF, l'une sous l'autre, à la largeur de l'aperçu (pdf.js, la même bibliothèque que pour en tirer le
 * texte). Même rendu sur Mac et sur iOS ; rien n'est envoyé ailleurs.
 */
export function PdfView({ data }: { data: Uint8Array }) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; pages?: number }>({ status: "loading" });

  useEffect(() => {
    const target = box.current;
    if (!target) return;
    let cancelled = false;
    let destroy: (() => void) | undefined;
    target.replaceChildren();
    void (async () => {
      const { getDocument, GlobalWorkerOptions } = await import("pdfjs-dist/legacy/build/pdf.mjs");
      GlobalWorkerOptions.workerSrc = pdfWorker;
      // pdf.js garde le tableau pour son worker : une copie, pour pouvoir redessiner.
      const task = getDocument({ data: data.slice() });
      destroy = () => void task.destroy();
      const pdf = await task.promise;
      const width = target.clientWidth || 600;
      for (let i = 1; i <= Math.min(pdf.numPages, MAX_PAGES) && !cancelled; i++) {
        const page = await pdf.getPage(i);
        const scale = (width / page.getViewport({ scale: 1 }).width) * Math.min(2, window.devicePixelRatio || 1);
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.className = "w-full rounded-lg bg-white shadow-soft";
        canvas.setAttribute("aria-label", `Page ${i}`);
        await page.render({ canvas, viewport }).promise;
        if (cancelled) return;
        target.appendChild(canvas);
        if (i === 1) setState({ status: "ready", pages: pdf.numPages });
      }
    })().catch(() => !cancelled && setState({ status: "error" }));
    return () => {
      cancelled = true;
      destroy?.();
    };
  }, [data]);

  return (
    <div>
      {state.status === "loading" && (
        <p className="flex items-center justify-center gap-2 py-10 text-[13px] text-muted">
          <Loader2 size={15} className="animate-spin" /> Ouverture du document…
        </p>
      )}
      {state.status === "error" && <p className="py-10 text-center text-[13px] text-muted">Ce PDF ne s'ouvre pas ici. Télécharge-le pour le voir.</p>}
      <div ref={box} className="space-y-3" />
      {state.pages !== undefined && state.pages > MAX_PAGES && (
        <p className="pt-3 text-center text-[12px] text-muted">
          Les {MAX_PAGES} premières pages sur {state.pages}. Télécharge le document pour tout voir.
        </p>
      )}
    </div>
  );
}
