from __future__ import annotations

import json
import time
from datetime import date, datetime, timedelta, timezone
from threading import Lock
from typing import Any, Generator
from zoneinfo import ZoneInfo

from flask import Flask, Response, jsonify, request
from flask_cors import CORS
import numpy as np

try:
    import talib  # type: ignore
    _TALIB_IMPORT_ERROR: str | None = None
except Exception as exc:  # noqa: BLE001
    talib = None  # type: ignore[assignment]
    _TALIB_IMPORT_ERROR = str(exc)

from config import settings
from symbols_lookup import SymbolLookup
from trendline_store import TrendlineStore
from upstox_tick_stream import UpstoxTickStream
from upstox_client import UpstoxClient, normalize_upstox_candles

app = Flask(__name__)
allowed_origins = [origin.strip() for origin in settings.cors_origins.split(",") if origin.strip()]
CORS(app, resources={r"/*": {"origins": allowed_origins}})

upstox = UpstoxClient()
symbol_lookup = SymbolLookup()
trendline_store = TrendlineStore(settings.trendline_store_path)
_cache_lock = Lock()
_snapshot_cache: dict[str, list[dict[str, Any]]] = {}
_latest_candle_cache: dict[str, dict[str, Any]] = {}

NIFTY50_SYMBOLS = [
    "ADANIENT", "ADANIPORTS", "APOLLOHOSP", "ASIANPAINT", "AXISBANK", "BAJAJ-AUTO",
    "BAJFINANCE", "BAJAJFINSV", "BEL", "BHARTIARTL", "BPCL", "BRITANNIA", "CIPLA",
    "COALINDIA", "DRREDDY", "EICHERMOT", "ETERNAL", "GRASIM", "HCLTECH", "HDFCBANK",
    "HDFCLIFE", "HEROMOTOCO", "HINDALCO", "HINDUNILVR", "ICICIBANK", "INDUSINDBK",
    "INFY", "ITC", "JIOFIN", "JSWSTEEL", "KOTAKBANK", "LT", "M&M", "MARUTI",
    "NESTLEIND", "NTPC", "ONGC", "POWERGRID", "RELIANCE", "SBILIFE", "SHRIRAMFIN",
    "SBIN", "SUNPHARMA", "TCS", "TATACONSUM", "TATAMOTORS", "TATASTEEL", "TECHM",
    "TITAN", "TRENT", "ULTRACEMCO", "WIPRO",
]

HIGH_DIVIDEND_SYMBOLS = [
    "COALINDIA", "ONGC", "POWERGRID", "NTPC", "BPCL", "IOC", "REC", "PFC", "GAIL",
    "HINDZINC", "SAIL", "VEDL", "RELIANCE", "ITC", "INFY", "TCS", "HCLTECH", "WIPRO",
]

FNO_STOCK_SYMBOLS = [
    "RELIANCE", "HDFCBANK", "ICICIBANK", "INFY", "TCS", "SBIN", "AXISBANK", "KOTAKBANK",
    "ITC", "LT", "MARUTI", "TATAMOTORS", "BAJFINANCE", "BAJAJFINSV", "BHARTIARTL", "M&M",
    "HINDUNILVR", "SUNPHARMA", "ADANIENT", "ADANIPORTS",
]

BANK_WATCHLIST_SYMBOLS = [
    "HDFCBANK",      # HDFC Bank
    "ICICIBANK",     # ICICI Bank
    "SBIN",          # State Bank of India
    "KOTAKBANK",     # Kotak Bank
    "AXISBANK",      # Axis Bank
    "PNB",           # Punjab National Bank
    "BANKBARODA",    # Bank of Baroda
    "UNIONBANK",     # Union Bank of India
    "IDBI",          # IDBI Bank
    "CANBK",         # Canara Bank
]


def _stream_cache_key(instrument_key: str, interval: str) -> str:
    return f"{instrument_key}:{interval}"


def _to_epoch_seconds(value: Any, fallback: int = -1) -> int:
    if isinstance(value, (int, float)):
        n = int(value)
        return n // 1000 if n > 10_000_000_000 else n
    if isinstance(value, str):
        s = value.strip()
        if not s:
            return fallback
        if s.isdigit():
            n = int(s)
            return n // 1000 if n > 10_000_000_000 else n
        try:
            dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return int(dt.timestamp())
        except ValueError:
            return fallback
    return fallback


def _trendline_value_at_time(trendline: dict[str, Any], t: int) -> float | None:
    start = trendline.get("start")
    end = trendline.get("end")
    if not isinstance(start, dict) or not isinstance(end, dict):
        return None

    t1 = _to_epoch_seconds(start.get("time"), -1)
    t2 = _to_epoch_seconds(end.get("time"), -1)
    if t1 < 0 or t2 < 0:
        return None

    try:
        p1 = float(start.get("price"))
        p2 = float(end.get("price"))
    except (TypeError, ValueError):
        return None

    if np.isnan(p1) or np.isnan(p2):
        return None

    # Vertical trendline has undefined y(t); skip breach check for this type.
    if t1 == t2:
        return None

    lo_t = min(t1, t2)
    hi_t = max(t1, t2)
    extend_left = bool(trendline.get("extendLeft"))
    extend_right = bool(trendline.get("extendRight"))

    if t < lo_t and not extend_left:
        return None
    if t > hi_t and not extend_right:
        return None

    slope = (p2 - p1) / (t2 - t1)
    return p1 + slope * (t - t1)


def _indicator_breaches_for_latest(
    candles: list[dict[str, Any]],
    logged_keys: set[str],
) -> list[dict[str, Any]]:
    if talib is None or len(candles) < 3:
        return []

    # Keep compute window bounded for performance; enough for configured periods.
    window = candles[-320:]

    times: list[int] = []
    opens: list[float] = []
    highs: list[float] = []
    lows: list[float] = []
    closes: list[float] = []
    for item in window:
        if not isinstance(item, dict):
            continue
        t = _to_epoch_seconds(item.get("time"), -1)
        try:
            o = float(item.get("open"))
            h = float(item.get("high"))
            l = float(item.get("low"))
            c = float(item.get("close"))
        except (TypeError, ValueError):
            continue
        if (
            t < 0
            or np.isnan(o)
            or np.isnan(h)
            or np.isnan(l)
            or np.isnan(c)
        ):
            continue
        times.append(t)
        opens.append(o)
        highs.append(h)
        lows.append(l)
        closes.append(c)

    if len(closes) < 60:
        return []

    close_np = np.asarray(closes, dtype=np.float64)
    idx = len(closes) - 1
    prev_idx = idx - 1
    curr_time = times[idx]
    curr_open = opens[idx]
    curr_high = max(highs[idx], lows[idx], curr_open, closes[idx])
    curr_low = min(highs[idx], lows[idx], curr_open, closes[idx])
    curr_close = closes[idx]
    prev_close = closes[prev_idx]
    eps = 1e-9
    out: list[dict[str, Any]] = []

    def register_breach(indicator: str, line_name: str, values: Any) -> None:
        if len(values) <= idx:
            return
        curr_line = values[idx]
        prev_line = values[prev_idx]
        if np.isnan(curr_line) or np.isnan(prev_line):
            return

        prev_delta = prev_close - float(prev_line)
        curr_delta = curr_close - float(curr_line)
        crossed_close = (prev_delta < -eps and curr_delta > eps) or (prev_delta > eps and curr_delta < -eps)
        crossed_range = curr_low - eps <= float(curr_line) <= curr_high + eps
        touched = abs(curr_delta) <= eps
        if not (crossed_close or crossed_range or touched):
            return

        if curr_delta > eps and prev_delta <= eps:
            direction = "up"
        elif curr_delta < -eps and prev_delta >= -eps:
            direction = "down"
        else:
            direction = "touch"

        key = f"{curr_time}:{indicator}:{line_name}:{direction}"
        if key in logged_keys:
            return
        logged_keys.add(key)
        out.append(
            {
                "time": curr_time,
                "indicator": indicator,
                "line": line_name,
                "direction": direction,
                "line_value": float(curr_line),
                "candle": {
                    "open": float(curr_open),
                    "high": float(curr_high),
                    "low": float(curr_low),
                    "close": float(curr_close),
                },
            }
        )

    sma20 = talib.SMA(close_np, timeperiod=20)
    ema50 = talib.EMA(close_np, timeperiod=50)
    bb_upper, bb_middle, bb_lower = talib.BBANDS(close_np, timeperiod=20, nbdevup=2.0, nbdevdn=2.0)

    register_breach("SMA", "20", sma20)
    register_breach("EMA", "50", ema50)
    register_breach("BBANDS", "upper", bb_upper)
    register_breach("BBANDS", "middle", bb_middle)
    register_breach("BBANDS", "lower", bb_lower)

    # Prevent unbounded key growth on long-running streams.
    if len(logged_keys) > 20_000:
        logged_keys.clear()

    return out


def _indicator_crossovers_for_latest(
    candles: list[dict[str, Any]],
    logged_keys: set[str],
) -> list[dict[str, Any]]:
    if talib is None or len(candles) < 60:
        return []

    window = candles[-320:]
    times: list[int] = []
    closes: list[float] = []
    for item in window:
        if not isinstance(item, dict):
            continue
        t = _to_epoch_seconds(item.get("time"), -1)
        try:
            c = float(item.get("close"))
        except (TypeError, ValueError):
            continue
        if t < 0 or np.isnan(c):
            continue
        times.append(t)
        closes.append(c)

    if len(closes) < 60:
        return []

    close_np = np.asarray(closes, dtype=np.float64)
    sma20 = talib.SMA(close_np, timeperiod=20)
    ema50 = talib.EMA(close_np, timeperiod=50)
    idx = len(closes) - 1
    prev_idx = idx - 1
    if prev_idx < 0:
        return []

    curr_sma = sma20[idx]
    prev_sma = sma20[prev_idx]
    curr_ema = ema50[idx]
    prev_ema = ema50[prev_idx]
    if np.isnan(curr_sma) or np.isnan(prev_sma) or np.isnan(curr_ema) or np.isnan(prev_ema):
        return []

    prev_delta = float(prev_sma - prev_ema)
    curr_delta = float(curr_sma - curr_ema)
    eps = 1e-9
    if abs(prev_delta) <= eps and abs(curr_delta) <= eps:
        return []
    if (prev_delta < -eps and curr_delta < -eps) or (prev_delta > eps and curr_delta > eps):
        return []

    direction = "bullish" if curr_delta > 0 else "bearish"
    t = times[idx]
    key = f"{t}:SMA20_EMA50:{direction}"
    if key in logged_keys:
        return []
    logged_keys.add(key)
    if len(logged_keys) > 20_000:
        logged_keys.clear()

    return [
        {
            "time": t,
            "left_indicator": "SMA",
            "left_line": "20",
            "left_value": float(curr_sma),
            "right_indicator": "EMA",
            "right_line": "50",
            "right_value": float(curr_ema),
            "direction": direction,
        }
    ]


def _load_cached_snapshot(cache_key: str) -> list[dict[str, Any]]:
    with _cache_lock:
        snapshot = _snapshot_cache.get(cache_key) or []
        return [dict(item) for item in snapshot]


def _load_cached_latest(cache_key: str) -> dict[str, Any] | None:
    with _cache_lock:
        latest = _latest_candle_cache.get(cache_key)
        return dict(latest) if latest else None


def _upsert_cached_candle(cache_key: str, candle: dict[str, Any], max_points: int = 2000) -> None:
    with _cache_lock:
        latest = dict(candle)
        _latest_candle_cache[cache_key] = latest

        snapshot = _snapshot_cache.get(cache_key, [])
        if snapshot and str(snapshot[-1].get("time")) == str(latest.get("time")):
            snapshot[-1] = latest
        else:
            snapshot.append(latest)
        if len(snapshot) > max_points:
            snapshot = snapshot[-max_points:]
        _snapshot_cache[cache_key] = snapshot


def _replace_cached_snapshot(cache_key: str, candles: list[dict[str, Any]], max_points: int = 2000) -> None:
    if not candles:
        return
    trimmed = [dict(c) for c in candles[-max_points:]]
    with _cache_lock:
        _snapshot_cache[cache_key] = trimmed
        _latest_candle_cache[cache_key] = dict(trimmed[-1])


def resolve_instrument_key(raw_symbol: str) -> str:
    symbol = raw_symbol.strip()
    if not symbol:
        return ""
    if "|" in symbol:
        return symbol

    matched = symbol_lookup.resolve_symbol(symbol)
    if matched:
        return matched.instrument_key
    return symbol


def _record_payload(item: Any) -> dict[str, str]:
    return {
        "tradingsymbol": item.tradingsymbol,
        "instrument_key": item.instrument_key,
        "name": item.name,
        "exchange": item.exchange,
        "instrument_type": item.instrument_type,
    }


def _unique_records(records: list[Any]) -> list[Any]:
    out: list[Any] = []
    seen: set[str] = set()
    for rec in records:
        key = rec.instrument_key
        if key in seen:
            continue
        seen.add(key)
        out.append(rec)
    return out


def _equity_records() -> list[Any]:
    out: list[Any] = []
    for rec in symbol_lookup.records:
        if rec.exchange not in ("NSE_EQ", "BSE_EQ"):
            continue
        if rec.instrument_type.upper() not in ("EQ", "STK"):
            continue
        out.append(rec)
    return out


def _watchlist_records(category: str) -> list[Any]:
    cat = category.strip().lower()
    equities = _equity_records()

    if cat == "nifty50":
        out = []
        for symbol in NIFTY50_SYMBOLS:
            rec = symbol_lookup.resolve_symbol(symbol)
            if rec:
                out.append(rec)
        return _unique_records(out)

    if cat == "fno":
        out = []
        for rec in symbol_lookup.records:
            it = rec.instrument_type.upper()
            if it.startswith("FUT") or it.startswith("OPT"):
                out.append(rec)
        return _unique_records(out)

    if cat == "fno_stock":
        out = []
        for symbol in FNO_STOCK_SYMBOLS:
            rec = symbol_lookup.resolve_symbol(symbol)
            if rec:
                out.append(rec)
        return _unique_records(out)

    if cat == "bank":
        out = []
        for symbol in BANK_WATCHLIST_SYMBOLS:
            rec = symbol_lookup.resolve_symbol(symbol)
            if rec:
                out.append(rec)
        if out:
            return _unique_records(out)
        return _unique_records(
            [
                rec
                for rec in equities
                if "BANK" in rec.tradingsymbol.upper() or "BANK" in rec.name.upper()
            ]
        )

    if cat == "high_dividend":
        out = []
        for symbol in HIGH_DIVIDEND_SYMBOLS:
            rec = symbol_lookup.resolve_symbol(symbol)
            if rec:
                out.append(rec)
        return _unique_records(out)

    return _unique_records(equities)


@app.get("/health")
def health() -> tuple[dict[str, str], int]:
    return {"status": "ok"}, 200


@app.get("/resolve-symbol")
def resolve_symbol() -> tuple[Response, int] | Response:
    symbol = (request.args.get("symbol") or "").strip()
    if not symbol:
        return jsonify({"error": "symbol is required"}), 400

    if "|" in symbol:
        return jsonify({"symbol": symbol, "instrument_key": symbol, "resolved": False})

    matched = symbol_lookup.resolve_symbol(symbol)
    if not matched:
        return jsonify({"error": f"Symbol not found: {symbol}"}), 404

    return jsonify(
        {
            "symbol": symbol,
            "instrument_key": matched.instrument_key,
            "tradingsymbol": matched.tradingsymbol,
            "name": matched.name,
            "exchange": matched.exchange,
            "instrument_type": matched.instrument_type,
            "resolved": True,
        }
    )


@app.get("/search-symbols")
def search_symbols() -> tuple[Response, int] | Response:
    query = (request.args.get("query") or "").strip()
    limit_raw = (request.args.get("limit") or "10").strip()

    if not query:
        return jsonify({"query": query, "results": []})

    try:
        limit = max(1, min(int(limit_raw), 50))
    except ValueError:
        return jsonify({"error": "limit must be a number"}), 400

    results = symbol_lookup.search_symbols(query, limit=limit)
    payload = [
        {
            "tradingsymbol": item.tradingsymbol,
            "instrument_key": item.instrument_key,
            "name": item.name,
            "exchange": item.exchange,
            "instrument_type": item.instrument_type,
        }
        for item in results
    ]
    return jsonify({"query": query, "results": payload})


@app.get("/trendlines")
def get_trendlines() -> tuple[Response, int] | Response:
    symbol = (request.args.get("symbol") or "").strip()
    if not symbol:
        return jsonify({"error": "symbol is required"}), 400
    instrument_key = resolve_instrument_key(symbol)
    items = trendline_store.list(instrument_key)
    return jsonify({"symbol": instrument_key, "items": items})


@app.post("/trendlines")
def upsert_trendline() -> tuple[Response, int] | Response:
    payload = request.get_json(silent=True) or {}
    symbol = str(payload.get("symbol") or "").strip()
    trendline = payload.get("trendline")

    if not symbol:
        return jsonify({"error": "symbol is required"}), 400
    if not isinstance(trendline, dict):
        return jsonify({"error": "trendline must be an object"}), 400
    if str(trendline.get("kind") or "").strip().lower() != "trendline":
        return jsonify({"error": "only trendline kind is supported"}), 400
    if not str(trendline.get("id") or "").strip():
        return jsonify({"error": "trendline id is required"}), 400

    instrument_key = resolve_instrument_key(symbol)
    trendline_store.upsert(instrument_key, trendline)
    start = trendline.get("start") if isinstance(trendline.get("start"), dict) else {}
    end = trendline.get("end") if isinstance(trendline.get("end"), dict) else {}
    app.logger.info(
        "TRENDLINE_UPSERT symbol=%s id=%s start_time=%s start_price=%s end_time=%s end_price=%s",
        instrument_key,
        str(trendline.get("id") or ""),
        str(start.get("time") or ""),
        str(start.get("price") or ""),
        str(end.get("time") or ""),
        str(end.get("price") or ""),
    )
    return jsonify({"ok": True})


@app.delete("/trendlines")
def delete_trendline() -> tuple[Response, int] | Response:
    payload = request.get_json(silent=True) or {}
    symbol = str(payload.get("symbol") or "").strip()
    trendline_id = str(payload.get("id") or "").strip()

    if not symbol:
        return jsonify({"error": "symbol is required"}), 400
    if not trendline_id:
        return jsonify({"error": "id is required"}), 400

    instrument_key = resolve_instrument_key(symbol)
    trendline_store.delete(instrument_key, trendline_id)
    app.logger.info("TRENDLINE_DELETE symbol=%s id=%s", instrument_key, trendline_id)
    return jsonify({"ok": True})


@app.post("/trendlines/clear")
def clear_trendlines() -> tuple[Response, int] | Response:
    payload = request.get_json(silent=True) or {}
    symbol = str(payload.get("symbol") or "").strip()
    if not symbol:
        return jsonify({"error": "symbol is required"}), 400
    instrument_key = resolve_instrument_key(symbol)
    trendline_store.clear(instrument_key)
    app.logger.info("TRENDLINE_CLEAR symbol=%s", instrument_key)
    return jsonify({"ok": True})


@app.get("/trendlines/dump")
def dump_trendlines() -> tuple[Response, int] | Response:
    symbol = (request.args.get("symbol") or "").strip()
    if symbol:
        instrument_key = resolve_instrument_key(symbol)
        return jsonify({"symbol": instrument_key, "items": trendline_store.list(instrument_key)})
    return jsonify({"items_by_symbol": trendline_store.dump()})


@app.get("/watchlist")
def watchlist() -> tuple[Response, int] | Response:
    category = (request.args.get("category") or "nifty50").strip()
    page_raw = (request.args.get("page") or "1").strip()
    page_size_raw = (request.args.get("page_size") or "5").strip()

    try:
        page = max(1, int(page_raw))
        page_size = max(5, min(50, int(page_size_raw)))
    except ValueError:
        return jsonify({"error": "page and page_size must be numbers"}), 400

    records = _watchlist_records(category)
    total = len(records)
    start = (page - 1) * page_size
    end = start + page_size
    slice_items = records[start:end]
    has_more = end < total

    return jsonify(
        {
            "category": category,
            "page": page,
            "page_size": page_size,
            "total": total,
            "has_more": has_more,
            "items": [_record_payload(item) for item in slice_items],
        }
    )


@app.get("/history")
def history() -> tuple[Response, int] | Response:
    symbol = (request.args.get("symbol") or "").strip()
    interval = (request.args.get("interval") or "1minute").strip()
    days_raw = (request.args.get("days") or "30").strip()
    to_date_raw = (request.args.get("to_date") or "").strip()

    if not symbol:
        return jsonify({"error": "symbol is required"}), 400
    instrument_key = resolve_instrument_key(symbol)

    try:
        days = max(1, min(int(days_raw), 365))
    except ValueError:
        return jsonify({"error": "days must be a number"}), 400

    if to_date_raw:
        try:
            to_date = date.fromisoformat(to_date_raw)
        except ValueError:
            return jsonify({"error": "to_date must be in YYYY-MM-DD format"}), 400
    else:
        to_date = date.today()
    from_date = to_date - timedelta(days=days)

    try:
        payload = upstox.get_historical(instrument_key, interval, from_date, to_date)
        candles = normalize_upstox_candles(payload)
        return jsonify(
            {
                "symbol": symbol,
                "instrument_key": instrument_key,
                "interval": interval,
                "from": from_date.isoformat(),
                "to": to_date.isoformat(),
                "candles": candles,
            }
        )
    except Exception as exc:  # noqa: BLE001
        return jsonify({"error": str(exc)}), 502


@app.get("/intraday")
def intraday() -> tuple[Response, int] | Response:
    symbol = (request.args.get("symbol") or "").strip()
    interval = (request.args.get("interval") or "1minute").strip()

    if not symbol:
        return jsonify({"error": "symbol is required"}), 400
    instrument_key = resolve_instrument_key(symbol)

    try:
        payload = upstox.get_intraday(instrument_key, interval)
        candles = normalize_upstox_candles(payload)
        return jsonify({"symbol": symbol, "instrument_key": instrument_key, "interval": interval, "candles": candles})
    except Exception as exc:  # noqa: BLE001
        return jsonify({"error": str(exc)}), 502


@app.post("/indicators")
def indicators() -> tuple[Response, int] | Response:
    payload = request.get_json(silent=True) or {}
    candles_raw = payload.get("candles")
    indicators_raw = payload.get("indicators")

    if talib is None:
        detail = f"TA-Lib unavailable: {_TALIB_IMPORT_ERROR}" if _TALIB_IMPORT_ERROR else "TA-Lib unavailable"
        return jsonify({"error": detail}), 503

    if not isinstance(candles_raw, list) or not candles_raw:
        return jsonify({"error": "candles must be a non-empty array"}), 400
    if not isinstance(indicators_raw, list) or not indicators_raw:
        return jsonify({"error": "indicators must be a non-empty array"}), 400

    times: list[int] = []
    opens: list[float] = []
    highs: list[float] = []
    lows: list[float] = []
    closes: list[float] = []
    for item in candles_raw:
        if not isinstance(item, dict):
            continue
        t = _to_epoch_seconds(item.get("time"), -1)
        o = item.get("open")
        h = item.get("high")
        l = item.get("low")
        c = item.get("close")
        try:
            open_value = float(o)
            high_value = float(h)
            low_value = float(l)
            close_value = float(c)
        except (TypeError, ValueError):
            continue
        if (
            t < 0
            or np.isnan(open_value)
            or np.isnan(high_value)
            or np.isnan(low_value)
            or np.isnan(close_value)
        ):
            continue
        times.append(t)
        opens.append(open_value)
        highs.append(high_value)
        lows.append(low_value)
        closes.append(close_value)

    if not closes:
        return jsonify({"error": "no valid candle points"}), 400

    open_np = np.asarray(opens, dtype=np.float64)
    high_np = np.asarray(highs, dtype=np.float64)
    low_np = np.asarray(lows, dtype=np.float64)
    close_np = np.asarray(closes, dtype=np.float64)
    items: dict[str, dict[str, Any]] = {}
    errors: list[dict[str, str]] = []

    def to_points(values: Any) -> list[dict[str, float | int]]:
        out: list[dict[str, float | int]] = []
        for idx, value in enumerate(values):
            if np.isnan(value):
                continue
            out.append({"time": times[idx], "value": float(value)})
        return out

    for raw_cfg in indicators_raw:
        if not isinstance(raw_cfg, dict):
            continue
        cfg_id = str(raw_cfg.get("id") or "").strip()
        kind = str(raw_cfg.get("kind") or "").strip().lower()
        params = raw_cfg.get("params")
        if not isinstance(params, dict):
            params = {}
        try:
            period = int(params.get("period", 14))
        except (TypeError, ValueError):
            period = 0

        if not cfg_id:
            errors.append({"id": "", "error": "indicator id is required"})
            continue
        if kind not in ("sma", "ema", "rsi", "macd", "bbands", "atr", "adx"):
            errors.append({"id": cfg_id, "error": f"unsupported indicator kind: {kind}"})
            items[cfg_id] = {"lines": {}}
            continue

        if kind in ("sma", "ema", "rsi", "atr", "adx") and period <= 0:
            errors.append({"id": cfg_id, "error": "period must be a positive integer"})
            items[cfg_id] = {"lines": {}}
            continue

        try:
            if kind == "ema":
                items[cfg_id] = {"lines": {"main": to_points(talib.EMA(close_np, timeperiod=period))}}
            elif kind == "sma":
                items[cfg_id] = {"lines": {"main": to_points(talib.SMA(close_np, timeperiod=period))}}
            elif kind == "rsi":
                items[cfg_id] = {"lines": {"main": to_points(talib.RSI(close_np, timeperiod=period))}}
            elif kind == "atr":
                items[cfg_id] = {
                    "lines": {"main": to_points(talib.ATR(high_np, low_np, close_np, timeperiod=period))}
                }
            elif kind == "adx":
                items[cfg_id] = {
                    "lines": {"main": to_points(talib.ADX(high_np, low_np, close_np, timeperiod=period))}
                }
            elif kind == "bbands":
                bb_period = period if period > 0 else 20
                try:
                    nbdevup = float(params.get("nbdevup", 2))
                    nbdevdn = float(params.get("nbdevdn", 2))
                except (TypeError, ValueError):
                    nbdevup = 2.0
                    nbdevdn = 2.0
                upper, middle, lower = talib.BBANDS(
                    close_np,
                    timeperiod=bb_period,
                    nbdevup=nbdevup,
                    nbdevdn=nbdevdn,
                )
                items[cfg_id] = {
                    "lines": {
                        "upper": to_points(upper),
                        "middle": to_points(middle),
                        "lower": to_points(lower),
                    }
                }
            else:  # macd
                try:
                    fastperiod = int(params.get("fastperiod", 12))
                    slowperiod = int(params.get("slowperiod", 26))
                    signalperiod = int(params.get("signalperiod", 9))
                except (TypeError, ValueError):
                    fastperiod, slowperiod, signalperiod = 12, 26, 9
                macd_line, signal_line, hist_line = talib.MACD(
                    close_np,
                    fastperiod=fastperiod,
                    slowperiod=slowperiod,
                    signalperiod=signalperiod,
                )
                items[cfg_id] = {
                    "lines": {
                        "macd": to_points(macd_line),
                        "signal": to_points(signal_line),
                        "hist": to_points(hist_line),
                    }
                }
        except Exception as exc:  # noqa: BLE001
            errors.append({"id": cfg_id, "error": str(exc)})
            items[cfg_id] = {"lines": {}}

    return jsonify({"items": items, "errors": errors})


@app.get("/stream")
def stream() -> Response:
    symbol = (request.args.get("symbol") or "").strip()
    interval = (request.args.get("interval") or "1minute").strip()

    if not symbol:
        return jsonify({"error": "symbol is required"}), 400
    instrument_key = resolve_instrument_key(symbol)
    stream_cache_key = _stream_cache_key(instrument_key, interval)

    poll_seconds = max(settings.stream_poll_seconds, 0.1)
    tick_poll_seconds = max(settings.stream_tick_poll_seconds, 0.1)
    ws_ticks_enabled = settings.upstox_ws_ticks_enabled
    ws_stale_fallback_seconds = max(settings.ws_stale_fallback_seconds, 1.0)
    rest_ltp_min_interval_seconds = max(settings.rest_ltp_min_interval_seconds, 0.5)
    rest_probe_while_ws_alive = True
    market_tz = ZoneInfo(settings.market_timezone)

    def parse_hhmm(value: str) -> tuple[int, int]:
        raw = value.strip()
        try:
            hh, mm = raw.split(":", 1)
            return int(hh), int(mm)
        except Exception as exc:  # noqa: BLE001
            raise ValueError(f"Invalid time format '{value}', expected HH:MM") from exc

    open_hh, open_mm = parse_hhmm(settings.market_open_time)
    close_hh, close_mm = parse_hhmm(settings.market_close_time)
    open_weekdays = {int(x.strip()) for x in settings.market_open_weekdays.split(",") if x.strip()}

    def market_state() -> tuple[bool, str]:
        now = datetime.now(market_tz)
        if now.weekday() not in open_weekdays:
            return False, "Market closed (non-trading day)"

        minutes_now = now.hour * 60 + now.minute
        open_minutes = open_hh * 60 + open_mm
        close_minutes = close_hh * 60 + close_mm

        if minutes_now < open_minutes:
            return False, f"Market closed (opens at {settings.market_open_time} {settings.market_timezone})"
        if minutes_now >= close_minutes:
            return False, f"Market closed (ended at {settings.market_close_time} {settings.market_timezone})"
        return True, "open"

    def interval_seconds(value: str) -> int:
        raw = value.strip().lower()
        if raw.endswith("minute"):
            n = raw.replace("minute", "").strip() or "1"
            return max(int(n), 1) * 60
        if raw.endswith("minutes"):
            n = raw.replace("minutes", "").strip() or "1"
            return max(int(n), 1) * 60
        return 60

    def extract_ltp(payload: dict[str, Any], key: str) -> float | None:
        data = payload.get("data")
        if not isinstance(data, dict):
            return None

        candidate = data.get(key)
        if not isinstance(candidate, dict):
            if len(data) == 1:
                only_value = next(iter(data.values()))
                if isinstance(only_value, dict):
                    candidate = only_value
                else:
                    return None
            else:
                return None

        for field in ("last_price", "ltp"):
            value = candidate.get(field)
            if value is None:
                continue
            try:
                return float(value)
            except (TypeError, ValueError):
                continue
        return None

    def candle_signature(candle: dict[str, Any]) -> str:
        return json.dumps(
            {
                "time": candle.get("time"),
                "open": candle.get("open"),
                "high": candle.get("high"),
                "low": candle.get("low"),
                "close": candle.get("close"),
            },
            sort_keys=True,
        )

    def fetch_closed_candle(target_bucket: int) -> dict[str, Any] | None:
        """Fetch exact closed candle for a completed bucket from intraday."""
        payload = upstox.get_intraday(instrument_key, interval)
        candles = normalize_upstox_candles(payload)
        if candles:
            _replace_cached_snapshot(stream_cache_key, candles)
        for c in reversed(candles):
            c_time = _to_epoch_seconds(c.get("time"), -1)
            if c_time == target_bucket:
                return c
            if c_time < target_bucket:
                break
        return None

    def event_stream() -> Generator[str, None, None]:
        # 1) Send intraday snapshot.
        # 2) Build a running candle from LTP ticks to make the chart move inside the active minute.
        # 3) Prefer Upstox websocket ticks, fallback to REST quote polling.
        last_signature: str | None = None
        last_ping = time.time()
        frame = interval_seconds(interval)
        active_candle: dict[str, Any] | None = None
        last_ltp = None
        tick_stream: UpstoxTickStream | None = None
        last_ws_tick_at = time.time()
        last_rest_ltp_at = 0.0
        rest_backoff_seconds = 0.0
        last_intraday_sync_bucket: int | None = None
        trendlines_cache: list[dict[str, Any]] = []
        trendlines_cache_at = 0.0
        last_close_delta_by_trendline: dict[str, float] = {}
        logged_breach_keys: set[str] = set()
        logged_indicator_breach_keys: set[str] = set()
        logged_indicator_cross_keys: set[str] = set()

        def maybe_log_trendline_breach(candle: dict[str, Any]) -> None:
            nonlocal trendlines_cache, trendlines_cache_at
            now = time.time()
            if now - trendlines_cache_at >= 2.0:
                trendlines_cache = trendline_store.list(instrument_key)
                trendlines_cache_at = now

            t = _to_epoch_seconds(candle.get("time"), -1)
            if t < 0:
                return
            try:
                high = float(candle.get("high"))
                low = float(candle.get("low"))
                close = float(candle.get("close"))
            except (TypeError, ValueError):
                return
            if np.isnan(high) or np.isnan(low) or np.isnan(close):
                return

            candle_high = max(high, low)
            candle_low = min(high, low)
            for tr in trendlines_cache:
                if str(tr.get("kind") or "").strip().lower() != "trendline":
                    continue
                tr_id = str(tr.get("id") or "").strip()
                if not tr_id:
                    continue
                line_value = _trendline_value_at_time(tr, t)
                if line_value is None:
                    continue

                breach = candle_low <= line_value <= candle_high
                prev_delta = last_close_delta_by_trendline.get(tr_id)
                close_delta = close - line_value
                if prev_delta is not None and prev_delta != 0 and close_delta != 0:
                    if (prev_delta < 0 < close_delta) or (prev_delta > 0 > close_delta):
                        breach = True

                last_close_delta_by_trendline[tr_id] = close_delta
                if not breach:
                    continue

                breach_key = f"{tr_id}:{t}"
                if breach_key in logged_breach_keys:
                    continue
                logged_breach_keys.add(breach_key)
                app.logger.info(
                    "trendline breach symbol=%s trendline_id=%s candle_time=%s line=%.6f high=%.6f low=%.6f close=%.6f",
                    instrument_key,
                    tr_id,
                    t,
                    line_value,
                    candle_high,
                    candle_low,
                    close,
                )

        def emit_indicator_breaches() -> list[str]:
            snapshot = _load_cached_snapshot(stream_cache_key)
            breaches = _indicator_breaches_for_latest(snapshot, logged_indicator_breach_keys)
            events: list[str] = []
            for breach in breaches:
                candle = breach.get("candle", {})
                app.logger.info(
                    "indicator breach symbol=%s indicator=%s line=%s direction=%s time=%s line_value=%.6f "
                    "open=%.6f high=%.6f low=%.6f close=%.6f",
                    instrument_key,
                    str(breach.get("indicator") or ""),
                    str(breach.get("line") or ""),
                    str(breach.get("direction") or ""),
                    str(breach.get("time") or ""),
                    float(breach.get("line_value") or 0.0),
                    float(candle.get("open") or 0.0),
                    float(candle.get("high") or 0.0),
                    float(candle.get("low") or 0.0),
                    float(candle.get("close") or 0.0),
                )
                payload = {
                    "symbol": instrument_key,
                    **breach,
                }
                events.append(f"event: indicator_breach\ndata: {json.dumps(payload)}\n\n")
            return events

        def emit_indicator_crossovers() -> list[str]:
            snapshot = _load_cached_snapshot(stream_cache_key)
            crosses = _indicator_crossovers_for_latest(snapshot, logged_indicator_cross_keys)
            events: list[str] = []
            for cross in crosses:
                app.logger.info(
                    "indicator crossover symbol=%s direction=%s time=%s left=%s%s(%.6f) right=%s%s(%.6f)",
                    instrument_key,
                    str(cross.get("direction") or ""),
                    str(cross.get("time") or ""),
                    str(cross.get("left_indicator") or ""),
                    str(cross.get("left_line") or ""),
                    float(cross.get("left_value") or 0.0),
                    str(cross.get("right_indicator") or ""),
                    str(cross.get("right_line") or ""),
                    float(cross.get("right_value") or 0.0),
                )
                payload = {
                    "symbol": instrument_key,
                    **cross,
                }
                events.append(f"event: indicator_cross\ndata: {json.dumps(payload)}\n\n")
            return events

        is_open, reason = market_state()
        if not is_open:
            yield f'event: market_status\ndata: {json.dumps({"status": "closed", "reason": reason})}\n\n'
            return
        yield 'event: market_status\ndata: {"status":"open"}\n\n'

        # Emit cached snapshot immediately so UI paints without waiting for network calls.
        cached_snapshot = _load_cached_snapshot(stream_cache_key)
        if cached_snapshot:
            yield f"event: snapshot\ndata: {json.dumps(cached_snapshot)}\n\n"
            last_signature = candle_signature(cached_snapshot[-1])
            active_candle = dict(cached_snapshot[-1])
        else:
            cached_latest = _load_cached_latest(stream_cache_key)
            if cached_latest:
                yield f"event: candle\ndata: {json.dumps(cached_latest)}\n\n"
                last_signature = candle_signature(cached_latest)
                active_candle = dict(cached_latest)

        # Always sync once from intraday on connect so refresh never misses
        # the latest closed candle due to stale in-memory snapshot.
        try:
            payload = upstox.get_intraday(instrument_key, interval)
            candles = normalize_upstox_candles(payload)
            if candles:
                _replace_cached_snapshot(stream_cache_key, candles)
                latest_sig = candle_signature(candles[-1])
                if latest_sig != last_signature:
                    yield f"event: snapshot\ndata: {json.dumps(candles)}\n\n"
                    last_signature = latest_sig
                    active_candle = dict(candles[-1])
        except Exception as exc:  # noqa: BLE001
            yield f"event: upstox_error\ndata: {json.dumps({'error': str(exc)})}\n\n"

        if ws_ticks_enabled:
            try:
                tick_stream = UpstoxTickStream(settings.upstox_access_token, instrument_key, mode="ltpc")
                tick_stream.start()
                yield 'event: ws_status\ndata: {"status":"connecting"}\n\n'
            except Exception as exc:  # noqa: BLE001
                yield 'event: ws_status\ndata: {"status":"fallback_rest"}\n\n'
                yield f"event: upstox_error\ndata: {json.dumps({'error': f'WS init failed: {exc}'})}\n\n"
                tick_stream = None
        else:
            yield 'event: ws_status\ndata: {"status":"disabled"}\n\n'

        try:
            while True:
                try:
                    is_open, reason = market_state()
                    if not is_open:
                        yield f'event: market_status\ndata: {json.dumps({"status": "closed", "reason": reason})}\n\n'
                        return

                    ltp: float | None = None
                    tick_ts_seconds: int | None = None
                    if tick_stream is not None:
                        ws_status = tick_stream.next_status()
                        if ws_status:
                            yield f'event: ws_status\ndata: {json.dumps({"status": ws_status})}\n\n'

                        err = tick_stream.next_error()
                        if err:
                            yield f'event: ws_status\ndata: {json.dumps({"status": "error", "detail": err})}\n\n'
                            yield f"event: upstox_error\ndata: {json.dumps({'error': f'WS error: {err}'})}\n\n"

                        event = tick_stream.next_event(timeout_seconds=tick_poll_seconds)
                        if event is not None:
                            ltp = event.ltp
                            last_ws_tick_at = time.time()
                            if event.timestamp is not None:
                                ts = int(event.timestamp)
                                tick_ts_seconds = ts // 1000 if ts > 10_000_000_000 else ts
                        elif tick_stream.is_closed():
                            yield 'event: ws_status\ndata: {"status":"fallback_rest"}\n\n'
                            yield f"event: upstox_error\ndata: {json.dumps({'error': 'WS closed, switching to REST fallback'})}\n\n"
                            tick_stream = None
                        elif rest_probe_while_ws_alive and (time.time() - last_ws_tick_at >= ws_stale_fallback_seconds):
                            # WS is alive but stale: run a guarded low-frequency REST probe.
                            stale_probe_after = max(ws_stale_fallback_seconds, 10.0)
                            now_rest = time.time()
                            wait_for = max(rest_ltp_min_interval_seconds, rest_backoff_seconds)
                            if (
                                time.time() - last_ws_tick_at >= stale_probe_after
                                and now_rest - last_rest_ltp_at >= wait_for
                            ):
                                try:
                                    ltp_payload = upstox.get_ltp(instrument_key)
                                    ltp = extract_ltp(ltp_payload, instrument_key)
                                    last_rest_ltp_at = now_rest
                                    rest_backoff_seconds = 0.0
                                except Exception as exc:  # noqa: BLE001
                                    last_rest_ltp_at = now_rest
                                    text = str(exc)
                                    if "429" in text:
                                        rest_backoff_seconds = min(
                                            max(rest_ltp_min_interval_seconds, 1.0)
                                            if rest_backoff_seconds <= 0
                                            else rest_backoff_seconds * 2,
                                            30.0,
                                        )
                                        yield f"event: upstox_error\ndata: {json.dumps({'error': f'Rate limited (429), backing off {rest_backoff_seconds:.1f}s'})}\n\n"
                                    else:
                                        yield f"event: upstox_error\ndata: {json.dumps({'error': text})}\n\n"
                    else:
                        now_rest = time.time()
                        wait_for = max(rest_ltp_min_interval_seconds, rest_backoff_seconds)
                        if now_rest - last_rest_ltp_at >= wait_for:
                            try:
                                ltp_payload = upstox.get_ltp(instrument_key)
                                ltp = extract_ltp(ltp_payload, instrument_key)
                                last_rest_ltp_at = now_rest
                                rest_backoff_seconds = 0.0
                            except Exception as exc:  # noqa: BLE001
                                last_rest_ltp_at = now_rest
                                text = str(exc)
                                if "429" in text:
                                    rest_backoff_seconds = min(
                                        max(rest_ltp_min_interval_seconds, 1.0)
                                        if rest_backoff_seconds <= 0
                                        else rest_backoff_seconds * 2,
                                        30.0,
                                    )
                                    yield f"event: upstox_error\ndata: {json.dumps({'error': f'Rate limited (429), backing off {rest_backoff_seconds:.1f}s'})}\n\n"
                                else:
                                    yield f"event: upstox_error\ndata: {json.dumps({'error': text})}\n\n"

                    if ltp is not None:
                        base_ts = tick_ts_seconds if tick_ts_seconds is not None else int(time.time())
                        bucket = base_ts - (base_ts % frame)

                        if active_candle is None:
                            active_candle = {
                                "time": bucket,
                                "open": ltp,
                                "high": ltp,
                                "low": ltp,
                                "close": ltp,
                            }
                        else:
                            current_time = _to_epoch_seconds(active_candle.get("time"), bucket)
                            if current_time != bucket:
                                # Always finalize and emit the previous bucket once before rollover.
                                if current_time >= 0:
                                    finalized = dict(active_candle)
                                    finalized_sig = candle_signature(finalized)
                                    _upsert_cached_candle(stream_cache_key, finalized)
                                    if finalized_sig != last_signature:
                                        maybe_log_trendline_breach(finalized)
                                        yield f"event: candle\ndata: {json.dumps(finalized)}\n\n"
                                        for ev in emit_indicator_breaches():
                                            yield ev
                                        for ev in emit_indicator_crossovers():
                                            yield ev
                                        last_signature = finalized_sig
                                        try:
                                            last_ltp = float(finalized.get("close"))
                                        except (TypeError, ValueError):
                                            pass

                                # Finalize just-closed candle with authoritative intraday OHLC
                                # before opening the next live candle.
                                if current_time >= 0 and last_intraday_sync_bucket != current_time:
                                    last_intraday_sync_bucket = current_time
                                    try:
                                        closed = fetch_closed_candle(current_time)
                                        if closed is not None:
                                            closed_sig = candle_signature(closed)
                                            if closed_sig != last_signature:
                                                _upsert_cached_candle(stream_cache_key, closed)
                                                maybe_log_trendline_breach(closed)
                                                yield f"event: candle\ndata: {json.dumps(closed)}\n\n"
                                                for ev in emit_indicator_breaches():
                                                    yield ev
                                                for ev in emit_indicator_crossovers():
                                                    yield ev
                                                last_signature = closed_sig
                                                try:
                                                    last_ltp = float(closed.get("close"))
                                                except (TypeError, ValueError):
                                                    pass
                                    except Exception:
                                        # Ignore transient intraday-sync failures.
                                        pass

                                # Fill skipped minute buckets (if any) with last known close so
                                # chart continuity is maintained across sparse ticks / reconnects.
                                if current_time < bucket - frame:
                                    try:
                                        carry = float(active_candle["close"])
                                    except (TypeError, ValueError, KeyError):
                                        carry = ltp
                                    gap_time = current_time + frame
                                    while gap_time < bucket:
                                        gap_candle = {
                                            "time": gap_time,
                                            "open": carry,
                                            "high": carry,
                                            "low": carry,
                                            "close": carry,
                                        }
                                        gap_signature = candle_signature(gap_candle)
                                        if gap_signature != last_signature:
                                            _upsert_cached_candle(stream_cache_key, gap_candle)
                                            maybe_log_trendline_breach(gap_candle)
                                            yield f"event: candle\ndata: {json.dumps(gap_candle)}\n\n"
                                            for ev in emit_indicator_breaches():
                                                yield ev
                                            for ev in emit_indicator_crossovers():
                                                yield ev
                                            last_signature = gap_signature
                                            last_ltp = carry
                                        gap_time += frame
                                active_candle = {
                                    "time": bucket,
                                    "open": ltp,
                                    "high": ltp,
                                    "low": ltp,
                                    "close": ltp,
                                }
                            else:
                                active_candle["high"] = max(float(active_candle["high"]), ltp)
                                active_candle["low"] = min(float(active_candle["low"]), ltp)
                                active_candle["close"] = ltp

                        signature = candle_signature(active_candle)
                        if signature != last_signature or ltp != last_ltp:
                            _upsert_cached_candle(stream_cache_key, active_candle)
                            maybe_log_trendline_breach(active_candle)
                            yield f"event: candle\ndata: {json.dumps(active_candle)}\n\n"
                            for ev in emit_indicator_breaches():
                                yield ev
                            for ev in emit_indicator_crossovers():
                                yield ev
                            last_signature = signature
                            last_ltp = ltp
                    elif active_candle is not None and tick_stream is None:
                        # If a new minute started but tick hasn't arrived yet, sync latest closed candle
                        # from intraday once per bucket so refresh doesn't miss the last closed bar.
                        now = int(time.time())
                        bucket = now - (now % frame)
                        current_time = _to_epoch_seconds(active_candle.get("time"), bucket)
                        if bucket > current_time and last_intraday_sync_bucket != bucket:
                            last_intraday_sync_bucket = bucket
                            try:
                                payload = upstox.get_intraday(instrument_key, interval)
                                candles = normalize_upstox_candles(payload)
                                if candles:
                                    _replace_cached_snapshot(stream_cache_key, candles)
                                    latest_closed: dict[str, Any] | None = None
                                    for c in reversed(candles):
                                        c_time = _to_epoch_seconds(c.get("time"), 0)
                                        if c_time < bucket:
                                            latest_closed = c
                                            break
                                    if latest_closed is not None:
                                        signature = candle_signature(latest_closed)
                                        if signature != last_signature:
                                            maybe_log_trendline_breach(latest_closed)
                                            yield f"event: candle\ndata: {json.dumps(latest_closed)}\n\n"
                                            for ev in emit_indicator_breaches():
                                                yield ev
                                            for ev in emit_indicator_crossovers():
                                                yield ev
                                            last_signature = signature
                                            try:
                                                last_ltp = float(latest_closed.get("close"))
                                            except (TypeError, ValueError):
                                                pass
                            except Exception:
                                # Ignore transient sync failures; WS/REST fallback loop continues.
                                pass
                    elif tick_stream is None:
                        # REST fallback path if quote endpoint misses the instrument briefly.
                        payload = upstox.get_intraday(instrument_key, interval)
                        candles = normalize_upstox_candles(payload)
                        if candles:
                            _replace_cached_snapshot(stream_cache_key, candles)
                            latest = candles[-1]
                            signature = candle_signature(latest)
                            if signature != last_signature:
                                maybe_log_trendline_breach(latest)
                                yield f"event: candle\ndata: {json.dumps(latest)}\n\n"
                                for ev in emit_indicator_breaches():
                                    yield ev
                                for ev in emit_indicator_crossovers():
                                    yield ev
                                last_signature = signature
                except Exception as exc:  # noqa: BLE001
                    yield f"event: upstox_error\ndata: {json.dumps({'error': str(exc)})}\n\n"

                # keepalive for proxies/load balancers
                if time.time() - last_ping > 15:
                    yield ": keep-alive\n\n"
                    last_ping = time.time()

                if tick_stream is None:
                    # Keep fallback mode snappy too.
                    time.sleep(tick_poll_seconds)
        finally:
            if tick_stream is not None:
                tick_stream.stop()

    return Response(
        event_stream(),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


if __name__ == "__main__":
    app.run(host=settings.flask_host, port=settings.flask_port, debug=settings.flask_debug)
