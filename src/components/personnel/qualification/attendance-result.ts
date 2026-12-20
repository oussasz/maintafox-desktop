/**
 * What recording a training result does for one attendee: a score outside 0–100 is refused, a
 * score below the pass mark cannot be recorded as passed (it is recorded as failed, after the
 * user is told), and passing a session that issues a certification is confirmed first.
 */

export type AttendanceDecision =
  | { action: "invalid" }
  | { action: "record"; score: number | null }
  /** Wait for the user's confirmation, then record `status` (a "passed" turned into "failed" when `demoted`). */
  | { action: "confirm"; status: string; demoted: boolean; score: number | null };

/** The score typed in the field: empty is "no score", anything else a number (dot decimal; a comma is refused). */
export function parseAttendanceScore(raw: string): number | null {
  return raw.trim() === "" ? null : Number(raw);
}

export function isValidAttendanceScore(score: number | null): boolean {
  return score == null || (Number.isFinite(score) && score >= 0 && score <= 100);
}

export function decideAttendanceResult(input: {
  status: string;
  rawScore: string;
  passMark: number;
  issuesCertification: boolean;
}): AttendanceDecision {
  const score = parseAttendanceScore(input.rawScore);
  if (!isValidAttendanceScore(score)) return { action: "invalid" };
  if (input.status === "passed" && score != null && score < input.passMark) {
    return { action: "confirm", status: "failed", demoted: true, score };
  }
  if (input.status === "passed" && input.issuesCertification) {
    return { action: "confirm", status: "passed", demoted: false, score };
  }
  return { action: "record", score };
}
