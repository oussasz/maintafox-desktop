/**
 * Backup screen: backups are `.mfxbackup` files (database and attached files), a restore is
 * checked before it is offered, and a backup from another PC asks for that PC's recovery key.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  BackupOperationsPanel,
  BackupProgressBar,
} from "@/components/settings/BackupOperationsPanel";
import type { RestoreTestResult } from "@shared/ipc-types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/hooks/use-formatters", () => ({
  useFormatters: () => ({
    formatBytes: (n: number) => `${n} B`,
    formatDateTime: (s: string) => s,
  }),
}));

vi.mock("@/hooks/use-step-up", () => ({
  useStepUp: () => ({
    withStepUp: <T,>(action: () => Promise<T>) => action(),
    StepUpDialogElement: null,
  }),
  isStepUpCancelled: () => false,
}));

vi.mock("@/components/settings/BackupDestinationCard", () => ({
  BackupDestinationCard: () => null,
}));

const dialog = vi.hoisted(() => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => dialog);

const service = vi.hoisted(() => ({
  factoryReset: vi.fn(),
  listBackupRuns: vi.fn(),
  onBackupProgress: vi.fn(),
  restoreFromBackup: vi.fn(),
  runManualBackup: vi.fn(),
  validateBackupFile: vi.fn(),
}));
vi.mock("@/services/backup-service", () => ({
  ...service,
  BACKUP_ARCHIVE_EXTENSION: "mfxbackup",
  BACKUP_OPEN_FILTERS: [{ name: "Maintafox", extensions: ["mfxbackup", "db", "sqlite"] }],
}));

function checked(overrides: Partial<RestoreTestResult> = {}): RestoreTestResult {
  return {
    backup_path: "/usb/plant.mfxbackup",
    format: "archive",
    integrity_ok: true,
    stored_checksum: null,
    computed_checksum: "ab",
    checksum_match: false,
    integrity_check_output: "ok",
    created_at: "2026-12-01T08:00:00Z",
    app_version: "0.9.4",
    database_bytes: 4096,
    file_count: 12,
    files_bytes: 90000,
    skipped_files: [],
    warnings: [],
    ...overrides,
  };
}

function renderPanel() {
  const onToast = vi.fn();
  render(<BackupOperationsPanel onToast={onToast} />);
  return onToast;
}

beforeEach(() => {
  vi.clearAllMocks();
  service.listBackupRuns.mockResolvedValue([]);
  service.onBackupProgress.mockResolvedValue(() => undefined);
  service.restoreFromBackup.mockResolvedValue(undefined);
});

describe("making a backup", () => {
  it("writes a .mfxbackup file and reports the attached files", async () => {
    dialog.save.mockResolvedValue("/usb/plant-backup");
    service.runManualBackup.mockResolvedValue({
      run_id: 1,
      output_path: "/usb/plant-backup.mfxbackup",
      file_size_bytes: 5000,
      sha256_checksum: "ab",
      status: "success",
      file_count: 3,
      files_bytes: 900,
      skipped_files: [],
    });
    const onToast = renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "backupOps.run" }));

    await waitFor(() =>
      expect(service.runManualBackup).toHaveBeenCalledWith("/usb/plant-backup.mfxbackup"),
    );
    const options = dialog.save.mock.calls[0]?.[0];
    expect(options.defaultPath).toMatch(/^maintafox-backup-\d{4}-\d{2}-\d{2}\.mfxbackup$/);
    expect(options.filters).toEqual([{ name: "backupOps.fileType", extensions: ["mfxbackup"] }]);
    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "backupOps.runSuccess", variant: "success" }),
      ),
    );
  });
});

describe("restoring a backup", () => {
  it("checks the backup, shows what it holds, then restores it", async () => {
    dialog.open.mockResolvedValue("/usb/plant.mfxbackup");
    service.validateBackupFile.mockResolvedValue(checked());
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "backupOps.restore" }));

    expect(await screen.findByText("backupOps.summary.archive")).toBeInTheDocument();
    expect(service.validateBackupFile).toHaveBeenCalledWith("/usb/plant.mfxbackup", undefined);
    expect(screen.getByText("backupOps.restoreConfirmBody")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "backupOps.restoreConfirmAction" }));
    await waitFor(() =>
      expect(service.restoreFromBackup).toHaveBeenCalledWith("/usb/plant.mfxbackup", undefined),
    );
  });

  it("asks for the other PC's recovery key and restores with it", async () => {
    dialog.open.mockResolvedValue("/usb/old-pc.mfxbackup");
    service.validateBackupFile
      .mockRejectedValueOnce(new Error("GATE_BACKUP_OTHER_KEY: made by another installation"))
      .mockResolvedValueOnce(checked({ backup_path: "/usb/old-pc.mfxbackup" }));
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "backupOps.restore" }));

    const keyInput = await screen.findByLabelText("backupOps.recoveryKeyLabel");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const restoreButton = screen.getByRole("button", { name: "backupOps.restoreConfirmAction" });
    expect(restoreButton).toBeDisabled();

    fireEvent.change(keyInput, { target: { value: " ABCD-1234 " } });
    fireEvent.click(screen.getByRole("button", { name: "backupOps.checkWithKey" }));

    expect(await screen.findByText("backupOps.summary.archive")).toBeInTheDocument();
    expect(service.validateBackupFile).toHaveBeenLastCalledWith(
      "/usb/old-pc.mfxbackup",
      "ABCD-1234",
    );

    fireEvent.click(screen.getByRole("button", { name: "backupOps.restoreConfirmAction" }));
    await waitFor(() =>
      expect(service.restoreFromBackup).toHaveBeenCalledWith("/usb/old-pc.mfxbackup", "ABCD-1234"),
    );
  });

  it("says an older database-only backup keeps the files on this PC", async () => {
    dialog.open.mockResolvedValue("/usb/old.db");
    service.validateBackupFile.mockResolvedValue(
      checked({ format: "database_only", file_count: 0, files_bytes: 0, created_at: null }),
    );
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "backupOps.restore" }));

    expect(await screen.findByText("backupOps.summary.databaseOnly")).toBeInTheDocument();
    expect(screen.getByText("backupOps.summary.databaseOnlyNote")).toBeInTheDocument();
    expect(screen.getByText("backupOps.restoreConfirmBodyDatabaseOnly")).toBeInTheDocument();
  });

  it("never offers to restore a backup that failed the check", async () => {
    dialog.open.mockResolvedValue("/usb/broken.mfxbackup");
    service.validateBackupFile.mockRejectedValue(new Error("GATE_BACKUP_DAMAGED: truncated"));
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "backupOps.restore" }));

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByLabelText("backupOps.recoveryKeyLabel")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "backupOps.restoreConfirmAction" })).toBeDisabled();
    expect(service.restoreFromBackup).not.toHaveBeenCalled();
  });
});

describe("progress", () => {
  it("shows how far the copy is", () => {
    render(
      <BackupProgressBar
        progress={{ operation: "backup", phase: "files", done_bytes: 50, total_bytes: 200 }}
      />,
    );
    const bar = screen.getByRole("progressbar", { name: "backupOps.progress.backup" });
    expect(bar).toHaveAttribute("aria-valuenow", "25");
  });
});

describe("checking a backup", () => {
  it("asks for the other PC's recovery key too, and never offers a restore", async () => {
    dialog.open.mockResolvedValue("/usb/old-pc.mfxbackup");
    service.validateBackupFile
      .mockRejectedValueOnce(new Error("GATE_BACKUP_OTHER_KEY: made by another installation"))
      .mockResolvedValueOnce(checked({ backup_path: "/usb/old-pc.mfxbackup" }));
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "backupOps.validate" }));

    const keyInput = await screen.findByLabelText("backupOps.recoveryKeyLabel");
    fireEvent.change(keyInput, { target: { value: "ABCD-1234" } });
    fireEvent.click(screen.getByRole("button", { name: "backupOps.checkWithKey" }));

    expect(await screen.findByText("backupOps.summary.archive")).toBeInTheDocument();
    expect(service.validateBackupFile).toHaveBeenLastCalledWith(
      "/usb/old-pc.mfxbackup",
      "ABCD-1234",
    );
    expect(
      screen.queryByRole("button", { name: "backupOps.restoreConfirmAction" }),
    ).not.toBeInTheDocument();
  });
});

describe("a check answering late", () => {
  it("does not fill the dialog of another backup", async () => {
    let answerFirst: (r: RestoreTestResult) => void = () => undefined;
    dialog.open.mockResolvedValueOnce("/usb/a.mfxbackup").mockResolvedValueOnce("/usb/b.mfxbackup");
    service.validateBackupFile
      .mockImplementationOnce(
        () =>
          new Promise<RestoreTestResult>((resolve) => {
            answerFirst = resolve;
          }),
      )
      .mockImplementationOnce(() => new Promise<RestoreTestResult>(() => undefined));
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "backupOps.restore" }));
    fireEvent.click(await screen.findByRole("button", { name: "backupOps.cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "backupOps.restore" }));
    await screen.findByText("/usb/b.mfxbackup");

    answerFirst(checked({ backup_path: "/usb/a.mfxbackup" }));
    await new Promise((r) => setTimeout(r, 0));

    expect(screen.queryByText("backupOps.summary.archive")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "backupOps.restoreConfirmAction" })).toBeDisabled();
  });
});
