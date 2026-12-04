import { type ReactNode, createContext } from "react";

/**
 * A status shown in the header of every screen under its provider (the signed-in app's sync
 * icon, `components/SyncStatus`). Onboarding screens have none.
 */
export const HeaderStatusContext = createContext<ReactNode>(null);
