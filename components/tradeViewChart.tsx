"use client";

import { useEffect, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  type ISeriesApi,
  type LineWidth,
  LineSeries,
  TickMarkType,
  createChart,
  type IChartApi,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import InstrumentAutoSuggest from "@/components/instrumentAutoSuggest";
import type { IndicatorConfig } from "@/lib/chartIndicators";
import {
  TOOL_PALETTE,
  createNote,
  createText,
  createTrendLine,
  type ChartPoint,
  type DrawingTool,
  type DrawingToolKind,
  type NoteTool,
  type TextTool,
  type TrendLineTool,
} from "@/lib/chartDrawingTools";

type Candle = {
  time: Time;
  open: number;
  high: number;
  low: number;
  close: number;
};

type TradeViewChartProps = {
  externalSymbol?: string;
  onSymbolChange?: (instrumentKey: string) => void;
};

type DrawingContextMenuState = {
  open: boolean;
  x: number;
  y: number;
  drawingId: string | null;
};

type IntervalOption = {
  id: "1minute" | "5minute" | "15minute" | "30minute" | "60minute" | "day";
  label: string;
};

const buildInteractionOptions = (enabled: boolean) => ({
  handleScroll: {
    mouseWheel: enabled,
    pressedMouseMove: enabled,
    horzTouchDrag: enabled,
    vertTouchDrag: enabled,
  },
  handleScale: {
    mouseWheel: enabled,
    pinch: enabled,
    axisPressedMouseMove: { time: enabled, price: enabled },
    axisDoubleClickReset: enabled,
  },
});

const formatChartTime = (time: Time) => {
  const asNumber = Number(time);
  if (Number.isNaN(asNumber)) return String(time);
  const d = new Date(asNumber * 1000);
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(d);
};

const formatAxisDate = (time: Time) => {
  const asNumber = Number(time);
  if (Number.isNaN(asNumber)) return "";
  const d = new Date(asNumber * 1000);
  const { day, month } = getIstParts(d);
  return `${Number(day)}/${Number(month)}`;
};

const IST_DATE_TIME_PARTS = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const getIstParts = (d: Date) => {
  const parts = IST_DATE_TIME_PARTS.formatToParts(d);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
  };
};

const API_BASE = process.env.NEXT_PUBLIC_FLASK_API_BASE_URL ?? "http://localhost:8000";
const DEFAULT_VISIBLE_BARS = 80;
const DRAWINGS_STORAGE_PREFIX = "tv_drawings_v1";
const FUTURE_RIGHT_OFFSET = 220;

const SYMBOL_ALIASES: Record<string, string> = {
  NIFTY: "NSE_INDEX|Nifty 50",
  NIFTY50: "NSE_INDEX|Nifty 50",
  "NIFTY 50": "NSE_INDEX|Nifty 50",
  RELIANCE: "NSE_EQ|INE002A01018",
  BANKNIFTY: "NSE_INDEX|Nifty Bank",
  NIFTYBANK: "NSE_INDEX|Nifty Bank",
  FINNIFTY: "NSE_INDEX|Nifty Fin Service",
  SENSEX: "BSE_INDEX|SENSEX",
};

const INDICATOR_CONFIGS: IndicatorConfig[] = [
  {
    id: "sma20",
    kind: "sma",
    label: "SMA 20",
    params: { period: 20 },
    outputs: [{ key: "main", label: "SMA", color: "#f59e0b", lineWidth: 2 }],
  },
  {
    id: "ema50",
    kind: "ema",
    label: "EMA 50",
    params: { period: 50 },
    outputs: [{ key: "main", label: "EMA", color: "#8b5cf6", lineWidth: 2 }],
  },
  {
    id: "rsi14",
    kind: "rsi",
    label: "RSI 14",
    params: { period: 14 },
    outputs: [{ key: "main", label: "RSI", color: "#2563eb", lineWidth: 2 }],
  },
  {
    id: "macd",
    kind: "macd",
    label: "MACD (12,26,9)",
    params: { fastperiod: 12, slowperiod: 26, signalperiod: 9 },
    outputs: [
      { key: "macd", label: "MACD", color: "#0ea5e9", lineWidth: 2 },
      { key: "signal", label: "Signal", color: "#f97316", lineWidth: 2 },
      { key: "hist", label: "Hist", color: "#64748b", lineWidth: 1 },
    ],
  },
  {
    id: "bbands20",
    kind: "bbands",
    label: "BBANDS 20",
    params: { period: 20, nbdevup: 2, nbdevdn: 2 },
    outputs: [
      { key: "upper", label: "Upper", color: "#22c55e", lineWidth: 1 },
      { key: "middle", label: "Middle", color: "#f59e0b", lineWidth: 1 },
      { key: "lower", label: "Lower", color: "#ef4444", lineWidth: 1 },
    ],
  },
  {
    id: "atr14",
    kind: "atr",
    label: "ATR 14",
    params: { period: 14 },
    outputs: [{ key: "main", label: "ATR", color: "#14b8a6", lineWidth: 2 }],
  },
  {
    id: "adx14",
    kind: "adx",
    label: "ADX 14",
    params: { period: 14 },
    outputs: [{ key: "main", label: "ADX", color: "#7c3aed", lineWidth: 2 }],
  },
];
const AVAILABLE_DRAWING_TOOLS = TOOL_PALETTE.filter(
  (item) => item.kind !== "fibonacci" && item.kind !== "pattern"
);
const INTERVAL_OPTIONS: IntervalOption[] = [
  { id: "1minute", label: "1m" },
  { id: "5minute", label: "5m" },
  { id: "15minute", label: "15m" },
  { id: "30minute", label: "30m" },
  { id: "60minute", label: "1H" },
  { id: "day", label: "1D" },
];

const intervalSeconds = (interval: IntervalOption["id"]): number => {
  if (interval === "day") return 24 * 60 * 60;
  const minutes = Number(interval.replace("minute", ""));
  return Number.isFinite(minutes) && minutes > 0 ? minutes * 60 : 60;
};

const normalizeSymbol = (raw: string) => {
  const input = raw.trim();
  if (!input) return "";

  if (input.includes("|")) {
    return input;
  }

  const upperInput = input.toUpperCase();
  return SYMBOL_ALIASES[upperInput] ?? upperInput;
};

const toChartTime = (raw: unknown): Time | null => {
  if (typeof raw === "number") {
    const seconds = raw > 1_000_000_000_000 ? Math.floor(raw / 1000) : raw;
    return seconds as UTCTimestamp;
  }

  if (typeof raw === "string") {
    const trimmed = raw.trim();

    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      const seconds = parsed > 1_000_000_000_000 ? Math.floor(parsed / 1000) : parsed;
      return seconds as UTCTimestamp;
    }

    const dt = new Date(trimmed);
    if (!Number.isNaN(dt.getTime())) {
      return Math.floor(dt.getTime() / 1000) as UTCTimestamp;
    }
  }

  return null;
};

const normalizeCandle = (raw: unknown): Candle | null => {
  if (!raw || typeof raw !== "object") return null;

  const obj = raw as Record<string, unknown>;
  const time = toChartTime(obj.time);
  if (time === null) return null;

  const open = Number(obj.open);
  const high = Number(obj.high);
  const low = Number(obj.low);
  const close = Number(obj.close);

  if ([open, high, low, close].some((v) => Number.isNaN(v))) return null;

  return { time, open, high, low, close };
};

const toTrendLinePoints = (start: { time: Time; value: number }, end: { time: Time; value: number }) => {
  const t1 = Number(start.time);
  let t2 = Number(end.time);
  if (Number.isNaN(t1) || Number.isNaN(t2)) return [] as Array<{ time: Time; value: number }>;

  // Lightweight-charts requires strictly ascending unique times.
  // For vertical lines (same timestamp), nudge end by 1 second so it renders as near-vertical.
  if (t1 === t2) {
    t2 = t1 + 1;
  }

  let p1 = { time: t1 as UTCTimestamp, value: start.value };
  let p2 = { time: t2 as UTCTimestamp, value: end.value };
  if (t2 < t1) {
    p1 = { time: t2 as UTCTimestamp, value: end.value };
    p2 = { time: t1 as UTCTimestamp, value: start.value };
  }
  return [p1, p2];
};

const storageKeyForSymbol = (symbol: string) =>
  `${DRAWINGS_STORAGE_PREFIX}:${encodeURIComponent(symbol.trim())}`;

export default function TradeViewChart({ externalSymbol, onSymbolChange }: TradeViewChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const indicatorMenuRef = useRef<HTMLDivElement>(null);
  const toolMenuRef = useRef<HTMLDivElement>(null);
  const drawingMenuRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("NIFTY 50");
  const [activeSymbol, setActiveSymbol] = useState("NSE_INDEX|Nifty 50");
  const [selectedInterval, setSelectedInterval] = useState<IntervalOption["id"]>("1minute");
  const [status, setStatus] = useState("Connecting...");
  const [wsStatus, setWsStatus] = useState("unknown");
  const [selectedIndicatorIds, setSelectedIndicatorIds] = useState<string[]>([]);
  const [indicatorParamsById, setIndicatorParamsById] = useState<Record<string, Record<string, number>>>(() => {
    const seed: Record<string, Record<string, number>> = {};
    for (const cfg of INDICATOR_CONFIGS) {
      seed[cfg.id] = { ...(cfg.params ?? {}) };
    }
    return seed;
  });
  const [activeDrawingTool, setActiveDrawingTool] = useState<DrawingToolKind | null>(null);
  const [indicatorMenuOpen, setIndicatorMenuOpen] = useState(false);
  const [toolMenuOpen, setToolMenuOpen] = useState(false);
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [drawingContextMenu, setDrawingContextMenu] = useState<DrawingContextMenuState>({
    open: false,
    x: 0,
    y: 0,
    drawingId: null,
  });
  const activeDrawingToolRef = useRef<DrawingToolKind | null>(null);
  const selectedDrawingIdRef = useRef<string | null>(null);
  const selectedIndicatorIdsRef = useRef<string[]>([]);
  const indicatorParamsByIdRef = useRef<Record<string, Record<string, number>>>({});
  const drawingsRef = useRef<DrawingTool[]>([]);
  const clearDrawingsRef = useRef<() => void>(() => {});
  const deleteDrawingRef = useRef<(id: string) => void>(() => {});
  const rerenderDrawingsRef = useRef<() => void>(() => {});
  const repaintIndicatorsRef = useRef<() => void | Promise<void>>(() => {});

  useEffect(() => {
    activeDrawingToolRef.current = activeDrawingTool;
  }, [activeDrawingTool]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.applyOptions(buildInteractionOptions(activeDrawingTool === null));
  }, [activeDrawingTool]);

  useEffect(() => {
    selectedDrawingIdRef.current = selectedDrawingId;
    rerenderDrawingsRef.current();
  }, [selectedDrawingId]);

  useEffect(() => {
    selectedIndicatorIdsRef.current = selectedIndicatorIds;
    indicatorParamsByIdRef.current = indicatorParamsById;
    void repaintIndicatorsRef.current();
  }, [selectedIndicatorIds, indicatorParamsById]);

  useEffect(() => {
    setSelectedDrawingId(null);
    setDrawingContextMenu({ open: false, x: 0, y: 0, drawingId: null });
  }, [activeSymbol]);

  useEffect(() => {
    const onDocumentMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      const inIndicator = indicatorMenuRef.current?.contains(target) ?? false;
      const inTool = toolMenuRef.current?.contains(target) ?? false;
      const inDrawingMenu = drawingMenuRef.current?.contains(target) ?? false;
      if (!inIndicator) setIndicatorMenuOpen(false);
      if (!inTool) setToolMenuOpen(false);
      if (!inDrawingMenu) {
        setDrawingContextMenu((prev) =>
          prev.open ? { open: false, x: 0, y: 0, drawingId: null } : prev
        );
      }
    };

    document.addEventListener("mousedown", onDocumentMouseDown);
    return () => document.removeEventListener("mousedown", onDocumentMouseDown);
  }, []);

  useEffect(() => {
    const incoming = (externalSymbol ?? "").trim();
    if (!incoming || incoming === activeSymbol) return;
    setActiveSymbol(incoming);
    setQuery(incoming);
    setStatus(`Selected: ${incoming}`);
  }, [activeSymbol, externalSymbol]);

  useEffect(() => {
    if (!containerRef.current) return;
    const containerEl = containerRef.current;

    const getChartSize = () => {
      const width = Math.max(containerRef.current?.clientWidth ?? 0, 180);
      const isCompact = width < 640;
      const height = isCompact ? 340 : 520;
      return { width, height };
    };

    const initialSize = getChartSize();
    const chart = createChart(containerEl, {
      layout: {
        textColor: "black",
        background: { type: ColorType.Solid, color: "white" },
      },
      leftPriceScale: {
        visible: false,
      },
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        barSpacing: 8,
        minBarSpacing: 4,
        rightOffset: FUTURE_RIGHT_OFFSET,
        rightBarStaysOnScroll: true,
        tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) => {
          const asNumber = Number(time as Time);
          if (Number.isNaN(asNumber)) return String(time);
          const d = new Date(asNumber * 1000);  
          const { day, month, year, hour, minute } = getIstParts(d);
          const timeLabel = `${hour}:${minute}`;
          const dateLabel = `${day}/${month}/${year}`;

          // Show date on day boundary ticks, and also on 09:15 IST (first trading candle).
          if (
            tickMarkType === TickMarkType.DayOfMonth ||
            tickMarkType === TickMarkType.Month ||
            tickMarkType === TickMarkType.Year ||
            (hour === "09" && minute === "15")
          ) {
            return `${timeLabel} ${dateLabel}`;
          }

          return timeLabel;
        },
      },
      localization: {
        locale: "en-IN",
        timeFormatter: (time: Time) => formatChartTime(time),
      },
      width: initialSize.width,
      height: initialSize.height,
      ...buildInteractionOptions(true),
    });

    const candlestickSeries = chart.addSeries(CandlestickSeries, {
      upColor: "#26a69a",
      downColor: "#ef5350",
      borderVisible: false,
      wickUpColor: "#26a69a",
      wickDownColor: "#ef5350",
    });
    const indicatorSeries = new Map<string, { setData: (data: { time: Time; value: number }[]) => void }>();
    for (const cfg of INDICATOR_CONFIGS) {
      for (const output of cfg.outputs) {
        const series = chart.addSeries(LineSeries, {
          color: output.color,
          lineWidth: (output.lineWidth ?? 2) as LineWidth,
          priceLineVisible: false,
          lastValueVisible: false,
          // Keep indicators off the candle price scale so candles remain visible.
          priceScaleId: "left",
        });
        indicatorSeries.set(`${cfg.id}:${output.key}`, series);
      }
    }

    chartRef.current = chart;
    const toolTip = document.createElement("div");
    toolTip.className =
      "pointer-events-none absolute z-10 hidden rounded border bg-white/95 px-2 py-1 text-xs text-gray-700 shadow";
    containerEl.style.position = "relative";
    containerEl.appendChild(toolTip);
    const axisDateTag = document.createElement("div");
    axisDateTag.className =
      "pointer-events-none absolute bottom-0 z-10 bg-white/90 px-1 text-[11px] text-gray-600";
    axisDateTag.textContent = "";
    containerEl.appendChild(axisDateTag);
    type RenderedLineSeries = ISeriesApi<"Line">;
    const drawings = drawingsRef.current;
    const pendingDrawPoints: ChartPoint[] = [];
    const renderedSeriesByTool = new Map<string, RenderedLineSeries[]>();
    const renderedLabelByTool = new Map<string, HTMLDivElement>();
    let trendClickStart: ChartPoint | null = null;
    let trendEditHandle: { id: string; endpoint: "start" | "end" } | null = null;
    let trendEditActive = false;
    let trendPreviewSeries: RenderedLineSeries | null = null;
    let dayStartTime: Time | null = null;
    const persistDrawings = () => {
      try {
        localStorage.setItem(storageKeyForSymbol(activeSymbol), JSON.stringify(drawings));
      } catch {
        // Ignore storage write errors.
      }
    };

    const isIstDayStartCandle = (time: Time) => {
      const asNumber = Number(time);
      if (Number.isNaN(asNumber)) return false;
      const d = new Date(asNumber * 1000);
      const { hour, minute } = getIstParts(d);
      return Number(hour) === 9 && Number(minute) === 15;
    };

    const positionAxisDateTag = () => {
      if (!containerRef.current) return;
      const fallbackLeft = 8;

      if (!dayStartTime) {
        axisDateTag.style.left = `${fallbackLeft}px`;
        return;
      }

      const coord = chart.timeScale().timeToCoordinate(dayStartTime);
      if (coord === null || Number.isNaN(coord)) {
        axisDateTag.style.left = `${fallbackLeft}px`;
        return;
      }

      const containerWidth = containerRef.current.clientWidth;
      const labelWidth = axisDateTag.offsetWidth || 36;
      const clamped = Math.max(4, Math.min(coord - labelWidth / 2, containerWidth - labelWidth - 4));
      axisDateTag.style.left = `${clamped}px`;
    };

    const positionOverlayLabels = () => {
      for (const tool of drawings) {
        if (tool.kind !== "text" && tool.kind !== "note") continue;
        const label = renderedLabelByTool.get(tool.id);
        if (!label) continue;

        const target = tool.kind === "text" ? tool.at : tool.at;
        const x = chart.timeScale().timeToCoordinate(target.time);
        const y = candlestickSeries.priceToCoordinate(target.price);
        if (x === null || y === null || Number.isNaN(x) || Number.isNaN(y)) {
          label.style.display = "none";
          continue;
        }

        label.style.display = "block";
        label.style.left = `${Math.max(4, x + 6)}px`;
        label.style.top = `${Math.max(4, y - 24)}px`;
      }
    };

    const clearRenderedDrawings = () => {
      for (const [, list] of renderedSeriesByTool) {
        for (const series of list) {
          chart.removeSeries(series);
        }
      }
      renderedSeriesByTool.clear();

      for (const [, label] of renderedLabelByTool) {
        label.remove();
      }
      renderedLabelByTool.clear();
    };

    const renderTrendLine = (tool: TrendLineTool) => {
      const buildTrendLinePoints = (input: TrendLineTool) => {
        const t1 = Number(input.start.time);
        const t2 = Number(input.end.time);
        let result = toTrendLinePoints(
          { time: input.start.time, value: input.start.price },
          { time: input.end.time, value: input.end.price }
        );

        // Only extend as a right-ray when explicitly enabled on the tool.
        if (
          input.extendRight &&
          Number.isFinite(t1) &&
          Number.isFinite(t2) &&
          t2 !== t1 &&
          allCandles.length > 0
        ) {
          const lastTime = Number(allCandles[allCandles.length - 1].time);
          const rayBars = Math.max(FUTURE_RIGHT_OFFSET * 2, 180);
          const rayTime = Math.max(t2, lastTime + intervalSeconds(selectedInterval) * rayBars);
          const slope = (input.end.price - input.start.price) / (t2 - t1);
          const rayPrice = input.start.price + slope * (rayTime - t1);
          result = toTrendLinePoints(
            { time: input.start.time, value: input.start.price },
            { time: rayTime as UTCTimestamp, value: rayPrice }
          );
        }
        return result;
      };

      const isSelected = selectedDrawingIdRef.current === tool.id;
      const series = chart.addSeries(LineSeries, {
        color: isSelected ? "#ef4444" : tool.color,
        lineWidth: (isSelected ? Math.max(3, tool.lineWidth + 1) : tool.lineWidth) as LineWidth,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      const points = buildTrendLinePoints(tool);
      series.setData(points);
      renderedSeriesByTool.set(tool.id, [series]);
    };

    const renderTextLike = (tool: TextTool | NoteTool) => {
      const isSelected = selectedDrawingIdRef.current === tool.id;
      const label = document.createElement("div");
      label.className = "absolute z-10 rounded border bg-white/90 px-1.5 py-0.5 text-[11px]";
      label.style.borderColor = isSelected ? "#ef4444" : tool.color;
      label.style.color = isSelected ? "#ef4444" : tool.color;
      label.style.fontWeight = isSelected ? "700" : "500";
      label.textContent = tool.kind === "text" ? tool.text : `${tool.title}${tool.body ? `: ${tool.body}` : ""}`;
      if (tool.kind === "text") {
        label.style.cursor = "text";
        label.style.pointerEvents = "auto";

        const commitInlineEdit = () => {
          const next = (label.textContent ?? "").trim();
          label.contentEditable = "false";
          label.style.outline = "";
          if (!next || next === tool.text) {
            label.textContent = tool.text;
            return;
          }
          const idx = drawings.findIndex((item) => item.id === tool.id && item.kind === "text");
          if (idx < 0) return;
          drawings[idx] = { ...drawings[idx], text: next, updatedAt: Date.now() } as TextTool;
          persistDrawings();
          renderDrawings();
        };

        label.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (label.contentEditable === "true") return;
          label.contentEditable = "true";
          label.style.outline = "1px solid #2563eb";
          label.focus();
          const selection = window.getSelection();
          if (!selection) return;
          const range = document.createRange();
          range.selectNodeContents(label);
          range.collapse(false);
          selection.removeAllRanges();
          selection.addRange(range);
        });

        label.addEventListener("blur", () => {
          commitInlineEdit();
        });

        label.addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            (event.currentTarget as HTMLDivElement).blur();
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            label.textContent = tool.text;
            label.contentEditable = "false";
            label.style.outline = "";
            (event.currentTarget as HTMLDivElement).blur();
          }
        });
      } else {
        label.style.pointerEvents = "none";
      }
      containerRef.current?.appendChild(label);
      renderedLabelByTool.set(tool.id, label);
    };

    const renderDrawings = () => {
      clearRenderedDrawings();
      for (const tool of drawings) {
        if (!tool.visible) continue;
        if (tool.kind === "trendline") renderTrendLine(tool);
        if (tool.kind === "text" || tool.kind === "note") renderTextLike(tool);
      }
      window.requestAnimationFrame(positionOverlayLabels);
    };
    rerenderDrawingsRef.current = renderDrawings;

    const addDrawing = (tool: DrawingTool) => {
      drawings.push(tool);
      persistDrawings();
      renderDrawings();
      if (tool.kind === "trendline") {
        void fetch(`${API_BASE}/trendlines`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ symbol: activeSymbol, trendline: tool }),
        });
      }
    };

    const nudgeVisibleRangeWhileDrawing = (clientX: number) => {
      const rect = containerEl.getBoundingClientRect();
      const edgeThreshold = 28;
      const range = chart.timeScale().getVisibleLogicalRange();
      if (!range) return;

      let shiftBars = 0;
      if (clientX >= rect.right - edgeThreshold) {
        const px = clientX - (rect.right - edgeThreshold);
        shiftBars = Math.max(1, Math.ceil(px / 10));
      } else if (clientX <= rect.left + edgeThreshold) {
        const px = rect.left + edgeThreshold - clientX;
        shiftBars = -Math.max(1, Math.ceil(px / 10));
      }

      if (shiftBars === 0) return;
      chart.timeScale().setVisibleLogicalRange({
        from: range.from + shiftBars,
        to: range.to + shiftBars,
      });
    };

    const pointFromClientCoordinates = (clientX: number, clientY: number): ChartPoint | null => {
      const rect = containerEl.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const yClamped = Math.max(0, Math.min(y, rect.height));
      const barSeconds = intervalSeconds(selectedInterval);
      const visibleRange = chart.timeScale().getVisibleLogicalRange();
      const visibleBars =
        visibleRange && Number.isFinite(visibleRange.to - visibleRange.from)
          ? Math.max(1e-6, visibleRange.to - visibleRange.from)
          : null;
      const pxPerBar = visibleBars ? rect.width / visibleBars : null;
      // Prefer chart logical index; fallback to a linear projection from visible range.
      const logicalFromScale = chart.timeScale().coordinateToLogical(x);
      const logical =
        logicalFromScale ??
        (visibleRange && rect.width > 0
          ? visibleRange.from + (x / rect.width) * (visibleRange.to - visibleRange.from)
          : null);
      const first = allCandles[0];
      const last = allCandles[allCandles.length - 1];
      const lastCoord = last ? chart.timeScale().timeToCoordinate(last.time) : null;
      const firstCoord = first ? chart.timeScale().timeToCoordinate(first.time) : null;

      let time = chart.timeScale().coordinateToTime(x) as Time | null;
      if (logical !== null && first && last) {
        const firstIndex = 0;
        const lastIndex = allCandles.length - 1;
        if (logical < firstIndex) {
          const projectedTs = Number(first.time) + (logical - firstIndex) * barSeconds;
          if (Number.isFinite(projectedTs) && projectedTs > 0) {
            time = Math.floor(projectedTs) as UTCTimestamp;
          }
        } else if (logical > lastIndex) {
          const projectedTs = Number(last.time) + (logical - lastIndex) * barSeconds;
          if (Number.isFinite(projectedTs) && projectedTs > 0) {
            time = Math.floor(projectedTs) as UTCTimestamp;
          }
        }
      }

      if (
        first &&
        firstCoord !== null &&
        Number.isFinite(firstCoord) &&
        x < firstCoord - 1 &&
        (!time || Number(time) >= Number(first.time))
      ) {
        const bars = pxPerBar ? Math.max(1e-3, (firstCoord - x) / pxPerBar) : Math.max(1, (firstCoord - x) / 8);
        const projectedTs = Number(first.time) - bars * barSeconds;
        if (Number.isFinite(projectedTs) && projectedTs > 0) {
          time = Math.floor(projectedTs) as UTCTimestamp;
        }
      }
      if (
        last &&
        lastCoord !== null &&
        Number.isFinite(lastCoord) &&
        x > lastCoord + 1 &&
        (!time || Number(time) <= Number(last.time))
      ) {
        const bars = pxPerBar ? Math.max(1e-3, (x - lastCoord) / pxPerBar) : Math.max(1, (x - lastCoord) / 8);
        const projectedTs = Number(last.time) + bars * barSeconds;
        if (Number.isFinite(projectedTs) && projectedTs > 0) {
          time = Math.floor(projectedTs) as UTCTimestamp;
        }
      }

      const price = candlestickSeries.coordinateToPrice(yClamped);
      if (!time || price === null || Number.isNaN(price)) return null;
      return { time, price };
    };

    const pointFromMouseEvent = (event: MouseEvent): ChartPoint | null =>
      pointFromClientCoordinates(event.clientX, event.clientY);

    const findTrendlineEndpointAt = (
      clientX: number,
      clientY: number
    ): { id: string; endpoint: "start" | "end" } | null => {
      const rect = containerEl.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      if (x < 0 || y < 0 || x > rect.width || y > rect.height) return null;
      const THRESHOLD = 10;
      for (let i = drawings.length - 1; i >= 0; i -= 1) {
        const tool = drawings[i];
        if (tool.kind !== "trendline" || !tool.visible) continue;
        const sx = chart.timeScale().timeToCoordinate(tool.start.time);
        const sy = candlestickSeries.priceToCoordinate(tool.start.price);
        const ex = chart.timeScale().timeToCoordinate(tool.end.time);
        const ey = candlestickSeries.priceToCoordinate(tool.end.price);
        if (
          sx === null ||
          sy === null ||
          ex === null ||
          ey === null ||
          Number.isNaN(sx) ||
          Number.isNaN(sy) ||
          Number.isNaN(ex) ||
          Number.isNaN(ey)
        ) {
          continue;
        }
        if (Math.hypot(x - sx, y - sy) <= THRESHOLD) {
          return { id: tool.id, endpoint: "start" };
        }
        if (Math.hypot(x - ex, y - ey) <= THRESHOLD) {
          return { id: tool.id, endpoint: "end" };
        }
      }
      return null;
    };

    const distanceToSegment = (
      px: number,
      py: number,
      x1: number,
      y1: number,
      x2: number,
      y2: number
    ) => {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const denom = dx * dx + dy * dy;
      if (denom <= 1e-9) return Math.hypot(px - x1, py - y1);
      const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / denom));
      const cx = x1 + t * dx;
      const cy = y1 + t * dy;
      return Math.hypot(px - cx, py - cy);
    };

    const findDrawingAt = (clientX: number, clientY: number): DrawingTool | null => {
      const rect = containerEl.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      if (x < 0 || y < 0 || x > rect.width || y > rect.height) return null;

      // Hit-test from last drawn to first so the visually top-most drawing wins.
      for (let i = drawings.length - 1; i >= 0; i -= 1) {
        const tool = drawings[i];
        if (!tool.visible) continue;

        if (tool.kind === "trendline") {
          const t1 = Number(tool.start.time);
          const t2 = Number(tool.end.time);
          const p1 = { time: tool.start.time, price: tool.start.price };
          let p2 = { time: tool.end.time, price: tool.end.price };
          if (
            tool.extendRight &&
            Number.isFinite(t1) &&
            Number.isFinite(t2) &&
            t2 !== t1 &&
            allCandles.length > 0
          ) {
            const lastTime = Number(allCandles[allCandles.length - 1].time);
            const rayBars = Math.max(FUTURE_RIGHT_OFFSET * 2, 180);
            const rayTime = Math.max(t2, lastTime + intervalSeconds(selectedInterval) * rayBars);
            const slope = (tool.end.price - tool.start.price) / (t2 - t1);
            const rayPrice = tool.start.price + slope * (rayTime - t1);
            p2 = { time: rayTime as UTCTimestamp, price: rayPrice };
          }
          const x1 = chart.timeScale().timeToCoordinate(p1.time);
          const y1 = candlestickSeries.priceToCoordinate(p1.price);
          const x2 = chart.timeScale().timeToCoordinate(p2.time);
          const y2 = candlestickSeries.priceToCoordinate(p2.price);
          if (
            x1 === null ||
            y1 === null ||
            x2 === null ||
            y2 === null ||
            Number.isNaN(x1) ||
            Number.isNaN(y1) ||
            Number.isNaN(x2) ||
            Number.isNaN(y2)
          ) {
            continue;
          }
          if (distanceToSegment(x, y, x1, y1, x2, y2) <= 8) {
            return tool;
          }
        }

        if (tool.kind === "text" || tool.kind === "note") {
          const anchor = tool.at;
          const tx = chart.timeScale().timeToCoordinate(anchor.time);
          const ty = candlestickSeries.priceToCoordinate(anchor.price);
          if (tx === null || ty === null || Number.isNaN(tx) || Number.isNaN(ty)) {
            continue;
          }
          if (Math.hypot(x - tx, y - ty) <= 18) {
            return tool;
          }
        }
      }

      return null;
    };

    const removeTrendPreview = () => {
      if (!trendPreviewSeries) return;
      chart.removeSeries(trendPreviewSeries);
      trendPreviewSeries = null;
    };

    const setChartInteractionEnabled = (enabled: boolean) => {
      chart.applyOptions(buildInteractionOptions(enabled));
    };

    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0) return;
      if (activeDrawingToolRef.current !== "trendline" && trendClickStart) {
        trendClickStart = null;
        removeTrendPreview();
      }
      if (activeDrawingToolRef.current === null) {
        const endpoint = findTrendlineEndpointAt(event.clientX, event.clientY);
        if (endpoint) {
          trendEditHandle = endpoint;
          trendEditActive = true;
          setSelectedDrawingId(endpoint.id);
          setChartInteractionEnabled(false);
          containerEl.style.touchAction = "none";
          event.stopPropagation();
          event.preventDefault();
          return;
        }
      }

      if (activeDrawingToolRef.current === "trendline") {
        const point = pointFromMouseEvent(event);
        if (!point) return;

        if (!trendClickStart) {
          trendClickStart = point;
          removeTrendPreview();
          trendPreviewSeries = chart.addSeries(LineSeries, {
            color: "#2563eb",
            lineWidth: 2 as LineWidth,
            lineStyle: 2,
            priceLineVisible: false,
            lastValueVisible: false,
          });
          // Use a single point initially; duplicate timestamps cause lightweight-charts assertion errors.
          trendPreviewSeries.setData([{ time: point.time, value: point.price }]);
          setChartInteractionEnabled(false);
          containerEl.style.touchAction = "none";
        } else {
          commitTrendlineBySecondPoint(point);
        }

        event.stopPropagation();
        event.preventDefault();
        return;
      }
    };

    const onMouseMove = (event: MouseEvent) => {
      if (trendEditActive && trendEditHandle) {
        // Auto-pan while dragging endpoint near chart edges for free-form extension.
        nudgeVisibleRangeWhileDrawing(event.clientX);
        const point = pointFromMouseEvent(event);
        if (!point) return;
        const idx = drawings.findIndex(
          (item) => item.kind === "trendline" && item.id === trendEditHandle?.id
        );
        if (idx < 0) return;
        const current = drawings[idx];
        if (current.kind !== "trendline") return;
        drawings[idx] =
          trendEditHandle.endpoint === "start"
            ? { ...current, start: point, updatedAt: Date.now() }
            : { ...current, end: point, updatedAt: Date.now() };
        renderDrawings();
        event.stopPropagation();
        event.preventDefault();
        return;
      }
      if (
        activeDrawingToolRef.current !== "trendline" ||
        !trendClickStart ||
        !trendPreviewSeries
      ) {
        return;
      }
      // Auto-pan while creating trendline so user can continue dragging to far future/past.
      nudgeVisibleRangeWhileDrawing(event.clientX);
      const current = pointFromMouseEvent(event);
      if (!current) return;
      const points = toTrendLinePoints(
        { time: trendClickStart.time, value: trendClickStart.price },
        { time: current.time, value: current.price }
      );
      if (points.length >= 2) {
        trendPreviewSeries.setData(points);
      }
      event.stopPropagation();
      event.preventDefault();
    };

    const onMouseUp = (event: MouseEvent) => {
      if (trendEditActive && trendEditHandle) {
        const idx = drawings.findIndex(
          (item) => item.kind === "trendline" && item.id === trendEditHandle?.id
        );
        if (idx >= 0) {
          const tool = drawings[idx];
          persistDrawings();
          renderDrawings();
          if (tool.kind === "trendline") {
            void fetch(`${API_BASE}/trendlines`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ symbol: activeSymbol, trendline: tool }),
            });
          }
        }
        trendEditHandle = null;
        trendEditActive = false;
        setChartInteractionEnabled(activeDrawingToolRef.current === null);
        containerEl.style.touchAction = "";
        event.stopPropagation();
        event.preventDefault();
        return;
      }
      return;
    };

    const commitTrendlineBySecondPoint = (point: ChartPoint | null) => {
      if (!trendClickStart) return;
      const start = trendClickStart;
      trendClickStart = null;
      removeTrendPreview();
      setChartInteractionEnabled(activeDrawingToolRef.current === null);
      containerEl.style.touchAction = "";
      if (!point) return;
      if (Number(start.time) === Number(point.time) && Math.abs(start.price - point.price) < 1e-9) return;
      addDrawing(createTrendLine(start, point));
    };

    const onWindowMouseDownForTrendline = (event: MouseEvent) => {
      if (event.button !== 0) return;
      if (activeDrawingToolRef.current !== "trendline" || !trendClickStart) return;
      const target = event.target as Node | null;
      if (target && containerEl.contains(target)) return;
      const point = pointFromClientCoordinates(event.clientX, event.clientY);
      commitTrendlineBySecondPoint(point);
      event.preventDefault();
    };

    const onContextMenu = (event: MouseEvent) => {
      // Keep browser context menu from stealing right-click actions on chart area.
      event.preventDefault();
      event.stopPropagation();
      const hit = findDrawingAt(event.clientX, event.clientY);
      if (!hit) {
        setDrawingContextMenu((prev) =>
          prev.open ? { open: false, x: 0, y: 0, drawingId: null } : prev
        );
        return;
      }
      const rect = containerEl.getBoundingClientRect();
      setSelectedDrawingId(hit.id);
      setDrawingContextMenu({
        open: true,
        x: Math.max(4, event.clientX - rect.left),
        y: Math.max(4, event.clientY - rect.top),
        drawingId: hit.id,
      });
    };

    const clearAllDrawings = () => {
      const hasTrendline = drawings.some((item) => item.kind === "trendline");
      drawings.splice(0, drawings.length);
      setSelectedDrawingId(null);
      persistDrawings();
      renderDrawings();
      if (hasTrendline) {
        void fetch(`${API_BASE}/trendlines/clear`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ symbol: activeSymbol }),
        });
      }
    };

    const deleteDrawing = (id: string) => {
      const idx = drawings.findIndex((item) => item.id === id);
      if (idx < 0) return;
      const removed = drawings[idx];
      drawings.splice(idx, 1);
      if (selectedDrawingIdRef.current === id) {
        setSelectedDrawingId(null);
      }
      persistDrawings();
      renderDrawings();
      if (removed.kind === "trendline") {
        void fetch(`${API_BASE}/trendlines`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ symbol: activeSymbol, id: removed.id }),
        });
      }
      setDrawingContextMenu((prev) =>
        prev.drawingId === id ? { open: false, x: 0, y: 0, drawingId: null } : prev
      );
    };

    clearDrawingsRef.current = clearAllDrawings;
    deleteDrawingRef.current = deleteDrawing;

    const ensureFutureLogicalSpace = () => {
      if (allCandles.length === 0) return;
      const lastIndex = allCandles.length - 1;
      const minTo = lastIndex + FUTURE_RIGHT_OFFSET;
      const current = chart.timeScale().getVisibleLogicalRange();
      if (!current) {
        const from = Math.max(0, lastIndex - DEFAULT_VISIBLE_BARS);
        chart.timeScale().setVisibleLogicalRange({ from, to: minTo });
        return;
      }
      if (current.to >= minTo) return;
      const width = Math.max(1, current.to - current.from);
      chart.timeScale().setVisibleLogicalRange({ from: minTo - width, to: minTo });
    };

    const handleResize = () => {
      const next = getChartSize();
      chart.applyOptions({ width: next.width, height: next.height });
      ensureFutureLogicalSpace();
      window.requestAnimationFrame(positionAxisDateTag);
      window.requestAnimationFrame(positionOverlayLabels);
    };

    const observer = new ResizeObserver(handleResize);
    observer.observe(containerEl);
    window.addEventListener("resize", handleResize);
    containerEl.addEventListener("mousedown", onMouseDown, { capture: true });
    containerEl.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("mousemove", onMouseMove, { capture: true });
    window.addEventListener("mouseup", onMouseUp, { capture: true });
    window.addEventListener("mousedown", onWindowMouseDownForTrendline, { capture: true });

    let closed = false;
    let marketClosed = false;
    let source: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let allCandles: Candle[] = [];
    let indicatorRequestSeq = 0;
    let historyLoading = false;
    let historyExhausted = false;
    const HISTORY_STEP_DAYS = 30;
    const HISTORY_TRIGGER_WINDOW_SECONDS = 40 * 60; // Trigger when visible left edge is within ~40 candles of earliest loaded candle.
    const HISTORY_TRIGGER_BARS = 50;

    const mergeCandles = (base: Candle[], incoming: Candle[], preferIncoming = false) => {
      const byTime = new Map<string, Candle>();
      for (const c of base) byTime.set(String(c.time), c);
      for (const c of incoming) {
        const key = String(c.time);
        if (!byTime.has(key) || preferIncoming) {
          byTime.set(key, c);
        }
      }
      const merged = Array.from(byTime.values());
      merged.sort((a, b) => Number(a.time) - Number(b.time));
      return merged;
    };

    const repaintIndicators = async () => {
      const selectedConfigs = INDICATOR_CONFIGS.filter((cfg) => selectedIndicatorIdsRef.current.includes(cfg.id)).map(
        (cfg) => ({
          ...cfg,
          params: indicatorParamsByIdRef.current[cfg.id] ?? cfg.params ?? {},
        })
      );
      if (selectedConfigs.length === 0) {
        for (const cfg of INDICATOR_CONFIGS) {
          for (const output of cfg.outputs) {
            indicatorSeries.get(`${cfg.id}:${output.key}`)?.setData([]);
          }
        }
        return;
      }

      const requestSeq = ++indicatorRequestSeq;
      const indicatorInput = allCandles.map((c) => ({ time: c.time, close: c.close }));
      if (indicatorInput.length === 0) {
        for (const cfg of selectedConfigs) {
          for (const output of cfg.outputs) {
            indicatorSeries.get(`${cfg.id}:${output.key}`)?.setData([]);
          }
        }
        return;
      }

      try {
        const response = await fetch(`${API_BASE}/indicators`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            candles: allCandles.map((c) => ({
              time: c.time,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
            })),
            indicators: selectedConfigs.map((cfg) => ({ id: cfg.id, kind: cfg.kind, params: cfg.params ?? {} })),
          }),
        });
        const payload = (await response.json().catch(() => null)) as
          | {
              items?: Record<string, { lines?: Record<string, Array<{ time: unknown; value: unknown }>> }>;
              error?: string;
            }
          | null;

        if (!response.ok) {
          if (payload?.error) {
            console.error("Indicator API error:", payload.error);
          }
          return;
        }
        if (closed || requestSeq !== indicatorRequestSeq) return;

        for (const cfg of INDICATOR_CONFIGS) {
          if (!selectedIndicatorIdsRef.current.includes(cfg.id)) {
            for (const output of cfg.outputs) {
              indicatorSeries.get(`${cfg.id}:${output.key}`)?.setData([]);
            }
            continue;
          }
          const lines = payload?.items?.[cfg.id]?.lines ?? {};
          for (const output of cfg.outputs) {
            const rawPoints = lines[output.key] ?? [];
            const points = rawPoints
              .map((p) => {
                const time = toChartTime(p.time);
                const value = Number(p.value);
                if (time === null || Number.isNaN(value)) return null;
                return { time, value };
              })
              .filter((p): p is { time: Time; value: number } => p !== null);
            indicatorSeries.get(`${cfg.id}:${output.key}`)?.setData(points);
          }
        }
      } catch (err) {
        console.error("Failed to fetch indicators", err);
      }
    };
    repaintIndicatorsRef.current = repaintIndicators;

    const paintCandles = (candles: Candle[], fit = false) => {
      candlestickSeries.setData(candles);
      dayStartTime = null;
      for (let i = candles.length - 1; i >= 0; i -= 1) {
        if (isIstDayStartCandle(candles[i].time)) {
          dayStartTime = candles[i].time;
          break;
        }
      }
      if (dayStartTime) {
        axisDateTag.textContent = formatAxisDate(dayStartTime);
      } else if (candles.length > 0) {
        axisDateTag.textContent = formatAxisDate(candles[candles.length - 1].time);
      } else {
        axisDateTag.textContent = "";
      }
      if (fit) {
        // Keep explicit future space so drawings can be extended well ahead
        // of the latest candle even after every refresh/re-fit.
        const lastIndex = candles.length - 1;
        const to = lastIndex + FUTURE_RIGHT_OFFSET;
        const from = Math.max(0, lastIndex - DEFAULT_VISIBLE_BARS);
        chart.timeScale().setVisibleLogicalRange({ from, to });
      }
      window.requestAnimationFrame(positionAxisDateTag);
    };

    const setSeriesData = (candles: Candle[], fit = false) => {
      // Keep already-received live candles when REST batches arrive with slightly stale overlap.
      allCandles = mergeCandles(allCandles, candles, false);
      paintCandles(allCandles, fit);
      void repaintIndicators();
    };

    const updateSeries = (candle: Candle) => {
      const last = allCandles[allCandles.length - 1];
      let requiresFullRepaint = false;
      if (!last || Number(candle.time) > Number(last.time)) {
        allCandles.push(candle);
      } else if (last && Number(candle.time) === Number(last.time)) {
        allCandles[allCandles.length - 1] = candle;
      } else {
        allCandles = mergeCandles(allCandles, [candle], true);
        requiresFullRepaint = true;
      }
      if (requiresFullRepaint) {
        candlestickSeries.setData(allCandles);
      } else {
        candlestickSeries.update(candle);
      }
      if (isIstDayStartCandle(candle.time)) {
        dayStartTime = candle.time;
      }
      axisDateTag.textContent = formatAxisDate(dayStartTime ?? candle.time);
      window.requestAnimationFrame(positionAxisDateTag);
      void repaintIndicators();
    };

    const loadMoreHistory = async () => {
      if (historyLoading || historyExhausted || allCandles.length === 0) return;
      historyLoading = true;
      const previousRange = chart.timeScale().getVisibleLogicalRange();
      const prevLen = allCandles.length;

      try {
        const oldest = Number(allCandles[0].time);
        const toDateEpoch = Number.isNaN(oldest) ? Date.now() / 1000 : oldest - 86400;
        const toDate = new Date(toDateEpoch * 1000).toISOString().slice(0, 10);

        // Fetch a fixed-size older chunk ending before current earliest candle.
        const params = new URLSearchParams({
          symbol: activeSymbol,
          interval: selectedInterval,
          days: String(HISTORY_STEP_DAYS),
          to_date: toDate,
        });
        const response = await fetch(`${API_BASE}/history?${params.toString()}`);
        const payload = (await response.json().catch(() => null)) as
          | { candles?: unknown[]; error?: string }
          | null;

        if (!response.ok) {
          if (payload?.error) {
            setStatus(`History load error: ${payload.error}`);
          }
          return;
        }

        const older = ((payload?.candles ?? []) as unknown[])
          .map(normalizeCandle)
          .filter((c): c is Candle => c !== null);
        if (older.length === 0) {
          historyExhausted = true;
          return;
        }

        const merged = mergeCandles(allCandles, older, false);
        const added = merged.length - prevLen;
        if (added <= 0) {
          historyExhausted = true;
          return;
        }

        allCandles = merged;
        paintCandles(allCandles, false);
        void repaintIndicators();

        if (previousRange) {
          // Keep the same viewport after prepending older candles.
          chart.timeScale().setVisibleLogicalRange({
            from: previousRange.from + added,
            to: previousRange.to + added,
          });
        }
      } catch {
        setStatus("History load failed");
      } finally {
        historyLoading = false;
      }
    };

    const maybeLoadMoreHistory = (visibleFromSeconds: number | null, logicalFrom: number | null) => {
      if (historyLoading || historyExhausted || allCandles.length === 0) return;
      const firstLoaded = Number(allCandles[0].time);
      if (visibleFromSeconds !== null && !Number.isNaN(firstLoaded)) {
        if (visibleFromSeconds - firstLoaded <= HISTORY_TRIGGER_WINDOW_SECONDS) {
          void loadMoreHistory();
          return;
        }
      }
      if (logicalFrom !== null && logicalFrom <= HISTORY_TRIGGER_BARS) {
        void loadMoreHistory();
      }
    };

    chart.timeScale().subscribeVisibleTimeRangeChange((range) => {
      if (!range) return;
      const visibleFrom = Number(range.from as Time);
      const logical = chart.timeScale().getVisibleLogicalRange();
      maybeLoadMoreHistory(Number.isNaN(visibleFrom) ? null : visibleFrom, logical ? logical.from : null);
      positionOverlayLabels();
    });

    chart.timeScale().subscribeVisibleLogicalRangeChange((logical) => {
      if (!logical) return;
      const timeRange = chart.timeScale().getVisibleRange();
      const visibleFrom = timeRange ? Number(timeRange.from as Time) : Number.NaN;
      maybeLoadMoreHistory(Number.isNaN(visibleFrom) ? null : visibleFrom, logical.from);
      positionOverlayLabels();
    });

    chart.subscribeCrosshairMove((param) => {
      if (!param.point || !param.time) {
        toolTip.style.display = "none";
        return;
      }

      const data = param.seriesData.get(candlestickSeries) as
        | { open?: number; high?: number; low?: number; close?: number }
        | undefined;
      if (!data || data.open === undefined) {
        toolTip.style.display = "none";
        return;
      }

      const timeLabel = formatChartTime(param.time);
      toolTip.innerHTML = `Time: ${timeLabel}<br/>O: ${data.open} H: ${data.high} L: ${data.low} C: ${data.close}`;
      toolTip.style.display = "block";

      const left = Math.min(
        Math.max(8, param.point.x + 12),
        (containerRef.current?.clientWidth ?? 0) - 220
      );
      const top = Math.min(
        Math.max(8, param.point.y + 12),
        (containerRef.current?.clientHeight ?? 0) - 70
      );
      toolTip.style.left = `${left}px`;
      toolTip.style.top = `${top}px`;
    });

    chart.subscribeClick((param) => {
      const currentTool = activeDrawingToolRef.current;
      if (!currentTool) return;
      if (currentTool === "trendline") return;
      let point: ChartPoint | null = null;
      if (param.point) {
        const rect = containerEl.getBoundingClientRect();
        point = pointFromClientCoordinates(rect.left + param.point.x, rect.top + param.point.y);
      }
      if (!point && param.time && param.point) {
        const price = candlestickSeries.coordinateToPrice(param.point.y);
        if (price !== null && !Number.isNaN(price)) {
          point = { time: param.time as Time, price };
        }
      }
      if (!point) return;

      pendingDrawPoints.push(point);

      if (currentTool === "text" && pendingDrawPoints.length >= 1) {
        // Place text instantly at click position without opening a popup.
        addDrawing(createText(pendingDrawPoints[0], "Text"));
        pendingDrawPoints.length = 0;
      }

      if (currentTool === "note" && pendingDrawPoints.length >= 1) {
        const title = window.prompt("Enter note title", "Note")?.trim() ?? "";
        if (title) {
          const body = window.prompt("Enter note body", "")?.trim() ?? "";
          addDrawing(createNote(pendingDrawPoints[0], title, body));
        }
        pendingDrawPoints.length = 0;
      }
    });

    const startStream = () => {
      if (closed || marketClosed) return;

      const params = new URLSearchParams({ symbol: activeSymbol, interval: selectedInterval });
      source = new EventSource(`${API_BASE}/stream?${params.toString()}`);

      source.addEventListener("snapshot", (event) => {
        try {
          const parsed = JSON.parse((event as MessageEvent).data) as unknown[];
          const candles = parsed.map(normalizeCandle).filter((c): c is Candle => c !== null);
          if (candles.length > 0) {
            setSeriesData(candles, allCandles.length === 0);
          }
        } catch (err) {
          console.error("Failed to parse snapshot event", err);
        }
      });

      source.addEventListener("candle", (event) => {
        try {
          const parsed = JSON.parse((event as MessageEvent).data);
          const candle = normalizeCandle(parsed);
          if (candle) {
            updateSeries(candle);
          }
          setStatus("Live");
        } catch (err) {
          console.error("Failed to parse candle event", err);
        }
      });

      source.addEventListener("upstox_error", (event) => {
        try {
          const raw = JSON.parse((event as MessageEvent).data) as unknown;
          if (raw && typeof raw === "object" && "error" in raw && typeof raw.error === "string") {
            setStatus(`Upstox error: ${raw.error}`);
            return;
          }
          setStatus("Upstox stream error");
        } catch {
          setStatus("Upstox stream error");
        }
      });

      source.addEventListener("ws_status", (event) => {
        try {
          const raw = JSON.parse((event as MessageEvent).data) as { status?: string; detail?: string };
          const next = (raw.status ?? "").trim();
          if (next) {
            if (next === "error" && raw.detail && raw.detail.trim()) {
              setWsStatus(`error - ${raw.detail.trim()}`);
            } else {
              setWsStatus(next);
            }
          }
        } catch {
          setWsStatus("unknown");
        }
      });

      source.addEventListener("market_status", (event) => {
        try {
          const raw = JSON.parse((event as MessageEvent).data) as { status?: string; reason?: string };
          const next = (raw.status ?? "").trim().toLowerCase();
          if (next === "closed") {
            marketClosed = true;
            const reason = raw.reason?.trim();
            setStatus(reason ? reason : "Market closed");
            source?.close();
            source = null;
            if (reconnectTimer !== null) {
              window.clearTimeout(reconnectTimer);
              reconnectTimer = null;
            }
          }
        } catch {
          // Ignore malformed market status event.
        }
      });

      source.onerror = () => {
        if (closed || marketClosed) {
          return;
        }
        setStatus("Disconnected - retrying...");
        source?.close();
        source = null;
        if (!closed && !marketClosed) {
          reconnectTimer = window.setTimeout(startStream, 2000);
        }
      };

      source.onopen = () => {
        setStatus("Live");
      };
    };

    const loadInitial = async () => {
      setStatus("Loading...");
      drawings.splice(0, drawings.length);
      try {
        const raw = localStorage.getItem(storageKeyForSymbol(activeSymbol));
        if (raw) {
          const parsed = JSON.parse(raw) as unknown;
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              if (item && typeof item === "object" && "id" in item && "kind" in item) {
                drawings.push(item as DrawingTool);
              }
            }
          }
        }
      } catch {
        // Ignore corrupted drawing payload.
      }
      try {
        const params = new URLSearchParams({ symbol: activeSymbol });
        const response = await fetch(`${API_BASE}/trendlines?${params.toString()}`);
        const payload = (await response.json().catch(() => null)) as
          | { items?: DrawingTool[]; error?: string }
          | null;
        if (response.ok && Array.isArray(payload?.items)) {
          const nonTrend = drawings.filter((item) => item.kind !== "trendline");
          const backendTrend = payload.items.filter((item) => item && item.kind === "trendline");
          drawings.splice(0, drawings.length, ...nonTrend, ...backendTrend);
        }
      } catch {
        // Ignore trendline load failures; chart can still render.
      }
      renderDrawings();
      startStream();

      try {
        const historyParams = new URLSearchParams({ symbol: activeSymbol, interval: selectedInterval, days: "30" });
        const params = new URLSearchParams({ symbol: activeSymbol, interval: selectedInterval });
        const [historyResp, intradayResp] = await Promise.allSettled([
          fetch(`${API_BASE}/history?${historyParams.toString()}`),
          fetch(`${API_BASE}/intraday?${params.toString()}`),
        ]);

        if (historyResp.status === "fulfilled") {
          const historyPayload = (await historyResp.value.json().catch(() => null)) as
            | { candles?: unknown[] }
            | null;
          if (historyResp.value.ok) {
            const historyCandles = ((historyPayload?.candles ?? []) as unknown[])
              .map(normalizeCandle)
              .filter((c): c is Candle => c !== null);
            if (historyCandles.length > 0) {
              setSeriesData(historyCandles, true);
            }
          }
        }

        if (intradayResp.status === "fulfilled") {
          const payload = (await intradayResp.value.json().catch(() => null)) as
            | { candles?: unknown[]; error?: string }
            | null;

          if (!intradayResp.value.ok) {
            const message = payload?.error?.trim() || `HTTP ${intradayResp.value.status}`;
            setStatus(`Failed to load: ${message}`);
            return;
          }

          const candles = ((payload?.candles ?? []) as unknown[])
            .map(normalizeCandle)
            .filter((c): c is Candle => c !== null);

          if (candles.length > 0) {
            setSeriesData(candles, true);
            setStatus("Live");
          } else {
            setStatus("No intraday data");
          }
        }
      } catch (err) {
        console.error("Failed to load intraday data", err);
        setStatus("Failed to load data");
        return;
      }
    };

    void loadInitial();

    return () => {
      closed = true;
      source?.close();
      observer.disconnect();
      window.removeEventListener("resize", handleResize);
      containerEl.removeEventListener("mousedown", onMouseDown, { capture: true });
      containerEl.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("mousemove", onMouseMove, { capture: true });
      window.removeEventListener("mouseup", onMouseUp, { capture: true });
      window.removeEventListener("mousedown", onWindowMouseDownForTrendline, { capture: true });
      setChartInteractionEnabled(true);
      containerEl.style.touchAction = "";
      removeTrendPreview();
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      clearDrawingsRef.current = () => {};
      deleteDrawingRef.current = () => {};
      rerenderDrawingsRef.current = () => {};
      repaintIndicatorsRef.current = () => {};
      clearRenderedDrawings();
      chart.remove();
      chartRef.current = null;
      toolTip.remove();
      axisDateTag.remove();
    };
  }, [activeSymbol, selectedInterval]);

  const toggleIndicator = (id: string) => {
    setSelectedIndicatorIds((prev) => {
      if (prev.includes(id)) {
        return prev.filter((item) => item !== id);
      }
      return [...prev, id];
    });
  };

  const updateIndicatorParam = (id: string, key: string, rawValue: string) => {
    const numeric = Number(rawValue);
    if (!Number.isFinite(numeric)) return;
    const nextValue = Math.max(1, Math.floor(numeric));
    setIndicatorParamsById((prev) => ({
      ...prev,
      [id]: {
        ...(prev[id] ?? {}),
        [key]: nextValue,
      },
    }));
  };

  const handleClearDrawings = () => {
    clearDrawingsRef.current();
  };

  const handleDeleteDrawing = (id: string) => {
    deleteDrawingRef.current(id);
    setDrawingContextMenu({ open: false, x: 0, y: 0, drawingId: null });
  };

  const handleSearch = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalized = normalizeSymbol(query);
    if (!normalized) return;

    if (normalized.includes("|")) {
      setActiveSymbol(normalized);
      onSymbolChange?.(normalized);
      return;
    }

    setStatus("Resolving symbol...");
    try {
      const params = new URLSearchParams({ symbol: normalized });
      const response = await fetch(`${API_BASE}/resolve-symbol?${params.toString()}`);
      const payload = (await response.json().catch(() => null)) as
        | { instrument_key?: string; error?: string }
        | null;

      if (!response.ok) {
        setStatus(payload?.error?.trim() || `Symbol not found: ${normalized}`);
        return;
      }

      const resolved = (payload?.instrument_key ?? "").trim();
      if (!resolved) {
        setStatus(`Symbol not found: ${normalized}`);
        return;
      }

      setActiveSymbol(resolved);
      onSymbolChange?.(resolved);
    } catch {
      setStatus("Failed to resolve symbol");
    }
  };

  return (
    <section className="space-y-3">
      <form onSubmit={handleSearch} className="flex flex-wrap items-center gap-2">
        <InstrumentAutoSuggest
          apiBase={API_BASE}
          value={query}
          onChange={setQuery}
          onSelect={(item) => {
            setActiveSymbol(item.instrument_key);
            setStatus(`Selected: ${item.tradingsymbol}`);
            onSymbolChange?.(item.instrument_key);
          }}
          placeholder="Type symbol (e.g. RELIANCE, INFY) or instrument key"
        />
        <button type="submit" className="rounded bg-blue-600 px-4 py-2 text-white">
          Search
        </button>
      </form>
      <div className="flex flex-wrap items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1">
        {INTERVAL_OPTIONS.map((item) => {
          const active = selectedInterval === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setSelectedInterval(item.id)}
              className={`rounded px-2 py-1 text-xs ${
                active ? "bg-blue-100 text-blue-700" : "text-slate-700 hover:bg-slate-100"
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      <div className="grid grid-cols-1 gap-1 rounded-md border border-slate-200 bg-white px-2 py-2 text-xs text-gray-600 sm:grid-cols-3">
        <p>
          Symbol: <span className="font-medium text-black">{activeSymbol}</span>
        </p>
        <p>
          Status: <span className="font-medium text-black">{status}</span>
        </p>
        <p>
          WS: <span className="font-medium text-black">{wsStatus}</span>
        </p>
      </div>
      <div className="relative">
        <div ref={containerRef} id="container" className="h-[420px] w-full border" />
        {drawingContextMenu.open && drawingContextMenu.drawingId && (
          <div
            ref={drawingMenuRef}
            className="absolute z-30 min-w-[160px] rounded border border-slate-300 bg-white p-1 shadow-lg"
            style={{ left: drawingContextMenu.x, top: drawingContextMenu.y }}
          >
            <button
              type="button"
              onClick={() => handleDeleteDrawing(drawingContextMenu.drawingId!)}
              className="block w-full rounded px-2 py-1 text-left text-xs text-red-600 hover:bg-red-50"
            >
              Delete Tool
            </button>
            {/* <button
              type="button"
              onClick={() => handleDeleteDrawing(drawingContextMenu.drawingId!)}
              className="block w-full rounded px-2 py-1 text-left text-xs text-slate-200 hover:bg-slate-800"
            >
              Clear This Tool
            </button> */}
          </div>
        )}
        <div className="pointer-events-none absolute left-2 top-2 z-20 flex items-start gap-2">
          <div ref={indicatorMenuRef} className="pointer-events-auto relative">
            <button
              type="button"
              onClick={() => {
                setIndicatorMenuOpen((prev) => !prev);
                setToolMenuOpen(false);
              }}
              className="rounded border border-slate-300 bg-white/95 px-3 py-1 text-xs text-slate-700 shadow"
            >
              Indicators ({selectedIndicatorIds.length})
            </button>
            {indicatorMenuOpen && (
              <div className="absolute left-0 mt-1 min-w-[220px] rounded border border-slate-200 bg-white p-1 shadow">
                {INDICATOR_CONFIGS.map((cfg) => {
                  const selected = selectedIndicatorIds.includes(cfg.id);
                  const label = cfg.label;
                  const editableParams = Object.entries(indicatorParamsById[cfg.id] ?? cfg.params ?? {});
                  return (
                    <div key={cfg.id} className="rounded px-1 py-1 hover:bg-slate-50">
                      <button
                        type="button"
                        onClick={() => {
                          toggleIndicator(cfg.id);
                          setIndicatorMenuOpen(false);
                        }}
                        className={`block w-full rounded px-2 py-1 text-left text-xs ${
                          selected ? "bg-blue-50 text-blue-700" : "text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        {label}
                      </button>
                      {editableParams.length > 0 && (
                        <div className="mt-1 grid grid-cols-2 gap-1 px-2 pb-1">
                          {editableParams.map(([key, value]) => (
                            <label key={`${cfg.id}-${key}`} className="flex items-center gap-1 text-[10px] text-slate-600">
                              <span className="uppercase">{key}</span>
                              <input
                                type="number"
                                min={1}
                                value={value}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => updateIndicatorParam(cfg.id, key, e.target.value)}
                                className="w-full rounded border border-slate-300 px-1 py-0.5 text-[10px] text-slate-700"
                              />
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div ref={toolMenuRef} className="pointer-events-auto relative">
            <button
              type="button"
              onClick={() => {
                setToolMenuOpen((prev) => !prev);
                setIndicatorMenuOpen(false);
              }}
              className="rounded border border-slate-300 bg-white/95 px-3 py-1 text-xs text-slate-700 shadow"
            >
              {activeDrawingTool ? `Tools (${activeDrawingTool})` : "Tools"}
            </button>
            {toolMenuOpen && (
              <div className="absolute left-0 mt-1 min-w-[170px] rounded border border-slate-200 bg-white p-1 shadow">
                {AVAILABLE_DRAWING_TOOLS.map((item) => {
                  const active = activeDrawingTool === item.kind;
                  return (
                    <button
                      key={item.kind}
                      type="button"
                      onClick={() => {
                        setActiveDrawingTool((prev) => (prev === item.kind ? null : item.kind));
                        setToolMenuOpen(false);
                      }}
                      className={`block w-full rounded px-2 py-1 text-left text-xs ${
                        active ? "bg-emerald-50 text-emerald-700" : "text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
                <div className="my-1 h-px bg-slate-200" />
                <button
                  type="button"
                  onClick={() => {
                    handleClearDrawings();
                    setToolMenuOpen(false);
                  }}
                  className="block w-full rounded px-2 py-1 text-left text-xs text-red-600 hover:bg-red-50"
                >
                  Clear All Drawings
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
