from __future__ import annotations

import json
from pathlib import Path
from threading import Lock
from typing import Any


class TrendlineStore:
    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self._lock = Lock()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if not self.path.exists():
            self.path.write_text("{}", encoding="utf-8")

    def _read(self) -> dict[str, list[dict[str, Any]]]:
        try:
            raw = self.path.read_text(encoding="utf-8")
            data = json.loads(raw)
            if isinstance(data, dict):
                out: dict[str, list[dict[str, Any]]] = {}
                for key, value in data.items():
                    if isinstance(key, str) and isinstance(value, list):
                        out[key] = [item for item in value if isinstance(item, dict)]
                return out
        except Exception:
            pass
        return {}

    def _write(self, payload: dict[str, list[dict[str, Any]]]) -> None:
        self.path.write_text(json.dumps(payload, ensure_ascii=True), encoding="utf-8")

    def list(self, symbol: str) -> list[dict[str, Any]]:
        key = symbol.strip()
        if not key:
            return []
        with self._lock:
            data = self._read()
            return [dict(item) for item in data.get(key, [])]

    def upsert(self, symbol: str, trendline: dict[str, Any]) -> None:
        key = symbol.strip()
        if not key:
            return
        trendline_id = str(trendline.get("id", "")).strip()
        if not trendline_id:
            return
        with self._lock:
            data = self._read()
            items = data.get(key, [])
            replaced = False
            for i, item in enumerate(items):
                if str(item.get("id", "")).strip() == trendline_id:
                    items[i] = dict(trendline)
                    replaced = True
                    break
            if not replaced:
                items.append(dict(trendline))
            data[key] = items
            self._write(data)

    def delete(self, symbol: str, trendline_id: str) -> None:
        key = symbol.strip()
        if not key:
            return
        target = trendline_id.strip()
        if not target:
            return
        with self._lock:
            data = self._read()
            items = data.get(key, [])
            data[key] = [item for item in items if str(item.get("id", "")).strip() != target]
            self._write(data)

    def clear(self, symbol: str) -> None:
        key = symbol.strip()
        if not key:
            return
        with self._lock:
            data = self._read()
            data[key] = []
            self._write(data)

    def dump(self) -> dict[str, list[dict[str, Any]]]:
        with self._lock:
            data = self._read()
            out: dict[str, list[dict[str, Any]]] = {}
            for symbol, items in data.items():
                out[symbol] = [dict(item) for item in items]
            return out
