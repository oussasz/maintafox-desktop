// src/i18n/lazy-page.ts
// `React.lazy` for a routed page that also waits for the page's translation namespaces, so the
// route's Suspense loader shows until both are ready and the page never draws raw "[ns.key]".
import { type ComponentType, lazy } from "react";

import { loadPageNamespaces } from "./page-namespaces";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- same bound as React.lazy
export function lazyPage<T extends ComponentType<any>>(
  page: string,
  load: () => Promise<{ default: T }>,
) {
  return lazy(async () => {
    const [module] = await Promise.all([load(), loadPageNamespaces(page)]);
    return module;
  });
}
