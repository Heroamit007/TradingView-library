from __future__ import annotations

import logging
import time
from datetime import datetime, timezone
from typing import Any

from config import settings
from redis_client import cache_candles, get_redis, publish_candle
from upstox_client import UpstoxClient, normalize_upstox_candles

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("upstox-worker")

rdb = get_redis()
client = UpstoxClient()


def _to_interval_bucket(ts: str) -> str:
    """Normalize incoming time string; customize if you switch to epoch timestamps."""
    return ts


def run(symbol: str, interval: str) -> None:
    logger.info("Worker started for symbol=%s interval=%s", symbol, interval)

    last_bucket: str | None = None

    while True:
        try:
            payload = client.get_intraday(symbol, interval)
            candles = normalize_upstox_candles(payload)

            if candles:
                cache_candles(rdb, symbol, interval, candles)

                latest = candles[-1]
                bucket = _to_interval_bucket(str(latest.get("time")))

                # Publish only when a new/updated bucket appears.
                if bucket != last_bucket:
                    publish_candle(rdb, symbol, interval, latest)
                    last_bucket = bucket
                    logger.info("Published candle %s %s", symbol, latest.get("time"))

            time.sleep(settings.worker_poll_seconds)
        except Exception as exc:  # noqa: BLE001
            logger.exception("Worker loop error: %s", exc)
            time.sleep(3)


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Upstox candle publisher worker")
    parser.add_argument("--symbol", required=True, help="Upstox instrument key, e.g. NSE_INDEX|Nifty 50")
    parser.add_argument("--interval", default="1minute", help="Candle interval, e.g. 1minute")
    args = parser.parse_args()

    run(args.symbol.strip(), args.interval.strip())
