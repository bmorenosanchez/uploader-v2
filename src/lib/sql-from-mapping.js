// Pure function: turn a resolved column mapping into a DuckDB SQL statement
// that projects a wide source table (raw_input) into the canonical contract +
// lane schema. Mirrors the JS coercion helpers from
// `deterministicDraftFromGroup` so SQL produces the same shape as the
// row-by-row JS builder.
//
// Inputs: the mapping object returned by inferMapping / inferHeaderMapping +
// refineMappingByValuePatterns:
//   { contractFields: { "<src col>": "<canonical>" }, laneFields: {...} }
//
// Output: a single SELECT statement (wrapped in WITH typed AS (...)) that:
//   1. Renames + coerces each mapped column to the canonical field.
//   2. Emits NULL for unmapped canonical fields (so downstream group-by works).
//   3. Adds _missing_<field> boolean flags for required fields → these mark
//      rows the LLM fallback should re-extract.
//
// The output is meant to run against a DuckDB table named `raw_input` (or
// whatever the caller passes as `sourceTable`). Source column identifiers are
// double-quoted; embedded double quotes are escaped per SQL standard.

// Canonical field → SQL type. Used to pick the right coercion expression.
const FIELD_TYPES = {
  // Contract scalars
  contract_id: "string",
  customer_id: "string",
  customer_name: "string",
  effective_start_date: "date",
  effective_end_date: "date",
  can_reschedule: "boolean",
  brokerage_permission_status: "brokerage",
  brokerage_sometimes: "number",
  contract_type: "contract_type",
  contract_volume: "number",
  volume_frequency: "frequency",
  percent_acceptance_required: "integer",
  shipper_integration_type: "integration_type",
  customer_website_integration: "boolean",
  requires_doubles_certification: "boolean",
  requires_hazmat_certification: "boolean",
  requires_tank_endorsement: "boolean",
  requires_twic: "boolean",
  requires_us_passport: "boolean",
  requires_commercial_drivers_license: "boolean",
  requires_department_of_defense_clearance: "boolean",
  requires_department_of_energy_clearance: "boolean",
  requires_birth_certificate: "boolean",
  requires_canada_permission: "boolean",
  requires_team: "boolean",
  requires_covid_vaccination: "boolean",
  customer_specific_required_permits: "boolean",
  // Lane scalars
  origin: "string",
  destination: "string",
  lane_cid: "string",
  equipment_type: "string",
  facility_id: "string",
  is_origin_live_load: "boolean",
  is_destination_live_unload: "boolean",
  revenue: "number",
  revenue_basis: "basis",
  fuel_surcharge: "number",
  fuel_surcharge_basis: "basis",
  accessorial_surcharge: "number",
  other_revenue_charges: "number",
  static_cost: "number",
  total_loaded_mileage: "number",
  weight: "number",
  number_of_pallets: "integer",
  are_pallets_required: "boolean",
  driver_type: "string",
  origin_region: "string",
  destination_region: "string",
  lane_volume: "number",
};

// Fields the validation gate requires non-null. Used to emit _missing_<field>
// quality flags so the LLM-recovery pass knows which rows to re-extract.
const REQUIRED_CONTRACT_FIELDS = [
  "customer_id",
  "effective_start_date",
  "effective_end_date",
  "brokerage_permission_status",
];

const REQUIRED_LANE_FIELDS = ["origin", "destination"];

function quoteIdent(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

function quoteStr(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

// Per-type coercion expressions. Source column reference goes in `src`. All
// expressions must evaluate to NULL on missing/blank/unparseable input so the
// _missing_* flag and downstream COALESCE work cleanly.
function coerce(type, src) {
  const trimmed = `NULLIF(TRIM(CAST(${src} AS VARCHAR)), '')`;
  switch (type) {
    case "string":
      return trimmed;
    case "number":
      return `TRY_CAST(REGEXP_REPLACE(${trimmed}, '[$,]', '', 'g') AS DOUBLE)`;
    case "integer":
      return `TRY_CAST(REGEXP_REPLACE(${trimmed}, '[$,]', '', 'g') AS BIGINT)`;
    case "boolean":
      return `CASE LOWER(${trimmed}) WHEN 'yes' THEN TRUE WHEN 'y' THEN TRUE WHEN 'true' THEN TRUE WHEN '1' THEN TRUE WHEN 'no' THEN FALSE WHEN 'n' THEN FALSE WHEN 'false' THEN FALSE WHEN '0' THEN FALSE END`;
    case "date":
      // Try ISO 8601 first, then MM/DD/YY, MM/DD/YYYY, finally fall back to TRY_CAST.
      return `COALESCE(
        TRY_CAST(${trimmed} AS TIMESTAMP),
        TRY_STRPTIME(${trimmed}, '%m/%d/%Y'),
        TRY_STRPTIME(${trimmed}, '%m/%d/%y'),
        TRY_STRPTIME(${trimmed}, '%Y-%m-%d'),
        TRY_STRPTIME(${trimmed}, '%Y-%m-%dT%H:%M:%S')
      )`;
    case "brokerage":
      return `CASE LOWER(${trimmed}) WHEN 'y' THEN 'Y' WHEN 'yes' THEN 'Y' WHEN 'true' THEN 'Y' WHEN 'always' THEN 'Y' WHEN 'n' THEN 'N' WHEN 'no' THEN 'N' WHEN 'false' THEN 'N' WHEN 'never' THEN 'N' WHEN 's' THEN 'S' WHEN 'sometimes' THEN 'S' WHEN 'partial' THEN 'S' WHEN 'limited' THEN 'S' END`;
    case "basis":
      return `CASE UPPER(REPLACE(REPLACE(${trimmed}, ' ', '-'), '_', '-')) WHEN 'BY-MILE' THEN 'BY-MILE' WHEN 'PER-MILE' THEN 'BY-MILE' WHEN '/MI' THEN 'BY-MILE' WHEN 'MILE' THEN 'BY-MILE' WHEN 'BY-HOUR' THEN 'BY-HOUR' WHEN 'PER-HOUR' THEN 'BY-HOUR' WHEN 'HOUR' THEN 'BY-HOUR' WHEN 'FLAT' THEN 'FLAT' WHEN 'PER-LOAD' THEN 'FLAT' END`;
    case "frequency":
      return `CASE UPPER(${trimmed}) WHEN 'DAILY' THEN 'BY-DAY' WHEN 'WEEKLY' THEN 'BY-WEEK' WHEN 'MONTHLY' THEN 'BY-MONTH' WHEN 'ANNUAL' THEN 'BY-YEAR' WHEN 'ANNUALLY' THEN 'BY-YEAR' WHEN 'YEARLY' THEN 'BY-YEAR' ELSE UPPER(${trimmed}) END`;
    case "contract_type":
      return `CASE UPPER(${trimmed}) WHEN 'BID' THEN 'BID' WHEN 'AWARD' THEN 'AWARD' WHEN 'CONTRACT' THEN 'CONTRACT' END`;
    case "integration_type":
      return `CASE UPPER(${trimmed}) WHEN 'EMAIL' THEN 'EMAIL' WHEN 'API' THEN 'API' WHEN 'EDI' THEN 'EDI' WHEN 'SFTP' THEN 'SFTP' WHEN 'FTP' THEN 'FTP' WHEN 'OTHER' THEN 'OTHER' END`;
    default:
      return trimmed;
  }
}

// Walk a {srcCol: canonical} dict and pick a single source column per canonical.
// If the mapping has duplicates (shouldn't after refineMappingByValuePatterns,
// but defensively handled), the FIRST source column wins.
function invertMapping(fields) {
  const out = {};
  for (const [src, canonical] of Object.entries(fields || {})) {
    if (!out[canonical]) out[canonical] = src;
  }
  return out;
}

/**
 * Generate a DuckDB SQL statement that projects a wide source table into the
 * canonical contract + lane schema.
 *
 * @param {Object} mapping - { contractFields, laneFields }
 * @param {Object} [opts]
 * @param {string} [opts.sourceTable="raw_input"] - the DuckDB table name to SELECT from
 * @returns {string} the SQL statement (no trailing semicolon)
 */
export function generateMappingSql(mapping, { sourceTable = "raw_input" } = {}) {
  const contractByField = invertMapping(mapping?.contractFields);
  const laneByField = invertMapping(mapping?.laneFields);

  const projections = [];
  const flagExpressions = [];

  // ── Contract-level projections ────────────────────────────────────────
  for (const [canonical, type] of Object.entries(FIELD_TYPES)) {
    const isLaneField = laneByField[canonical] !== undefined;
    if (isLaneField) continue; // handled in the lane loop below
    const src = contractByField[canonical];
    if (src) {
      projections.push("    " + coerce(type, quoteIdent(src)) + " AS " + canonical);
    } else {
      // Unmapped — emit NULL so downstream group-by sees a consistent shape.
      // Skip lane-only fields (already excluded above) and skip emitting NULL
      // for non-contract canonical names.
      const isContractField = Object.keys(contractByField).includes(canonical)
        || REQUIRED_CONTRACT_FIELDS.includes(canonical)
        || [
          "contract_id", "customer_id", "customer_name", "contract_type",
          "contract_volume", "volume_frequency", "percent_acceptance_required",
          "shipper_integration_type", "customer_website_integration",
          "can_reschedule", "brokerage_sometimes",
        ].some(f => f === canonical);
      // Heuristic: contract-scope fields all have a registered type and aren't
      // in the lane list. Easier: emit NULL for every Field except the obvious
      // lane-only fields.
      const laneOnly = new Set([
        "origin", "destination", "lane_cid", "equipment_type", "facility_id",
        "is_origin_live_load", "is_destination_live_unload",
        "revenue", "revenue_basis", "fuel_surcharge", "fuel_surcharge_basis",
        "accessorial_surcharge", "other_revenue_charges", "static_cost",
        "total_loaded_mileage", "weight", "number_of_pallets",
        "are_pallets_required", "driver_type", "origin_region",
        "destination_region", "lane_volume",
      ]);
      if (!laneOnly.has(canonical) && isContractField) {
        projections.push("    NULL AS " + canonical);
      }
    }
  }

  // ── Lane-level projections ────────────────────────────────────────────
  const laneOnly = [
    "origin", "destination", "lane_cid", "equipment_type", "facility_id",
    "is_origin_live_load", "is_destination_live_unload",
    "revenue", "revenue_basis", "fuel_surcharge", "fuel_surcharge_basis",
    "accessorial_surcharge", "other_revenue_charges", "static_cost",
    "total_loaded_mileage", "weight", "number_of_pallets",
    "are_pallets_required", "driver_type", "origin_region",
    "destination_region", "lane_volume",
  ];
  for (const canonical of laneOnly) {
    const type = FIELD_TYPES[canonical];
    const src = laneByField[canonical];
    if (src) {
      projections.push("    " + coerce(type, quoteIdent(src)) + " AS " + canonical);
    } else {
      projections.push("    NULL AS " + canonical);
    }
  }

  // ── Quality flags (per-row) ───────────────────────────────────────────
  // The LLM-recovery pass uses these to identify rows that need re-extraction.
  for (const f of REQUIRED_CONTRACT_FIELDS) {
    const src = contractByField[f];
    if (src) {
      flagExpressions.push("    (" + coerce(FIELD_TYPES[f], quoteIdent(src)) + " IS NULL) AS _missing_" + f);
    } else {
      flagExpressions.push("    TRUE AS _missing_" + f);
    }
  }
  for (const f of REQUIRED_LANE_FIELDS) {
    const src = laneByField[f];
    if (src) {
      flagExpressions.push("    (" + coerce(FIELD_TYPES[f], quoteIdent(src)) + " IS NULL) AS _missing_" + f);
    } else {
      flagExpressions.push("    TRUE AS _missing_" + f);
    }
  }

  // Preserve original row index — used by the LLM-recovery pass to thread fixes
  // back into the right rows.
  flagExpressions.push("    ROW_NUMBER() OVER () - 1 AS _row_index");

  const lines = [
    "-- Generated from column mapping. Projects raw_input → canonical schema.",
    "-- Coercions mirror deterministicDraftFromGroup() (num / bool / date / brokerage / basis).",
    "WITH typed AS (",
    "  SELECT",
    ...projections.map((p, i) => p + ((i < projections.length - 1 || flagExpressions.length > 0) ? "," : "")),
    ...flagExpressions.map((f, i) => f + (i < flagExpressions.length - 1 ? "," : "")),
    "  FROM " + quoteIdent(sourceTable),
    ")",
    "SELECT * FROM typed",
  ];
  return lines.join("\n");
}

// Convenience: extract the list of source columns the SQL actually reads.
// Used by tests and by the DuckDB runner to verify required columns exist
// before executing.
export function sourceColumnsFromMapping(mapping) {
  const out = new Set();
  for (const src of Object.keys(mapping?.contractFields || {})) out.add(src);
  for (const src of Object.keys(mapping?.laneFields || {})) out.add(src);
  return [...out];
}
