/** Refusals of a sign-in without a network (backend code) → their text under `auth:login.offline`. */
const OFFLINE_REFUSALS: Readonly<Record<string, string>> = {
  OFFLINE_FIRST_SIGN_IN: "firstSignIn",
  OFFLINE_DEVICE_REFUSED: "deviceRefused",
  OFFLINE_LICENCE_UNCONFIRMED: "licenceUnconfirmed",
  OFFLINE_LICENCE_REVOKED: "licenceRevoked",
  OFFLINE_LICENCE_EXPIRED: "licenceExpired",
  OFFLINE_LICENCE_REFUSED: "licenceRefused",
  OFFLINE_PERIOD_ENDED: "periodEnded",
  OFFLINE_CLOCK_BACK: "clockBack",
};

export function offlineRefusalKey(code: string | null | undefined): string | undefined {
  return code ? OFFLINE_REFUSALS[code] : undefined;
}
