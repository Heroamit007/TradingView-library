from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from dotenv import load_dotenv

load_dotenv()


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    value = raw.strip().lower()
    if value in {"1", "true", "yes", "on"}:
        return True
    if value in {"0", "false", "no", "off"}:
        return False
    return default


@dataclass(frozen=True)
class Settings:
    flask_host: str = os.getenv("FLASK_HOST", "0.0.0.0")
    flask_port: int = int(os.getenv("FLASK_PORT", "8000"))
    flask_debug: bool = _env_bool("FLASK_DEBUG", True)

    cors_origins: str = os.getenv("CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000,http://localhost:3001")

    redis_url: str = os.getenv("REDIS_URL", "redis://localhost:6379/0")

    upstox_base_url: str = os.getenv("UPSTOX_BASE_URL", "https://api.upstox.com")
    upstox_access_token: str = os.getenv("UPSTOX_ACCESS_TOKEN", "eyJ0eXAiOiJKV1QiLCJrZXlfaWQiOiJza192MS4wIiwiYWxnIjoiSFMyNTYifQ.eyJzdWIiOiI0S0I2MlMiLCJqdGkiOiI2OTkyOTRkM2FlNmFhNzc0MWE0ZWRmMjAiLCJpc011bHRpQ2xpZW50IjpmYWxzZSwiaXNQbHVzUGxhbiI6dHJ1ZSwiaWF0IjoxNzcxMjE0MDM1LCJpc3MiOiJ1ZGFwaS1nYXRld2F5LXNlcnZpY2UiLCJleHAiOjE3NzEyNzkyMDB9.LHWgUOzQsHhmrTxaRjE6bYrbx8JsbRtqE4cjLN7K0_8").strip().strip('"').strip("'")

    historical_path: str = os.getenv(
        "UPSTOX_HISTORICAL_PATH",
        "/v3/historical-candle/{instrument_key}/{unit}/{interval}/{to_date}/{from_date}",
    )
    intraday_path: str = os.getenv(
        "UPSTOX_INTRADAY_PATH",
        "/v3/historical-candle/intraday/{instrument_key}/{unit}/{interval}",
    )
    ltp_path: str = os.getenv("UPSTOX_LTP_PATH", "/v2/market-quote/ltp?instrument_key={instrument_key}")

    worker_poll_seconds: float = float(os.getenv("WORKER_POLL_SECONDS", "2"))
    stream_poll_seconds: float = float(os.getenv("STREAM_POLL_SECONDS", "0.2"))
    stream_tick_poll_seconds: float = float(os.getenv("STREAM_TICK_POLL_SECONDS", "0.05"))
    upstox_ws_ticks_enabled: bool = _env_bool("UPSTOX_WS_TICKS_ENABLED", True)
    ws_stale_fallback_seconds: float = float(os.getenv("WS_STALE_FALLBACK_SECONDS", "1"))
    rest_ltp_min_interval_seconds: float = float(os.getenv("REST_LTP_MIN_INTERVAL_SECONDS", "0.5"))
    market_timezone: str = os.getenv("MARKET_TIMEZONE", "Asia/Kolkata")
    market_open_time: str = os.getenv("MARKET_OPEN_TIME", "09:15")
    market_close_time: str = os.getenv("MARKET_CLOSE_TIME", "15:30")
    market_open_weekdays: str = os.getenv("MARKET_OPEN_WEEKDAYS", "0,1,2,3,4")
    trendline_store_path: str = os.getenv(
        "TRENDLINE_STORE_PATH", str(Path(__file__).with_name("trendlines_store.json"))
    )


settings = Settings()
