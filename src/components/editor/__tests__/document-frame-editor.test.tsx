import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import { i18n, initI18n } from "@/i18n/config";

import { DocumentFrameEditor } from "../DocumentFrameEditor";

const HEADER =
  '<table class="doc-zones"><tbody><tr><td style="width: 13%"><p>Logo</p></td>' +
  '<td style="width: 87%"><p>Conserverie Tizra</p></td></tr></tbody></table>';
const onChange = vi.fn();
const onImageRejected = vi.fn();
const logoProblem = vi.hoisted(() => vi.fn());
vi.mock("@/lib/document-header-image", async (original) => ({
  ...(await original<object>()),
  headerPicture: logoProblem,
}));

beforeAll(async () => {
  // jsdom does not measure text; the editor asks for it when it scrolls to the cursor.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  await initI18n();
  await i18n.changeLanguage("fr");
  await i18n.loadNamespaces(["settings"]);
});

beforeEach(async () => {
  onChange.mockReset();
  onImageRejected.mockReset();
  logoProblem.mockReset().mockResolvedValue({ problem: "unreadable" });
  render(
    <DocumentFrameEditor
      headerHtml={HEADER}
      footerHtml="<p>Page</p>"
      onChange={onChange}
      onImageRejected={onImageRejected}
      logo="data:image/png;base64,QQ=="
      samples={{ company: "", title: "", number: "", date: "", page: "1", pages: "2" }}
    />,
  );
  // The editor says it is ready one tick after it is drawn.
  await act(() => new Promise((ready) => setTimeout(ready, 0)));
});

const openMenu = (name: string) =>
  fireEvent.keyDown(screen.getByRole("button", { name }), { key: "Enter" });
const editorOf = (name: string) =>
  (screen.getByRole("textbox", { name }) as unknown as { editor: Editor }).editor;
const item = (name: string) => screen.getByRole("menuitem", { name });

it("offers to delete a row only when another one stays", () => {
  openMenu("Tableau");
  expect(item("Supprimer la ligne")).toHaveAttribute("aria-disabled", "true");
  expect(item("Supprimer la colonne")).not.toHaveAttribute("aria-disabled");
  fireEvent.click(item("Ajouter une ligne"));
  openMenu("Tableau");
  expect(item("Supprimer la ligne")).not.toHaveAttribute("aria-disabled");
});

it("gives back the text it received once a change is undone", () => {
  const editor = editorOf("En-tête");
  act(() => void editor.commands.insertContentAt(3, "x"));
  expect(onChange).toHaveBeenLastCalledWith("header", expect.stringContaining("x"));
  expect(onChange.mock.lastCall?.[1]).not.toBe(HEADER);
  act(() => void editor.commands.undo());
  expect(onChange).toHaveBeenLastCalledWith("header", HEADER);
});

it("names the colours", () => {
  openMenu("Couleur du texte");
  expect(item("Rouge")).toBeInTheDocument();
});

it("says why a layout comes without the logo, only when the header has no picture", async () => {
  const layout = async () => {
    openMenu("Modèles");
    fireEvent.click(item("Tout au centre"));
    await act(() => new Promise((done) => setTimeout(done, 0)));
  };
  await layout();
  expect(onImageRejected).toHaveBeenCalledTimes(1);
  expect(onImageRejected).toHaveBeenCalledWith("unreadable");
  expect(onChange.mock.lastCall?.[1]).toContain("Conserverie Tizra");

  onImageRejected.mockReset();
  act(
    () =>
      void editorOf("En-tête").commands.insertContent(
        '<img src="data:image/png;base64,QQ==" alt="">',
      ),
  );
  await layout();
  expect(onImageRejected).not.toHaveBeenCalled();
});
