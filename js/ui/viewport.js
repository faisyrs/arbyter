// The page never scrolls: the table fills the window, and html/body have overflow hidden. A browser can still scroll
// it, to show a field that takes focus as a menu or dialog opens or closes, or when a phone keyboard comes and goes,
// and then there is no way back: the top bar stays off screen. pinPage puts the page back at the top whenever it has
// moved and nobody is typing in a field (while typing, the browser may keep the field above the keyboard).

const TYPING = new Set(["text", "search", "email", "number", "password", "tel", "url"]);
const typing = (a) => !!a && (a.isContentEditable || a.tagName === "TEXTAREA" || (a.tagName === "INPUT" && TYPING.has(String(a.type || "text").toLowerCase())));

export function pinPage({ win = window, doc = document } = {}) {
  const later = (fn) => (win.setTimeout || setTimeout)(fn, 60);
  const unscroll = () => {
    if (typing(doc.activeElement)) return;
    if (win.scrollY) win.scrollTo(0, 0);
    for (const e of [doc.scrollingElement, doc.documentElement, doc.body]) if (e && e.scrollTop) e.scrollTop = 0;
  };
  win.addEventListener("scroll", unscroll, { passive: true });
  doc.addEventListener("focusout", () => later(unscroll)); // a field closing (and its keyboard with it)
  win.visualViewport?.addEventListener("resize", () => later(unscroll)); // the keyboard going away
  return unscroll;
}
