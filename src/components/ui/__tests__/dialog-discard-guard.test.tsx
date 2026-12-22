import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "fr" } }),
}));

function Harness({ confirmDiscard = true }: { confirmDiscard?: boolean }) {
  const [open, setOpen] = useState(true);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent confirmDiscard={confirmDiscard}>
        <DialogTitle>Fiche</DialogTitle>
        <input aria-label="motif" />
        <input aria-label="chercher" type="search" />
      </DialogContent>
    </Dialog>
  );
}

/** `DialogContent` stays rendered while the dialog is closed, as in the create dialogs. */
function Reopenable() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        ouvrir
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Fiche</DialogTitle>
          <input aria-label="motif" />
          <button type="button" onClick={() => setOpen(false)}>
            enregistrer
          </button>
        </DialogContent>
      </Dialog>
    </>
  );
}

describe("Dialog discard guard", () => {
  it("closes on Escape when nothing was typed", () => {
    render(<Harness />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks before Escape drops typed text, and keeps the text when the user continues", () => {
    render(<Harness />);
    const field = screen.getByLabelText("motif") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "fuite" } });
    fireEvent.input(field, { target: { value: "fuite" } });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    fireEvent.click(screen.getByText("discardGuard.keep"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect((screen.getByLabelText("motif") as HTMLInputElement).value).toBe("fuite");
  });

  it("leaves only after the user confirms", () => {
    render(<Harness />);
    fireEvent.input(screen.getByLabelText("motif"), { target: { value: "x" } });
    fireEvent.click(screen.getByLabelText("action.close"));
    fireEvent.click(screen.getByText("discardGuard.leave"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ignores a search box and can be turned off", () => {
    const { unmount } = render(<Harness />);
    fireEvent.input(screen.getByLabelText("chercher"), { target: { value: "pompe" } });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    unmount();
    render(<Harness confirmDiscard={false} />);
    fireEvent.input(screen.getByLabelText("motif"), { target: { value: "x" } });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("stops asking once the field is emptied again", () => {
    render(<Harness />);
    const field = screen.getByLabelText("motif") as HTMLInputElement;
    fireEvent.input(field, { target: { value: "x" } });
    fireEvent.input(field, { target: { value: "" } });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Escape on the question goes back to the field instead of closing", () => {
    render(<Harness />);
    fireEvent.input(screen.getByLabelText("motif"), { target: { value: "x" } });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("does not ask again on the next opening after the user left", () => {
    render(<Reopenable />);
    fireEvent.input(screen.getByLabelText("motif"), { target: { value: "x" } });
    fireEvent.click(screen.getByLabelText("action.close"));
    fireEvent.click(screen.getByText("discardGuard.leave"));
    fireEvent.click(screen.getByText("ouvrir"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("starts clean on the next opening after the parent closed it (saved)", () => {
    render(<Reopenable />);
    fireEvent.input(screen.getByLabelText("motif"), { target: { value: "x" } });
    fireEvent.click(screen.getByText("enregistrer"));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByText("ouvrir"));
    fireEvent.click(screen.getByLabelText("action.close"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
