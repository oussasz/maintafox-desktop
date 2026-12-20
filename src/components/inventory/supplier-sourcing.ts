/**
 * Presentation helpers shared by the supplier sourcing sections
 * (article sources list, comparison card, scorecard).
 */

import type { Tone } from "@/design-system/tone";
import type { SupplierArticleSource } from "@shared/ipc-types";

export type RiskLevel = "LOW" | "MEDIUM" | "HIGH";

export const SUPPLIER_CONTACT_ROLES = ["PURCHASING", "SALES", "TECHNICAL"] as const;

export type SupplierContactRole = (typeof SUPPLIER_CONTACT_ROLES)[number];

const RISK_RANK: Record<RiskLevel, number> = { LOW: 0, MEDIUM: 1, HIGH: 2 };

/** Normalizes a backend risk string; unknown / missing values yield `null`. */
export function normalizeRiskLevel(value: string | null | undefined): RiskLevel | null {
  if (!value) return null;
  const upper = value.toUpperCase();
  return upper in RISK_RANK ? (upper as RiskLevel) : null;
}

/** Tone of a supplier risk level (voyant): high = red, medium = amber, low / unknown = grey. */
export function riskTone(value: string | null | undefined): Tone {
  switch (normalizeRiskLevel(value)) {
    case "HIGH":
      return "danger";
    case "MEDIUM":
      return "warning";
    default:
      return "neutral";
  }
}

/** Level bars of a supplier risk (a graded severity, so it reads as a level): 3 high, 2 medium, 1 low. */
export function riskLevelBars(value: string | null | undefined): 1 | 2 | 3 {
  switch (normalizeRiskLevel(value)) {
    case "HIGH":
      return 3;
    case "MEDIUM":
      return 2;
    default:
      return 1;
  }
}

/** Effective unit price used for comparison: actual last price, else the negotiated hint. */
export function effectiveUnitPrice(source: SupplierArticleSource): number | null {
  return source.last_price ?? source.unit_price_hint;
}

export interface SourceRating {
  sourceId: number;
  /** 1–5 stars; higher is better. Relative to the other suppliers of the same article. */
  stars: number;
  /** Position among the candidates (1 = best) on each criterion; null when the value is unknown. */
  priceRank: number | null;
  leadRank: number | null;
  riskRank: number | null;
}

/**
 * Composite rating from the ranks of price, lead time and risk across the
 * candidate set. Sources missing a criterion rank last for that criterion, so a
 * fully-unknown supplier never outranks one with real data.
 *
 * Ranks are averaged then mapped onto 1–5 stars, best candidate always 5.
 */
export function computeCompositeRatings(sources: SupplierArticleSource[]): SourceRating[] {
  if (sources.length === 0) return [];

  const rankBy = (score: (s: SupplierArticleSource) => number | null): Map<number, number> => {
    const known = sources
      .map((s) => ({ id: s.id, value: score(s) }))
      .filter((entry): entry is { id: number; value: number } => entry.value != null)
      .sort((a, b) => a.value - b.value);

    const ranks = new Map<number, number>();
    known.forEach((entry, index) => ranks.set(entry.id, index));
    // Unknown values rank behind every known one.
    sources.forEach((s) => {
      if (!ranks.has(s.id)) ranks.set(s.id, known.length);
    });
    return ranks;
  };

  const knownRank = (score: (s: SupplierArticleSource) => number | null) => {
    const ranks = rankBy(score);
    return (s: SupplierArticleSource) => (score(s) == null ? null : (ranks.get(s.id) ?? 0) + 1);
  };
  const priceRankOf = knownRank(effectiveUnitPrice);
  const leadRankOf = knownRank((s) => s.lead_time_days);
  const riskRankOf = knownRank((s) => {
    const risk = normalizeRiskLevel(s.risk_level);
    return risk == null ? null : RISK_RANK[risk];
  });

  const priceRanks = rankBy(effectiveUnitPrice);
  const leadRanks = rankBy((s) => s.lead_time_days);
  const riskRanks = rankBy((s) => {
    const risk = normalizeRiskLevel(s.risk_level);
    return risk == null ? null : RISK_RANK[risk];
  });

  const scores = sources.map((s) => ({
    sourceId: s.id,
    score:
      ((priceRanks.get(s.id) ?? 0) + (leadRanks.get(s.id) ?? 0) + (riskRanks.get(s.id) ?? 0)) / 3,
  }));

  const best = Math.min(...scores.map((s) => s.score));
  const worst = Math.max(...scores.map((s) => s.score));
  const span = worst - best;

  const byId = new Map(sources.map((s) => [s.id, s]));
  return scores.map(({ sourceId, score }) => {
    const source = byId.get(sourceId) as SupplierArticleSource;
    return {
      sourceId,
      // No spread between candidates → they are equally rated.
      stars: span === 0 ? 5 : Math.max(1, Math.round(5 - ((score - best) / span) * 4)),
      priceRank: priceRankOf(source),
      leadRank: leadRankOf(source),
      riskRank: riskRankOf(source),
    };
  });
}
