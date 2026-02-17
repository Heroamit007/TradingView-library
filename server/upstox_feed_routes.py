# server/brokers/upstoxs/upstox_feed_routes.py
import asyncio
import json
import os
import ssl
import time
import threading
from queue import Queue, Empty
from typing import Dict, List, Set, Tuple, Any

import requests
import websockets
from flask import Blueprint, jsonify, request, Response, session, current_app
from google.protobuf.json_format import MessageToDict

from .MarketDataFeedV3_pb2 import FeedResponse

try:
    from server.models import BrokerAuthState  # noqa: F401 (referenced by SQLAlchemy elsewhere)
except Exception:
    from models import BrokerAuthState  # noqa: F401

upstox_feed_bp = Blueprint("upstox_feed", __name__)

AUTH_URL = "https://api.upstox.com/v3/feed/market-data-feed/authorize"
DEV_FALLBACK_TOKEN = os.getenv("UPSTOX_DEV_ACCESS_TOKEN", "").strip()

# ─────────────────────────────────────────────────────────
# Per-user state
# ─────────────────────────────────────────────────────────
ws_conn_map: Dict[int, websockets.WebSocketClientProtocol | None] = {}
ws_loop_map: Dict[int, asyncio.AbstractEventLoop | None] = {}
ws_thread_map: Dict[int, threading.Thread | None] = {}

subs_map: Dict[int, Set[str]] = {}           # what the user asked us to subscribe to
clients_map: Dict[int, Set[Queue]] = {}      # SSE fanout queues
last_ltp_map: Dict[int, Dict[str, float]] = {}
last_feed_map: Dict[int, Dict[str, Any]] = {}


def _ensure_user_buckets(uid: int) -> None:
    subs_map.setdefault(uid, set())
    clients_map.setdefault(uid, set())
    last_ltp_map.setdefault(uid, {})
    last_feed_map.setdefault(uid, {})

# ─────────────────────────────────────────────────────────
# Helpers
# ─────────────────────────────────────────────────────────
def _norm_keys(payload) -> List[str]:
    keys = (
        payload.get("instrument_keys")
        or payload.get("instrumentKeys")
        or payload.get("keys")
        or []
    )
    if isinstance(keys, str):
        keys = [k.strip() for k in keys.split(",") if k.strip()]
    if not isinstance(keys, list):
        keys = []
    seen, out = set(), []
    for k in keys:
        s = str(k)
        if s and s not in seen:
            out.append(s)
            seen.add(s)
    return out


def _extract_ltp_from_feedentry(entry: Dict[str, Any]) -> Tuple[bool, float | None]:
    """Try to extract LTP from any feed variant."""
    ltpc = entry.get("ltpc")
    if isinstance(ltpc, dict) and "ltp" in ltpc:
        try:
            return True, float(ltpc["ltp"])
        except Exception:
            return True, None

    ff = entry.get("fullFeed")
    if isinstance(ff, dict):
        idx = ff.get("indexFF")
        if isinstance(idx, dict):
            lt = idx.get("ltpc", {}).get("ltp")
            if lt is not None:
                try:
                    return True, float(lt)
                except Exception:
                    return True, None
        mkt = ff.get("marketFF")
        if isinstance(mkt, dict):
            lt = mkt.get("ltpc", {}).get("ltp")
            if lt is not None:
                try:
                    return True, float(lt)
                except Exception:
                    return True, None
    return False, None


def _get_user_upstox_token(uid: int) -> str | None:
    """Fetch user's Upstox access token from broker_credentials or fallback dev env."""
    try:
        from server.models import BrokerCredentials
    except Exception:
        from models import BrokerCredentials

    with current_app.app_context():
        row = BrokerCredentials.query.filter_by(user_id=uid, broker="upstox").first()
        if row and row.data_json:
            try:
                data = json.loads(row.data_json)
                token = data.get("token") or data.get("access_token")
                if token:
                    return token
            except Exception as e:
                print(f"⚠️ Failed to parse broker_credentials.data_json for uid={uid}: {e}")

    if DEV_FALLBACK_TOKEN:
        print("⚠️ Using DEV_FALLBACK_TOKEN for Upstox feed")
        return DEV_FALLBACK_TOKEN
    return None


def _authorized_ws_url_from_token(token: str) -> str:
    headers = {"Authorization": f"Bearer {token}"}
    r = requests.get(AUTH_URL, headers=headers, timeout=15)
    r.raise_for_status()
    return r.json()["data"]["authorized_redirect_uri"]

# ─────────────────────────────────────────────────────────
# WebSocket loop with auto-reconnect + auto-resubscribe
# ─────────────────────────────────────────────────────────
async def _run_ws(uid: int, token: str):
    _ensure_user_buckets(uid)

    ssl_ctx = ssl.create_default_context()
    ssl_ctx.check_hostname = False
    ssl_ctx.verify_mode = ssl.CERT_NONE

    ws_url = _authorized_ws_url_from_token(token)
    ws = await websockets.connect(
        ws_url,
        ssl=ssl_ctx,
        ping_interval=25,  # keepalive
        ping_timeout=10,
        close_timeout=10,
        max_size=None,
    )
    ws_conn_map[uid] = ws
    print(f"✅ Upstox WebSocket connected (uid={uid})")

    # NEW: re-send any preexisting subscriptions so page reloads / WS reconnect keep streaming
    try:
        replay = sorted(subs_map.get(uid, set()))
        if replay:
            payload = {
                "guid": "rookfeed",
                "method": "sub",
                "data": {"mode": "full", "instrumentKeys": replay},
            }
            await ws.send(json.dumps(payload).encode("utf-8"))
            print(f"↻ Re-subscribed {len(replay)} keys for uid={uid}")
    except Exception as e:
        print(f"⚠️ Failed to re-subscribe on connect (uid={uid}): {e}")

    try:
        while True:
            msg = await ws.recv()
            if isinstance(msg, (bytes, bytearray)):
                feed = FeedResponse()
                feed.ParseFromString(msg)
                data = MessageToDict(feed)
            else:
                # Sometimes Upstox sends small JSON text frames (market_info etc.)
                try:
                    data = json.loads(msg)
                except Exception:
                    data = {"text": str(msg)}

            feeds = data.get("feeds")
            if isinstance(feeds, dict):
                for ikey, entry in feeds.items():
                    last_feed_map[uid][ikey] = entry
                    found, ltp = _extract_ltp_from_feedentry(entry)
                    if found and (ltp is not None):
                        last_ltp_map[uid][ikey] = ltp

            # Fan out to SSE clients (non-blocking)
            if clients_map[uid]:
                for q in list(clients_map[uid]):
                    try:
                        q.put_nowait(data)
                    except Exception:
                        # drop silently if client is slow/full/disconnected
                        pass

    finally:
        try:
            await ws.close()
        except Exception:
            pass
        ws_conn_map[uid] = None
        print(f"ℹ️ Upstox WS closed (uid={uid})")


async def ws_consumer_for(uid: int, token: str):
    """Reconnect forever with backoff."""
    _ensure_user_buckets(uid)
    backoff = 1.0
    while True:
        try:
            await _run_ws(uid, token)
            backoff = 1.0
        except Exception as e:
            print(f"⚠️ WS loop crashed for uid={uid}: {e}")
        await asyncio.sleep(backoff)
        backoff = min(backoff * 2.0, 30.0)


def ensure_ws_running_for(uid: int, token: str):
    """Start a single loop thread per user if not running."""
    th = ws_thread_map.get(uid)
    if th and th.is_alive():
        return
    loop = asyncio.new_event_loop()
    ws_loop_map[uid] = loop
    t = threading.Thread(
        target=loop.run_until_complete,
        args=(ws_consumer_for(uid, token),),
        daemon=True,
        name=f"upx-ws-{uid}",
    )
    ws_thread_map[uid] = t
    t.start()


def wait_for_ws_ready(uid: int, timeout: float = 7.0) -> bool:
    start = time.time()
    while time.time() - start < timeout:
        if ws_conn_map.get(uid) is not None:
            return True
        time.sleep(0.05)
    return False

# ─────────────────────────────────────────────────────────
# Routes
# ─────────────────────────────────────────────────────────
@upstox_feed_bp.route("/api/upstox/subscribe", methods=["POST"])
def subscribe():
    uid = session.get("user_id")
    if not uid:
        return jsonify({"error": "not authenticated"}), 401

    _ensure_user_buckets(uid)
    data = request.get_json(silent=True) or {}
    keys = _norm_keys(data)
    if not keys:
        return jsonify({"error": "instrument_keys required"}), 400

    wait_ms = int(data.get("wait_ms", 0) or 0)
    try:
        token = _get_user_upstox_token(uid)
        if not token:
            return jsonify({
                "error": "auth_missing",
                "detail": "No Upstox token found (and no UPSTOX_DEV_ACCESS_TOKEN set)."
            }), 401

        ensure_ws_running_for(uid, token)
        if not wait_for_ws_ready(uid, 7.0):
            return jsonify({"error": "websocket not ready"}), 503

        async def _send():
            payload = {
                "guid": "rookfeed",
                "method": "sub",
                "data": {"mode": "full", "instrumentKeys": keys},
            }
            await ws_conn_map[uid].send(json.dumps(payload).encode("utf-8"))

        asyncio.run_coroutine_threadsafe(_send(), ws_loop_map[uid])

        for k in keys:
            subs_map[uid].add(k)

        # Optionally wait for first ticks so the UI can render an initial LTP
        deadline = time.time() + (wait_ms / 1000.0)
        while wait_ms > 0 and time.time() < deadline:
            if all((k in last_ltp_map[uid]) for k in keys):
                break
            time.sleep(0.02)

        ltp_map = {k: last_ltp_map[uid].get(k) for k in keys}
        pending = [k for k in keys if k not in last_ltp_map[uid]]

        return jsonify({
            "ok": True,
            "subscribed": sorted(subs_map[uid]),
            "ltp": ltp_map,
            "pending": pending,
        }), 200

    except requests.HTTPError as e:
        print("authorize_failed:", getattr(e.response, "status_code", None), getattr(e.response, "text", ""))
        return jsonify({"error": "authorize_failed", "detail": str(e)}), 502
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@upstox_feed_bp.route("/api/upstox/unsubscribe", methods=["POST"])
def unsubscribe():
    uid = session.get("user_id")
    if not uid:
        return jsonify({"error": "not authenticated"}), 401

    _ensure_user_buckets(uid)
    data = request.get_json(silent=True) or {}
    keys = _norm_keys(data)
    if not keys:
        return jsonify({"error": "instrument_keys required"}), 400

    if not (ws_thread_map.get(uid) and ws_thread_map[uid].is_alive() and ws_conn_map.get(uid)):
        for k in keys:
            subs_map[uid].discard(k)
        return jsonify({"ok": True, "subscribed": sorted(subs_map[uid])}), 200

    async def _send():
        payload = {"guid": "rookfeed", "method": "unsub", "data": {"instrumentKeys": keys}}
        await ws_conn_map[uid].send(json.dumps(payload).encode("utf-8"))

    asyncio.run_coroutine_threadsafe(_send(), ws_loop_map[uid])

    for k in keys:
        subs_map[uid].discard(k)

    return jsonify({"ok": True, "subscribed": sorted(subs_map[uid])}), 200


@upstox_feed_bp.route("/api/upstox/resubscribe", methods=["POST"])
def resubscribe_all():
    """Optional helper to replay all known subs (useful for debugging from FE)."""
    uid = session.get("user_id")
    if not uid:
        return jsonify({"error": "not authenticated"}), 401
    _ensure_user_buckets(uid)

    if not subs_map[uid]:
        return jsonify({"ok": True, "replayed": 0})

    token = _get_user_upstox_token(uid)
    if not token:
        return jsonify({"error": "auth_missing"}), 401

    ensure_ws_running_for(uid, token)
    if not wait_for_ws_ready(uid, 7.0):
        return jsonify({"error": "websocket not ready"}), 503

    keys = sorted(subs_map[uid])

    async def _send():
        payload = {"guid": "rookfeed", "method": "sub", "data": {"mode": "full", "instrumentKeys": keys}}
        await ws_conn_map[uid].send(json.dumps(payload).encode("utf-8"))

    asyncio.run_coroutine_threadsafe(_send(), ws_loop_map[uid])
    return jsonify({"ok": True, "replayed": len(keys), "keys": keys})


def _sse_headers(resp: Response) -> Response:
    """Headers that make SSE reliable (and CORS-friendly for local dev)."""
    resp.headers["Content-Type"] = "text/event-stream"
    resp.headers["Cache-Control"] = "no-cache, no-transform"
    resp.headers["Connection"] = "keep-alive"
    resp.headers["X-Accel-Buffering"] = "no"  # nginx: disable buffering
    origin = request.headers.get("Origin")
    if origin:
        resp.headers["Access-Control-Allow-Origin"] = origin
        resp.headers["Vary"] = "Origin"
        resp.headers["Access-Control-Allow-Credentials"] = "true"
    return resp


@upstox_feed_bp.route("/api/upstox/stream")
def stream():
    """SSE stream of decoded Upstox ticks for this user's subscriptions."""
    uid = session.get("user_id")
    if not uid:
        return jsonify({"error": "not authenticated"}), 401

    _ensure_user_buckets(uid)

    q: Queue = Queue(maxsize=1024)
    clients_map[uid].add(q)
    print(f"👂 SSE client attached (uid={uid}); clients={len(clients_map[uid])}")

    HEARTBEAT_SECS = 15

    def gen():
        try:
            # initial ping so the FE knows the pipe is live
            yield "event: ping\ndata: {}\n\n"
            last_hb = time.time()
            while True:
                now = time.time()
                if now - last_hb >= HEARTBEAT_SECS:
                    last_hb = now
                    yield ": hb\n\n"  # comment style heartbeat

                try:
                    data = q.get(timeout=1.0)
                except Empty:
                    continue

                try:
                    payload = json.dumps(data, separators=(",", ":"))
                except Exception:
                    payload = "{}"
                yield f"data: {payload}\n\n"
        except GeneratorExit:
            pass
        finally:
            clients_map[uid].discard(q)
            print(f"👋 SSE client detached (uid={uid}); clients={len(clients_map[uid])}")

    resp = Response(gen())
    return _sse_headers(resp)


@upstox_feed_bp.route("/api/upstox/status")
def status():
    uid = session.get("user_id")
    if not uid:
        return jsonify({"error": "not authenticated"}), 401

    _ensure_user_buckets(uid)
    return jsonify({
        "ws_thread_alive": bool(ws_thread_map.get(uid) and ws_thread_map[uid].is_alive()),
        "ws_ready": ws_conn_map.get(uid) is not None,
        "subscribed": sorted(subs_map[uid]),
        "clients": len(clients_map[uid]),
        "have_ltp": {k: (k in last_ltp_map[uid]) for k in sorted(subs_map[uid])},
    }), 200
