import { useEffect, useState } from "react";

import { NON_STOCK_TYPE_CODE } from "@/components/wo/NonStockPartStatus";
import { warehouseName } from "@/lib/display";
import {
  type InventoryArticleRow,
  listInventoryArticles,
  listInventoryStockBalances,
} from "@/services/inventory-service";
import { addPart } from "@/services/wo-execution-service";
import type { InventoryStockBalance } from "@shared/ipc-types";

import { useMobileT } from "../../i18n";
import { useBackStep } from "../../lib/back-steps";
import { isolate } from "../../lib/bidi";
import { formatQuantity, parseQuantity } from "../../lib/format";
import { type UserError, toUserError } from "../../lib/user-error";
import { ErrorBanner } from "../../ui/feedback";
import {
  Actions,
  Button,
  PickerRow,
  Progress,
  Row,
  SearchField,
  Section,
  Segmented,
  Sheet,
  TextCell,
} from "../../ui/kit";

import { RefusalBanner } from "./RefusalBanner";
import type { RunAction } from "./run-action";

/** Articles shown at once; a longer list is narrowed with the search field. */
const SHOWN = 20;

/**
 * A part that was not planned, taken from the site's stock list: the article, the location it comes
 * from, the quantity used and whether the job needed it (asked for every new line, never assumed).
 * The engine issues it, or records it "à sortir" for a person without the stock right.
 */
export function AddPartSheet({
  open,
  woId,
  onClose,
  run,
  busy,
  refusal,
}: {
  open: boolean;
  woId: number;
  onClose: () => void;
  run: RunAction;
  busy: boolean;
  refusal: string[] | null;
}) {
  const { t, language } = useMobileT();
  const [articles, setArticles] = useState<InventoryArticleRow[] | null>(null);
  const [error, setError] = useState<UserError | null>(null);
  const [search, setSearch] = useState("");
  const [article, setArticle] = useState<InventoryArticleRow | null>(null);
  const [balances, setBalances] = useState<InventoryStockBalance[] | null>(null);
  const [location, setLocation] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [needed, setNeeded] = useState<"" | "yes" | "no">("");
  useBackStep(open, onClose);

  useEffect(() => {
    if (!open) return;
    setArticles(null);
    setError(null);
    setSearch("");
    setArticle(null);
    setQuantity("1");
    setNeeded("");
    let cancelled = false;
    listInventoryArticles({ search: null })
      .then((rows) => {
        // A hors-stock article is bought for a work order, never taken from the store.
        const stock = rows.filter(
          (row) => row.is_active === 1 && row.stocking_type_code !== NON_STOCK_TYPE_CODE,
        );
        if (!cancelled) setArticles(stock);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(toUserError(err, "exec.stockList"));
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    setBalances(null);
    setLocation("");
    if (!article) return;
    let cancelled = false;
    listInventoryStockBalances({ article_id: article.id })
      .then((rows) => {
        if (cancelled) return;
        const held = rows
          .filter((b) => b.available_qty > 0)
          .sort((a, b) => b.available_qty - a.available_qty);
        setBalances(held);
        const usual = held.find((b) => b.location_id === article.preferred_location_id) ?? held[0];
        setLocation(usual ? String(usual.location_id) : "");
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(toUserError(err, "exec.stockList"));
      });
    return () => {
      cancelled = true;
    };
  }, [article]);

  const needle = search.trim().toLocaleLowerCase();
  const matches = (articles ?? []).filter((a) =>
    `${a.article_code} ${a.article_name}`.toLocaleLowerCase().includes(needle),
  );
  const used = parseQuantity(quantity);
  // The PC's form refuses more than the chosen location holds; without the stock right the engine
  // would record it "à sortir" all the same.
  const held = balances?.find((b) => String(b.location_id) === location)?.available_qty ?? null;
  const overStock = used !== null && held !== null && used > held;
  const ready = article !== null && location !== "" && used !== null && needed !== "" && !overStock;

  const save = async () => {
    if (!article || used === null || !ready) return;
    const ok = await run("exec.parts", async () => {
      await addPart({
        wo_id: woId,
        article_id: article.id,
        stock_location_id: Number(location),
        quantity_planned: used,
        auto_reserve: true,
        is_required: needed === "yes",
      });
    });
    if (ok) onClose();
  };

  return (
    <Sheet open={open} title={t("parts.add")} onClose={onClose} closeLabel={t("common.close")}>
      <RefusalBanner lines={refusal} />
      {error ? <ErrorBanner error={error} /> : null}
      {!error && articles === null ? <Progress text={t("common.loading")} /> : null}

      {articles !== null && !article ? (
        <>
          <SearchField value={search} onChange={setSearch} placeholder={t("parts.search")} />
          <Section
            list
            label={t("parts.add")}
            footer={
              matches.length === 0
                ? t("parts.noArticle")
                : matches.length > SHOWN
                  ? t("parts.narrow", { count: matches.length })
                  : null
            }
          >
            {matches.slice(0, SHOWN).map((a) => (
              <li key={a.id}>
                <Row
                  title={<span className="mf-data">{a.article_name}</span>}
                  subtitle={<span className="mf-ltr">{a.article_code}</span>}
                  chevron
                  onClick={() => setArticle(a)}
                />
              </li>
            ))}
          </Section>
        </>
      ) : null}

      {article ? (
        <>
          <Section footer={balances?.length === 0 ? t("parts.noStock") : null}>
            <Row
              title={<span className="mf-data">{article.article_name}</span>}
              subtitle={<span className="mf-ltr">{article.article_code}</span>}
              detail={t("parts.changeArticle")}
              onClick={() => setArticle(null)}
            />
            <PickerRow
              label={t("parts.location")}
              placeholder={t("common.choose")}
              options={(balances ?? []).map((b) => ({
                value: String(b.location_id),
                label: `${warehouseName(b.warehouse_code, b.warehouse_name) || b.warehouse_code} · ${b.location_name ?? b.location_code}`,
                hint: t("parts.available", {
                  qty: isolate(
                    `${formatQuantity(b.available_qty, language)} ${article.unit_symbol}`,
                  ),
                }),
              }))}
              value={location}
              onChange={setLocation}
            />
            <TextCell
              label={`${t("parts.quantity")} (${article.unit_symbol})`}
              inputMode="decimal"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
            />
          </Section>
          <Section header={t("parts.necessity")} footer={t("parts.necessityHint")}>
            <Segmented
              label={t("parts.necessity")}
              options={[
                { value: "yes", label: t("parts.necessaryYes") },
                { value: "no", label: t("parts.necessaryNo") },
              ]}
              value={needed}
              onChange={setNeeded}
            />
          </Section>
          {/* Said beside the button it greys. */}
          {overStock ? (
            <p className="mf-section__footer" role="alert">
              {t("parts.overStock", {
                qty: isolate(`${formatQuantity(held, language)} ${article.unit_symbol}`),
              })}
            </p>
          ) : null}
          <Actions>
            <Button variant="go" disabled={busy || !ready} onClick={() => void save()}>
              {t("parts.save")}
            </Button>
          </Actions>
        </>
      ) : null}
    </Sheet>
  );
}
