import type { Time } from "lightweight-charts";

export type ChartPoint = {
  time: Time;
  price: number;
};

export type DrawingToolKind = "trendline" | "fibonacci" | "pattern" | "text" | "note";

export type ToolBase = {
  id: string;
  kind: DrawingToolKind;
  createdAt: number;
  updatedAt: number;
  visible: boolean;
};

export type TrendLineTool = ToolBase & {
  kind: "trendline";
  start: ChartPoint;
  end: ChartPoint;
  color: string;
  lineWidth: number;
  extendLeft: boolean;
  extendRight: boolean;
};

export type FibonacciLevel = {
  ratio: number;
  label: string;
};

export type FibonacciTool = ToolBase & {
  kind: "fibonacci";
  start: ChartPoint;
  end: ChartPoint;
  levels: FibonacciLevel[];
  color: string;
  lineWidth: number;
};

export type PatternType = "triangle" | "channel" | "head_and_shoulders" | "double_top" | "double_bottom";

export type PatternTool = ToolBase & {
  kind: "pattern";
  patternType: PatternType;
  points: ChartPoint[];
  color: string;
  lineWidth: number;
};

export type TextTool = ToolBase & {
  kind: "text";
  at: ChartPoint;
  text: string;
  color: string;
  fontSize: number;
};

export type NoteTool = ToolBase & {
  kind: "note";
  at: ChartPoint;
  title: string;
  body: string;
  color: string;
};

export type DrawingTool = TrendLineTool | FibonacciTool | PatternTool | TextTool | NoteTool;

export type ToolPaletteItem = {
  kind: DrawingToolKind;
  label: string;
};

export const TOOL_PALETTE: ToolPaletteItem[] = [
  { kind: "trendline", label: "Trend Line" },
  { kind: "fibonacci", label: "Fibonacci" },
  { kind: "pattern", label: "Pattern" },
  { kind: "text", label: "Text" },
  { kind: "note", label: "Note" },
];

export const DEFAULT_FIBONACCI_LEVELS: FibonacciLevel[] = [
  { ratio: 0, label: "0%" },
  { ratio: 0.236, label: "23.6%" },
  { ratio: 0.382, label: "38.2%" },
  { ratio: 0.5, label: "50%" },
  { ratio: 0.618, label: "61.8%" },
  { ratio: 0.786, label: "78.6%" },
  { ratio: 1, label: "100%" },
];

const now = () => Date.now();

export const buildToolId = (kind: DrawingToolKind) =>
  `${kind}_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;

const base = (kind: DrawingToolKind): ToolBase => ({
  id: buildToolId(kind),
  kind,
  createdAt: now(),
  updatedAt: now(),
  visible: true,
});

export const createTrendLine = (start: ChartPoint, end: ChartPoint): TrendLineTool => ({
  ...base("trendline"),
  kind: "trendline",
  start,
  end,
  color: "#2563eb",
  lineWidth: 2,
  extendLeft: false,
  extendRight: false,
});

export const createFibonacci = (
  start: ChartPoint,
  end: ChartPoint,
  levels: FibonacciLevel[] = DEFAULT_FIBONACCI_LEVELS
): FibonacciTool => ({
  ...base("fibonacci"),
  kind: "fibonacci",
  start,
  end,
  levels,
  color: "#f59e0b",
  lineWidth: 1,
});

export const createPattern = (
  patternType: PatternType,
  points: ChartPoint[],
  color = "#7c3aed"
): PatternTool => ({
  ...base("pattern"),
  kind: "pattern",
  patternType,
  points,
  color,
  lineWidth: 2,
});

export const createText = (at: ChartPoint, text: string): TextTool => ({
  ...base("text"),
  kind: "text",
  at,
  text,
  color: "#111827",
  fontSize: 12,
});

export const createNote = (at: ChartPoint, title: string, body = ""): NoteTool => ({
  ...base("note"),
  kind: "note",
  at,
  title,
  body,
  color: "#059669",
});

export const touchTool = <T extends DrawingTool>(tool: T): T => ({
  ...tool,
  updatedAt: now(),
});

export const fibonacciPriceAtRatio = (startPrice: number, endPrice: number, ratio: number) =>
  startPrice + (endPrice - startPrice) * ratio;

export const fibonacciLevelPrices = (tool: FibonacciTool) =>
  tool.levels.map((level) => ({
    ratio: level.ratio,
    label: level.label,
    price: fibonacciPriceAtRatio(tool.start.price, tool.end.price, level.ratio),
  }));

