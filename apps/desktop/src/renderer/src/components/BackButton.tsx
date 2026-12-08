import { ChevronLeft } from "lucide-react";

/** Sur iPhone, en haut à gauche d'une conversation ou des réglages : revenir à la liste. */
export function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button onClick={onClick} className="touch-target shrink-0 rounded-full text-accent" aria-label="Retour à la liste">
      <ChevronLeft size={26} strokeWidth={2.2} />
    </button>
  );
}
