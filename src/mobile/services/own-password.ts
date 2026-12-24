// The phone's own IPC calls around the password the technician sets themselves. The change itself
// is the shared `forceChangePassword` (services/auth-service): one rule for the PC and the phone.

import { z } from "zod";

import { invokeSilent } from "@/lib/ipc-invoke";

const ServerReachSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("reachable") }),
  z.object({ state: z.literal("offline") }),
  z.object({ state: z.literal("server_error") }),
  /** `reason`: a blocker of the sync worker (`sync.blockers.*`). */
  z.object({ state: z.literal("blocked"), reason: z.string() }),
]);

export type ServerReach = z.infer<typeof ServerReachSchema>;

/** Asked right before the change: the server must take it before the person's work can leave. */
export async function checkPasswordChangeConnection(): Promise<ServerReach> {
  return ServerReachSchema.parse(await invokeSilent<unknown>("check_password_change_connection"));
}

const OwnKeyStateSchema = z.enum(["accepted", "waiting", "missing"]);

export type OwnKeyState = z.infer<typeof OwnKeyStateSchema>;

/** Whether the server accepted the signed-in person on this phone: until then their work waits. */
export async function getOwnKeyState(): Promise<OwnKeyState> {
  return OwnKeyStateSchema.parse(await invokeSilent<unknown>("get_own_key_state"));
}
