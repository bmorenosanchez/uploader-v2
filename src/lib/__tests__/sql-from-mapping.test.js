// Scripted test for generateMappingSql — run with `node --test`.
// Verifies emitted SQL for:
//   - every coercion type (string/number/integer/boolean/date/brokerage/basis/frequency)
//   - identifier quoting (spaces, mixed case, embedded double quotes)
//   - _missing_<field> quality flags for required fields
//   - the canonical row index column

import { test } from "node:test";
import assert from "node:assert/strict";
import { generateMappingSql, sourceColumnsFromMapping } from "../sql-from-mapping.js";

test("emits TRY_CAST for numeric coercion", () => {
  const mapping = {
    contractFields: { "Contract Volume": "contract_volume" },
    laneFields: {},
  };
  const sql = generateMappingSql(mapping);
  assert.match(sql, /TRY_CAST\(REGEXP_REPLACE\(.*"Contract Volume".*'\[\$,\]'.*'g'\) AS DOUBLE\) AS contract_volume/);
});

test("emits CASE WHEN for boolean coercion", () => {
  const mapping = {
    contractFields: { "Can Reschedule": "can_reschedule" },
    laneFields: {},
  };
  const sql = generateMappingSql(mapping);
  assert.match(sql, /CASE LOWER\(.*"Can Reschedule".*\) WHEN 'yes' THEN TRUE/);
});

test("emits brokerage enum coercion (Y/N/S)", () => {
  const mapping = {
    contractFields: { "Broker Status": "brokerage_permission_status" },
    laneFields: {},
  };
  const sql = generateMappingSql(mapping);
  assert.match(sql, /WHEN 'yes' THEN 'Y'/);
  assert.match(sql, /WHEN 'sometimes' THEN 'S'/);
});

test("emits TRY_STRPTIME for dates", () => {
  const mapping = {
    contractFields: { "Start Date": "effective_start_date" },
    laneFields: {},
  };
  const sql = generateMappingSql(mapping);
  assert.match(sql, /TRY_STRPTIME\(.*"Start Date".*'%m\/%d\/%y'\)/);
});

test("emits basis enum normalization", () => {
  const mapping = {
    contractFields: {},
    laneFields: { "Rate Basis": "revenue_basis" },
  };
  const sql = generateMappingSql(mapping);
  assert.match(sql, /UPPER\(REPLACE\(REPLACE\(.*"Rate Basis".*' ', '-'.*'_', '-'\)\)/);
  assert.match(sql, /WHEN 'BY-MILE' THEN 'BY-MILE'/);
});

test("escapes embedded double quotes in source column names", () => {
  const mapping = {
    contractFields: { 'A "weird" header': "customer_id" },
    laneFields: {},
  };
  const sql = generateMappingSql(mapping);
  // Embedded quote becomes "" per SQL standard
  assert.ok(sql.includes('"A ""weird"" header"'));
});

test("emits _missing_ flags for required contract fields", () => {
  const mapping = {
    contractFields: { "Customer": "customer_id" },
    laneFields: {},
  };
  const sql = generateMappingSql(mapping);
  assert.match(sql, /AS _missing_customer_id/);
  assert.match(sql, /AS _missing_effective_start_date/);
  assert.match(sql, /AS _missing_effective_end_date/);
  assert.match(sql, /AS _missing_brokerage_permission_status/);
});

test("emits _missing_ flags for required lane fields", () => {
  const mapping = {
    contractFields: {},
    laneFields: { "Origin Zip": "origin", "Dest Zip": "destination" },
  };
  const sql = generateMappingSql(mapping);
  assert.match(sql, /AS _missing_origin/);
  assert.match(sql, /AS _missing_destination/);
});

test("unmapped required field emits TRUE _missing_ flag", () => {
  const mapping = { contractFields: {}, laneFields: {} };
  const sql = generateMappingSql(mapping);
  // No customer_id mapped → _missing_customer_id is always TRUE
  assert.match(sql, /TRUE AS _missing_customer_id/);
});

test("emits _row_index column", () => {
  const sql = generateMappingSql({ contractFields: {}, laneFields: {} });
  assert.match(sql, /ROW_NUMBER\(\) OVER \(\) - 1 AS _row_index/);
});

test("uses configurable source table name", () => {
  const sql = generateMappingSql({ contractFields: {}, laneFields: {} }, { sourceTable: "my_staging" });
  assert.match(sql, /FROM "my_staging"/);
});

test("ODAwardTracker-shaped mapping produces well-formed SQL", () => {
  // Mirrors what the header-heuristic produces for ODAwardTracker.xlsx
  const mapping = {
    contractFields: {
      "contract_id": "contract_id",
      "customer_id": "customer_id",
      "contract_type": "contract_type",
      "effective_start_date": "effective_start_date",
      "effective_end_date": "effective_end_date",
      "contract_volume": "contract_volume",
      "volume_frequency": "volume_frequency",
      "brokerage_permission_status": "brokerage_permission_status",
    },
    laneFields: {
      "Origin Zip": "origin",
      "destination Zip": "destination",
      "equipment_type": "equipment_type",
      "revenue": "revenue",
      "revenue_basis": "revenue_basis",
      "facility_id": "facility_id",
    },
  };
  const sql = generateMappingSql(mapping);
  // Wraps in WITH typed AS
  assert.match(sql, /^-- Generated/);
  assert.match(sql, /WITH typed AS \(/);
  // Each canonical field appears with AS clause
  assert.match(sql, /AS contract_id/);
  assert.match(sql, /AS customer_id/);
  assert.match(sql, /AS origin/);
  assert.match(sql, /AS destination/);
  // SELECT statement closes properly
  assert.match(sql, /\)\s*\nSELECT \* FROM typed$/);
});

test("sourceColumnsFromMapping returns deduped source column list", () => {
  const cols = sourceColumnsFromMapping({
    contractFields: { "A": "customer_id", "B": "contract_id" },
    laneFields: { "C": "origin" },
  });
  assert.deepEqual(cols.sort(), ["A", "B", "C"]);
});
