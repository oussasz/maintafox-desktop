import { describe, expect, it } from "vitest";

import enAuth from "@/i18n/en/auth.json";
import frAuth from "@/i18n/fr/auth.json";

// The session policy sets how long a confirmed identity lasts (1 to 30 minutes, 15 by default),
// so the dialog's note cannot state a duration.
describe("identity dialog note", () => {
  it.each([
    ["fr", frAuth.stepUp.windowNote],
    ["en", enAuth.stepUp.windowNote],
  ])("names no duration (%s)", (_language, note) => {
    expect(note).not.toMatch(/\d/);
    expect(note.trim()).not.toBe("");
  });
});
