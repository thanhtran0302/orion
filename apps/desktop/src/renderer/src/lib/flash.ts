/**
 * Revenir à un message de la conversation affichée : il défile au centre et s'éclaire un instant (classe `flash`,
 * styles.css). Depuis une citation (`ReplyQuote`, Reply.tsx), ou depuis la bibliothèque d'un agent (« Ouvrir la
 * conversation à cet endroit »), qui ouvre d'abord la conversation.
 */

/** Le message est affiché : il défile au centre et s'éclaire. Faux s'il n'est pas (encore) là. */
export function flashMessage(messageId: string, behavior: ScrollBehavior = "smooth"): boolean {
  const message = document.getElementById(`message-${messageId}`);
  if (!message) return false;
  message.scrollIntoView({ block: "center", behavior });
  message.classList.remove("flash");
  requestAnimationFrame(() => message.classList.add("flash"));
  return true;
}

/**
 * Le même, pour une conversation qui s'ouvre : on attend que le message soit affiché (2 s au plus), après que la
 * conversation est descendue tout en bas (ChatView le fait à son arrivée).
 */
export function flashWhenShown(messageId: string, timeout = 2000): void {
  const until = Date.now() + timeout;
  const attempt = () => {
    if (document.getElementById(`message-${messageId}`)) {
      // Une image après : ChatView a fini de descendre au dernier message.
      requestAnimationFrame(() => requestAnimationFrame(() => flashMessage(messageId, "auto")));
      return;
    }
    if (Date.now() < until) window.setTimeout(attempt, 60);
  };
  attempt();
}
