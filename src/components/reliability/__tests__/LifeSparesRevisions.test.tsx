import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import enCommon from "@/i18n/en/common.json";
import enReliability from "@/i18n/locale-data/en/reliability.json";
import type { LifeDiagnostics, ReliabilityStudy } from "@/services/reliability-study-service";
import { mockInvoke } from "@/test/mocks/tauri";

import { LifeChecksCard } from "../study/LifeChecksCard";
import { SparesCard, sparesInput } from "../study/SparesCard";
import { StudyRevisionStepDialog, StudyRevisionsDialog } from "../study/StudyRevisionDialogs";

// Keys resolve against the real English catalogue: a missing key fails the test.
function lookup(catalog: unknown, key: string): string | undefined {
  const value = key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      catalog,
    );
  return typeof value === "string" ? value : undefined;
}
function translate(key: string, opts?: Record<string, unknown>): string {
  const value = lookup(enReliability, key);
  if (value == null) throw new Error(`missing reliability i18n key: ${key}`);
  return value.replace(/\{\{(\w+)\}\}/g, (_, n: string) => String(opts?.[n] ?? ""));
}
function translateCommon(key: string, opts?: Record<string, unknown>): string {
  const value = lookup(enCommon, key) ?? key;
  return value.replace(/\{\{(\w+)\}\}/g, (_, n: string) => String(opts?.[n] ?? ""));
}
vi.mock("react-i18next", () => ({
  useTranslation: (ns?: string) => ({
    t: ns === "reliability" ? translate : translateCommon,
    i18n: { language: "en", resolvedLanguage: "en" },
  }),
}));

const study = {
  id: 7,
  title: "P-101, P-102",
  revision_no: 2,
  revision_state: "draft",
  row_version: 5,
} as ReliabilityStudy;

beforeEach(() => {
  mockInvoke.mockReset();
});

describe("sparesInput", () => {
  it("turns the form into the engine input, and refuses what the engine refuses", () => {
    const form = {
      quantity: 4,
      mtbfHours: 2000,
      leadTimeHours: 720,
      servicePct: 95,
      currentStock: null,
    };
    expect(sparesInput(form)).toEqual({
      installed_quantity: 4,
      failure_rate_per_hour: 1 / 2000,
      lead_time_hours: 720,
      target_service_level: 0.95,
      current_stock: null,
    });
    expect(sparesInput({ ...form, quantity: 1.5 })).toBeNull();
    expect(sparesInput({ ...form, servicePct: 100 })).toBeNull();
    expect(sparesInput({ ...form, mtbfHours: 0 })).toBeNull();
    expect(sparesInput({ ...form, leadTimeHours: null })).toBeNull();
  });
});

describe("SparesCard", () => {
  it("sizes the stock from the study's mean life once the lead time and target are typed", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "compute_reliability_spares")
        return {
          mean_demand: 1.44,
          recommended_stock: 4,
          recommended_service_level: 0.9838,
          current_service_level: null,
          levels: [
            { stock: 0, service_level: 0.2369 },
            { stock: 4, service_level: 0.9838 },
          ],
        };
      throw new Error(`unexpected ${cmd}`);
    });
    render(<SparesCard assetCount={4} studyMeanLife={2000} />);
    expect(
      screen.getByText(
        "Enter the quantity, the mean time between failures, the lead time and the target level.",
      ),
    ).toBeInTheDocument();
    expect(mockInvoke).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/^Replenishment lead time \(h\)/), {
      target: { value: "720" },
    });
    fireEvent.change(screen.getByLabelText(/^Target service level \(%\)/), {
      target: { value: "95" },
    });

    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("compute_reliability_spares", {
        input: {
          installed_quantity: 4,
          failure_rate_per_hour: 1 / 2000,
          lead_time_hours: 720,
          target_service_level: 0.95,
          current_stock: null,
        },
      }),
    );
    expect(await screen.findByText("Recommended stock")).toBeInTheDocument();
    expect(screen.getByText("Service level by stock")).toBeInTheDocument();
  });
});

describe("SparesCard without the study fit", () => {
  it("uses the typed MTBF once the study's mean life is gone", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "compute_reliability_spares")
        return {
          mean_demand: 0.72,
          recommended_stock: 2,
          recommended_service_level: 0.963,
          current_service_level: null,
          levels: [{ stock: 2, service_level: 0.963 }],
        };
      throw new Error(`unexpected ${cmd}`);
    });
    const { rerender } = render(<SparesCard assetCount={2} studyMeanLife={2000} />);
    rerender(<SparesCard assetCount={2} studyMeanLife={null} />);
    fireEvent.change(screen.getByLabelText(/^Mean time between failures \(h\)/), {
      target: { value: "4000" },
    });
    fireEvent.change(screen.getByLabelText(/^Replenishment lead time \(h\)/), {
      target: { value: "720" },
    });
    fireEvent.change(screen.getByLabelText(/^Target service level \(%\)/), {
      target: { value: "95" },
    });
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("compute_reliability_spares", {
        input: expect.objectContaining({ installed_quantity: 2, failure_rate_per_hour: 1 / 4000 }),
      }),
    );
  });
});

const diagnostics: LifeDiagnostics = {
  goodness_of_fit: {
    anderson_darling: {
      statistic: 1.2,
      modified: null,
      critical_5pct: null,
      p_value: 0.01,
      replicates: 1000,
      verdict: "rejected",
    },
    exponential: {
      statistic: 9.1,
      p_value: 0.002,
      beta_differs_from_one: true,
      log_likelihood_weibull: -80.2,
      log_likelihood_exponential: -84.8,
      aic_weibull: 164.4,
      aic_exponential: 171.6,
      exponential_rate: 0.0005,
      exponential_mean: 2000,
    },
  },
  trend: {
    systems: 2,
    failures: 9,
    total_time: 17_520,
    common_end: true,
    laplace: { statistic: 2.3, p_value: 0.021, degrees_of_freedom: null },
    mil_hdbk_189: { statistic: 8.1, p_value: 0.03, degrees_of_freedom: 18 },
    verdict: "deteriorating",
    crow_amsaa: {
      beta_mle: 1.6,
      beta_unbiased: 1.4,
      lambda: 0.0001,
      confidence: 0.9,
      beta_lower: 1.1,
      beta_upper: 2.2,
      bounds_method: "chi_square",
      current_mtbf: 1200,
      current_mtbf_lower: null,
      current_mtbf_upper: null,
      reference_time: 8760,
    },
  },
  renewal_doubtful: true,
  competing_sensitivity: {
    alternative: "suspend",
    n_failures: 9,
    n_suspensions: 3,
    beta: 1.3,
    eta: 4100,
  },
};

describe("LifeChecksCard", () => {
  it("shows the fit, constant-rate, trend and renewal verdicts of the study", async () => {
    mockInvoke.mockImplementation(async (cmd: string, args: unknown) => {
      if (cmd === "get_reliability_study_life_diagnostics") {
        expect(args).toEqual({ studyId: 7 });
        return diagnostics;
      }
      throw new Error(`unexpected ${cmd}`);
    });
    render(<LifeChecksCard studyId={7} datasetVersion="v1" />);
    expect(
      await screen.findByText("The Weibull law does not fit the records well"),
    ).toBeInTheDocument();
    expect(screen.getByText("The failure rate changes with age (β ≠ 1)")).toBeInTheDocument();
    expect(screen.getByText("Failures are becoming more frequent")).toBeInTheDocument();
    expect(
      screen.getByText("Repairs may not restore the items to as good as new"),
    ).toBeInTheDocument();
    expect(screen.getByText("preferred (lower AIC)")).toBeInTheDocument();
    expect(screen.getByText(/counted as suspensions/)).toBeInTheDocument();
  });

  it("says when the checks could not be run", async () => {
    mockInvoke.mockRejectedValue(new Error("boom"));
    render(<LifeChecksCard studyId={7} datasetVersion="v1" />);
    expect(await screen.findByText("The checks could not be run")).toBeInTheDocument();
  });
});

const revision = {
  id: 31,
  study_id: 7,
  revision_no: 1,
  report_schema_version: 1,
  report_sha256: "ab".repeat(32),
  digest_ok: null,
  validated_by_id: 3,
  validated_by_name: "Reliability engineer",
  validated_at: "2026-11-02T10:00:00Z",
  validation_note: "Interval approved by the plant manager",
};

describe("Study revisions", () => {
  it("validates the draft with its note against the row version, then reloads", async () => {
    const onDone = vi.fn();
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "validate_reliability_study") return { ...revision, revision_no: 2 };
      throw new Error(`unexpected ${cmd}`);
    });
    render(
      <StudyRevisionStepDialog
        open
        onOpenChange={() => {}}
        study={study}
        mode="validate"
        onDone={onDone}
      />,
    );
    expect(screen.getByText("Validate revision 2")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Validation note/), {
      target: { value: "  Reviewed with operations  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Validate" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(mockInvoke).toHaveBeenCalledWith("validate_reliability_study", {
      studyId: 7,
      expectedRowVersion: 5,
      note: "Reviewed with operations",
    });
  });

  it("lists validated revisions and checks one on request", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_reliability_study_revisions") return [revision];
      if (cmd === "get_reliability_study_revision")
        return { revision: { ...revision, digest_ok: true }, report_json: "{}" };
      if (cmd === "check_reliability_study_revision") return false;
      throw new Error(`unexpected ${cmd}`);
    });
    render(<StudyRevisionsDialog open onOpenChange={() => {}} study={study} />);
    expect(await screen.findByText("Interval approved by the plant manager")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    expect(
      await screen.findByText("Report intact · the study has changed since"),
    ).toBeInTheDocument();
    expect(mockInvoke).toHaveBeenCalledWith("check_reliability_study_revision", {
      revisionId: 31,
    });
  });
});
