"""Convert load_recommendations.parquet to a JSON file the React app imports.

Run: python3 scripts/convert-parquet.py [path/to/parquet]
Default source: ~/Downloads/load_recommendations.parquet
Output: src/data/load-recommendations.json
"""
import json
import os
import sys
from datetime import datetime

import pyarrow.parquet as pq

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser(
    "~/Downloads/load_recommendations.parquet"
)
OUT = os.path.join(ROOT, "src", "data", "load-recommendations.json")


def parse_agg(s):
    """'202605131200-202605140000-GRB' -> {start, end, market}"""
    if not s:
        return None
    parts = s.split("-")
    if len(parts) < 3:
        return {"start": None, "end": None, "market": s}
    market = parts[-1]
    end_raw = parts[-2]
    start_raw = "-".join(parts[:-2])
    fmt = "%Y%m%d%H%M"
    try:
        start = datetime.strptime(start_raw, fmt).isoformat() + "Z"
        end = datetime.strptime(end_raw, fmt).isoformat() + "Z"
    except ValueError:
        start, end = None, None
    return {"start": start, "end": end, "market": market}


def iso(dt):
    if dt is None:
        return None
    if isinstance(dt, str):
        return dt
    try:
        return dt.isoformat()
    except AttributeError:
        return str(dt)


def main():
    table = pq.read_table(SRC).to_pylist()
    rows = []
    for r in table:
        rows.append({
            "load_id": r["load_id"],
            "type": r["type"],
            "score": r["score"],
            "orig": parse_agg(r["orig_network_aggregation"]),
            "dest": parse_agg(r["dest_network_aggregation"]),
            "adjusted_pickup": iso(r["adjusted_pickup"]),
            "pickup_adjustment_reason": r["pickup_adjustment_reason"],
            "adjusted_delivery": iso(r["adjusted_delivery"]),
            "delivery_adjustment_reason": r["delivery_adjustment_reason"],
            "pickup_window_minutes": r["pickup_window_minutes"],
            "delivery_window_minutes": r["delivery_window_minutes"],
            "reason_codes": list(r["reason_codes"] or []),
            "organization_id": r["organization_id"],
            "call_id": r["call_id"],
            "created_at": iso(r["created_at"]),
        })
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as f:
        json.dump({"rows": rows, "totalRows": len(rows)}, f, separators=(",", ":"))
    print(f"wrote {len(rows)} rows -> {OUT}")


if __name__ == "__main__":
    main()
