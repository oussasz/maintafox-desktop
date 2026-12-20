import { describe, expect, it } from "vitest";

import {
  decideAttendanceResult,
  isValidAttendanceScore,
  parseAttendanceScore,
} from "../attendance-result";

const base = { passMark: 70, issuesCertification: false };

describe("attendance result decision", () => {
  it("reads an empty field as no score", () => {
    expect(parseAttendanceScore("  ")).toBeNull();
    expect(parseAttendanceScore("85")).toBe(85);
  });

  it("accepts scores from 0 to 100 only", () => {
    expect(isValidAttendanceScore(null)).toBe(true);
    expect(isValidAttendanceScore(0)).toBe(true);
    expect(isValidAttendanceScore(100)).toBe(true);
    expect(isValidAttendanceScore(101)).toBe(false);
    expect(isValidAttendanceScore(-1)).toBe(false);
    expect(isValidAttendanceScore(Number.NaN)).toBe(false);
  });

  it("refuses an invalid score", () => {
    expect(decideAttendanceResult({ ...base, status: "attended", rawScore: "abc" })).toEqual({
      action: "invalid",
    });
  });

  it("records a plain result at once", () => {
    expect(decideAttendanceResult({ ...base, status: "attended", rawScore: "" })).toEqual({
      action: "record",
      score: null,
    });
    expect(decideAttendanceResult({ ...base, status: "failed", rawScore: "10" })).toEqual({
      action: "record",
      score: 10,
    });
  });

  it("turns a passed below the pass mark into a confirmed failed", () => {
    expect(
      decideAttendanceResult({
        ...base,
        issuesCertification: true,
        status: "passed",
        rawScore: "50",
      }),
    ).toEqual({ action: "confirm", status: "failed", demoted: true, score: 50 });
  });

  it("asks before a pass issues a certification, not otherwise", () => {
    expect(
      decideAttendanceResult({
        ...base,
        issuesCertification: true,
        status: "passed",
        rawScore: "90",
      }),
    ).toEqual({ action: "confirm", status: "passed", demoted: false, score: 90 });
    expect(decideAttendanceResult({ ...base, status: "passed", rawScore: "90" })).toEqual({
      action: "record",
      score: 90,
    });
  });
});
