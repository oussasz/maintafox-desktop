import { UserX } from "lucide-react";

import { useMobileT } from "../i18n";

import { Banner, Hero } from "./kit";

/**
 * The licence server no longer knows this phone and nothing on it can renew its access
 * (`BLOCKER_ENROLMENT_NEEDED`, `worker.rs`). Shown where nobody is signed in, so without knowing
 * whether work still waits: both cases are told, the one that loses work first.
 */
export function EnrolAgainMessage() {
  const { t } = useMobileT();
  return (
    <>
      <Hero
        icon={<UserX size={40} strokeWidth={2.2} aria-hidden />}
        title={t("activation.enrolAgainTitle")}
        text={t("activation.enrolAgainText")}
      />
      <Banner tone="warning">{t("activation.enrolAgainUnsent")}</Banner>
      <Banner tone="info">{t("activation.enrolAgainSent")}</Banner>
    </>
  );
}
