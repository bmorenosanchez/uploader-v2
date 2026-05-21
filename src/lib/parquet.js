// Browser-side Parquet loader (hyparquet). Reads the parquet files shipped in
// public/data/parquet/ and returns arrays of plain JS objects keyed by column.
//
// The design bundle ships a pre-baked aggregate (NETWORK_DATA in
// src/data/network-data.js) that was derived from these same parquets. The
// loader here exposes the *raw* tables so parts of the UI that benefit from
// row-level data (load lists, driver rosters, recommendation queues) can read
// straight from parquet at runtime — this is the "real data" path.

import { parquetReadObjects } from "hyparquet";
import { compressors } from "hyparquet-compressors";

const PARQUET_BASE = "/data/parquet";

// Stable list of datasets the app cares about. Keep in sync with
// public/data/parquet/.
export const PARQUET_DATASETS = [
  "network_aggregations",
  "network_management_recommendations",
  "load_recommendations",
  "reschedule_recommendations",
  "driver_aggregations",
  "driver_events_aggregations",
  "data_inaccuracies",
  "regions",
];

async function fetchArrayBuffer(name) {
  const res = await fetch(`${PARQUET_BASE}/${name}.parquet`);
  if (!res.ok) throw new Error(`Failed to fetch ${name}.parquet: ${res.status}`);
  return res.arrayBuffer();
}

export async function loadParquet(name) {
  const buf = await fetchArrayBuffer(name);
  return parquetReadObjects({ file: buf, compressors });
}

// Load every known dataset in parallel and return a map keyed by dataset name.
export async function loadAllParquet() {
  const entries = await Promise.all(
    PARQUET_DATASETS.map(async (name) => [name, await loadParquet(name)])
  );
  return Object.fromEntries(entries);
}
