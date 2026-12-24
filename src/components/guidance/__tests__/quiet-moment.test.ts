import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { acquireBlockingGate } from "@/lib/blocking-gate";

import {
  forgetTyping,
  isInterrupted,
  isQuietMoment,
  isSafetyNoticeShown,
  OWN_WINDOW,
  watchTyping,
} from "../quiet-moment";

let stop: () => void;
beforeEach(() => {
  stop = watchTyping();
});
afterEach(() => {
  stop();
  forgetTyping();
  document.body.innerHTML = "";
});

function type(selector: string) {
  document.querySelector(selector)?.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("the right moment", () => {
  it("is quiet on a page at rest", () => {
    document.body.innerHTML = "<main><h1>Équipements</h1><input id='name'></main>";
    expect(isQuietMoment()).toBe(true);
    expect(isInterrupted()).toBe(false);
  });

  it.each([
    ["a safety notice", "<section data-testid='safety-rule-notices'></section>"],
    ["a dialog", "<div role='dialog'></div>"],
    ["an alert", "<div role='alertdialog'></div>"],
    ["an open menu", "<div role='menu'></div>"],
  ])("is not quiet with %s", (_name, html) => {
    document.body.innerHTML = html;
    expect(isQuietMoment()).toBe(false);
  });

  it("is not quiet under a blocking screen", () => {
    const release = acquireBlockingGate();
    expect(isQuietMoment()).toBe(false);
    release();
    expect(isQuietMoment()).toBe(true);
  });

  it("never opens over something typed, until another page is open; a search does not count", () => {
    document.body.innerHTML = "<input id='q' type='search'><textarea id='note'></textarea>";
    type("#q");
    expect(isQuietMoment()).toBe(true);
    type("#note");
    expect(isQuietMoment()).toBe(false);
    forgetTyping();
    expect(isQuietMoment()).toBe(true);
  });

  it("gives way to a safety notice or another window, not to its own", () => {
    document.body.innerHTML = `<div role="dialog" ${OWN_WINDOW}></div>`;
    expect(isInterrupted()).toBe(false);
    document.body.innerHTML += "<div role='alertdialog'></div>";
    expect(isInterrupted()).toBe(true);
    document.body.innerHTML = "<section data-testid='safety-rule-notices'></section>";
    expect(isInterrupted()).toBe(true);
    expect(isSafetyNoticeShown()).toBe(true);
  });
});
