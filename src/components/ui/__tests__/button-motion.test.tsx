import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Button } from "../button";

describe("Button status swap", () => {
  it("renders exactly as before when loading / success are not passed", () => {
    render(<Button>Calculer</Button>);
    const button = screen.getByRole("button", { name: "Calculer" });
    expect(button.querySelector(".mf-btn-label")).toBeNull();
    expect(button).not.toHaveAttribute("data-status");
    expect(button).not.toBeDisabled();
    expect(button.className).toContain("mf-btn");
  });

  it("keeps the label in the box and disables the button while loading", () => {
    render(<Button loading>Calculer</Button>);
    const button = screen.getByRole("button", { name: "Calculer" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button).toHaveAttribute("data-status", "loading");
    expect(button.querySelector(".mf-btn-label")).toHaveTextContent("Calculer");
    expect(button.querySelector(".mf-btn-status svg")).not.toBeNull();
  });

  it("shows a check when the action succeeded, and stays clickable", () => {
    render(
      <Button loading={false} success>
        Calculer
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Calculer" });
    expect(button).toHaveAttribute("data-status", "success");
    expect(button).not.toBeDisabled();
    expect(button).not.toHaveAttribute("aria-busy");
  });

  it("is plain again once both flags are false", () => {
    render(
      <Button loading={false} success={false}>
        Calculer
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Calculer" });
    expect(button).not.toHaveAttribute("data-status");
    expect(button.querySelector(".mf-btn-status")).toBeNull();
  });

  it("keeps a caller's disabled flag", () => {
    render(
      <Button loading={false} disabled>
        Calculer
      </Button>,
    );
    expect(screen.getByRole("button", { name: "Calculer" })).toBeDisabled();
  });

  it("leaves asChild alone", () => {
    render(
      <Button asChild loading>
        <a href="/x">Lien</a>
      </Button>,
    );
    expect(screen.getByRole("link", { name: "Lien" })).not.toHaveAttribute("data-status");
  });

  it("gives the filled variants the hover lift and the ghost one only the press", () => {
    render(
      <>
        <Button>Plein</Button>
        <Button variant="ghost">Fantôme</Button>
      </>,
    );
    expect(screen.getByRole("button", { name: "Plein" }).className).toContain("mf-btn-lift");
    expect(screen.getByRole("button", { name: "Fantôme" }).className).not.toContain("mf-btn-lift");
  });
});
