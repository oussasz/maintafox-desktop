// Photos on the phone: taken with the camera, looked at, tagged with the moment and kept by the
// engine on a work order or a request; a photo the engine does not take never re-sends a request.

import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { mockInvoke } from "@/test/mocks/tauri";
import type { SessionInfo, WorkOrder } from "@shared/ipc-types";

import page from "../../../mobile.html?raw";
import { resetBackStepsForTests } from "../lib/back-steps";
import * as PhotoLib from "../lib/photo";
import { claimUnsentPhotos, resetUnsentPhotosForTests } from "../lib/unsent-photos";
import { SAMPLE_WORK_ORDERS } from "../preview/sample-data";
import { FieldApp } from "../screens/FieldApp";
import { WorkOrdersScreen } from "../screens/WorkOrdersScreen";

import { type IpcHandlers, ipcAnswering, renderMobile } from "./helpers";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));
// The camera's file is decoded by the web view, which the test page does not have.
vi.mock("../lib/photo", async (original) => ({
  ...(await original<typeof PhotoLib>()),
  preparePhoto: vi.fn(),
}));

const ME = 12;
const ORDER = {
  ...(SAMPLE_WORK_ORDERS[1] as unknown as WorkOrder),
  primary_responsible_id: ME,
  status_code: "in_progress",
};

function engine(extra: IpcHandlers = {}): IpcHandlers {
  return {
    get_sync_worker_status: () => null,
    list_refused_wo_changes: () => [],
    list_wo: (args) => {
      const late = (args?.["filter"] as { overdue_only?: boolean }).overdue_only;
      return {
        items: late ? [] : [ORDER],
        total: 1,
        hidden_outside_scope: 0,
        hidden_without_site: 0,
      };
    },
    get_wo: () => ({ wo: ORDER, transitions: [], failure_detail: null }),
    get_wo_execution_standing: () => ({ actor: "assignee", refusal: null, own_draft: false }),
    list_tasks: () => [],
    list_labor: () => [],
    list_delay_segments: () => [],
    list_wo_parts: () => [],
    evaluate_wo_completion_gates: () => [],
    list_wo_attachments: () => [],
    upload_wo_attachment: () => null,
    ...extra,
  };
}

async function open(handlers: IpcHandlers) {
  mockInvoke.mockImplementation(ipcAnswering(handlers));
  renderMobile(<WorkOrdersScreen userId={ME} name={null} />, "fr");
  fireEvent.click(await screen.findByRole("button", { name: /Contrôle des courroies/ }));
}

const calls = (command: string) => mockInvoke.mock.calls.filter(([cmd]) => cmd === command);

function takePhoto() {
  const file = new File(["x"], "IMG.jpg", { type: "image/jpeg" });
  fireEvent.change(screen.getByTestId("photo-input"), { target: { files: [file] } });
}

beforeAll(() => {
  URL.createObjectURL = vi.fn(() => "blob:photo");
  URL.revokeObjectURL = vi.fn();
});

beforeEach(() => {
  mockInvoke.mockReset();
  resetBackStepsForTests();
  resetUnsentPhotosForTests();
  claimUnsentPhotos(ME);
  vi.mocked(PhotoLib.preparePhoto).mockResolvedValue({
    fileName: "photo-1.jpg",
    mimeType: "image/jpeg",
    blob: new Blob(["x"]),
    bytes: [255, 216, 255],
  });
});

afterEach(() => {
  resetBackStepsForTests();
});

describe("photos of a work order", () => {
  it("keeps a photo with its moment through the engine, after it was looked at", async () => {
    await open(engine());
    await screen.findByText("Aucune photo");
    takePhoto();
    const sheet = await screen.findByRole("dialog");
    expect(calls("upload_wo_attachment")).toHaveLength(0);
    fireEvent.click(within(sheet).getByRole("button", { name: "Après" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Ajouter à l'OT" }));

    expect(await screen.findByText(/Elle part à la prochaine synchronisation/)).toBeTruthy();
    expect(calls("upload_wo_attachment")[0]?.[1]).toEqual({
      woId: ORDER.id,
      fileName: "photo-1.jpg",
      fileBytes: [255, 216, 255],
      mimeType: "image/jpeg",
      phase: "after",
      notes: null,
    });
  });

  it("shows why the engine refuses, and keeps the photo on screen", async () => {
    await open(
      engine({
        upload_wo_attachment: (): never => {
          throw {
            code: "VALIDATION_FAILED",
            message: "x",
            details: [{ code: "GATE_WO_ATTACH_WO_LOCKED", params: {}, message: "x" }],
          };
        },
      }),
    );
    await screen.findByText("Aucune photo");
    takePhoto();
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(within(sheet).getByRole("button", { name: "Ajouter à l'OT" }));
    expect(
      await within(sheet).findByText("Impossible d'ajouter une photo à un OT clôturé ou annulé."),
    ).toBeTruthy();
    expect(within(sheet).getByAltText("Photo à ajouter")).toBeTruthy();
  });

  it("keeps the photo when the sheet is closed, and deletes it only on request", async () => {
    await open(engine());
    await screen.findByText("Aucune photo");
    takePhoto();
    const sheet = await screen.findByRole("dialog");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(sheet.isConnected).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: /Photo pas encore ajoutée/ }));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Supprimer cette photo",
      }),
    );
    expect(screen.queryByRole("button", { name: /Photo pas encore ajoutée/ })).toBeNull();
    expect(calls("upload_wo_attachment")).toHaveLength(0);
  });

  it("adds or deletes nothing while a retake is being made ready", async () => {
    await open(engine());
    await screen.findByText("Aucune photo");
    takePhoto();
    const sheet = within(await screen.findByRole("dialog"));
    vi.mocked(PhotoLib.preparePhoto).mockImplementationOnce(() => new Promise(() => undefined));
    fireEvent.change(sheet.getByTestId("photo-input"), {
      target: { files: [new File(["x"], "IMG2.jpg", { type: "image/jpeg" })] },
    });
    for (const name of ["Ajouter à l'OT", "Supprimer cette photo"]) {
      expect((sheet.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it("lets the app's own page show a photo just taken", () => {
    // The policy written in the page applies on top of the one Tauri sends.
    expect(/img-src[^;]*blob:/.test(page)).toBe(true);
  });

  it("says so when the camera's file cannot be read", async () => {
    vi.mocked(PhotoLib.preparePhoto).mockRejectedValue(new Error("unreadable"));
    await open(engine());
    await screen.findByText("Aucune photo");
    takePhoto();
    expect(await screen.findByText(/Reprenez-la/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("names a photo from the phone's own time", () => {
    expect(PhotoLib.photoName(new Date(2026, 11, 22, 4, 5, 6))).toBe("photo-20261222-040506.jpg");
  });
});

const HINT = /Photo pas encore ajoutée/;
const LOCKED = "Impossible d'ajouter une photo à un OT clôturé ou annulé.";
const refuseLocked = (): never => {
  throw {
    code: "VALIDATION_FAILED",
    message: "x",
    details: [{ code: "GATE_WO_ATTACH_WO_LOCKED", params: {}, message: "x" }],
  };
};

const goBack = () => fireEvent.click(screen.getByRole("button", { name: "Mes OT" }));
const reopen = async () =>
  fireEvent.click(await screen.findByRole("button", { name: /^OT-.*Contrôle des courroies/ }));

/** Takes a photo, chooses "Après" and closes the sheet without adding it. */
async function leaveAPhotoWaiting() {
  await screen.findByText("Aucune photo");
  takePhoto();
  const sheet = await screen.findByRole("dialog");
  fireEvent.click(within(sheet).getByRole("button", { name: "Après" }));
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(sheet.isConnected).toBe(false));
}

async function lookAtTheWaitingPhoto() {
  fireEvent.click(await screen.findByRole("button", { name: HINT }));
  return within(await screen.findByRole("dialog"));
}

describe("a photo not added yet", () => {
  it("is still there, with its moment, after going back to the list", async () => {
    await open(engine());
    await leaveAPhotoWaiting();
    goBack();
    expect(await screen.findByRole("button", { name: HINT })).toBeTruthy();
    await reopen();
    const sheet = await lookAtTheWaitingPhoto();
    fireEvent.click(sheet.getByRole("button", { name: "Ajouter à l'OT" }));
    await screen.findByText(/Elle part à la prochaine synchronisation/);
    expect(calls("upload_wo_attachment")[0]?.[1]).toMatchObject({ phase: "after" });
    goBack();
    await screen.findByRole("button", { name: /Contrôle des courroies/ });
    expect(screen.queryByRole("button", { name: HINT })).toBeNull();
  });

  it("keeps why it was refused, even once the work order has left the list", async () => {
    let closed = false;
    const base = engine({ upload_wo_attachment: refuseLocked });
    await open({
      ...base,
      list_refused_wo_changes: () => [],
      list_wo: (args) =>
        closed
          ? { items: [], total: 0, hidden_outside_scope: 0, hidden_without_site: 0 }
          : base["list_wo"]?.(args),
    });
    await leaveAPhotoWaiting();
    fireEvent.click(
      (await lookAtTheWaitingPhoto()).getByRole("button", { name: "Ajouter à l'OT" }),
    );
    await within(screen.getByRole("dialog")).findByText(LOCKED);
    closed = true;
    fireEvent.keyDown(document, { key: "Escape" });
    goBack();

    fireEvent.click(await screen.findByRole("button", { name: HINT }));
    // Readable on the row itself, then deleted on request.
    const row = await screen.findByRole("button", { name: HINT });
    expect(row.textContent).toContain(LOCKED);
    const sheet = await lookAtTheWaitingPhoto();
    expect(sheet.getByText(LOCKED)).toBeTruthy();
    fireEvent.click(sheet.getByRole("button", { name: "Supprimer cette photo" }));
    goBack();
    await screen.findByText("Rien à faire pour l'instant");
    expect(screen.queryByRole("button", { name: HINT })).toBeNull();
  });

  it("is not added twice when the person leaves while it is being added", async () => {
    await open(engine({ upload_wo_attachment: () => new Promise(() => undefined) }));
    await leaveAPhotoWaiting();
    fireEvent.click(
      (await lookAtTheWaitingPhoto()).getByRole("button", { name: "Ajouter à l'OT" }),
    );
    fireEvent.keyDown(document, { key: "Escape" });
    goBack();
    await reopen();
    const sheet = await lookAtTheWaitingPhoto();
    for (const name of ["Ajouter à l'OT", "Supprimer cette photo"]) {
      expect((sheet.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it("shows the photo added after the person left and came back", async () => {
    let finish: (value: null) => void = () => undefined;
    let added = false;
    await open(
      engine({
        upload_wo_attachment: () => new Promise((resolve) => (finish = resolve)),
        list_wo_attachments: () =>
          added
            ? [
                {
                  id: 5,
                  mime_type: "image/jpeg",
                  phase: "after",
                  uploaded_at: "2026-12-22T04:00:00Z",
                },
              ]
            : [],
      }),
    );
    await leaveAPhotoWaiting();
    fireEvent.click(
      (await lookAtTheWaitingPhoto()).getByRole("button", { name: "Ajouter à l'OT" }),
    );
    fireEvent.keyDown(document, { key: "Escape" });
    goBack();
    await reopen();
    await screen.findByText("Aucune photo");
    added = true;
    finish(null);
    expect(await screen.findByText("Après")).toBeTruthy();
    expect(screen.queryByText("Aucune photo")).toBeNull();
    expect(screen.queryByRole("button", { name: HINT })).toBeNull();
  });

  it("can be added again when it was refused after the person left", async () => {
    let refuse: (reason: unknown) => void = () => undefined;
    await open(
      engine({
        upload_wo_attachment: () => new Promise((_resolve, reject) => (refuse = reject)),
      }),
    );
    await leaveAPhotoWaiting();
    fireEvent.click(
      (await lookAtTheWaitingPhoto()).getByRole("button", { name: "Ajouter à l'OT" }),
    );
    fireEvent.keyDown(document, { key: "Escape" });
    goBack();
    try {
      refuseLocked();
    } catch (reason) {
      refuse(reason);
    }
    await reopen();
    const sheet = await lookAtTheWaitingPhoto();
    expect(await sheet.findByText(LOCKED)).toBeTruthy();
    expect(
      (sheet.getByRole("button", { name: "Ajouter à l'OT" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("keeps a retake that is ready only once the first photo was being added", async () => {
    let finish: (value: null) => void = () => undefined;
    let ready: (photo: PhotoLib.Photo) => void = () => undefined;
    await open(
      engine({ upload_wo_attachment: () => new Promise((resolve) => (finish = resolve)) }),
    );
    await leaveAPhotoWaiting();
    const first = await lookAtTheWaitingPhoto();
    vi.mocked(PhotoLib.preparePhoto).mockImplementationOnce(
      () => new Promise((resolve) => (ready = resolve)),
    );
    fireEvent.change(first.getByTestId("photo-input"), {
      target: { files: [new File(["x"], "IMG2.jpg", { type: "image/jpeg" })] },
    });
    fireEvent.keyDown(document, { key: "Escape" });
    goBack();
    await reopen();
    fireEvent.click(
      (await lookAtTheWaitingPhoto()).getByRole("button", { name: "Ajouter à l'OT" }),
    );
    await waitFor(() => expect(calls("upload_wo_attachment")).toHaveLength(1));
    await act(async () => {
      ready({ fileName: "photo-2.jpg", mimeType: "image/jpeg", blob: new Blob(["y"]), bytes: [1] });
    });
    await act(async () => finish(null));
    goBack();
    expect(await screen.findByRole("button", { name: HINT })).toBeTruthy();
  });

  it("shows a photo added from a closed screen after a retake had replaced it", async () => {
    let finish: (value: null) => void = () => undefined;
    let ready: (photo: PhotoLib.Photo) => void = () => undefined;
    let added = false;
    await open(
      engine({
        upload_wo_attachment: () => new Promise((resolve) => (finish = resolve)),
        list_wo_attachments: () =>
          added
            ? [
                {
                  id: 5,
                  mime_type: "image/jpeg",
                  phase: "after",
                  uploaded_at: "2026-12-22T04:00:00Z",
                },
              ]
            : [],
      }),
    );
    await leaveAPhotoWaiting();
    vi.mocked(PhotoLib.preparePhoto).mockImplementationOnce(
      () => new Promise((resolve) => (ready = resolve)),
    );
    fireEvent.change((await lookAtTheWaitingPhoto()).getByTestId("photo-input"), {
      target: { files: [new File(["x"], "IMG2.jpg", { type: "image/jpeg" })] },
    });
    fireEvent.keyDown(document, { key: "Escape" });
    goBack();
    await reopen();
    fireEvent.click(
      (await lookAtTheWaitingPhoto()).getByRole("button", { name: "Ajouter à l'OT" }),
    );
    fireEvent.keyDown(document, { key: "Escape" });
    goBack();
    await act(async () => {
      ready({ fileName: "photo-2.jpg", mimeType: "image/jpeg", blob: new Blob(["y"]), bytes: [1] });
    });
    await reopen();
    await screen.findByText("Aucune photo");
    added = true;
    await act(async () => finish(null));
    expect(await screen.findByText("Après")).toBeTruthy();
    expect(screen.getByRole("button", { name: HINT })).toBeTruthy();
  });

  it("can be looked at and deleted when its work order can no longer be read", async () => {
    let gone = false;
    const base = engine();
    await open({
      ...base,
      get_wo: () => {
        if (gone) throw { code: "NOT_FOUND", message: "x" };
        return { wo: ORDER, transitions: [], failure_detail: null };
      },
    });
    await leaveAPhotoWaiting();
    goBack();
    gone = true;
    fireEvent.click(await screen.findByRole("button", { name: HINT }));
    await screen.findByRole("alert");
    const sheet = await lookAtTheWaitingPhoto();
    expect(sheet.getByAltText("Photo à ajouter")).toBeTruthy();
    fireEvent.click(sheet.getByRole("button", { name: "Supprimer cette photo" }));
    expect(screen.queryByRole("button", { name: HINT })).toBeNull();
    expect(screen.queryByRole("button", { name: "Prendre une photo" })).toBeNull();
  });
});

describe("a photo not added yet and the person signed in", () => {
  const session = (user_id: number, force_password_change = false) =>
    ({
      is_authenticated: true,
      is_locked: false,
      user_id,
      display_name: null,
      force_password_change,
    }) as unknown as SessionInfo;

  async function hintShownTo(userId: number) {
    renderMobile(<FieldApp session={session(userId)} />, "fr");
    await screen.findByRole("button", { name: /Contrôle des courroies/ });
    return screen.queryByRole("button", { name: HINT }) !== null;
  }

  it("is never shown to another person", async () => {
    await open(engine());
    cleanup();
    renderMobile(<FieldApp session={session(ME)} />, "fr");
    fireEvent.click(await screen.findByRole("button", { name: /Contrôle des courroies/ }));
    await leaveAPhotoWaiting();
    cleanup();
    expect(await hintShownTo(ME + 1)).toBe(false);
  });

  it.each([
    ["is not kept for the next person", ME + 1, false],
    ["is kept for the same person", ME, true],
  ])("made ready only after a sign-out, %s", async (_name, next, kept) => {
    let ready: (photo: PhotoLib.Photo) => void = () => undefined;
    vi.mocked(PhotoLib.preparePhoto).mockImplementationOnce(
      () => new Promise((resolve) => (ready = resolve)),
    );
    await open(engine());
    await screen.findByText("Aucune photo");
    takePhoto();
    cleanup();
    expect(await hintShownTo(next)).toBe(false);
    await act(async () => {
      ready({ fileName: "photo-1.jpg", mimeType: "image/jpeg", blob: new Blob(["x"]), bytes: [1] });
    });
    expect(screen.queryByRole("button", { name: HINT }) !== null).toBe(kept);
  });

  it("is still there for the same person after signing out and in again", async () => {
    // As when the engine ended the session, or at the lock screen.
    await open(engine());
    cleanup();
    mockInvoke.mockImplementation(ipcAnswering({ ...engine(), logout: () => null }));
    renderMobile(<FieldApp session={session(ME)} />, "fr");
    fireEvent.click(await screen.findByRole("button", { name: /Contrôle des courroies/ }));
    await leaveAPhotoWaiting();
    cleanup();
    renderMobile(<FieldApp session={session(ME, true)} />, "fr");
    fireEvent.click(screen.getByRole("button", { name: "Se déconnecter" }));
    await waitFor(() => expect(calls("logout")).toHaveLength(1));
    cleanup();
    expect(await hintShownTo(ME)).toBe(true);
    cleanup();
    expect(await hintShownTo(ME + 1)).toBe(false);
  });
});
