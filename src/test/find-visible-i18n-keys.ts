// Raw translation keys that reached the screen: the app draws `[ns.key]` for a key it cannot
// resolve (`parseMissingKeyHandler` in `src/i18n/config.ts`), e.g. "[registry.title]".
const VISIBLE_KEY = /\[[A-Za-z_][\w-]*(?:[.:][\w-]+)+\]/g;

/** Every raw `[ns.key]` found in the text of `root` (empty when the screen is clean). */
export function findVisibleI18nKeys(root: Element | Document = document): string[] {
  const text = (root instanceof Document ? root.body : root).textContent ?? "";
  return [...new Set(text.match(VISIBLE_KEY) ?? [])];
}
