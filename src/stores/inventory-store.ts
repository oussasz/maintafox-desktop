import { create } from "zustand";

import { appErrorReason } from "@/lib/app-error";
import {
  type InventoryArticleRow,
  createInventoryArticle,
  listInventoryArticleFamilies,
  listInventoryArticles,
  listInventoryLocations,
  listInventoryWarehouses,
  updateInventoryArticle,
} from "@/services/inventory-service";
import type {
  ArticleFamily,
  InventoryArticleInput,
  StockLocation,
  Warehouse,
} from "@shared/ipc-types";

interface InventoryStoreState {
  families: ArticleFamily[];
  warehouses: Warehouse[];
  locations: StockLocation[];
  articles: InventoryArticleRow[];
  loading: boolean;
  saving: boolean;
  /** Last failure (load or save) as text, kept for callers that show it inline. */
  error: string | null;
  /** Raw failure of the last `loadAll` (for `ErrorState`); null once a load succeeds. */
  loadError: unknown;
  articleSearch: string;

  loadAll: () => Promise<void>;
  /** Re-reads the articles behind the shown list (same search), after the stock moved. */
  refreshArticles: () => Promise<void>;
  setArticleSearch: (search: string) => Promise<void>;
  createArticle: (input: InventoryArticleInput) => Promise<void>;
  updateArticle: (id: number, rowVersion: number, input: InventoryArticleInput) => Promise<void>;
}

/** Latest read of the articles: an older answer never replaces a newer one. */
let articlesRead = 0;

export const useInventoryStore = create<InventoryStoreState>()((set, get) => ({
  families: [],
  warehouses: [],
  locations: [],
  articles: [],
  loading: false,
  saving: false,
  error: null,
  loadError: null,
  articleSearch: "",

  loadAll: async () => {
    const read = ++articlesRead;
    set({ loading: true, error: null });
    try {
      const { articleSearch } = get();
      // Stock balances are fetched per context (adjustment dialog, article detail, dashboards).
      // listInventoryStockBalances() remains available in inventory-service.
      const [families, warehouses, locations, articles] = await Promise.all([
        listInventoryArticleFamilies(),
        listInventoryWarehouses(),
        listInventoryLocations(null),
        listInventoryArticles({ search: articleSearch || null }),
      ]);
      set({
        families,
        warehouses,
        locations,
        loadError: null,
        ...(read === articlesRead ? { articles } : {}),
      });
    } catch (err) {
      set({ error: appErrorReason(err), loadError: err });
    } finally {
      set({ loading: false });
    }
  },

  refreshArticles: async () => {
    const read = ++articlesRead;
    try {
      const articles = await listInventoryArticles({ search: get().articleSearch || null });
      if (read === articlesRead) set({ articles });
    } catch {
      // Figures known to be old are not left as they are: the full load shows its failure.
      if (read === articlesRead) await get().loadAll();
    }
  },

  setArticleSearch: async (search) => {
    set({ articleSearch: search });
    await get().loadAll();
  },

  createArticle: async (input) => {
    set({ saving: true, error: null });
    try {
      await createInventoryArticle(input);
      await get().loadAll();
    } catch (err) {
      set({ error: appErrorReason(err) });
      throw err;
    } finally {
      set({ saving: false });
    }
  },

  updateArticle: async (id, rowVersion, input) => {
    set({ saving: true, error: null });
    try {
      await updateInventoryArticle(id, rowVersion, input);
      await get().loadAll();
    } catch (err) {
      set({ error: appErrorReason(err) });
      throw err;
    } finally {
      set({ saving: false });
    }
  },
}));
