import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  EMPTY_PERSON,
  guidancePersonKey,
  readPerson,
  resetGuidanceMemoryForTests,
  writePerson,
} from "../guidance-memory";

const A = guidancePersonKey("plant-1", 1);
const B = guidancePersonKey("plant-1", 2);

beforeEach(resetGuidanceMemoryForTests);
afterEach(() => vi.restoreAllMocks());

describe("guidance memory", () => {
  it("keeps what each person saw apart", () => {
    const paused = { equipment: { status: "paused" as const, stop: "criticality" } };
    writePerson(A, (p) => ({ ...p, welcomed: true, steps: "hidden", alone: true }));
    writePerson(A, (p) => ({ ...p, tours: paused }));
    expect(readPerson(A)).toEqual({ welcomed: true, steps: "hidden", alone: true, tours: paused });
    expect(readPerson(B)).toEqual(EMPTY_PERSON);
    expect(readPerson(guidancePersonKey("plant-2", 1))).toEqual(EMPTY_PERSON);
  });

  it("starts again from nothing when what was kept is unreadable", () => {
    window.localStorage.setItem("maintafox.guidance", "{broken");
    expect(readPerson(A)).toEqual(EMPTY_PERSON);
    writePerson(A, (p) => ({ ...p, welcomed: true }));
    expect(readPerson(A).welcomed).toBe(true);
  });

  it("ignores damaged entries and keeps the good ones", () => {
    const tours = { pm: { status: "done" }, wo: { status: "odd" }, di: 4 };
    window.localStorage.setItem(
      "maintafox.guidance",
      JSON.stringify({ people: { [A]: { welcomed: true, steps: "elsewhere", tours } } }),
    );
    expect(readPerson(A)).toEqual({
      ...EMPTY_PERSON,
      welcomed: true,
      tours: { pm: { status: "done", stop: null } },
    });
  });

  it("still remembers within the window when the computer refuses to keep it", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    writePerson(A, (p) => ({ ...p, welcomed: true }));
    writePerson(B, (p) => ({ ...p, alone: true }));
    expect(readPerson(A).welcomed).toBe(true);
    expect(readPerson(B).alone).toBe(true);
  });
});
