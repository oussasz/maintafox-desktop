/**
 * Plant FMECA rating grids: severity (with its RCM consequence class), occurrence (failures per
 * equipment-year), detection (hidden or evident). Read for everyone, edited with `ram.manage`.
 */
import type { ColumnDef } from "@tanstack/react-table";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data/DataTable";
import { EntityFormDialog, EntityFormFooter, EntityFormHint } from "@/components/entity-form";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DecimalField } from "@/components/ui/decimal-field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useFormatters } from "@/hooks/use-formatters";
import {
  type RatingScales,
  saveReliabilityRatingScales,
} from "@/services/reliability-model-service";

type Kind = "severity" | "occurrence" | "detection";
type Level = RatingScales["severity"][number];
const KINDS: Kind[] = ["severity", "occurrence", "detection"];

export function RatingScalesDialog({
  open,
  onOpenChange,
  scales,
  editable,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  scales: RatingScales;
  editable: boolean;
  onSaved: () => void;
}) {
  const { t, i18n } = useTranslation("reliability");
  const { formatDecimal } = useFormatters();
  const [draft, setDraft] = useState<RatingScales>(scales);
  const [kind, setKind] = useState<Kind>("severity");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (open) {
      setDraft(scales);
    }
  }, [open, scales]);
  const fr = (i18n.resolvedLanguage ?? i18n.language ?? "fr").toLowerCase().startsWith("fr");
  const labelKey = fr ? "label_fr" : "label_en";

  const update = (score: number, patch: Partial<RatingScales["severity"][number]>) =>
    setDraft((d) => ({
      ...d,
      [kind]: d[kind].map((l) => (l.score === score ? { ...l, ...patch } : l)),
    }));

  const levels = [...draft[kind]].sort((a, b) => b.score - a.score);
  const emptyDefinition = (["severity", "occurrence", "detection"] as Kind[]).some((k) =>
    draft[k].some((l) => l[labelKey].trim() === ""),
  );
  const blocked = emptyDefinition;

  const columns: ColumnDef<Level>[] = [
    {
      id: "score",
      header: t("rams.scales.score"),
      cell: ({ row }) => <span className="font-mono">{row.original.score}</span>,
    },
    {
      id: "definition",
      header: t("rams.scales.definition"),
      cell: ({ row }) => {
        const l = row.original;
        return editable ? (
          <Input
            aria-label={t("rams.scales.definitionOf", { score: l.score })}
            value={l[labelKey]}
            onChange={(e) => update(l.score, { [labelKey]: e.target.value })}
          />
        ) : (
          <span className="whitespace-normal">{l[labelKey]}</span>
        );
      },
    },
    {
      id: "extra",
      header: t(`rams.scales.extra.${kind}`),
      cell: ({ row }) => {
        const l = row.original;
        if (kind === "severity") {
          return editable ? (
            <Select
              value={l.consequence ?? ""}
              onValueChange={(v) => update(l.score, { consequence: v })}
            >
              <SelectTrigger aria-label={t("rams.scales.consequenceOf", { score: l.score })}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {["safety", "operational", "non_operational"].map((c) => (
                  <SelectItem key={c} value={c}>
                    {t(`rams.scales.consequence.${c}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            t(`rams.scales.consequence.${l.consequence ?? "non_operational"}`)
          );
        }
        if (kind === "occurrence") {
          return editable ? (
            <DecimalField
              className="w-28"
              decimals={3}
              min={0}
              aria-label={t("rams.scales.thresholdOf", { score: l.score })}
              value={l.min_per_year ?? 0}
              onValueChange={(v) => update(l.score, { min_per_year: v ?? 0 })}
            />
          ) : (
            t("rams.scales.perYear", { value: formatDecimal(l.min_per_year ?? 0, 2) })
          );
        }
        return editable ? (
          <label className="inline-flex items-center gap-f8">
            <Checkbox
              checked={l.hidden ?? false}
              onChange={(e) => update(l.score, { hidden: e.target.checked })}
            />
            {t("rams.scales.hidden")}
          </label>
        ) : l.hidden ? (
          t("rams.scales.hidden")
        ) : (
          t("rams.scales.evident")
        );
      },
    },
  ];

  return (
    <EntityFormDialog
      open={open}
      onOpenChange={(o) => !saving && onOpenChange(o)}
      title={t("rams.scales.title")}
      description={t("rams.scales.hint")}
      size="wide"
      footer={
        editable ? (
          <EntityFormFooter
            cancelLabel={t("rams.common.cancel")}
            primaryLabel={t("rams.scales.save")}
            onCancel={() => onOpenChange(false)}
            cancelDisabled={saving}
            primaryType="button"
            primaryDisabled={blocked}
            primaryLoading={saving}
            onPrimary={async () => {
              setSaving(true);
              try {
                await saveReliabilityRatingScales(draft);
                onOpenChange(false);
                onSaved();
              } catch {
                // global IPC toast (validation codes)
              } finally {
                setSaving(false);
              }
            }}
          />
        ) : (
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("rams.common.close")}
          </Button>
        )
      }
    >
      {!editable ? (
        <p className="text-xs text-text-muted">{t("rams.scales.managedInReference")}</p>
      ) : null}
      {editable ? (
        <EntityFormHint variant="info" role="note">
          {t("rams.scales.plantWide")}
        </EntityFormHint>
      ) : null}
      <Tabs value={kind} onValueChange={(v) => setKind(v as Kind)}>
        <TabsList aria-label={t("rams.scales.title")}>
          {KINDS.map((k) => (
            <TabsTrigger key={k} value={k}>
              {t(`rams.fmeca.${k}`)}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <DataTable
        columns={columns}
        data={levels}
        paginated={false}
        resizableColumns={false}
        storageKey="reliability-rating-scales"
      />
      {editable && blocked ? (
        <p role="alert" className="text-xs text-text-danger">
          {t("rams.scales.definitionRequired")}
        </p>
      ) : null}
    </EntityFormDialog>
  );
}
