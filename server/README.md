# Flask + Redis Server (Upstox OHLC)

This folder contains a Flask backend for:
- Historical candles (`/history`)
- Intraday candles (`/intraday`)
- Live candle stream via SSE (`/stream`)

`/stream` now supports Upstox websocket ticks (true tick-streaming) and falls back to REST quotes if websocket is unavailable.

## 1) Setup

```bash
cd tradingviewapp/server
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
```

Update `.env` with your Upstox access token and endpoint templates if needed.
For true tick-streaming, keep `UPSTOX_WS_TICKS_ENABLED=true`.

## 2) Run Flask API

```bash
source .venv/bin/activate
python app.py
```

API base: `http://localhost:8000`

## 3) Test endpoints

```bash
curl "http://localhost:8000/health"
curl "http://localhost:8000/history?symbol=NSE_INDEX|Nifty%2050&interval=1minute&days=5"
curl "http://localhost:8000/intraday?symbol=NSE_INDEX|Nifty%2050&interval=1minute"
```

SSE stream example:

```bash
curl -N "http://localhost:8000/stream?symbol=NSE_INDEX|Nifty%2050&interval=1minute"
```

## Notes

- `symbol` is expected to be your Upstox `instrument_key`.
- `instrument_key` can be case-sensitive, so avoid forcing uppercase.
- If Upstox calls fail, check `UPSTOX_ACCESS_TOKEN` in `server/.env`.
