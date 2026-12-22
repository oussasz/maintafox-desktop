import { Fragment, type ReactNode } from "react";

import type { MobileT } from "../i18n";

/** Marks a value's place in the translated sentence; never part of a translation or a name. */
const MARK = "\u{F8FF}";

/** A value set apart from the sentence around it (Unicode isolate), for plain-string texts. */
export function isolate(value: string): string {
  return `\u{2068}${value}\u{2069}`;
}

/**
 * A translated sentence whose interpolated values (names of people, sites, equipment: often Latin
 * inside an Arabic sentence) are each isolated in a `<bdi>`, so the sentence keeps its own order
 * around them. Without it, "هاتف {{person}} — {{site}}" read as one Latin run
 * ("Administrateur Test — Essai terrain هاتف"), and the dash moved next to the Arabic at a line
 * break (phone walk 2026-12-04).
 */
export function isolatedT(t: MobileT, key: string, values: Record<string, string>): ReactNode {
  const names = Object.keys(values);
  const placeholders = Object.fromEntries(names.map((name, i) => [name, `${MARK}${i}${MARK}`]));
  const parts = t(key, placeholders).split(MARK);
  // Odd parts are value indexes; even parts are the sentence's own text.
  return parts.map((part, i) => {
    if (i % 2 === 0) return part ? <Fragment key={i}>{part}</Fragment> : null;
    const name = names[Number(part)];
    return name === undefined ? null : <bdi key={i}>{values[name]}</bdi>;
  });
}
