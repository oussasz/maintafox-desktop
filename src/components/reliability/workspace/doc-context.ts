/**
 * What the study workspace gives a document canvas: the fit and zoom requests of the menu bar and
 * the hint line. It is a context so the page can keep rendering a document as a plain node
 * (`renderDocument`) while the workspace drives the canvas inside it.
 */
import { createContext, useContext } from "react";

export interface DocWorkspaceValue {
  fitSignal: number;
  zoomSignal: { step: number; n: number };
  hint: string | null;
  onHint: (text: string) => void;
}

const DEFAULT: DocWorkspaceValue = {
  fitSignal: 0,
  zoomSignal: { step: 1, n: 0 },
  hint: null,
  onHint: () => undefined,
};

export const DocWorkspaceContext = createContext<DocWorkspaceValue>(DEFAULT);

export function useDocWorkspace(): DocWorkspaceValue {
  return useContext(DocWorkspaceContext);
}
