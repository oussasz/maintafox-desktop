// Raw translation keys that reached the screen: the app draws `[ns.key]` for a key it cannot
// resolve (`parseMissingKeyHandler` in `src/i18n/config.ts`), e.g. "[registry.title]".
export const VISIBLE_KEY = /\[[A-Za-z_][\w-]*(?:[.:][\w-]+)+\]/g;

/** Every distinct raw `[ns.key]` found in `text` (empty when it is clean). */
export function findKeysInText(text: string): string[] {
  return [...new Set(text.match(VISIBLE_KEY) ?? [])];
}
