import { useState } from "react";
import { Check, GraduationCap } from "lucide-react";

/** « Apprendre ceci » (shared/skills.ts) : son icône et son nom, dans les actions d'une réponse et dans ses menus. */
export const LEARN_ICON = GraduationCap;
export const LEARN_LABEL = "Apprendre ceci";

/**
 * À côté d'une réponse aboutie, au survol : l'agent écrira la méthode qu'il vient de suivre, en carte à accepter. La
 * coche dit que la demande est partie.
 */
export function LearnButton({ onLearn, className }: { onLearn: () => void; className: string }) {
  const [sent, setSent] = useState(false);
  return (
    <button
      onClick={() => {
        if (sent) return;
        onLearn();
        setSent(true);
        setTimeout(() => setSent(false), 2500);
      }}
      className={className}
      aria-label={sent ? "Demandé : il écrit la méthode" : "Apprendre ceci : il écrit la méthode qu'il a suivie, pour la refaire"}
      title={sent ? "Demandé" : LEARN_LABEL}
    >
      {sent ? <Check size={15} /> : <GraduationCap size={15} />}
    </button>
  );
}
