// Labels of the plant's lists on the phone: Arabic on an Arabic screen when the plant (or the
// product's starter label) gives one, otherwise the French label, never a code.

import { describe, expect, it } from "vitest";

import {
  listLabel,
  permitTypeText,
  urgencyLevelText,
  woTypeText,
  woUrgencyText,
} from "../lib/list-labels";

const t = (key: string) => `t(${key})`;

describe("list labels on the phone", () => {
  it("shows the Arabic label on an Arabic screen and the French one otherwise", () => {
    expect(listLabel("ar", "Urgent", " عاجل ")).toBe("عاجل");
    expect(listLabel("fr", "Urgent", "عاجل")).toBe("Urgent");
    expect(listLabel("en", "Urgent", "عاجل")).toBe("Urgent");
    // None, or empty: French.
    expect(listLabel("ar", "Urgent", null)).toBe("Urgent");
    expect(listLabel("ar", "Urgent", "  ")).toBe("Urgent");
  });

  it("names a work order's urgency and type, or nothing when it has none", () => {
    const wo = {
      urgency_label: "Urgent",
      urgency_label_ar: "عاجل",
      type_label: "Dépannage d'urgence",
      type_label_ar: "إصلاح طارئ",
    };
    expect(woUrgencyText(wo, "ar")).toBe("عاجل");
    expect(woTypeText(wo, "ar")).toBe("إصلاح طارئ");
    expect(woTypeText(wo, "fr")).toBe("Dépannage d'urgence");
    expect(woUrgencyText({ urgency_label: null, urgency_label_ar: "عاجل" }, "ar")).toBeNull();
    expect(woTypeText({ type_label: "Corrective" }, "ar")).toBe("Corrective");
  });

  it("names an urgency level in English, Arabic or French", () => {
    const level = { label_fr: "Haute", label_en: "High", label_ar: "مرتفع" };
    expect(urgencyLevelText(level, "en")).toBe("High");
    expect(urgencyLevelText(level, "ar")).toBe("مرتفع");
    expect(urgencyLevelText(level, "fr")).toBe("Haute");
    expect(urgencyLevelText({ ...level, label_ar: null }, "ar")).toBe("Haute");
  });

  it("names a permit type by its Arabic name, a shipped type by its translation, else as stored", () => {
    const plant = {
      permit_type_code: "tank_work",
      permit_type_name: "Travaux sur réservoir",
      permit_type_name_ar: "أعمال على الخزانات",
    };
    expect(permitTypeText(plant, "ar", t)).toBe("أعمال على الخزانات");
    expect(permitTypeText(plant, "fr", t)).toBe("Travaux sur réservoir");
    expect(permitTypeText({ ...plant, permit_type_name_ar: null }, "ar", t)).toBe(
      "Travaux sur réservoir",
    );
    // A shipped type still under its seeded name: translated, in every language.
    const shipped = { permit_type_code: "hot_work", permit_type_name: "Hot work" };
    expect(permitTypeText(shipped, "fr", t)).toBe("t(wo.shippedPermit.hot_work)");
    expect(permitTypeText(shipped, "ar", t)).toBe("t(wo.shippedPermit.hot_work)");
    // Renamed by the plant: its own name; an Arabic name still wins on an Arabic screen.
    const renamed = { permit_type_code: "hot_work", permit_type_name: "Permis feu" };
    expect(permitTypeText(renamed, "fr", t)).toBe("Permis feu");
    expect(permitTypeText({ ...renamed, permit_type_name_ar: "رخصة نار" }, "ar", t)).toBe(
      "رخصة نار",
    );
  });
});
