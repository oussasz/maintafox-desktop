/** Where each first step leads: the real screen, with its form open when it has one. */
import type { NavigateFunction } from "react-router-dom";

import { LIST_PARAM } from "@/lib/list-links";
import { useAssetStore } from "@/stores/asset-store";
import { usePersonnelStore } from "@/stores/personnel-store";
import { useWoStore } from "@/stores/wo-store";

import type { FirstStepId } from "./first-steps";

/** Opens the team form when the personnel screen shows (`PersonnelPage`). */
export const NEW_TEAM_PATH = "/personnel?tab=teams&new=team";

export function openFirstStep(
  id: FirstStepId,
  navigate: NavigateFunction,
  orderToCloseId: number | null,
): void {
  switch (id) {
    case "site":
      void navigate("/org");
      return;
    case "machine":
      useAssetStore.getState().openCreateForm();
      void navigate("/equipment");
      return;
    case "team":
      void navigate(NEW_TEAM_PATH);
      return;
    case "technician":
      usePersonnelStore.getState().openCreateForm();
      void navigate("/personnel");
      return;
    case "order":
      useWoStore.getState().openCreateForm();
      void navigate("/work-orders");
      return;
    case "close_order":
      void navigate(
        orderToCloseId === null
          ? "/work-orders"
          : `/work-orders?${LIST_PARAM.openWo}=${orderToCloseId}`,
      );
  }
}
