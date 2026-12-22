import {
  Format,
  cancel,
  checkPermissions,
  requestPermissions,
  scan,
} from "@tauri-apps/plugin-barcode-scanner";
import { ScanLine, Wrench } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { parseAssetScan } from "@/lib/asset-qr";
import { searchAssets } from "@/services/asset-search-service";
import { toErrorMessage } from "@/utils/errors";
import type { AssetSearchResult, WorkOrder } from "@shared/ipc-types";

import { useSessionLocked } from "../../hooks/use-session-phase";
import { useMobileT } from "../../i18n";
import { useBackStep } from "../../lib/back-steps";
import { isolate } from "../../lib/bidi";
import { findByCode } from "../../lib/equipment";
import { type UserError, toUserError } from "../../lib/user-error";
import { ErrorBanner } from "../../ui/feedback";
import { Actions, Banner, Button, Progress, Row, Screen, SearchField, Section } from "../../ui/kit";
import { ReportFaultScreen } from "../ReportFaultScreen";
import { WorkOrderDetail } from "../wo/WorkOrderDetail";

import { EquipmentCard } from "./EquipmentCard";

const SEARCH_LIMIT = 20;
const SEARCH_DEBOUNCE_MS = 250;
/** The scanner's own way of saying the person closed the camera. */
const SCAN_CANCELLED = /cancel/i;

type Notice =
  | { kind: "cameraRefused" }
  | { kind: "scanFailed" }
  | { kind: "legacyLabel" }
  | { kind: "notFound"; code: string };

/**
 * "Scan": read a machine's label (or type its code or name) and open its card. The camera is used
 * only when the button is tapped. Everything is read from the phone's own copy, so it works with no
 * network.
 */
export function ScanScreen({ userId, active }: { userId: number; active: boolean }) {
  const { t } = useMobileT();
  const [equipment, setEquipment] = useState<AssetSearchResult | null>(null);
  const [workOrder, setWorkOrder] = useState<WorkOrder | null>(null);
  const [reporting, setReporting] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [error, setError] = useState<UserError | null>(null);
  const [busy, setBusy] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const inFlight = useRef(false);
  // One render behind `active`: coming back to the tab, its Back steps go above the tab's own.
  const [onScreen, setOnScreen] = useState(active);
  useEffect(() => setOnScreen(active), [active]);

  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<AssetSearchResult[] | null>(null);

  const closeSub = () => {
    setWorkOrder(null);
    setReporting(false);
  };
  const closeCard = () => {
    closeSub();
    setEquipment(null);
  };
  // Android Back: from the order or the form to the card, from the card to the scan screen.
  // Only while this tab is on screen: Back elsewhere never closes a form nobody is looking at.
  useBackStep(onScreen && equipment !== null, closeCard);
  useBackStep(onScreen && (workOrder !== null || reporting), closeSub);
  // The camera covers the whole screen and has no button of its own: Back closes it.
  const closeCamera = () => void cancel().catch(() => setNotice({ kind: "scanFailed" }));
  useBackStep(cameraOpen, closeCamera);
  // It would also cover the lock screen, which holds Back.
  const cameraBehindLock = useSessionLocked() && cameraOpen;
  const closeCameraRef = useRef(closeCamera);
  closeCameraRef.current = closeCamera;
  useEffect(() => {
    if (cameraBehindLock) closeCameraRef.current();
  }, [cameraBehindLock]);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [equipment, workOrder, reporting]);

  useEffect(() => {
    const wanted = query.trim();
    setMatches(null);
    if (wanted === "") return;
    let cancelled = false;
    const timer = setTimeout(() => {
      searchAssets({ query: wanted, limit: SEARCH_LIMIT, include_decommissioned: true })
        .then((rows) => {
          if (cancelled) return;
          setMatches(rows);
          setError(null);
        })
        .catch((err: unknown) => {
          if (!cancelled) setError(toUserError(err, "scan.search"));
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  const show = (found: AssetSearchResult) => {
    setNotice(null);
    setError(null);
    setEquipment(found);
  };

  async function open(raw: string) {
    const read = parseAssetScan(raw);
    if (read.kind === "legacy_label") {
      setNotice({ kind: "legacyLabel" });
    } else if (read.kind === "text") {
      setQuery(read.text);
    } else {
      try {
        const found = await findByCode(read.code);
        if (found) show(found);
        else setNotice({ kind: "notFound", code: read.code });
      } catch (err) {
        setError(toUserError(err, "scan.lookup"));
      }
    }
  }

  async function scanLabel() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      let permission = await checkPermissions();
      if (permission !== "granted") permission = await requestPermissions();
      if (permission !== "granted") {
        setNotice({ kind: "cameraRefused" });
        return;
      }
      setCameraOpen(true);
      const { content } = await scan({ formats: [Format.QRCode] }).finally(() =>
        setCameraOpen(false),
      );
      if (content) await open(content);
      else setNotice({ kind: "scanFailed" });
    } catch (err) {
      if (!SCAN_CANCELLED.test(toErrorMessage(err))) setNotice({ kind: "scanFailed" });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  if (equipment && workOrder) {
    return (
      <WorkOrderDetail
        wo={workOrder}
        userId={userId}
        backLabel={equipment.asset_code}
        active={active}
        onBack={closeSub}
      />
    );
  }

  if (equipment) {
    return (
      <>
        {/* The card stays mounted under the form, which comes back to it. */}
        <div hidden={reporting}>
          <EquipmentCard
            key={equipment.id}
            equipment={equipment}
            active={active && !reporting}
            onBack={closeCard}
            onOpenWorkOrder={setWorkOrder}
            onReportFault={() => setReporting(true)}
          />
        </div>
        {reporting ? (
          <ReportFaultScreen
            key={equipment.id}
            userId={userId}
            initialEquipment={equipment}
            back={{ label: equipment.asset_code, onBack: closeSub }}
          />
        ) : null}
      </>
    );
  }

  return (
    <Screen title={t("scan.title")} withTabs>
      <Actions>
        <Button variant="filled" disabled={busy} onClick={() => void scanLabel()}>
          <ScanLine size={22} aria-hidden />
          {t("scan.scan")}
        </Button>
      </Actions>
      <p className="mf-section__footer" style={{ textAlign: "center" }}>
        {t("scan.hint")}
      </p>

      {notice ? (
        <Banner tone="warning" alert>
          {notice.kind === "notFound"
            ? t("scan.notFound", { code: isolate(notice.code) })
            : t(`scan.${notice.kind}`)}
        </Banner>
      ) : null}
      {error ? <ErrorBanner error={error} /> : null}

      <SearchField value={query} onChange={setQuery} placeholder={t("scan.search")} />
      {query.trim() !== "" && matches === null && !error ? (
        <Progress text={t("common.loading")} />
      ) : null}
      {matches && matches.length === 0 ? (
        <p className="mf-section__footer" style={{ textAlign: "center" }}>
          {t("di.equipmentNone")}
        </p>
      ) : null}
      {matches && matches.length > 0 ? (
        <Section list label={t("asset.title")}>
          {matches.map((a) => (
            <li key={a.id}>
              <Row
                icon={<Wrench aria-hidden />}
                iconColor="var(--mf-tile-navy)"
                title={
                  <>
                    <span className="mf-ltr" style={{ fontWeight: 600 }}>
                      {a.asset_code}
                    </span>{" "}
                    {a.asset_name}
                  </>
                }
                subtitle={a.org_path ?? a.org_node_name ?? undefined}
                chevron
                disabled={busy}
                onClick={() => show(a)}
              />
            </li>
          ))}
        </Section>
      ) : null}
    </Screen>
  );
}
