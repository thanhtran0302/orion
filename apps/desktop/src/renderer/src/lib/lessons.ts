import { useEffect, useState } from "react";
import type { Lesson } from "@shared/types";

const orion = window.orion;

/**
 * Le carnet d'erreurs des agents (main/lessons.ts), suivi en direct. `available` : le serveur en tient un (Orion Sync
 * 0.38.0).
 */
export function useLessons(): { list: Lesson[]; available: boolean } {
  const [list, setList] = useState<Lesson[]>([]);
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let live = true;
    const reread = () => void orion.lessons.available().then((a) => live && setAvailable(a));
    void orion.lessons.list().then((l) => live && setList(l));
    reread();
    const off = orion.onLessons((l) => {
      setList(l);
      reread();
    });
    return () => {
      live = false;
      off();
    };
  }, []);
  return { list, available };
}

export { lessonKey } from "@shared/lessons";
