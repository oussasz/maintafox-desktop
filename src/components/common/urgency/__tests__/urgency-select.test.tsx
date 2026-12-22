import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { UrgencySelect } from "@/components/common/urgency/UrgencySelect";
import { useUrgencyScaleStore } from "@/stores/urgency-scale-store";
import type { UrgencyLevel } from "@shared/ipc-types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "fr" } }),
}));

const HIGH = {
  id: 1,
  code: "high",
  rank: 3,
  label_fr: "Haute",
  label_en: "High",
  response_target_hours: 4,
  completion_target_hours: 24,
} as UrgencyLevel;

describe("UrgencySelect", () => {
  it("names only the level in the closed field, with its response times under it", () => {
    useUrgencyScaleStore.setState({ levels: [HIGH], loaded: true, loading: false, error: null });
    render(<UrgencySelect value="high" onChange={vi.fn()} />);
    expect(screen.getByRole("combobox").textContent).toBe("Haute");
    expect(screen.getByText("urgency.targetsShort")).toBeInTheDocument();
  });
});
