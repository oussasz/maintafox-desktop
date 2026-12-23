// First launch: the phone's page is up while the engine still updates its database (26 s on the
// walk's phone). Until the engine says `ready`, no activation screen; a failure is said.

import { listen } from "@tauri-apps/api/event";
import { screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mockInvoke } from "@/test/mocks/tauri";
import type { StartupEvent } from "@shared/ipc-types";

import { MobileApp } from "../MobileApp";
import type { MobileLanguage } from "../i18n";
import ar from "../locales/ar.json";
import en from "../locales/en.json";
import fr from "../locales/fr.json";

import { type IpcHandlers, ipcAnswering, renderMobile } from "./helpers";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));

const TEXTS = { fr, en, ar };

/** An engine whose last startup event is `last`, with a database that already answers. */
function engine(last: () => StartupEvent | null) {
  const answers: IpcHandlers = {
    get_mobile_device_security: () => ({
      platform: "android",
      screen_lock_required: true,
      screen_lock_present: true,
    }),
    get_last_startup_event: last,
    health_check: () => ({ status: "ok", version: "0.9.5", db_connected: true, locale: "fr" }),
  };
  mockInvoke.mockImplementation(ipcAnswering(answers));
}

const asked = (command: string) => mockInvoke.mock.calls.filter(([cmd]) => cmd === command).length;

describe("first launch: the phone waits for the engine", () => {
  afterEach(() => {
    mockInvoke.mockReset();
    vi.mocked(listen).mockClear();
  });

  it.each<MobileLanguage>(["fr", "en", "ar"])(
    "says the app is being prepared while the database is updated (%s)",
    async (language) => {
      engine(() => ({ stage: "db_ready" }));
      renderMobile(<MobileApp />, language);

      expect(await screen.findByText(TEXTS[language].startup.stage.db_ready)).toBeInTheDocument();
      expect(screen.getByText(TEXTS[language].startup.subtitle)).toBeInTheDocument();
      expect(asked("health_check")).toBe(0);
      expect(asked("get_product_license_onboarding_state")).toBe(0);
    },
  );

  it("opens the activation screen once the engine is ready, even if the event is lost", async () => {
    let last: StartupEvent = { stage: "migrations_complete", applied: 3 };
    engine(() => last);
    renderMobile(<MobileApp />, "fr");
    await screen.findByText(fr.startup.stage.migrations_complete);
    expect(asked("get_product_license_onboarding_state")).toBe(0);

    last = { stage: "ready" };
    await waitFor(() => expect(asked("get_product_license_onboarding_state")).toBe(1), {
      timeout: 4000,
    });
    expect(screen.queryByText(fr.startup.subtitle)).not.toBeInTheDocument();
  });

  it("says when the preparation failed, and offers no activation", async () => {
    engine(() => ({ stage: "failed", reason: "Migration failed: disk full" }));
    renderMobile(<MobileApp />, "fr");

    expect((await screen.findAllByText(fr.startup.failedTitle)).length).toBeGreaterThan(0);
    expect(asked("get_product_license_onboarding_state")).toBe(0);
  });
});
