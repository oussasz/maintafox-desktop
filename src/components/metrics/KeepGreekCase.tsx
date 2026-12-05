/**
 * KeepGreekCase — renders a label that is shown in capitals (`uppercase`) without turning its
 * Greek symbols into capitals: an uppercase β, η or ρ reads as the Latin B, H or P. Each run of
 * Greek characters (U+0370–U+03FF) is wrapped in a `normal-case` span; the rest is unchanged.
 */
const GREEK_RUN = /([Ͱ-Ͽ]+)/;

export function KeepGreekCase({ text }: { text: string }) {
  if (!GREEK_RUN.test(text)) return <>{text}</>;
  return (
    <>
      {text.split(GREEK_RUN).map((part, i) =>
        // split() with a capture group puts the Greek runs at the odd indices.
        i % 2 === 1 ? (
          <span key={i} className="normal-case">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}
