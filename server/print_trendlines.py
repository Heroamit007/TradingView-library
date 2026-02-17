from __future__ import annotations

import argparse
import json

from config import settings
from trendline_store import TrendlineStore


def main() -> None:
    parser = argparse.ArgumentParser(description="Print stored trendline data")
    parser.add_argument("--symbol", default="", help="Optional symbol/instrument_key filter")
    args = parser.parse_args()

    store = TrendlineStore(settings.trendline_store_path)
    symbol = args.symbol.strip()

    if symbol:
        payload = {"symbol": symbol, "items": store.list(symbol)}
    else:
        payload = {"items_by_symbol": store.dump()}

    print(json.dumps(payload, indent=2, ensure_ascii=True))


if __name__ == "__main__":
    main()
