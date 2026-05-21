// Thin wrapper around @duckdb/duckdb-wasm so the parser can:
//   1. Load the parsed XLSX rows into a DuckDB in-browser table.
//   2. Run a generated SQL statement against it.
//   3. Return rows as plain JS objects.
//
// Singleton instance — DuckDB-wasm init is non-trivial (downloads a WASM
// bundle + spawns a worker), so we initialize on first use and reuse across
// calls. The init promise is cached so concurrent first-callers all share the
// same in-flight initialization.

import * as duckdb from "@duckdb/duckdb-wasm";

let dbPromise = null;

async function initDb() {
  if (dbPromise) return dbPromise;
  dbPromise = (async () => {
    const bundles = duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles);
    const workerUrl = URL.createObjectURL(
      new Blob([`importScripts("${bundle.mainWorker}");`], { type: "text/javascript" })
    );
    const worker = new Worker(workerUrl);
    const logger = new duckdb.ConsoleLogger(duckdb.LogLevel.WARNING);
    const db = new duckdb.AsyncDuckDB(logger, worker);
    await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
    URL.revokeObjectURL(workerUrl);
    return db;
  })();
  return dbPromise;
}

// Load an array of row-objects into a DuckDB table. Treats every column as
// VARCHAR — the SQL coercions in sql-from-mapping handle type conversion. This
// makes the loader robust against mixed numeric/string source data (e.g.
// dates that arrive as both Excel serials and formatted strings).
export async function loadTable(rows, tableName = "raw_input") {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error("loadTable: rows must be a non-empty array");
  }
  const db = await initDb();
  const conn = await db.connect();
  try {
    // Drop any prior table with the same name (idempotent across uploads).
    await conn.query(`DROP TABLE IF EXISTS ${quote(tableName)}`);

    const headers = Object.keys(rows[0]);
    const columnDefs = headers.map(h => `${quote(h)} VARCHAR`).join(", ");
    await conn.query(`CREATE TABLE ${quote(tableName)} (${columnDefs})`);

    // Bulk insert via a prepared statement. Chunk the inserts so very wide /
    // very tall tables don't blow the statement-size limit.
    const CHUNK = 200;
    for (let start = 0; start < rows.length; start += CHUNK) {
      const slice = rows.slice(start, start + CHUNK);
      const valuesSql = slice.map(row => {
        const vals = headers.map(h => {
          const v = row[h];
          if (v === undefined || v === null || v === "") return "NULL";
          return "'" + String(v).replace(/'/g, "''") + "'";
        }).join(", ");
        return "(" + vals + ")";
      }).join(", ");
      await conn.query(`INSERT INTO ${quote(tableName)} (${headers.map(quote).join(", ")}) VALUES ${valuesSql}`);
    }
  } finally {
    await conn.close();
  }
}

// Run a SQL statement and return { rows: Object[], columns: string[] }.
// Arrow Table -> plain objects via toArray() + per-row .toJSON() (which keeps
// timestamps as ISO strings, integers as numbers, etc).
export async function runQuery(sql) {
  const db = await initDb();
  const conn = await db.connect();
  try {
    const result = await conn.query(sql);
    const columns = result.schema.fields.map(f => f.name);
    const rows = result.toArray().map(r => {
      const obj = r.toJSON ? r.toJSON() : { ...r };
      // Arrow returns BigInt for INT64 — JSON.stringify would throw, and
      // downstream code expects normal numbers.
      for (const k of Object.keys(obj)) {
        if (typeof obj[k] === "bigint") obj[k] = Number(obj[k]);
      }
      return obj;
    });
    return { rows, columns };
  } finally {
    await conn.close();
  }
}

function quote(identifier) {
  return '"' + String(identifier).replace(/"/g, '""') + '"';
}
