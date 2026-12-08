import { useContext, useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toShow, type Release } from "@shared/changelog";
import { markSeen, onOpenWhatsNew, RELEASES, seenVersion } from "../lib/whatsNew";
import { Modal, ModalClose } from "./Modal";

const plugins = [remarkGfm];
/** Toutes les versions : les dix dernières d'abord, le reste sur demande. */
const FIRST = 10;

type Shown = { releases: Release[]; all: boolean };

/**
 * « Quoi de neuf » (CHANGELOG.md) : une fois après une mise à jour, ce qui est arrivé depuis la dernière version vue
 * sur cet appareil ; depuis Réglages, toutes les versions. La première fois, seulement la dernière, et rien sur une
 * première installation (aucune conversation).
 */
export function WhatsNewHost() {
  const [shown, setShown] = useState<Shown | null>(null);
  const [more, setMore] = useState(false);
  const checked = useRef(false);

  useEffect(() => {
    if (checked.current) return;
    checked.current = true;
    // Un peu après le lancement : la liste et la page d'accueil se sont posées.
    const timer = setTimeout(() => {
      void window.orion.conversations.list().then(
        (summaries) => {
          const releases = toShow(RELEASES, seenVersion(), summaries.length > 0);
          if (releases.length) setShown((s) => s ?? { releases, all: false });
          else markSeen();
        },
        () => {},
      );
    }, 1500);
    return () => clearTimeout(timer);
  }, []);

  useEffect(
    () =>
      onOpenWhatsNew(() => {
        setMore(false);
        setShown({ releases: RELEASES, all: true });
      }),
    [],
  );

  if (!shown) return null;
  const close = () => {
    markSeen();
    setShown(null);
  };
  const single = !shown.all && shown.releases.length === 1 ? shown.releases[0] : null;
  const subtitle = shown.all
    ? "Chaque version d'Orion, la plus récente en premier."
    : single
      ? `Orion ${single.version}${single.date ? ` · ${single.date}` : ""}`
      : `${shown.releases.length} versions depuis ta dernière visite.`;
  const releases = shown.all && !more ? shown.releases.slice(0, FIRST) : shown.releases;

  return (
    <Modal title="Quoi de neuf" subtitle={subtitle} onClose={close} width="max-w-lg">
      <div className="mt-4 space-y-5">
        {releases.map((release) => (
          <section key={release.version}>
            {!single && (
              <h3 className="text-[13px] font-semibold">
                Version {release.version}
                {release.date && <span className="font-normal text-muted"> · {release.date}</span>}
              </h3>
            )}
            <div className="md selectable mt-1 text-[13px] leading-relaxed">
              <Markdown remarkPlugins={plugins}>{release.notes}</Markdown>
            </div>
          </section>
        ))}
        {shown.all && !more && shown.releases.length > FIRST && (
          <button onClick={() => setMore(true)} className="rounded-full px-1 text-[13px] font-medium text-accent hover:underline">
            Versions plus anciennes
          </button>
        )}
      </div>
      <Done onDone={close} />
    </Modal>
  );
}

/** Sur iPhone, la feuille descend d'abord (`ModalClose`), comme avec sa croix. */
function Done({ onDone }: { onDone: () => void }) {
  const close = useContext(ModalClose) ?? onDone;
  return (
    <div className="mt-6 flex justify-end">
      <button onClick={close} className="send-button rounded-full px-4 py-2 text-[13px] font-medium">
        C'est noté
      </button>
    </div>
  );
}
