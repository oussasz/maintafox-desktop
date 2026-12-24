import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, expect, it, vi } from "vitest";

import { i18n, initI18n } from "@/i18n/config";

import { DocumentPreviewDialog } from "../DocumentPreviewDialog";

beforeAll(async () => {
  await initI18n();
  await i18n.changeLanguage("fr");
  await i18n.loadNamespaces(["settings", "inventory"]);
});

it("closes with Escape while the keyboard is in the page shown", () => {
  const onOpenChange = vi.fn();
  render(
    <DocumentPreviewDialog
      open
      onOpenChange={onOpenChange}
      frame={{ headerHtml: "<p>Conserverie Tizra</p>", footerHtml: "", company: "" }}
    />,
  );
  const page = screen.getByRole("dialog").querySelector("iframe")?.contentDocument;
  expect(page?.body.textContent).toContain("Conserverie Tizra");
  fireEvent.keyDown(page as Document, { key: "a" });
  expect(onOpenChange).not.toHaveBeenCalled();
  fireEvent.keyDown(page as Document, { key: "Escape" });
  expect(onOpenChange).toHaveBeenCalledWith(false);
});
