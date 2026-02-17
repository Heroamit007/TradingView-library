"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type WatchlistItem = {
  tradingsymbol: string;
  instrument_key: string;
  name: string;
  exchange: string;
  instrument_type: string;
};

type WatchlistResponse = {
  category: string;
  page: number;
  page_size: number;
  total: number;
  has_more: boolean;
  items: WatchlistItem[];
};

type Category = {
  id: string;
  label: string;
};

const CATEGORIES: Category[] = [
  { id: "nifty50", label: "Nifty 50" },
  { id: "fno", label: "FNO" },
  { id: "fno_stock", label: "FNO Stocks" },
  { id: "bank", label: "Bank" },
  { id: "high_dividend", label: "High Dividend" },
];

type WatchlistProps = {
  apiBase: string;
  pageSize?: number;
  onSelect?: (item: WatchlistItem) => void;
  selectedInstrumentKey?: string;
};

export default function Watchlist({
  apiBase,
  pageSize = 5,
  onSelect,
  selectedInstrumentKey,
}: WatchlistProps) {
  const [activeCategory, setActiveCategory] = useState<string>(CATEGORIES[0].id);
  const [items, setItems] = useState<WatchlistItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>("");
  const listRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  const canLoadMore = useMemo(() => !loading && hasMore, [loading, hasMore]);

  const loadPage = useCallback(
    async (category: string, nextPage: number, replace = false) => {
      setLoading(true);
      setError("");
      try {
        const params = new URLSearchParams({
          category,
          page: String(nextPage),
          page_size: String(pageSize),
        });
        const response = await fetch(`${apiBase}/watchlist?${params.toString()}`);
        const payload = (await response.json().catch(() => null)) as WatchlistResponse | { error?: string } | null;
        if (!response.ok) {
          const message = payload && "error" in payload && payload.error ? payload.error : `HTTP ${response.status}`;
          throw new Error(message);
        }
        const data = payload as WatchlistResponse;
        setItems((prev) => {
          const merged = replace ? data.items : [...prev, ...data.items];
          const deduped: WatchlistItem[] = [];
          const seen = new Set<string>();
          for (const item of merged) {
            if (seen.has(item.instrument_key)) continue;
            seen.add(item.instrument_key);
            deduped.push(item);
          }
          return deduped;
        });
        setHasMore(Boolean(data.has_more));
        setPage(nextPage);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Failed to load watchlist";
        setError(message);
      } finally {
        setLoading(false);
      }
    },
    [apiBase, pageSize]
  );

  useEffect(() => {
    void loadPage(activeCategory, 1, true);
  }, [activeCategory, loadPage]);

  useEffect(() => {
    const node = sentinelRef.current;
    const root = listRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const [entry] = entries;
        if (!entry?.isIntersecting || !canLoadMore) return;
        void loadPage(activeCategory, page + 1, false);
      },
      { root, rootMargin: "80px 0px" }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [activeCategory, canLoadMore, loadPage, page]);

  return (
    <section className="w-full min-w-0 space-y-3 rounded-xl border border-slate-700 bg-slate-950/70 p-3 shadow-[0_16px_32px_-24px_rgba(15,23,42,0.9)] sm:p-4">
      <h2 className="text-base font-semibold text-slate-100 sm:text-lg">Watchlist</h2>
      <div className="space-y-1">
        {/* <label htmlFor="watchlist-category" className="text-xs font-medium uppercase tracking-wide text-slate-400">
          Category
        </label> */}
        <select
          id="watchlist-category"
          value={activeCategory}
          disabled={loading}
          onChange={(e) => {
            const nextCategory = e.target.value;
            setActiveCategory(nextCategory);
            setItems([]);
            setPage(1);
            setHasMore(true);
          }}
          className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none ring-blue-600/30 focus:ring"
        >
          {CATEGORIES.map((cat) => (
            <option key={cat.id} value={cat.id}>
              {cat.label}
            </option>
          ))}
        </select>
      </div>

      <div
        ref={listRef}
        className="h-[42vh] overflow-y-auto rounded-lg border border-slate-800 bg-slate-900/80 sm:h-[55vh] lg:h-[calc(100vh-200px)]"
      >
        {items.map((item, idx) => (
          <button
            key={`${item.instrument_key}-${idx}`}
            type="button"
            onClick={() => onSelect?.(item)}
            className={`block w-full border-b px-2.5 py-2 text-left transition sm:px-3 sm:py-2 ${
              selectedInstrumentKey === item.instrument_key
                ? "bg-blue-500/15 ring-1 ring-inset ring-blue-500/40"
                : "hover:bg-slate-800/80"
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="truncate pr-2 font-semibold text-slate-100">{item.tradingsymbol}</span>
              <span className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[10px] text-slate-400">
                {item.exchange}
              </span>
            </div>
            <p className="truncate text-xs text-slate-400">{item.name}</p>
          </button>
        ))}

        {loading && <p className="px-3 py-2 text-sm text-slate-400">Loading...</p>}
        {!loading && items.length === 0 && !error && <p className="px-3 py-2 text-sm text-slate-400">No data</p>}
        {error && <p className="px-3 py-2 text-sm text-red-600">{error}</p>}
        <div ref={sentinelRef} className="h-1 w-full" />
        {!loading && !hasMore && items.length > 0 && (
          <p className="px-3 py-2 text-xs text-slate-500">End of list</p>
        )}
      </div>
    </section>
  );
}
