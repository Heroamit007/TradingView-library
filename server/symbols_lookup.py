from __future__ import annotations

import csv
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class InstrumentRecord:
    instrument_key: str
    tradingsymbol: str
    name: str
    exchange: str
    instrument_type: str


DEFAULT_CSV_PATH = Path(__file__).with_name("instruments.csv")


class SymbolLookup:
    def __init__(self, csv_path: Path | str = DEFAULT_CSV_PATH) -> None:
        self.csv_path = Path(csv_path)
        self._records: list[InstrumentRecord] = []
        self._by_symbol: dict[str, list[InstrumentRecord]] = {}
        self.load()

    def load(self) -> None:
        records: list[InstrumentRecord] = []
        by_symbol: dict[str, list[InstrumentRecord]] = {}

        with self.csv_path.open(newline="", encoding="utf-8") as handle:
            reader = csv.DictReader(handle)
            for row in reader:
                instrument_key = (row.get("instrument_key") or "").strip()
                tradingsymbol = (row.get("tradingsymbol") or "").strip().upper()
                name = (row.get("name") or "").strip()
                exchange = (row.get("exchange") or "").strip()
                instrument_type = (row.get("instrument_type") or "").strip()

                if not instrument_key or not tradingsymbol:
                    continue

                record = InstrumentRecord(
                    instrument_key=instrument_key,
                    tradingsymbol=tradingsymbol,
                    name=name,
                    exchange=exchange,
                    instrument_type=instrument_type,
                )
                records.append(record)
                by_symbol.setdefault(tradingsymbol, []).append(record)

        self._records = records
        self._by_symbol = by_symbol

    def resolve_symbol(
        self,
        symbol: str,
        preferred_exchanges: tuple[str, ...] = ("NSE_EQ", "BSE_EQ"),
    ) -> InstrumentRecord | None:
        key = symbol.strip().upper()
        if not key:
            return None

        matches = self._by_symbol.get(key, [])
        if not matches:
            return None

        for exchange in preferred_exchanges:
            for record in matches:
                if record.exchange == exchange:
                    return record

        return matches[0]

    def search_symbols(self, query: str, limit: int = 20) -> list[InstrumentRecord]:
        q = query.strip().upper()
        if not q:
            return []

        out: list[InstrumentRecord] = []
        for record in self._records:
            if record.tradingsymbol.startswith(q) or q in record.name.upper():
                out.append(record)
                if len(out) >= limit:
                    break
        return out

    @property
    def records(self) -> list[InstrumentRecord]:
        return list(self._records)

    @property
    def count(self) -> int:
        return len(self._records)
