// DESIGN PREVIEW ONLY (mobile-preview.html, `vite --config vite.mobile-preview.config.ts`; never built into the app):
// every screen of the field app, real screens on a stand-in engine with sample data, and the
// screens of features not built yet as labelled mockups. Pick one with the URL hash:
//   /mobile-preview.html#s=wo-list&lang=ar&theme=dark

import { AlertTriangle, ClipboardList, ScanLine, Settings } from "lucide-react";
import React, { type ReactNode } from "react";
import ReactDOM from "react-dom/client";
import { I18nextProvider } from "react-i18next";

import { MobileApp } from "../MobileApp";
import { AppPinMockup } from "../field/AppPin";
import { ScanEquipmentMockup } from "../field/ScanEquipment";
import { type MobileLanguage, createMobileI18n, isMobileLanguage, useMobileT } from "../i18n";
import { applyAppearance } from "../lib/appearance";
import { TabBar } from "../ui/kit";
import "../mobile.css";

import { SCENARIO_ANSWERS, installFakeEngine, signedInAnswers } from "./fake-engine";
import { SAMPLE_SCAN, SAMPLE_TECHNICIAN } from "./sample-data";

/** One interaction played after the screen renders (language-independent selectors). */
type Step = { fill: string; value: string } | { click: string; index?: number } | { wait: number };

interface Scenario {
  /** Real screens (the field app on the stand-in engine) or a mockup. */
  view: "app" | "pin" | "scan";
  found?: boolean;
  steps?: Step[];
}

const TAB = ".mf-tabbar .mf-tab";
const SUBMIT = "button[type=submit]";
/** The sync status icon in the header of the work-order list. */
const SYNC_ICON = ".mf-sync-icon .mf-navbtn";
/** Settings › Diagnostic: the only plain button row of the visible settings tab. */
const DIAGNOSTIC_ROW = "div:not([hidden]) > .mf-screen button.mf-row:not(.mf-row--destructive)";

export const SCENARIOS: Record<string, Scenario> = {
  "security-refused": { view: "app" },
  startup: { view: "app" },
  "activation-key": { view: "app" },
  "activation-code": {
    view: "app",
    steps: [{ click: ".mf-btn--gray" }, { fill: ".mf-cell__input", value: "K7M2-93QA" }],
  },
  "activation-unreachable": {
    view: "app",
    steps: [
      { click: ".mf-btn--gray" },
      { fill: ".mf-cell__input", value: "K7M2-93QA" },
      { click: SUBMIT },
    ],
  },
  "activation-invalid-code": {
    view: "app",
    steps: [
      { click: ".mf-btn--gray" },
      { fill: ".mf-cell__input", value: "K7M2-93QA" },
      { click: SUBMIT },
    ],
  },
  "activation-confirm": {
    view: "app",
    steps: [
      { click: ".mf-btn--gray" },
      { fill: ".mf-cell__input", value: "K7M2-93QA" },
      { click: SUBMIT },
    ],
  },
  "removal-uploading": { view: "app" },
  "removal-waiting": { view: "app" },
  "removal-revoked": { view: "app" },
  "plant-joining": { view: "app" },
  signin: { view: "app", steps: [{ fill: ".mf-cell__input", value: SAMPLE_TECHNICIAN.username }] },
  "signin-other-person": {
    view: "app",
    steps: [
      { fill: ".mf-cell__input", value: SAMPLE_TECHNICIAN.username },
      { fill: "input[type=password]", value: "********" },
      { click: SUBMIT },
    ],
  },
  "signin-refused": {
    view: "app",
    steps: [
      { fill: ".mf-cell__input", value: SAMPLE_TECHNICIAN.username },
      { fill: "input[type=password]", value: "********" },
      { click: SUBMIT },
    ],
  },
  "app-pin": { view: "pin" },
  "wo-list": { view: "app" },
  "wo-empty": { view: "app" },
  "wo-detail": { view: "app", steps: [{ click: ".mf-wo", index: 1 }] },
  "wo-on-hold": { view: "app", steps: [{ click: ".mf-wo", index: 3 }] },
  "exec-running": { view: "app", steps: [{ click: ".mf-wo", index: 1 }] },
  "exec-pause": { view: "app", steps: [{ click: ".mf-wo", index: 1 }, { click: ".mf-btn--gray" }] },
  "exec-add-part": {
    view: "app",
    steps: [
      { click: ".mf-wo", index: 1 },
      { click: ".mf-btn:has(.lucide-plus)" },
      { click: "[role=dialog] button.mf-row" },
    ],
  },
  "exec-coding": {
    view: "app",
    steps: [{ click: ".mf-wo", index: 1 }, { click: ".mf-row:has(.lucide-stethoscope)" }],
  },
  "exec-finish": {
    view: "app",
    steps: [{ click: ".mf-wo", index: 1 }, { click: ".mf-btn--attention" }],
  },
  "exec-refused": {
    view: "app",
    steps: [{ click: ".mf-wo", index: 1 }, { click: ".mf-btn--go" }],
  },
  scan: { view: "scan", found: false },
  "scan-found": { view: "scan", found: true },
  report: { view: "app", steps: [{ click: TAB, index: 1 }] },
  "report-equipment": {
    view: "app",
    steps: [{ click: TAB, index: 1 }, { click: "form .mf-row" }],
  },
  "report-urgency": {
    view: "app",
    steps: [
      { click: TAB, index: 1 },
      { click: "form [aria-haspopup=dialog]", index: 3 },
    ],
  },
  "report-missing": { view: "app", steps: [{ click: TAB, index: 1 }, { click: SUBMIT }] },
  sync: { view: "app", steps: [{ click: SYNC_ICON }] },
  "sync-offline": { view: "app", steps: [{ click: SYNC_ICON }] },
  diagnostic: { view: "app", steps: [{ click: TAB, index: 2 }, { click: DIAGNOSTIC_ROW }] },
  settings: { view: "app", steps: [{ click: TAB, index: 2 }] },
  "settings-signout": {
    view: "app",
    steps: [{ click: TAB, index: 2 }, { click: ".mf-row--destructive" }],
  },
};

const STEP_DELAY_MS = 450;

function setNativeValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** The element a step acts on, once the screen shows it (a slow phone renders later). */
async function target(selector: string, index = 0): Promise<HTMLElement | null> {
  for (let i = 0; i < 60; i++) {
    const el = document.querySelectorAll<HTMLElement>(selector)[index];
    if (el && !(el as HTMLButtonElement).disabled) return el;
    await new Promise((r) => setTimeout(r, 200));
  }
  console.warn(`[preview] step target not found: ${selector}`);
  return null;
}

async function play(steps: Step[]) {
  for (const step of steps) {
    await new Promise((r) => setTimeout(r, STEP_DELAY_MS));
    if ("wait" in step) {
      await new Promise((r) => setTimeout(r, step.wait));
    } else if ("fill" in step) {
      const el = (await target(step.fill)) as HTMLInputElement | null;
      if (el) setNativeValue(el, step.value);
    } else {
      (await target(step.click, step.index ?? 0))?.click();
    }
  }
  await new Promise((r) => setTimeout(r, STEP_DELAY_MS * 2));
  document.body.dataset["previewReady"] = "1";
}

/** The four-tab bar of field version 1 (with Scan), under the mockup screens. */
function FutureTabBar({ active }: { active: string }) {
  const { t } = useMobileT();
  return (
    <TabBar
      label={t("tabs.label")}
      active={active}
      onSelect={() => undefined}
      items={[
        { key: "work", label: t("tabs.work"), icon: <ClipboardList aria-hidden /> },
        { key: "report", label: t("tabs.report"), icon: <AlertTriangle aria-hidden /> },
        { key: "scan", label: t("tabs.scan"), icon: <ScanLine aria-hidden /> },
        { key: "settings", label: t("tabs.settings"), icon: <Settings aria-hidden /> },
      ]}
    />
  );
}

function PreviewCaption({ mockup }: { mockup: boolean }) {
  const { language } = useMobileT();
  const text = {
    fr: mockup
      ? "Maquette de conception — fonction de l'étape 1, données d'exemple"
      : "Aperçu de conception — écran réel, données d'exemple",
    en: mockup
      ? "Design mockup — step 1 feature, sample data"
      : "Design preview — real screen, sample data",
    ar: mockup
      ? "نموذج تصميم — ميزة الخطوة 1، بيانات توضيحية"
      : "معاينة التصميم — شاشة حقيقية، بيانات توضيحية",
  }[language];
  return (
    <>
      {/* The caption takes the bottom 18 px; the tab bar and toasts sit above it. */}
      <style>{`.mf-tabbar{inset-block-end:18px}.mf-toast{margin-block-end:18px}.mf-sheet{padding-block-end:18px}`}</style>
      <div
        style={{
          position: "fixed",
          insetInline: 0,
          insetBlockEnd: 0,
          zIndex: 60,
          padding: "3px 8px",
          textAlign: "center",
          font: "500 11px/1.3 var(--mf-font)",
          background: mockup ? "#f68714" : "#0b1f3a",
          color: mockup ? "#000" : "#fff",
        }}
      >
        {text}
      </div>
    </>
  );
}

function Preview({ scenario }: { scenario: Scenario }) {
  let body: ReactNode;
  switch (scenario.view) {
    case "pin":
      body = <AppPinMockup name={SAMPLE_TECHNICIAN.display_name} filled={2} />;
      break;
    case "scan":
      body = (
        <>
          <ScanEquipmentMockup found={scenario.found ? SAMPLE_SCAN : null} />
          <FutureTabBar active="scan" />
        </>
      );
      break;
    default:
      body = <MobileApp />;
  }
  return (
    <>
      {body}
      <PreviewCaption mockup={scenario.view !== "app"} />
    </>
  );
}

const params = new URLSearchParams(window.location.hash.slice(1));
const name = params.get("s") ?? "wo-list";
const scenario = SCENARIOS[name] ?? SCENARIOS["wo-list"];
const langParam = params.get("lang");
const language: MobileLanguage = isMobileLanguage(langParam) ? langParam : "fr";
const theme = params.get("theme") === "dark" ? "dark" : "light";

// The emulator captures load this page over plain HTTP, where browsers withhold randomUUID (the
// app itself runs on a secure origin): give the preview a stand-in.
if (typeof crypto.randomUUID !== "function") {
  let n = 0;
  Object.defineProperty(crypto, "randomUUID", {
    value: () =>
      `00000000-0000-4000-8000-${String(Date.now() + n++)
        .slice(-12)
        .padStart(12, "0")}`,
  });
}
installFakeEngine({ ...signedInAnswers(), ...(SCENARIO_ANSWERS[name] ?? {}) });
applyAppearance(theme);
const i18n = createMobileI18n(language);

const rootElement = document.getElementById("root");
if (!rootElement || !scenario) throw new Error("preview root or scenario missing");
ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <I18nextProvider i18n={i18n}>
      <Preview scenario={scenario} />
    </I18nextProvider>
  </React.StrictMode>,
);
void play(scenario.steps ?? []);
window.addEventListener("hashchange", () => window.location.reload());
