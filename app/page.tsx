"use client";

import { useState } from "react";
import TradeViewChart from "@/components/tradeViewChart";
import Watchlist from "@/components/watchlist";

export default function HomePage() {
  const apiBase = process.env.NEXT_PUBLIC_FLASK_API_BASE_URL ?? "http://localhost:8000";
  const [selectedInstrumentKey, setSelectedInstrumentKey] = useState("NSE_INDEX|Nifty 50");
  const [activeBottomTab, setActiveBottomTab] = useState<"pine" | "strategy" | "trading">("pine");

  return (
    <main className="min-h-screen bg-[radial-gradient(circle_at_top,#111c33_0%,#0b1220_45%,#070b14_100%)] px-2 py-3 sm:px-4 sm:py-4">
      <header className="mb-3 flex items-center justify-between rounded-xl border border-slate-700/80 bg-slate-900/70 px-3 py-2 shadow-[0_0_0_1px_rgba(15,23,42,0.4),0_20px_40px_-20px_rgba(2,6,23,0.8)] backdrop-blur sm:px-4">
        <div>
          <h1 className="text-sm font-semibold tracking-wide text-slate-100 sm:text-base">TradingView Chart</h1>
          <p className="text-[11px] text-slate-400 sm:text-xs">Live charting workspace</p>
        </div>
        <div className="hidden items-center gap-2 sm:flex">
          <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[11px] text-emerald-300">
            Live Feed
          </span>
          <span className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-300">
            NSE/BSE
          </span>
        </div>
      </header>

      <div className="grid grid-cols-[minmax(130px,38vw)_minmax(0,1fr)] gap-2 sm:grid-cols-[minmax(190px,32vw)_minmax(0,1fr)] sm:gap-3 lg:grid-cols-[290px_minmax(0,1fr)]">
        <div className="min-w-0 self-start">
          <Watchlist
            apiBase={apiBase}
            pageSize={5}
            selectedInstrumentKey={selectedInstrumentKey}
            onSelect={(item) => {
              setSelectedInstrumentKey(item.instrument_key);
            }}
          />
        </div>
        <div className="min-w-0 rounded-xl border border-slate-700/80 bg-slate-900/60 p-2 shadow-[0_16px_40px_-24px_rgba(2,6,23,0.9)] backdrop-blur sm:p-3">
          <TradeViewChart
            externalSymbol={selectedInstrumentKey}
            onSymbolChange={(instrumentKey) => setSelectedInstrumentKey(instrumentKey)}
          />
        </div>
      </div>

      <section className="mt-3 rounded-xl border border-slate-700/80 bg-slate-900/60 p-2 shadow-[0_16px_40px_-24px_rgba(2,6,23,0.9)]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setActiveBottomTab("pine")}
            className={`rounded px-3 py-1 text-xs ${
              activeBottomTab === "pine" ? "bg-blue-500/20 text-blue-300" : "text-slate-300 hover:bg-slate-800"
            }`}
          >
            Pine Editor
          </button>
          <button
            type="button"
            onClick={() => setActiveBottomTab("strategy")}
            className={`rounded px-3 py-1 text-xs ${
              activeBottomTab === "strategy"
                ? "bg-blue-500/20 text-blue-300"
                : "text-slate-300 hover:bg-slate-800"
            }`}
          >
            Strategy Tester
          </button>
          <button
            type="button"
            onClick={() => setActiveBottomTab("trading")}
            className={`rounded px-3 py-1 text-xs ${
              activeBottomTab === "trading"
                ? "bg-blue-500/20 text-blue-300"
                : "text-slate-300 hover:bg-slate-800"
            }`}
          >
            Trading Panel
          </button>
        </div>
        <div className="mt-2 rounded border border-slate-700 bg-slate-950/70 p-3 text-xs text-slate-400">
          {activeBottomTab === "pine" && "Pine Editor panel placeholder. You can wire your script editor here."}
          {activeBottomTab === "strategy" &&
            "Strategy Tester panel placeholder. Add backtest metrics and trade list here."}
          {activeBottomTab === "trading" &&
            "Trading Panel placeholder. Add order entry, positions, and orderbook widgets here."}
        </div>
      </section>
    </main>
  );
}
