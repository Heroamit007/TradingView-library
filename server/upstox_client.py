from __future__ import annotations

from datetime import date
from typing import Any
from urllib.parse import quote

import requests

from config import settings


class UpstoxClient:
    def __init__(self) -> None:
        self.base_url = settings.upstox_base_url.rstrip("/")
        self.token = settings.upstox_access_token

    def _headers(self) -> dict[str, str]:
        if not self.token:
            raise RuntimeError("UPSTOX_ACCESS_TOKEN is missing. Set it in server/.env")

        return {
            "Accept": "application/json",
            "Authorization": f"Bearer {self.token}",
        }

    def _get(self, path: str) -> dict[str, Any]:
        url = f"{self.base_url}{path}"
        response = requests.get(url, headers=self._headers(), timeout=20)
        response.raise_for_status()
        return response.json()

    @staticmethod
    def _parse_interval(interval: str) -> tuple[str, str]:
        raw = interval.strip().lower()
        if "/" in raw:
            unit, value = raw.split("/", 1)
            return unit.strip(), value.strip()

        if raw.endswith("minute"):
            return "minutes", raw.replace("minute", "").strip() or "1"
        if raw.endswith("minutes"):
            return "minutes", raw.replace("minutes", "").strip() or "1"
        if raw.endswith("hour"):
            return "hours", raw.replace("hour", "").strip() or "1"
        if raw.endswith("hours"):
            return "hours", raw.replace("hours", "").strip() or "1"
        if raw.endswith("day"):
            return "days", raw.replace("day", "").strip() or "1"
        if raw.endswith("days"):
            return "days", raw.replace("days", "").strip() or "1"
        if raw.isdigit():
            return "minutes", raw

        raise ValueError(
            "Unsupported interval format. Use values like '1minute', '5minute', '1day' or 'minutes/1'."
        )

    def get_historical(
        self,
        instrument_key: str,
        interval: str,
        from_date: date,
        to_date: date,
    ) -> dict[str, Any]:
        unit, value = self._parse_interval(interval)
        path = settings.historical_path.format(
            instrument_key=instrument_key,
            unit=unit,
            interval=value,
            to_date=to_date.isoformat(),
            from_date=from_date.isoformat(),
        )
        return self._get(path)

    def get_intraday(self, instrument_key: str, interval: str) -> dict[str, Any]:
        unit, value = self._parse_interval(interval)
        path = settings.intraday_path.format(
            instrument_key=instrument_key,
            unit=unit,
            interval=value,
        )
        return self._get(path)

    def get_ltp(self, instrument_key: str) -> dict[str, Any]:
        safe_key = quote(instrument_key, safe="")
        path = settings.ltp_path.format(instrument_key=safe_key)
        return self._get(path)


def normalize_upstox_candles(payload: dict[str, Any]) -> list[dict[str, Any]]:
    """Map Upstox candle arrays to lightweight-charts shape.

    Expected raw format per candle: [timestamp, open, high, low, close, volume, oi]
    """
    data = payload.get("data") or {}
    raw_candles = data.get("candles") or []

    normalized: list[dict[str, Any]] = []
    for item in raw_candles:
        if not isinstance(item, list) or len(item) < 5:
            continue

        timestamp, open_, high, low, close = item[:5]
        # Use string time for now; move to UTCTimestamp if you standardize intraday renderer.
        t = str(timestamp)

        normalized.append(
            {
                "time": t,
                "open": float(open_),
                "high": float(high),
                "low": float(low),
                "close": float(close),
            }
        )

    normalized.sort(key=lambda x: x["time"])
    return normalized
