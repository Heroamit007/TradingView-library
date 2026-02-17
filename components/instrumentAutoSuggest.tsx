"use client";

import { useEffect, useRef, useState } from "react";

type Suggestion = {
  tradingsymbol: string;
  instrument_key: string;
  name: string;
  exchange: string;
  instrument_type: string;
};

type InstrumentAutoSuggestProps = {
  apiBase: string;
  value: string;
  onChange: (value: string) => void;
  onSelect: (item: Suggestion) => void;
  placeholder?: string;
};

export default function InstrumentAutoSuggest({
  apiBase,
  value,
  onChange,
  onSelect,
  placeholder = "Search symbol (e.g. RELIANCE, INFY, NIFTY 50)",
}: InstrumentAutoSuggestProps) {
  const [open, setOpen] = useState(false);
  const [activated, setActivated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<Suggestion[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!activated) {
      setOpen(false);
      setLoading(false);
      return;
    }

    const term = value.trim();
    if (!term || term.length < 2 || term.includes("|")) {
      setItems([]);
      setOpen(false);
      setLoading(false);
      setActiveIndex(-1);
      return;
    }

    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ query: term, limit: "10" });
        const response = await fetch(`${apiBase}/search-symbols?${params.toString()}`);
        const payload = (await response.json().catch(() => null)) as { results?: Suggestion[] } | null;
        if (cancelled) return;
        const next = Array.isArray(payload?.results) ? payload.results : [];
        setItems(next);
        setOpen(next.length > 0);
        setActiveIndex(next.length > 0 ? 0 : -1);
      } catch {
        if (!cancelled) {
          setItems([]);
          setOpen(false);
          setActiveIndex(-1);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activated, apiBase, value]);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (!wrapRef.current) return;
      if (!wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  return (
    <div ref={wrapRef} className="relative min-w-0 flex-1">
      <input
        type="text"
        value={value}
        onChange={(e) => {
          if (!activated) setActivated(true);
          onChange(e.target.value);
          if (!open) setOpen(true);
        }}
        onFocus={() => {
          if (!activated) setActivated(true);
          if (items.length > 0) setOpen(true);
        }}
        onKeyDown={(e) => {
          if (!open || items.length === 0) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActiveIndex((prev) => (prev + 1) % items.length);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActiveIndex((prev) => (prev - 1 + items.length) % items.length);
          } else if (e.key === "Enter" && activeIndex >= 0 && activeIndex < items.length) {
            e.preventDefault();
            const selected = items[activeIndex];
            onChange(selected.tradingsymbol);
            onSelect(selected);
            setOpen(false);
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        }}
        placeholder={placeholder}
        className="w-full rounded border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500"
      />

      {open && (
        <div className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded border border-slate-700 bg-slate-900 shadow-xl">
          {loading && <p className="px-3 py-2 text-sm text-slate-400">Searching...</p>}
          {!loading && items.length === 0 && <p className="px-3 py-2 text-sm text-slate-400">No symbols found</p>}
          {!loading &&
            items.map((item, idx) => (
              <button
                key={`${item.instrument_key}-${idx}`}
                type="button"
                className={`block w-full px-3 py-2 text-left text-sm ${
                  idx === activeIndex ? "bg-blue-500/20" : "hover:bg-slate-800"
                }`}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => {
                  onChange(item.tradingsymbol);
                  onSelect(item);
                  setOpen(false);
                }}
              >
                <span className="font-semibold text-slate-100">{item.tradingsymbol}</span>
                <span className="ml-2 text-xs text-slate-500">{item.exchange}</span>
                <p className="truncate text-xs text-slate-400">{item.name}</p>
              </button>
            ))}
        </div>
      )}
    </div>
  );
}
