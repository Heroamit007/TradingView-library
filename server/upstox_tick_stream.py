from __future__ import annotations

import asyncio
import json
import ssl
import threading
from dataclasses import dataclass
from queue import Empty, Full, Queue
from typing import Any

import requests
import websockets

from MarketDataFeedV3_pb2 import FeedResponse

AUTH_URL = "https://api.upstox.com/v3/feed/market-data-feed/authorize"


def _extract_ltp(message: dict[str, Any], instrument_key: str) -> tuple[float | None, int | None]:
    feeds = message.get("feeds")
    if not isinstance(feeds, dict):
        return None, None

    feed = feeds.get(instrument_key)
    if not isinstance(feed, dict) and len(feeds) == 1:
        maybe = next(iter(feeds.values()))
        if isinstance(maybe, dict):
            feed = maybe
    if not isinstance(feed, dict):
        return None, None

    ltp = None

    ltpc = feed.get("ltpc")
    if isinstance(ltpc, dict) and ltpc.get("ltp") is not None:
        try:
            ltp = float(ltpc["ltp"])
        except (TypeError, ValueError):
            ltp = None

    if ltp is None:
        full = feed.get("fullFeed")
        if isinstance(full, dict):
            branch = full.get("marketFF") or full.get("indexFF")
            if isinstance(branch, dict):
                ltpc2 = branch.get("ltpc")
                if isinstance(ltpc2, dict) and ltpc2.get("ltp") is not None:
                    try:
                        ltp = float(ltpc2["ltp"])
                    except (TypeError, ValueError):
                        ltp = None

    if ltp is None:
        first = feed.get("firstLevelWithGreeks")
        if isinstance(first, dict):
            ltpc3 = first.get("ltpc")
            if isinstance(ltpc3, dict) and ltpc3.get("ltp") is not None:
                try:
                    ltp = float(ltpc3["ltp"])
                except (TypeError, ValueError):
                    ltp = None

    current_ts = message.get("currentTs")
    ts = None
    if current_ts is not None:
        try:
            ts = int(current_ts)
        except (TypeError, ValueError):
            ts = None

    return ltp, ts


def _extract_ltp_from_proto_feed(feed: Any) -> float | None:
    try:
        if feed.HasField("ltpc"):
            return float(feed.ltpc.ltp)
    except Exception:  # noqa: BLE001
        pass

    try:
        if feed.HasField("fullFeed"):
            full_feed = feed.fullFeed
            if full_feed.HasField("marketFF") and full_feed.marketFF.HasField("ltpc"):
                return float(full_feed.marketFF.ltpc.ltp)
            if full_feed.HasField("indexFF") and full_feed.indexFF.HasField("ltpc"):
                return float(full_feed.indexFF.ltpc.ltp)
    except Exception:  # noqa: BLE001
        pass

    try:
        if feed.HasField("firstLevelWithGreeks") and feed.firstLevelWithGreeks.HasField("ltpc"):
            return float(feed.firstLevelWithGreeks.ltpc.ltp)
    except Exception:  # noqa: BLE001
        pass

    return None


def _authorize_ws_url(access_token: str) -> str:
    headers = {"Authorization": f"Bearer {access_token}"}
    response = requests.get(AUTH_URL, headers=headers, timeout=15)
    response.raise_for_status()
    payload = response.json()
    data = payload.get("data") or {}
    ws_url = data.get("authorized_redirect_uri")
    if not ws_url:
        raise RuntimeError("Upstox authorize response missing authorized_redirect_uri")
    return ws_url


@dataclass(frozen=True)
class TickEvent:
    ltp: float
    timestamp: int | None


class UpstoxTickStream:
    def __init__(self, access_token: str, instrument_key: str, mode: str = "ltpc") -> None:
        self.access_token = access_token
        self.instrument_key = instrument_key
        self.mode = mode

        self._thread: threading.Thread | None = None
        self._events: Queue[TickEvent] = Queue(maxsize=512)
        self._errors: Queue[str] = Queue()
        self._status: Queue[str] = Queue()
        self._closed = threading.Event()
        self._stop = threading.Event()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._ws = None

    def _push_tick(self, tick: TickEvent) -> None:
        # Keep queue low-latency: drop stale ticks if consumer lags behind.
        while True:
            try:
                self._events.put_nowait(tick)
                return
            except Full:
                try:
                    self._events.get_nowait()
                except Empty:
                    return

    async def _run_once(self) -> None:
        ws_url = _authorize_ws_url(self.access_token)

        ssl_ctx = ssl.create_default_context()
        self._status.put("connecting")

        async with websockets.connect(
            ws_url,
            ssl=ssl_ctx,
            ping_interval=25,
            ping_timeout=10,
            close_timeout=10,
            max_size=None,
        ) as ws:
            self._ws = ws
            payload = {
                "guid": "tv-feed",
                "method": "sub",
                "data": {
                    "mode": self.mode,
                    "instrumentKeys": [self.instrument_key],
                },
            }
            await ws.send(json.dumps(payload))
            self._status.put("connected")

            while not self._stop.is_set():
                try:
                    raw = await asyncio.wait_for(ws.recv(), timeout=1.0)
                except TimeoutError:
                    continue

                data: dict[str, Any] | None = None
                if isinstance(raw, (bytes, bytearray)):
                    feed = FeedResponse()
                    feed.ParseFromString(raw)
                    target_feed = feed.feeds.get(self.instrument_key)
                    if target_feed is None and len(feed.feeds) == 1:
                        target_feed = next(iter(feed.feeds.values()))
                    if target_feed is not None:
                        ltp = _extract_ltp_from_proto_feed(target_feed)
                        if ltp is not None:
                            ts = int(feed.currentTs) if feed.currentTs else None
                            self._push_tick(TickEvent(ltp=ltp, timestamp=ts))
                    continue
                elif isinstance(raw, str):
                    try:
                        parsed = json.loads(raw)
                        if isinstance(parsed, dict):
                            data = parsed
                    except json.JSONDecodeError:
                        data = None

                if not data:
                    continue

                ltp, ts = _extract_ltp(data, self.instrument_key)
                if ltp is None:
                    continue
                self._push_tick(TickEvent(ltp=ltp, timestamp=ts))

    async def _run_forever(self) -> None:
        backoff = 1.0
        while not self._stop.is_set():
            try:
                await self._run_once()
                backoff = 1.0
            except Exception as exc:  # noqa: BLE001
                self._errors.put(str(exc))
                self._status.put("error")
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2.0, 30.0)

    def _thread_main(self) -> None:
        self._loop = asyncio.new_event_loop()
        asyncio.set_event_loop(self._loop)
        try:
            self._loop.run_until_complete(self._run_forever())
        finally:
            self._status.put("closed")
            self._closed.set()

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._thread = threading.Thread(target=self._thread_main, daemon=True, name="upstox-tick-stream")
        self._thread.start()

    def next_event(self, timeout_seconds: float = 1.0) -> TickEvent | None:
        try:
            return self._events.get(timeout=timeout_seconds)
        except Empty:
            return None

    def next_error(self) -> str | None:
        try:
            return self._errors.get_nowait()
        except Empty:
            return None

    def next_status(self) -> str | None:
        try:
            return self._status.get_nowait()
        except Empty:
            return None

    def is_closed(self) -> bool:
        return self._closed.is_set()

    def stop(self) -> None:
        self._stop.set()
        ws = self._ws
        loop = self._loop
        if ws is not None and loop is not None:
            try:
                asyncio.run_coroutine_threadsafe(ws.close(), loop)
            except Exception:  # noqa: BLE001
                pass
