import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AlertTriangle, Columns3, List } from "lucide-react";
import { describe, expect, it, vi } from "vitest";

import { ViewToggle } from "@/components/layout/ModuleHeaderControls";
import { KpiTile } from "@/components/metrics/KpiTile";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState, TruncationNotice } from "@/components/ui/data-state";
import { StatusChip } from "@/components/ui/status-chip";
import { WO_STATUS_TONE, mfTone, toneOf } from "@/design-system/tone";
import { describeAppError } from "@/lib/app-error";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && "shown" in opts ? `${key}:${String(opts["shown"])}/${String(opts["total"])}` : key,
    i18n: { language: "fr" },
  }),
}));

describe("tone vocabulary", () => {
  it("maps every work-order lifecycle status to a tone and unknown codes to neutral", () => {
    expect(toneOf(WO_STATUS_TONE, "in_progress")).toBe("progress");
    expect(toneOf(WO_STATUS_TONE, "cancelled")).toBe("danger");
    expect(toneOf(WO_STATUS_TONE, "not_a_status")).toBe("neutral");
    expect(toneOf(WO_STATUS_TONE, null)).toBe("neutral");
  });
});

describe("StatusChip", () => {
  it("equipment: a voyant in the tone colour, label in the normal text colour, never a raw code", () => {
    const { container } = render(<StatusChip label="En service" tone="success" kind="equipment" />);
    const label = screen.getByText("En service");
    const chip = label.parentElement as HTMLElement;
    expect(chip.className).toContain("text-foreground");
    // No pill: no border, no tinted background, no tinted text.
    expect(chip.className).not.toMatch(/\bborder\b|bg-tone|text-tone/);
    const lamp = container.querySelector(".mf-voyant") as HTMLElement;
    expect(lamp).not.toBeNull();
    expect(lamp.className).toContain(mfTone.success.lamp);
    expect(lamp).toHaveAttribute("aria-hidden", "true");
  });

  it("flag (the default): an icon in the tone colour instead of the voyant", () => {
    const { container } = render(
      <StatusChip label="Attention" tone="warning" icon={AlertTriangle} />,
    );
    expect(container.querySelector(".mf-voyant")).toBeNull();
    const icon = container.querySelector("svg") as SVGElement;
    for (const cls of mfTone.warning.text.split(" ")) {
      expect(icon.getAttribute("class")).toContain(cls);
    }
  });

  it("flag without an icon takes the tone's own icon, never the voyant", () => {
    const { container } = render(<StatusChip label="Installé" tone="success" />);
    expect(container.querySelector(".mf-voyant")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it("cycle: 5 segments filled up to the record's place in its lifecycle", () => {
    const { container } = render(<StatusChip label="En exécution" flow="wo" code="in_progress" />);
    const mark = container.querySelector(".mf-cycle") as HTMLElement;
    expect(mark.querySelectorAll("i")).toHaveLength(5);
    expect(mark.querySelectorAll("i[data-on]")).toHaveLength(4);
    expect(mark.className).toContain("--lamp-info");
    expect(container.querySelector(".mf-voyant")).toBeNull();
  });

  it("cycle: green when done, red when held or stopped", () => {
    const done = render(<StatusChip label="Clôturé" flow="wo" code="closed" />);
    expect(done.container.querySelector(".mf-cycle")?.className).toContain("--lamp-success");
    expect(done.container.querySelectorAll("i[data-on]")).toHaveLength(5);
    const waiting = render(<StatusChip label="En attente" flow="wo" code="on_hold" />);
    expect(waiting.container.querySelector(".mf-cycle")?.className).toContain("--lamp-warning");
    const held = render(<StatusChip label="Suspendu" flow="permit" code="suspended" />);
    expect(held.container.querySelector(".mf-cycle")?.className).toContain("--lamp-danger");
  });

  it("cycle: an unknown status falls back to a flag, never an invented position", () => {
    const { container } = render(<StatusChip label="?" flow="wo" code="not_a_status" />);
    expect(container.querySelector(".mf-cycle")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it("level: three rising bars filled to the level, red top / amber middle / grey low", () => {
    const top = render(<StatusChip label="Urgente" level={3} />);
    expect(top.container.querySelectorAll(".mf-level i[data-on]")).toHaveLength(3);
    expect(top.container.querySelector(".mf-level")?.className).toContain("--lamp-danger");
    const mid = render(<StatusChip label="Élevée" level={2} />);
    expect(mid.container.querySelectorAll(".mf-level i[data-on]")).toHaveLength(2);
    expect(mid.container.querySelector(".mf-level")?.className).toContain("--lamp-warning");
    const low = render(<StatusChip label="Normale" level={1} />);
    expect(low.container.querySelectorAll(".mf-level i[data-on]")).toHaveLength(1);
    expect(low.container.querySelector(".mf-level")?.className).toContain("--lamp-neutral");
  });

  it("plain: the label alone, muted when off", () => {
    const on = render(<StatusChip label="Actif" kind="plain" />);
    expect(on.container.querySelector("svg, .mf-voyant, .mf-cycle, .mf-level")).toBeNull();
    expect((screen.getByText("Actif").parentElement as HTMLElement).className).toContain(
      "text-foreground",
    );
    const off = render(<StatusChip label="Inactif" kind="plain" muted />);
    expect((off.getByText("Inactif").parentElement as HTMLElement).className).toContain(
      "text-text-muted",
    );
  });
});

describe("Badge as a state", () => {
  it("renders like a StatusChip when it has a tone and keeps the tag look otherwise", () => {
    const { container, rerender } = render(<Badge tone="danger">Expiré</Badge>);
    expect(container.querySelector(".mf-voyant")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
    rerender(
      <Badge tone="success" kind="equipment">
        En service
      </Badge>,
    );
    expect(container.querySelector(".mf-voyant")).not.toBeNull();
    rerender(<Badge variant="secondary">12</Badge>);
    expect(container.querySelector(".mf-voyant")).toBeNull();
    expect((screen.getByText("12") as HTMLElement).className).toContain("rounded-chip");
  });
});

describe("ErrorState", () => {
  it("shows the translated failure, keeps technical details folded, and retries", () => {
    const onRetry = vi.fn();
    render(
      <ErrorState
        error={{ code: "UNKNOWN_CODE_FOR_TEST", message: "Validation failed: disk full" }}
        onRetry={onRetry}
      />,
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("ds.state.loadErrorTitle")).toBeInTheDocument();
    // Unknown codes fall back to the backend text, without the technical prefix.
    expect(screen.getByText("disk full")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "ds.state.retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("describeAppError", () => {
  it("never yields [object Object] for plain IPC reject objects", () => {
    const d = describeAppError({ code: "SOMETHING", message: "Pompe introuvable" });
    expect(d.title).not.toContain("[object Object]");
    expect(`${d.title} ${d.description ?? ""}`).toContain("Pompe introuvable");
    expect(d.code).toBe("SOMETHING");
  });
});

describe("TruncationNotice", () => {
  it("is hidden when every record is shown", () => {
    const { container } = render(<TruncationNotice shown={10} total={10} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("says how many records are shown and loads more on demand", () => {
    const onLoadMore = vi.fn();
    render(<TruncationNotice shown={200} total={1240} onLoadMore={onLoadMore} />);
    expect(screen.getByText("ds.state.truncated:200/1240")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "ds.state.loadMore" }));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });
});

describe("ViewToggle", () => {
  it("exposes each view as a labelled radio and hides permission-gated views", () => {
    const onChange = vi.fn();
    render(
      <ViewToggle
        value="list"
        onChange={onChange}
        options={[
          { value: "list", label: "Liste", icon: List },
          { value: "kanban", label: "Tableau", icon: Columns3 },
          { value: "secret", label: "Intégrité", icon: Columns3, hidden: true },
        ]}
      />,
    );
    expect(screen.getByRole("radio", { name: "Liste" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("radio", { name: "Intégrité" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Tableau" }));
    expect(onChange).toHaveBeenCalledWith("kanban");
  });
});

describe("KpiTile", () => {
  it("is a button that opens the list behind the figure when onOpen is given", () => {
    const onOpen = vi.fn();
    render(<KpiTile label="En retard" value="12" tone="danger" onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("button"));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('keeps the formula behind a "?" that opens on focus', () => {
    render(<KpiTile label="MTBF" value="2 310" unit="h" formula="Temps observé ÷ défaillances" />);
    expect(screen.queryByText("Temps observé ÷ défaillances")).not.toBeInTheDocument();
    fireEvent.focus(screen.getByRole("button", { name: "ds.help.open" }));
    expect(screen.getByText("Temps observé ÷ défaillances")).toBeInTheDocument();
  });

  it('puts the "?" beside the tile\'s button, never inside it, when the tile opens a list', () => {
    const onOpen = vi.fn();
    render(<KpiTile label="Défaillances" value="12" formula="OT correctifs" onOpen={onOpen} />);
    const help = screen.getByRole("button", { name: "ds.help.open" });
    const tile = screen.getByRole("button", { name: /Défaillances: 12/ });
    expect(tile.contains(help)).toBe(false);
    fireEvent.click(help);
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.getByText("OT correctifs")).toBeInTheDocument();
  });

  it("is static text without onOpen", () => {
    render(<KpiTile label="Total" value="40" />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByText("40")).toBeInTheDocument();
  });

  it("keeps Greek symbols out of the label's capitals", () => {
    render(<KpiTile label="Forme β" value="2,30" />);
    const beta = screen.getByText("β");
    expect(beta.tagName).toBe("SPAN");
    expect(beta.className).toContain("normal-case");
  });

  it("shows the trend on the sub-line in its tone and names what the tile opens", () => {
    render(
      <KpiTile
        label="Respect du planning"
        value="78,8 %"
        hint="12 derniers mois"
        trend={{ label: "+6,8 pts vs période précédente", tone: "success" }}
        onOpen={vi.fn()}
        openLabel="Ouvrir le planning hebdomadaire"
      />,
    );
    expect(screen.getByText("+6,8 pts vs période précédente").className).toContain(
      mfTone.success.text,
    );
    const tile = screen.getByRole("button", {
      name: "Respect du planning: 78,8 %. 12 derniers mois. +6,8 pts vs période précédente. Ouvrir le planning hebdomadaire",
    });
    expect(tile).toHaveAttribute("title", "Ouvrir le planning hebdomadaire");
  });

  it("gives the full name to the tooltip and screen readers when the label is short", () => {
    render(<KpiTile label="Forme β" fullLabel="Paramètre de forme β" value="2,30" />);
    expect(screen.getByTitle("Paramètre de forme β")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("Paramètre de forme β")).toHaveClass("sr-only");
  });
});

describe("ConfirmDialog", () => {
  it("runs the action, then closes", async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const onOpenChange = vi.fn();
    render(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        description="L'article sera masqué des opérations."
        confirmLabel="Désactiver l'article"
        destructive
        onConfirm={onConfirm}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Désactiver l'article" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("stays open when the action fails", async () => {
    const onConfirm = vi.fn().mockRejectedValue({ code: "X", message: "refused" });
    const onOpenChange = vi.fn();
    render(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        description="d"
        confirmLabel="Supprimer"
        onConfirm={onConfirm}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Supprimer" }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalled());
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });
});
