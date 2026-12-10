// Raw translation keys that reached the screen: the app draws `[ns.key]` for a key it cannot
// resolve (`parseMissingKeyHandler` in `src/i18n/config.ts`), e.g. "[registry.title]".
import { findKeysInText } from "@/i18n/visible-keys";

/** Every raw `[ns.key]` found in the text of `root` (empty when the screen is clean). */
export function findVisibleI18nKeys(root: Element | Document = document): string[] {
  return findKeysInText((root instanceof Document ? root.body : root).textContent ?? "");
}
