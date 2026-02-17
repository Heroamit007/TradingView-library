import type { Time } from "lightweight-charts";

export type CandleInput = {
  time: Time;
  close: number;
};

export type IndicatorPoint = {
  time: Time;
  value: number;
};

export type IndicatorKind = "sma" | "ema" | "rsi" | "macd" | "bbands" | "atr" | "adx";

export type IndicatorOutputConfig = {
  key: string;
  label: string;
  color: string;
  lineWidth?: number;
};

export type IndicatorConfig = {
  id: string;
  kind: IndicatorKind;
  label: string;
  params?: Record<string, number>;
  outputs: IndicatorOutputConfig[];
};

const toPoints = (values: Array<number | null>, candles: CandleInput[]): IndicatorPoint[] => {
  const out: IndicatorPoint[] = [];
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v === null) continue;
    out.push({ time: candles[i].time, value: v });
  }
  return out;
};

export const computeSma = (candles: CandleInput[], period: number): IndicatorPoint[] => {
  if (period <= 0 || candles.length < period) return [];

  const values: Array<number | null> = new Array(candles.length).fill(null);
  let rollingSum = 0;

  for (let i = 0; i < candles.length; i += 1) {
    rollingSum += candles[i].close;
    if (i >= period) {
      rollingSum -= candles[i - period].close;
    }
    if (i >= period - 1) {
      values[i] = rollingSum / period;
    }
  }

  return toPoints(values, candles);
};

export const computeEma = (candles: CandleInput[], period: number): IndicatorPoint[] => {
  if (period <= 0 || candles.length < period) return [];

  const values: Array<number | null> = new Array(candles.length).fill(null);
  const multiplier = 2 / (period + 1);

  let seedSum = 0;
  for (let i = 0; i < period; i += 1) {
    seedSum += candles[i].close;
  }
  let ema = seedSum / period;
  values[period - 1] = ema;

  for (let i = period; i < candles.length; i += 1) {
    ema = (candles[i].close - ema) * multiplier + ema;
    values[i] = ema;
  }

  return toPoints(values, candles);
};

export const computeIndicator = (candles: CandleInput[], config: IndicatorConfig): IndicatorPoint[] => {
  const period = Number(config.params?.period ?? 14);
  if (!Number.isFinite(period) || period <= 0) return [];
  if (config.kind === "ema") return computeEma(candles, period);
  if (config.kind === "sma") return computeSma(candles, period);
  return [];
};
