from __future__ import annotations

import json
from typing import Any

import redis

from config import settings


def get_redis() -> redis.Redis:
    return redis.Redis.from_url(settings.redis_url, decode_responses=True)


def stream_channel(symbol: str, interval: str) -> str:
    return f"live:{symbol}:{interval}"


def cache_key(symbol: str, interval: str) -> str:
    return f"candles:{symbol}:{interval}"


def publish_candle(rdb: redis.Redis, symbol: str, interval: str, candle: dict[str, Any]) -> None:
    rdb.publish(stream_channel(symbol, interval), json.dumps(candle))


def cache_candles(rdb: redis.Redis, symbol: str, interval: str, candles: list[dict[str, Any]]) -> None:
    rdb.set(cache_key(symbol, interval), json.dumps(candles))


def get_cached_candles(rdb: redis.Redis, symbol: str, interval: str) -> list[dict[str, Any]]:
    raw = rdb.get(cache_key(symbol, interval))
    if not raw:
        return []
    try:
        value = json.loads(raw)
        if isinstance(value, list):
            return value
    except json.JSONDecodeError:
        pass
    return []
