// Asked once on this phone, after the first sign-in: may the app warn of a new work order? It says
// what the warning cannot do before Android's own question appears.

import { BellRing } from "lucide-react";
import { useEffect, useState } from "react";

import { useMobileT } from "../i18n";
import { askNotificationPermission, notificationPermission } from "../lib/phone-notify";
import { Actions, Banner, Button } from "../ui/kit";

export const NOTIFICATION_ASKED_KEY = "maintafox-mobile:notification-asked";

function alreadyAsked(): boolean {
  try {
    return localStorage.getItem(NOTIFICATION_ASKED_KEY) !== null;
  } catch {
    return true;
  }
}

export function NotificationQuestion() {
  const { t } = useMobileT();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (alreadyAsked()) return;
    let cancelled = false;
    notificationPermission()
      .then((permission) => {
        if (!cancelled) setOpen(permission === "ask");
      })
      .catch((err: unknown) => console.warn("notification permission unknown", err));
    return () => {
      cancelled = true;
    };
  }, []);

  function answered() {
    try {
      localStorage.setItem(NOTIFICATION_ASKED_KEY, "1");
    } catch {
      // Storage unavailable: asked again next run.
    }
    setOpen(false);
  }

  if (!open) return null;
  return (
    <>
      <Banner tone="info" icon={<BellRing size={20} aria-hidden />} title={t("notify.askTitle")}>
        {t("notify.askText")}
      </Banner>
      <Actions row>
        <Button variant="gray" onClick={answered}>
          {t("notify.notNow")}
        </Button>
        <Button
          onClick={() => {
            answered();
            void askNotificationPermission().catch((err: unknown) =>
              console.warn("notification permission request failed", err),
            );
          }}
        >
          {t("notify.allow")}
        </Button>
      </Actions>
    </>
  );
}
