import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { DateField } from "@/components/ui/date-field";
import { DateTimeField } from "@/components/ui/date-time-field";
import { TimeInput, holdForBadTime } from "@/components/ui/time-input";
import { i18n, initI18n } from "@/i18n";

beforeAll(() => initI18n());
beforeEach(async () => {
  await i18n.changeLanguage("fr");
});

function Harness({ initial = "", min, max }: { initial?: string; min?: string; max?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <DateField id="d" value={value} onChange={setValue} min={min} max={max} />
      <output data-testid="value">{value}</output>
    </>
  );
}

const box = () => screen.getByRole("textbox") as HTMLInputElement;
const value = () => screen.getByTestId("value").textContent;

describe("DateField", () => {
  it("shows an ISO value as dd/mm/yyyy in French and keeps the stored value ISO", () => {
    render(<Harness initial="2026-10-25" />);
    expect(box().value).toBe("25/10/2026");
    expect(value()).toBe("2026-10-25");
  });

  it("reads a typed date into an ISO value", () => {
    render(<Harness />);
    fireEvent.change(box(), { target: { value: "03/11/2026" } });
    expect(value()).toBe("2026-11-03");
  });

  it("holds no value while the text is unfinished or impossible", () => {
    render(<Harness initial="2026-10-25" />);
    fireEvent.change(box(), { target: { value: "03/11/2" } });
    expect(value()).toBe("");
    fireEvent.change(box(), { target: { value: "31/02/2026" } });
    expect(value()).toBe("");
    expect(box()).toHaveAttribute("aria-invalid", "true");
  });

  it("passes only a finished date while typing, and reads a short year on Enter or blur", () => {
    render(<Harness />);
    fireEvent.change(box(), { target: { value: "2026-10-25" } });
    expect(value()).toBe("2026-10-25");
    fireEvent.change(box(), { target: { value: "03/11/20" } });
    expect(value()).toBe("");
    expect(box().value).toBe("03/11/20");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(value()).toBe("2020-11-03");
    fireEvent.change(box(), { target: { value: "5.1.26" } });
    expect(value()).toBe("");
    expect(box().value).toBe("5.1.26");
    fireEvent.blur(box());
    expect(value()).toBe("2026-01-05");
  });

  it("flags a date outside the bounds and passes it on, so the form can say why it refuses it", () => {
    render(<Harness min="2026-10-01" max="2026-10-31" />);
    fireEvent.change(box(), { target: { value: "05/11/2026" } });
    expect(value()).toBe("2026-11-05");
    expect(box()).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(box(), { target: { value: "05/10/2026" } });
    expect(value()).toBe("2026-10-05");
  });

  it("picks a day from the calendar", () => {
    render(<Harness initial="2026-10-25" />);
    fireEvent.click(screen.getByRole("button", { name: "Choisir une date" }));
    const day = screen.getAllByRole("button").find((b) => b.textContent === "12");
    expect(day).toBeDefined();
    fireEvent.pointerDown(day as HTMLElement);
    expect(value()).toBe("2026-10-12");
    expect(box().value).toBe("12/10/2026");
  });

  it("follows the app language", async () => {
    await i18n.changeLanguage("en");
    render(<Harness initial="2026-10-25" />);
    expect(box().value).toBe("10/25/2026");
  });
});

describe("TimeInput", () => {
  it("reads a typed 24-hour time and keeps the value HH:mm", () => {
    function T() {
      const [v, setV] = useState("");
      return (
        <>
          <TimeInput value={v} onChange={setV} />
          <output data-testid="value">{v}</output>
        </>
      );
    }
    render(<T />);
    fireEvent.change(box(), { target: { value: "8h05" } });
    expect(value()).toBe("08:05");
    fireEvent.change(box(), { target: { value: "2560" } });
    expect(value()).toBe("");
  });
});

/** Types one key at a time at the end of the box, as a person does. */
const type = (el: HTMLInputElement, keys: string) => {
  for (const key of keys) fireEvent.change(el, { target: { value: el.value + key } });
};

describe("TimeInput typed key by key", () => {
  it.each([
    ["14:00", "14:00"],
    ["1400", "14:00"],
    ["14h00", "14:00"],
    ["9:30", "09:30"],
    ["930", "09:30"],
    ["0930", "09:30"],
  ])("reads %s as %s", (keys, time) => {
    function T() {
      const [v, setV] = useState("");
      return (
        <>
          <TimeInput value={v} onChange={setV} />
          <output data-testid="value">{v}</output>
        </>
      );
    }
    render(<T />);
    type(box(), keys);
    expect(value()).toBe(time);
    fireEvent.blur(box());
    expect(box().value).toBe(time);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(holdForBadTime()).toBe(false);
  });

  it("holds a save while the time cannot be read, says why and keeps the date", () => {
    function T() {
      const [v, setV] = useState("");
      return <DateTimeField id="dt" value={v} onChange={setV} />;
    }
    render(<T />);
    const [dateBox, timeBox] = screen.getAllByRole("textbox") as HTMLInputElement[];
    fireEvent.change(dateBox as HTMLInputElement, { target: { value: "25/12/2026" } });
    fireEvent.change(timeBox as HTMLInputElement, { target: { value: "" } });
    type(timeBox as HTMLInputElement, "25:00");
    expect(screen.queryByRole("alert")).toBeNull();
    let held = false;
    act(() => {
      held = holdForBadTime();
    });
    expect(held).toBe(true);
    // The same field behind an open dialog holds nothing: that save is another form's.
    const behind = (timeBox as HTMLInputElement).closest("div") as HTMLElement;
    behind.setAttribute("aria-hidden", "true");
    expect(holdForBadTime()).toBe(false);
    behind.removeAttribute("aria-hidden");
    expect(screen.getByRole("alert")).toHaveTextContent("Heure non valide");
    expect(document.activeElement).toBe(timeBox);
    expect(dateBox?.value).toBe("25/12/2026");
    fireEvent.change(timeBox as HTMLInputElement, { target: { value: "14:00" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(holdForBadTime()).toBe(false);
  });
});

describe("DateTimeField", () => {
  it("shows an offered day that is known only after the field is on screen", () => {
    const field = (initialDate?: string) => (
      <DateTimeField id="dt" value="" onChange={() => undefined} initialDate={initialDate} />
    );
    const { rerender } = render(field());
    const dateBox = () => screen.getAllByRole("textbox")[0] as HTMLInputElement;
    expect(dateBox().value).toBe("");
    rerender(field("2026-12-27"));
    expect(dateBox().value).toBe("27/12/2026");
    // Cleared by the person, then the form is busy for a moment: the day stays cleared.
    fireEvent.change(dateBox(), { target: { value: "" } });
    rerender(field());
    rerender(field("2026-12-27"));
    expect(dateBox().value).toBe("");
  });

  it("offers a day with the time left to type, and reports nothing until then", () => {
    function T() {
      const [v, setV] = useState("");
      return (
        <>
          <DateTimeField id="dt" value={v} onChange={setV} initialDate="2026-12-27" />
          <output data-testid="value">{v}</output>
        </>
      );
    }
    render(<T />);
    const [dateBox, timeBox] = screen.getAllByRole("textbox") as HTMLInputElement[];
    expect(dateBox?.value).toBe("27/12/2026");
    expect(timeBox?.value).toBe("");
    expect(value()).toBe("");
    fireEvent.change(timeBox as HTMLInputElement, { target: { value: "09:00" } });
    expect(value()).toBe("2026-12-27T09:00");
  });

  it("combines date and time into YYYY-MM-DDTHH:mm and waits for both parts", () => {
    function T() {
      const [v, setV] = useState("");
      return (
        <>
          <DateTimeField id="dt" value={v} onChange={setV} />
          <output data-testid="value">{v}</output>
        </>
      );
    }
    render(<T />);
    const [dateBox, timeBox] = screen.getAllByRole("textbox") as HTMLInputElement[];
    fireEvent.change(dateBox as HTMLInputElement, { target: { value: "25/10/2026" } });
    expect(value()).toBe("2026-10-25T08:00");
    fireEvent.change(timeBox as HTMLInputElement, { target: { value: "14:30" } });
    expect(value()).toBe("2026-10-25T14:30");
    fireEvent.change(timeBox as HTMLInputElement, { target: { value: "14:" } });
    expect(value()).toBe("");
    expect((dateBox as HTMLInputElement).value).toBe("25/10/2026");
  });
});
