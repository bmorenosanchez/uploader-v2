// LLM-assisted parser for uploaded commitment / contract documents.
//
// Sends the document to Claude (Opus 4.7) with a fixed JSON schema so the
// response is guaranteed to match the shape the upload-review modal renders.
//
// SECURITY NOTE
// -------------
// This module reads `VITE_ANTHROPIC_API_KEY` from the Vite build env, which
// means the key is bundled into the client JS. That's appropriate for a
// local/personal demo app, but **not** for a public deployment — anyone with
// the bundle can read the key.
//
// To make this production-safe later, replace the in-browser SDK call with a
// fetch to a server-side proxy that holds the key. The shape of the request
// and response stays the same — only the call site changes.
//
// PROMPT CACHING
// --------------
// The system prompt is large enough to be worth caching when several
// documents are uploaded in the same session. We mark the trailing system
// block with `cache_control: ephemeral` so the second-and-later uploads pay
// the cheap cache-read rate on the prefix. (Caching only kicks in once the
// prefix exceeds ~4K tokens on Opus 4.7; for single uploads it's a no-op.)

import Anthropic from "@anthropic-ai/sdk";
import mammoth from "mammoth";
import * as XLSX from "xlsx";
import { generateMappingSql } from "./sql-from-mapping.js";
import { loadTable, runQuery } from "./duckdb-runner.js";

// JSON schema the model is constrained to. Mirrors the operational API's
// contract record (snake_case, Required vs Suggested vs Optional). UI-only
// helpers (customer_name, origin_region, destination_region, lane committed_vol
// + volume_frequency) are still extracted opportunistically and tagged on the
// draft so the review form can render them, but they're not part of the
// operational save payload.
const CONTRACT_SCHEMA = {
  type: "object",
  properties: {
    // ── Required ─────────────────────────────────────────────────────────
    contract_id: {
      type: "string",
      description: "Unique identifier for the contract. If the document only shows a customer-side reference, format as <CUSTOMER>_<NNNN> zero-padded to four digits.",
    },
    customer_id: {
      type: "string",
      description: "Short uppercase identifier for the customer, e.g. WALMART, TARGET, KRAFTHE. Derive from the customer name if no explicit ID is present.",
    },
    effective_start_date: {
      type: "string",
      description: "ISO 8601 datetime when the contract becomes effective. Convert from any format the document uses (MM/DD/YY, written-out months, etc.).",
    },
    effective_end_date: {
      type: "string",
      description: "ISO 8601 datetime when the contract is no longer effective.",
    },
    can_reschedule: {
      type: "boolean",
      description: "True if loads in the contract can be rescheduled. Default false if the document is silent (operator can flip during review).",
    },
    brokerage_permission_status: {
      type: "string",
      description: "Whether the contract requires permission to broker. Y = yes always, N = no never, S = sometimes (a percentage of loads can be brokered). Return an empty string if the document doesn't state it — do not default to N.",
    },
    brokerage_sometimes: {
      type: ["number", "null"],
      description: "Percentage (0–100) of the contract that can be brokered. Required only when brokerage_permission_status is 'S'; null otherwise.",
    },
    // ── Suggested ────────────────────────────────────────────────────────
    contract_type: {
      type: "string",
      description: "Type of record. BID = pre-award proposal, AWARD = won award, CONTRACT = active contract. Return an empty string if the document doesn't say — do not default.",
    },
    contract_volume: {
      type: ["number", "null"],
      description: "Average volume agreed for the whole contract over the period and frequency stated. Null if not stated; do not derive from lane volumes.",
    },
    volume_frequency: {
      type: "string",
      description: "Frequency for the contract volume. Prefer one of BY-DAY, BY-WEEK, BY-MONTH, BY-YEAR. If the document specifies a different cadence (QUARTERLY, BI-MONTHLY, SEMI-ANNUAL, etc.), pass that through uppercase verbatim. Empty string if not stated.",
    },
    percent_acceptance_required: {
      type: ["integer", "null"],
      description: "Required acceptance rate of tendered loads (0–100). Null if the document doesn't state it.",
    },
    shipper_integration_type: {
      type: "string",
      description: "How tenders are received from the shipper. Prefer one of EMAIL, API, EDI, SFTP, FTP, OTHER. Empty string if not stated.",
    },
    customer_website_integration: {
      type: "boolean",
      description: "True if the carrier is required to bid on or select loads directly from the customer's website. Default false if not stated.",
    },
    // ── Optional certifications / requirements ───────────────────────────
    // Intentionally OMITTED from the LLM schema (the 13 requires_* booleans +
    // customer_specific_required_permits) — Anthropic's structured-output
    // grammar gets exponentially expensive with this many strict properties,
    // and these fields are rarely stated in real contract documents. They
    // remain in the operational schema (form view, grid view, save payload)
    // and operators fill them in during review when needed.
    // ── UI-only helpers (kept for the review modal; stripped on save) ────
    customer_name: {
      type: "string",
      description: "Full legal customer name as it appears in the document. UI helper — used for display, not stored in the operational record.",
    },
    // ── Per-row lane data (one entry per distinct origin/destination) ────
    lanes: {
      type: "array",
      description: "One entry per origin/destination lane in the contract.",
      items: {
        type: "object",
        // The lane schema is intentionally trimmed to the high-signal fields
        // freight contracts actually contain — Anthropic's structured-output
        // grammar grew too large with the full operational lane shape, and
        // operators fill in low-frequency fields (facility_id, weight,
        // mileage, pallet counts, live-load flags, driver SCAC, etc.) during
        // review via the Grid view's "Show all columns" toggle. The dropped
        // fields still exist in the operational schema downstream — the LLM
        // just doesn't try to extract them.
        properties: {
          origin: { type: "string", description: "Origin zipcode (5-digit US zip preferred). If only a city is given, keep the city string and let the operator confirm." },
          destination: { type: "string", description: "Destination zipcode (5-digit US zip preferred)." },
          lane_cid: { type: "string", description: "Customer's identifier for this lane, if any. Empty string if not stated." },
          equipment_type: { type: "string", description: "Required equipment type (e.g. DRY VAN, REEFER, FLATBED). Empty if not stated." },
          revenue: { type: ["number", "null"], description: "Revenue per the revenue_basis. Null if not stated." },
          revenue_basis: {
            type: "string",
            description: "Basis for revenue. Prefer one of BY-MILE, BY-HOUR, FLAT. Empty string if not stated — do not default.",
          },
          fuel_surcharge: { type: ["number", "null"], description: "Fuel surcharge per the fuel_surcharge_basis. Null if bundled or not stated." },
          fuel_surcharge_basis: {
            type: "string",
            description: "Basis for fuel surcharge. Prefer one of BY-MILE, BY-HOUR, FLAT. Empty string if not stated — do not default.",
          },
          // ── UI-only lane helpers ─────────────────────────────────────────
          origin_region: { type: "string", description: "Coarse region for the origin (Southeast, Mid-Atlantic, etc.). UI helper — best guess from origin." },
          destination_region: { type: "string", description: "Coarse region for the destination. UI helper." },
          lane_volume: { type: ["number", "null"], description: "UI helper — committed volume for this lane at the contract-level frequency. Sum of these typically equals contract_volume." },
        },
        required: [
          "origin", "destination", "lane_cid", "equipment_type",
          "revenue", "revenue_basis", "fuel_surcharge", "fuel_surcharge_basis",
          "origin_region", "destination_region", "lane_volume",
        ],
        additionalProperties: false,
      },
    },
    confidence: {
      type: "number",
      description: "Self-assessed extraction confidence 0..1 — lower for documents that were ambiguous or where you had to infer a field.",
    },
    parserNotes: {
      type: "array",
      description: "3-5 short bullet points describing what was extracted, what was inferred, and any anomalies the operator should review.",
      items: { type: "string" },
    },
  },
  required: [
    // Operational required
    "contract_id", "customer_id",
    "effective_start_date", "effective_end_date",
    "can_reschedule", "brokerage_permission_status", "brokerage_sometimes",
    // Operational suggested (kept in required[] so the model always emits them; null/default values are valid)
    "contract_type", "contract_volume", "volume_frequency",
    "percent_acceptance_required", "shipper_integration_type", "customer_website_integration",
    // The 13 requires_* certifications + customer_specific_required_permits
    // are intentionally NOT in the LLM schema (kept the grammar small enough
    // to compile). They live in the operational schema downstream and the
    // operator fills them via the form view's Advanced disclosure.
    // UI helper
    "customer_name",
    // Lanes + meta
    "lanes",
    "confidence", "parserNotes",
  ],
  additionalProperties: false,
};

// Whitelisted schema field names the column-mapping call is allowed to emit.
// Anything outside these gets dropped during validation so a misbehaving model
// can't introduce surprise fields downstream. Names match the operational
// schema; UI-only helper fields (customer_name, origin_region, etc.) are also
// allowed so the heuristic and LLM can point them at appropriate columns.
export const VALID_CONTRACT_FIELDS = [
  // Required
  "contract_id", "customer_id",
  "effective_start_date", "effective_end_date",
  "can_reschedule", "brokerage_permission_status", "brokerage_sometimes",
  // Suggested
  "contract_type", "contract_volume", "volume_frequency",
  "percent_acceptance_required", "shipper_integration_type", "customer_website_integration",
  // Optional certifications
  "requires_doubles_certification", "requires_hazmat_certification", "requires_tank_endorsement",
  "requires_twic", "requires_us_passport", "requires_commercial_drivers_license",
  "requires_department_of_defense_clearance", "requires_department_of_energy_clearance",
  "requires_birth_certificate", "requires_canada_permission", "requires_team",
  "requires_covid_vaccination", "customer_specific_required_permits",
  // UI helper
  "customer_name",
];
export const VALID_LANE_FIELDS = [
  "origin", "destination",
  "lane_cid", "equipment_type", "facility_id",
  "is_origin_live_load", "is_destination_live_unload",
  "revenue", "revenue_basis",
  "fuel_surcharge", "fuel_surcharge_basis",
  "accessorial_surcharge", "other_revenue_charges", "static_cost",
  "total_loaded_mileage", "weight",
  "number_of_pallets", "are_pallets_required",
  "driver_type",
  // UI helpers
  "origin_region", "destination_region", "lane_volume",
];

// Per-field guidance the LLM mapping calls inject into their prompts so the
// model picks the right column when the choice isn't obvious from the header
// alone. Each entry is one short sentence explaining the field's meaning,
// preferred value shape, and which kinds of source columns to favor.
// Keep these in sync with the rich descriptions in CONTRACT_SCHEMA — these
// are the same hints, condensed for the mapping context.
const FIELD_DESCRIPTIONS = {
  // Contract-level required
  contract_id: "Unique identifier for the contract or award. Prefer columns labeled award/contract/agreement; falls back to a synthesized <CUSTOMER>_<NNNN> ID.",
  customer_id: "Short uppercase customer code (WALMART, TARGET, KRAFTHE). Prefer columns labeled account/customer/shipper/client.",
  effective_start_date: "ISO 8601 datetime the contract becomes effective. Prefer columns labeled start/begin/effective/award start/period start; values are dates.",
  effective_end_date: "ISO 8601 datetime the contract is no longer effective. Prefer end/expiry/expires/term/period end/through; values are dates.",
  can_reschedule: "Boolean — loads in this contract can be rescheduled. Prefer columns labeled reschedule/flex.",
  brokerage_permission_status: "Y/N/S enum — Y=always permitted, N=never, S=sometimes (a percentage). Values usually single letters or yes/no/sometimes.",
  brokerage_sometimes: "Numeric 0–100 — percentage of the contract that can be brokered. Only paired with brokerage_permission_status=S.",
  // Contract-level suggested
  contract_type: "BID/AWARD/CONTRACT enum. Prefer columns literally labeled type or contract type.",
  contract_volume: "Numeric — average volume agreed for the WHOLE contract over the period. Prefer columns with one value per contract (total volume, awarded volume, committed volume). Distinguish from lane_volume which is per-lane.",
  volume_frequency: "Frequency for the contract volume. Values like BY-WEEK / BY-MONTH / weekly / monthly / quarterly / annual. Pass unusual cadences through verbatim, uppercased.",
  percent_acceptance_required: "Integer 0–100 — required acceptance rate of tendered loads.",
  shipper_integration_type: "EMAIL/API/EDI/SFTP/FTP/OTHER — how tenders are received from the shipper.",
  customer_website_integration: "Boolean — must bid/select loads from the customer's website?",
  // Contract-level optional certifications (mappable but not in the trimmed CONTRACT_SCHEMA for full extraction)
  requires_doubles_certification: "Boolean — doubles certification required.",
  requires_hazmat_certification: "Boolean — hazmat certification required.",
  requires_tank_endorsement: "Boolean — tank endorsement required.",
  requires_twic: "Boolean — TWIC required.",
  requires_us_passport: "Boolean — US passport required.",
  requires_commercial_drivers_license: "Boolean — CDL required.",
  requires_department_of_defense_clearance: "Boolean — DoD clearance required.",
  requires_department_of_energy_clearance: "Boolean — DoE clearance required.",
  requires_birth_certificate: "Boolean — birth certificate required.",
  requires_canada_permission: "Boolean — Canada-entry permission required.",
  requires_team: "Boolean — team of drivers required.",
  requires_covid_vaccination: "Boolean — COVID vaccination required.",
  customer_specific_required_permits: "Boolean — customer-specific permits required beyond the standard set.",
  // UI helper
  customer_name: "Full legal customer name (display only — UI helper). Prefer free-text columns labeled customer/account/shipper/client name.",
  // Lane-level
  origin: "Origin location. **Strongly prefer 5-digit US zipcodes** (e.g. 60606). City+state strings (Chicago IL) are acceptable but inferior. If the file has BOTH a zip column AND a city column, pick the zip column. Look for headers: pickup zip, origin zip, from zip, source zip.",
  destination: "Destination location. **Strongly prefer 5-digit US zipcodes** (e.g. 30303). Same zip-over-city preference as origin. Look for headers: delivery zip, destination zip, dropoff zip, to zip.",
  origin_region: "Coarse region for the origin (Southeast, Mid-Atlantic, Pacific, Great Lakes, South Central, Mountain, Central Plains, Northeast). UI helper.",
  destination_region: "Coarse region for the destination. UI helper — prefer columns explicitly named for region.",
  lane_cid: "Customer's per-lane identifier. Prefer columns labeled lane id, lane cid, customer lane ref.",
  equipment_type: "Equipment type — DRY VAN / REEFER / FLATBED / TRACTOR-TRAILER / etc. Prefer columns labeled equipment/trailer/truck type.",
  facility_id: "Facility ID such as a DC code. Prefer columns labeled facility/dc/warehouse.",
  is_origin_live_load: "Boolean — origin has a live appointment.",
  is_destination_live_unload: "Boolean — destination has a live appointment.",
  revenue: "Numeric — revenue per the revenue_basis (per mile, per hour, or flat). Prefer columns labeled rate/revenue/linehaul/price.",
  revenue_basis: "BY-MILE/BY-HOUR/FLAT — basis for the revenue. Often paired with the revenue column.",
  fuel_surcharge: "Numeric — fuel surcharge per the fuel_surcharge_basis. Prefer columns mentioning fuel/FSC.",
  fuel_surcharge_basis: "BY-MILE/BY-HOUR/FLAT — basis for the fuel surcharge.",
  accessorial_surcharge: "Numeric — additional accessorial charges. Prefer columns labeled accessorial.",
  other_revenue_charges: "Numeric — other revenue charges in the contract.",
  static_cost: "Numeric — fixed costs to the carrier.",
  total_loaded_mileage: "Numeric — total loaded mileage on the lane.",
  weight: "Numeric — expected load weight in pounds.",
  number_of_pallets: "Integer — expected pallets per load.",
  are_pallets_required: "Boolean — pallets required for the loads.",
  driver_type: "Array of fleet SCACs the contract applies to.",
  lane_volume: "Numeric — committed volume for THIS lane only (not the whole contract). Prefer columns with one value per row when rows are O/D pairs.",
};

function fieldGuidance(fieldNames) {
  return fieldNames.map(f => {
    const desc = FIELD_DESCRIPTIONS[f];
    return desc ? `  - ${f}: ${desc}` : `  - ${f}`;
  }).join("\n");
}

// Schema for the comprehensive parsing-plan call. Rather than just emitting a
// list of mapped columns, the model produces a complete understanding of the
// document: a one-line type description, a bucketing strategy, and an entry
// for EVERY CSV column (mapped to a schema field, or explicitly ignored). The
// "every column must appear" requirement forces the LLM to make a deliberate
// decision about each one — eliminating the silent-skip failure mode where a
// column was overlooked rather than evaluated.
//
// Anthropic's structured-output requires `additionalProperties: false` on all
// object schemas (no Record-style fields), so we use array shapes throughout
// and convert to header→field objects downstream in `planToMapping`.
const PLAN_COLUMN_SCHEMA = {
  type: "object",
  properties: {
    header: { type: "string", description: "The exact CSV column name as it appears in the file." },
    schemaField: {
      type: "string",
      enum: [...VALID_CONTRACT_FIELDS, ...VALID_LANE_FIELDS, "ignored"],
      description: "The schema field this column maps to, or 'ignored' if no schema field fits.",
    },
    scope: {
      type: "string",
      enum: ["contract", "lane", "ignored"],
      description: "Whether the field is contract-level, per-lane, or 'ignored'. Must match schemaField (contract fields use 'contract' scope, lane fields use 'lane', 'ignored' uses 'ignored').",
    },
    confidence: {
      type: "string",
      enum: ["high", "medium", "low"],
      description: "Your confidence in this assignment based on header text + sample values.",
    },
    reason: {
      type: "string",
      description: "Brief (≤15 word) reason for this assignment — what in the data suggested it.",
    },
  },
  required: ["header", "schemaField", "scope", "confidence"],
  additionalProperties: false,
};

const MAPPING_SCHEMA = {
  type: "object",
  properties: {
    documentSummary: {
      type: "string",
      description: "One sentence describing what the document represents (e.g. 'Q3 multi-customer carrier-of-choice award sheet, weekly volumes per O/D pair'). Used in the parser-notes panel.",
    },
    bucketingStrategy: {
      type: "string",
      enum: ["by-contract-id", "by-customer-and-dates", "one-row-per-contract"],
      description: "How rows in this file group into contracts. by-contract-id: rows with the same contract id form one contract with multiple lanes. by-customer-and-dates: rows with same customer + same effective dates form one contract. one-row-per-contract: each row is its own contract.",
    },
    columnAssignments: {
      type: "array",
      description: "EXACTLY ONE entry per CSV column header. Every column the file has must appear here, including ignored ones. No duplicates, no omissions.",
      items: PLAN_COLUMN_SCHEMA,
    },
  },
  required: ["bucketingStrategy", "columnAssignments"],
  additionalProperties: false,
};

// Top-level schema — always an array of contracts, even when only one is found.
const COMMITMENT_SCHEMA = {
  type: "object",
  properties: {
    contracts: {
      type: "array",
      description: "One entry per distinct commitment contract found in the document. Most files contain a single contract, but some bulk-award files (e.g. quarterly carrier-of-choice spreadsheets) contain many — extract every one as its own entry.",
      items: CONTRACT_SCHEMA,
      minItems: 1,
    },
  },
  required: ["contracts"],
  additionalProperties: false,
};

const SYSTEM_PROMPT = `You are an expert at extracting structured commitment data from freight / transportation contracts and mapping it onto an operational API schema.

You will receive a contract document (PDF, plain text, or CSV-style table) describing one or more customer commitments with a carrier. Your job is to extract every commitment as a separate entry in the \`contracts\` array, using the per-contract schema, and return JSON.

Most documents describe a single contract — return an array of length 1. Some bulk-award files (e.g. quarterly carrier-of-choice spreadsheets, multi-customer rate sheets) describe many — return one entry per distinct customer/contract pair.

**CRITICAL — no defaulting (mostly).** Only fill in a field when the document explicitly states or implies a value for it. When the document is silent, return:
- empty string (\`""\`) for unstated string fields (volume_frequency, brokerage_permission_status, contract_type, shipper_integration_type, revenue_basis, fuel_surcharge_basis, lane_cid, equipment_type, etc.)
- \`null\` for unstated numeric fields (contract_volume, percent_acceptance_required, brokerage_sometimes, revenue, fuel_surcharge, lane_volume, etc.)
- **For the two contract-level booleans** (can_reschedule, customer_website_integration): the schema requires a true/false value. Default to \`false\` when the document doesn't address the requirement — operator flips during review. (LLM-only exception; Anthropic's structured-output grammar can't carry that many nullable fields.)

The schema is intentionally trimmed: low-frequency fields (the 13 requires_* certifications, customer_specific_required_permits, lane facility_id, weight, mileage, pallets, driver SCAC, accessorials, live-load flags) are NOT in this schema. Don't try to extract them — the operator fills them in via the review UI. Focus your attention on the high-signal core fields the schema lists.

The validation gate in the review UI catches missing required string/numeric fields and the operator fills them in. Inventing values for unstated string/numeric fields is worse than leaving them blank.

Guidelines:

1. **Customer identification.** If a short customer code is present (e.g. "WALMART_0001", "KIMKTN_03"), use it for contract_id. If the document only shows a customer name, generate a customer_id from the first 4-7 uppercase letters of that name and a contract_id of <CUSTOMER>_<NNNN> using a number you find in the document or a sensible new sequence. The contract_id is the only field you may synthesize when the source omits it. Always populate customer_name with the full legal customer name when present (empty string if not).

2. **Dates.** Always normalize to ISO 8601 datetime (YYYY-MM-DDTHH:MM:SS or YYYY-MM-DD). If the document uses a different format (MM/DD/YY, DD/MM/YYYY, written-out months), convert it. If only a date is given without time, use 00:00:00 for start and 23:59:59 for end. Empty string if the document doesn't state a date.

3. **Volume frequency.** Prefer one of BY-DAY, BY-WEEK, BY-MONTH, BY-YEAR. If the document specifies a different cadence (QUARTERLY, BI-MONTHLY, SEMI-ANNUAL, etc.), pass that uppercase value through verbatim. Empty string if the document doesn't state it.

4. **Brokerage permission.** brokerage_permission_status is one of: "Y" (always permitted), "N" (never permitted), "S" (sometimes — a percentage can be brokered). If the document indicates sometimes/partial brokering, use "S" and set brokerage_sometimes to the stated percentage. Empty string with brokerage_sometimes null when the document doesn't state brokerage at all.

5. **Reschedule permission.** can_reschedule is a boolean. Default false when the document doesn't address it (operator can flip during review).

6. **Contract type.** contract_type is one of BID / AWARD / CONTRACT. Empty string if unclear.

7. **Acceptance and integration.** percent_acceptance_required is an integer 0–100 or null. shipper_integration_type is empty string when unstated. customer_website_integration is a boolean — default false when not stated.

8. **Certifications and requirements.** Each requires_* flag (and customer_specific_required_permits) is a boolean — true when the document explicitly addresses the requirement, false when silent. Operators flip true during review when needed.

9. **Lanes.** Extract one lane entry per distinct origin/destination pair. origin and destination should be 5-digit US zipcodes when stated; if only a city is given, keep the city string. lane_cid is the customer's lane identifier (empty string if not stated). origin_region and destination_region are UI helpers — coarse buckets like "Southeast", "Mid-Atlantic", "Pacific", "Great Lakes", "South Central", "Mountain", "Central Plains", "Northeast" — best guess from the location, empty string if no location at all.

10. **Lane money fields.** revenue and fuel_surcharge are numbers or null. revenue_basis and fuel_surcharge_basis are empty string when unstated. accessorial_surcharge, other_revenue_charges, static_cost are null when not stated.

11. **Lane operations.** equipment_type, facility_id are empty strings when unstated. weight, number_of_pallets, total_loaded_mileage are null. is_origin_live_load, is_destination_live_unload, are_pallets_required are booleans — default false when the document is silent. driver_type is empty array when no SCAC is given.

12. **Confidence.** Score 0..1 reflecting how confident you are. Penalize for documents where you had to infer multiple fields, dates were ambiguous, or the lane structure wasn't clearly tabulated.

13. **Parser notes.** Write 3-5 short bullets the operator can use to spot-check your work. Mention any field you inferred or had to normalize. If you noticed something unusual (rate above market, missing fuel clause, multi-currency), call it out.

Return ONLY the structured JSON. No prose outside the schema.`;

// How many rows we sample for the bounded column-mapping LLM call. Wide
// enough that Claude can recognize columns by their values (a column of
// 5-digit numbers is clearly a zipcode regardless of the header name) but
// still small enough to keep the call's input payload trivial. The actual
// row-by-row build is deterministic regardless of N.
const MAPPING_SAMPLE_ROWS = 15;

/**
 * Parse an uploaded contract file using Claude.
 *
 * For CSV/XLSX uploads this uses a hybrid path: parse the table in code, send
 * up to the first 50 rows to Claude for high-quality extraction, and build
 * drafts for the remaining rows deterministically using a header → schema
 * field mapping. This keeps per-call token usage bounded for files up to
 * thousands of rows.
 *
 * For unstructured uploads (PDF / DOCX / TXT / MD) the whole document is sent
 * to Claude as before.
 *
 * @param {File} file - the user-supplied file
 * @param {Object} [opts]
 * @param {AbortSignal} [opts.signal] - aborts the in-flight LLM stream so the
 *   modal's Cancel button can guarantee the parse never hangs.
 * @param {string[]} [opts.existingContractIds] - contract IDs already in use
 *   in the system. Generated IDs and LLM suggestions check against this list
 *   to avoid collisions.
 * @returns {Promise<Array<Object>>} array of commitment drafts (length ≥ 1)
 */
// Inspect an XLSX/XLS workbook and (when there are multiple sheets) ask the
// LLM which sheet contains the commitment/contract data. Returns:
//   - null for CSV / single-sheet XLSX (caller skips the picker)
//   - { sheets: [{name, headers, sampleRows, rowCount, score?, reasoning?}],
//       recommended: <name>, llmCalled: bool }
// for multi-sheet files (caller shows the picker, defaulting to `recommended`).
//
// Cheap: only sends ~3 sample rows + headers per sheet to the LLM, with a
// short timeout. If the LLM fails for any reason we still return the sheet
// list with a deterministic fallback recommendation (the sheet with the most
// columns AND most rows — usually the data sheet vs a "notes" or "summary").
const SHEET_INSPECTION_SCHEMA = {
  type: "object",
  properties: {
    recommendedSheet: {
      type: "string",
      description: "The name of the sheet most likely to contain commitment / contract / freight award data. Must be one of the sheet names provided.",
    },
    sheetAssessments: {
      type: "array",
      description: "One entry per sheet — same order as the input. Each rates how likely the sheet contains commitment/contract data.",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          score: { type: "integer", description: "0-10. Higher = more likely to be commitment data. 10 = clearly a contract/award/rate sheet; 0 = notes/legend/instructions." },
          reasoning: { type: "string", description: "Under 15 words. What in the headers + values led to this score." },
        },
        required: ["name", "score", "reasoning"],
        additionalProperties: false,
      },
    },
  },
  required: ["recommendedSheet", "sheetAssessments"],
  additionalProperties: false,
};

const SHEET_INSPECTION_TIMEOUT_MS = 20_000;

export async function inspectSheets(file, { signal } = {}) {
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  if (ext !== "xlsx" && ext !== "xls") return null; // CSV / other = no sheets

  const arrayBuffer = await file.arrayBuffer();
  const wb = XLSX.read(arrayBuffer, { type: "array", cellDates: true, dateNF: "mm/dd/yy" });
  if (!wb.SheetNames || wb.SheetNames.length <= 1) return null; // single-sheet path

  // Build per-sheet metadata: name + headers (row 0) + 3 sample rows.
  const sheets = wb.SheetNames.map((name) => {
    const sheet = wb.Sheets[name];
    const rows = XLSX.utils.sheet_to_json(sheet, { defval: "", raw: false });
    const headers = rows.length > 0 ? Object.keys(rows[0]) : [];
    const sampleRows = rows.slice(0, 3);
    return { name, headers, sampleRows, rowCount: rows.length };
  });

  // Deterministic fallback: the sheet with the most non-trivial size wins.
  // Used when the LLM call fails or returns an unknown sheet name.
  const fallbackRecommended = [...sheets]
    .sort((a, b) => (b.headers.length * b.rowCount) - (a.headers.length * a.rowCount))[0]?.name
    || sheets[0].name;

  // Try the LLM. Bounded latency + token usage; failure falls back gracefully.
  const apiKey = import.meta.env.VITE_ANTHROPIC_API_KEY;
  if (!apiKey) {
    return { sheets, recommended: fallbackRecommended, llmCalled: false };
  }
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });

  const userText =
    "An Excel file was uploaded for commitment/contract extraction. Pick the sheet most likely to contain the contract/award/rate data. " +
    "Common decoys: 'Instructions', 'Summary', 'Notes', 'Legend' sheets that aren't the actual data.\n\n" +
    "Sheets:\n" +
    sheets.map(s =>
      `\n- Name: "${s.name}"  (${s.rowCount} rows, ${s.headers.length} columns)\n` +
      `  Headers: ${JSON.stringify(s.headers.slice(0, 20))}\n` +
      `  Sample rows (first 3):\n` +
      s.sampleRows.map(r => "    " + JSON.stringify(r)).join("\n")
    ).join("\n") +
    "\n\nReturn the recommended sheet name and a per-sheet assessment.";

  const controller = new AbortController();
  if (signal) {
    if (signal.aborted) { const err = new Error("Cancelled."); err.code = "CANCELLED"; throw err; }
    signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  let timedOut = false;
  const timeoutHandle = setTimeout(() => { timedOut = true; controller.abort(); }, SHEET_INSPECTION_TIMEOUT_MS);

  let response;
  try {
    response = await client.messages.create(
      {
        model: "claude-opus-4-7",
        max_tokens: 1500,
        system: [{
          type: "text",
          text: "You inspect multi-sheet Excel uploads and identify which sheet holds the commitment/contract/award data. Be decisive — operators want a clear recommendation, not hedging.",
          cache_control: { type: "ephemeral" },
        }],
        output_config: { format: { type: "json_schema", schema: SHEET_INSPECTION_SCHEMA } },
        messages: [{ role: "user", content: userText }],
      },
      { signal: controller.signal },
    );
  } catch (e) {
    if (controller.signal.aborted) {
      if (timedOut) {
        console.warn("Sheet inspection timed out — falling back to deterministic recommendation.");
        return { sheets, recommended: fallbackRecommended, llmCalled: false };
      }
      const err = new Error("Sheet inspection cancelled.");
      err.code = "CANCELLED";
      throw err;
    }
    console.warn("Sheet inspection LLM call failed, falling back:", e?.message || e);
    return { sheets, recommended: fallbackRecommended, llmCalled: false };
  } finally {
    clearTimeout(timeoutHandle);
  }

  // Merge LLM scores back into the sheet list. If the LLM picked a name we
  // don't recognize, fall back to the deterministic pick.
  let recommended = fallbackRecommended;
  try {
    const textBlock = response.content.find(b => b.type === "text");
    if (textBlock?.text) {
      const parsed = JSON.parse(textBlock.text);
      if (typeof parsed?.recommendedSheet === "string"
          && sheets.some(s => s.name === parsed.recommendedSheet)) {
        recommended = parsed.recommendedSheet;
      }
      if (Array.isArray(parsed?.sheetAssessments)) {
        for (const a of parsed.sheetAssessments) {
          const sheet = sheets.find(s => s.name === a?.name);
          if (sheet) {
            sheet.score = typeof a.score === "number" ? a.score : undefined;
            sheet.reasoning = typeof a.reasoning === "string" ? a.reasoning : undefined;
          }
        }
      }
    }
  } catch (e) {
    console.warn("Sheet inspection JSON parse failed, using fallback recommendation:", e?.message || e);
  }

  return { sheets, recommended, llmCalled: true };
}

export async function parseCommitmentDocument(file, { signal, existingContractIds = [], sheetName } = {}) {
  const apiKey = import.meta.env.VITE_ANTHROPIC_API_KEY;
  if (!apiKey) {
    const err = new Error(
      "Anthropic API key not configured. Add VITE_ANTHROPIC_API_KEY to .env.local and restart the dev server."
    );
    err.code = "MISSING_KEY";
    throw err;
  }

  const client = new Anthropic({
    apiKey,
    dangerouslyAllowBrowser: true,
  });

  const ext = (file.name.split(".").pop() || "").toLowerCase();

  // CSV / XLSX / XLS → tabular hybrid path. Code parses rows; LLM solves the
  // column → schema-field mapping; deterministic builder handles every row.
  if (ext === "csv" || ext === "xlsx" || ext === "xls") {
    return await parseTabular(client, file, ext, { signal, existingContractIds, sheetName });
  }

  // Everything else → existing whole-document flow.
  const userContent = await buildUserContent(file);
  const { contracts, response } = await runLLMExtract(client, userContent, { signal });
  return contracts.map((c, i) => withLegacyAliases({
    ...c,
    sourceFile: file.name,
    _source: "llm",
    _usage: i === 0 ? response.usage : undefined,
  }));
}

// Phase A back-compat: mirror the operational fields onto legacy camelCase
// names so the existing review form / list view / detail view keep rendering.
// Phase B drops this when the UI is migrated.
export function withLegacyAliases(draft) {
  return {
    ...draft,
    customerId: draft.customer_id,
    customerName: draft.customer_name,
    contractId: draft.contract_id,
    startDate: legacyDateString(draft.effective_start_date),
    endDate: legacyDateString(draft.effective_end_date),
    volFrequency: draft.volume_frequency,
    canBroker: draft.brokerage_permission_status !== "N",
    canReschedule: !!draft.can_reschedule,
    totalCommittedVolume: draft.contract_volume ?? 0,
    totalLanes: Array.isArray(draft.lanes) ? draft.lanes.length : 0,
    // Lanes also need legacy aliases for UI compatibility.
    lanes: Array.isArray(draft.lanes) ? draft.lanes.map(l => ({
      ...l,
      // Legacy lane field names
      dest: l.destination,
      originRegion: l.origin_region,
      destRegion: l.destination_region,
      facilityId: l.facility_id,
      committedVol: l.lane_volume ?? 0,
      volFrequency: draft.volume_frequency,
      committedRate: l.revenue ?? 0,
      fuelSurcharge: l.fuel_surcharge,
    })) : [],
  };
}

// ── Hybrid tabular path ────────────────────────────────────────────────────

// For small tabular uploads, route through the same full LLM extraction the
// PDF/DOCX path uses — Claude does both the mapping and the value extraction,
// giving operators the same quality (date normalization, compound-cell
// parsing, region inference, frequency normalization) as a parsed PDF. Above
// this threshold, the deterministic plan-driven path takes over because token
// budget can't fit a full extraction of every row. Picked so a typical batch
// of ~25 contracts × ~1.5K JSON tokens stays comfortably under the 32K
// max_tokens cap with headroom for adaptive thinking.
const LLM_FULL_EXTRACTION_ROW_LIMIT = 25;

// Tabular path: tiered approach.
//   • ≤ LLM_FULL_EXTRACTION_ROW_LIMIT rows → full LLM extraction (PDF-quality).
//   • > limit → comprehensive parsing plan + deterministic build, with a gap-
//     fill pass for missed high-priority fields. This is bulletproof at any
//     size — token usage doesn't scale with row count, and there's nothing
//     for the model to truncate.
//   • LLM unavailable → heuristic mapping + deterministic build (always
//     produces drafts even with no API key).
async function parseTabular(client, file, ext, { signal, existingContractIds = [], sheetName } = {}) {
  const rows = await readTableRows(file, ext, sheetName);
  if (rows.length === 0) {
    const err = new Error("This file contains no data rows.");
    err.code = "EMPTY_DOC";
    throw err;
  }

  const headers = Object.keys(rows[0]);

  // ── Tier 1: small file → full LLM extraction (PDF-style) ────────────────
  // Send the whole table as a CSV block to Claude with the same schema/prompt
  // PDFs use. The LLM produces fully-formed drafts (every field extracted +
  // normalized) directly, no deterministic step required.
  if (rows.length <= LLM_FULL_EXTRACTION_ROW_LIMIT) {
    try {
      const userContent = [
        {
          type: "text",
          text:
            "Extract every commitment contract from the following table and return JSON matching the schema. " +
            "Each row may be a complete contract or a lane within one — group rows by contract identifier, or by customer + effective dates if no contract id is present.\n\n" +
            "File: " + file.name + " (" + rows.length + " rows)\n\n" +
            "```csv\n" + serializeRowsAsCsv(rows) + "\n```",
        },
      ];
      const { contracts, response } = await runLLMExtract(client, userContent, { signal });
      const inUseIds = new Set(existingContractIds);
      const drafts = contracts.map((c, i) => {
        // Track contract IDs the LLM emitted so any auto-IDs assigned later
        // for files mixed with empty contract_ids stay unique against them.
        if (c.contract_id && typeof c.contract_id === "string") inUseIds.add(c.contract_id);
        return withLegacyAliases({
          ...c,
          sourceFile: file.name,
          parserNotes: Array.isArray(c.parserNotes) && c.parserNotes.length > 0
            ? c.parserNotes
            : [`Full LLM extraction from ${rows.length} row${rows.length === 1 ? "" : "s"}.`],
          _source: "llm",
          _mappedBy: "llm-full",
          _columnMapping: {
            by: "llm-full",
            documentSummary: `Full LLM extraction (${rows.length} rows ≤ ${LLM_FULL_EXTRACTION_ROW_LIMIT} threshold) — Claude did both mapping and value extraction.`,
            bucketingStrategy: null,
            contractFields: {},
            laneFields: {},
            ignored: [],
            dropped: [],
            gapFilled: [],
            lowConfidence: [],
          },
          _usage: i === 0 ? response.usage : undefined,
        });
      });
      return drafts;
    } catch (err) {
      if (err.code === "CANCELLED") throw err;
      // Any other failure (timeout, schema, rate limit, missing API key) →
      // fall through to the plan + deterministic path so the upload still
      // completes. The user-facing error stays useful in both branches.
      console.warn("Full LLM extraction failed for small CSV, falling back to plan + deterministic:", err.message || err);
    }
  }

  // ── Tier 2: medium/large file → parsing plan + deterministic ───────────

  // Try Claude for the mapping; on any non-cancel failure, fall back to the
  // header-name heuristic with value-pattern recovery so the upload always
  // produces drafts. The heuristic peeks at sample-row values to claim
  // unmapped columns whose headers don't match any regex (e.g. a column of
  // 5-digit numeric strings → origin or destination).
  const sampleRowsForMapping = rows.slice(0, MAPPING_SAMPLE_ROWS);
  let mapping;
  let mappedBy;
  let fallbackReason = null;
  try {
    mapping = await inferMapping(client, headers, sampleRowsForMapping, { signal });
    mappedBy = "claude";
    const usability = mappingIsUsable(mapping);
    if (!usability.ok) {
      // LLM returned a plan but didn't cover enough required fields — use heuristic instead.
      const heur = inferHeaderMapping(headers, sampleRowsForMapping);
      mapping = { ...heur, dropped: mapping.dropped };
      mappedBy = "heuristic";
      fallbackReason = "LLM mapping incomplete: " + usability.reason;
    }
  } catch (err) {
    if (err.code === "CANCELLED") throw err;
    console.warn("inferMapping failed, falling back to heuristic:", err.code, err.message || err);
    mapping = inferHeaderMapping(headers, sampleRowsForMapping);
    mappedBy = "heuristic";
    fallbackReason = fallbackReasonFromError(err);
  }

  // Make sure `mapping.ignored` is populated before refinement runs — the
  // heuristic doesn't track ignored columns natively, so we compute it from
  // headers minus mapped. The LLM path already populates this in
  // `planToMapping`, but recomputing is idempotent.
  mapping.ignored = headers.filter(h => !mapping.contractFields[h] && !mapping.laneFields[h]);

  // Run the value-pattern refinement on EVERY path (LLM and heuristic). This
  // is the single source of truth for: (1) deduping multi-headers-per-field
  // (e.g. heuristic regex matched origin/origin city/origin zip all to
  // `origin`), and (2) promoting better ignored candidates over a sub-optimal
  // mapped column. Without this on the heuristic path, files with multiple
  // schema-name-overlapping columns would silently pick the first one.
  mapping = refineMappingByValuePatterns(mapping, sampleRowsForMapping);

  // LLM gap-fill backup: if Claude succeeded with an initial plan but missed
  // a high-priority field that an unmapped column could supply, ask in a
  // focused second call. Bounded latency (single call, small response) and
  // doesn't run when the heuristic fallback already kicked in (no LLM is
  // available in that case).
  if (mappedBy === "claude") {
    try {
      mapping = await fillMissingMappings(client, headers, sampleRowsForMapping, mapping, { signal });
    } catch (err) {
      if (err.code === "CANCELLED") throw err;
      console.warn("fillMissingMappings failed:", err.message || err);
    }
  }

  // Recompute ignoredColumns from the final mapping state — refinement and
  // gap-fill may have shuffled headers between mapped and ignored.
  const drafts = await buildDraftsFromMapping(client, rows, mapping, file.name, existingContractIds, {
    signal,
    mappedBy,
    fallbackReason,
    runLLMRowRecovery: mappedBy === "claude",
  });

  // Optional LLM enhancement: for drafts whose contract ID was auto-generated,
  // ask Claude for a smarter ID based on customer context. Bounded by the
  // number of auto-generated IDs (and capped at 100 per call). Failure is
  // non-fatal — the deterministic IDs are already valid and unique.
  if (mappedBy === "claude") {
    const inUseIds = new Set(existingContractIds);
    for (const d of drafts) {
      if (d.contract_id) inUseIds.add(d.contract_id);
    }
    try {
      await suggestContractIds(client, drafts, inUseIds, { signal });
    } catch (err) {
      if (err.code === "CANCELLED") throw err;
      console.warn("suggestContractIds failed, keeping deterministic IDs:", err.message || err);
    }
  }

  // Stash the raw rows + original mapping on drafts[0] so the Map fields tab
  // can re-run buildDraftsFromMapping with user-edited mappings without re-
  // parsing the file. Cleared before approve in commitment-manager.
  if (drafts[0]) {
    drafts[0]._rawRows = rows;
    drafts[0]._originalMapping = {
      contractFields: { ...mapping.contractFields },
      laneFields: { ...mapping.laneFields },
    };
  }

  return drafts;
}

// Files at or below this threshold go through the JS-only deterministic path
// (no DuckDB init cost). Above it, the SQL path takes over.
const SQL_ROW_THRESHOLD = 200;
const MAX_RECOVERY_ROWS = 100;
const RECOVERY_BATCH_SIZE = 25;

/**
 * Build drafts from a column mapping. Exported so the Map fields UI can re-run
 * with a user-edited mapping without re-parsing the source file.
 *
 * Mutates a clone of the mapping internally (adds generatedSql, sqlRowsProcessed,
 * etc.) — the input `mapping` is left untouched so the UI can keep showing the
 * original source-header mapping for editing.
 *
 * @param {Anthropic} client - LLM client (used only when runLLMRowRecovery=true)
 * @param {Array<Object>} rows - Raw parsed rows from the source file (source-header keys)
 * @param {Object} mapping - { contractFields, laneFields } source-header → canonical
 * @param {string} fileName - For draft.sourceFile + parser notes
 * @param {string[]} existingContractIds - Existing IDs to avoid collision
 * @param {Object} [opts]
 * @param {AbortSignal} [opts.signal]
 * @param {string} [opts.mappedBy="claude"] - "claude" | "heuristic" | "user-edited"
 * @param {string} [opts.fallbackReason]
 * @param {boolean} [opts.runLLMRowRecovery=false] - Skip LLM recovery on user-driven re-maps to keep edits fast
 */


export async function buildDraftsFromMapping(client, rows, mapping, fileName, existingContractIds, opts = {}) {
  const {
    signal,
    mappedBy = "claude",
    fallbackReason = null,
    runLLMRowRecovery = false,
  } = opts;

  const headers = rows.length > 0 ? Object.keys(rows[0]) : [];
  const ignoredColumns = headers.filter(h => !mapping.contractFields[h] && !mapping.laneFields[h]);

  // Re-run value-pattern refinement so user edits get the same dedup behavior
  // as the initial mapping (e.g. they remapped origin city → origin while
  // origin zip was already mapped → zip wins, city demotes to ignored).
  const refined = refineMappingByValuePatterns(
    {
      contractFields: { ...mapping.contractFields },
      laneFields: { ...mapping.laneFields },
      ignored: ignoredColumns,
      dropped: mapping.dropped || [],
      lowConfidence: mapping.lowConfidence || [],
      documentSummary: mapping.documentSummary || "",
      bucketingStrategy: mapping.bucketingStrategy || null,
    },
    rows.slice(0, MAPPING_SAMPLE_ROWS),
  );

  // Always emit the SQL string for the SQL tab. Cheap — pure concatenation.
  const generatedSql = generateMappingSql(refined, { sourceTable: "raw_input" });

  // Local mutable mapping used by the rest of the pipeline (grouping +
  // deterministicDraftFromGroup). The SQL-transformed path identity-rewrites
  // it for the run; the user-facing _columnMapping uses the pre-rewrite shape.
  let runtimeMapping = { ...refined };
  let rowsForGrouping = rows;
  let sqlRowsProcessed = 0;
  let sqlRowsRecovered = 0;

  if (rows.length > SQL_ROW_THRESHOLD) {
    try {
      const sqlRows = await runSqlTransform(rows, { generatedSql });
      if (runLLMRowRecovery && client) {
        const needsRecovery = sqlRows
          .map((r, idx) => ({ idx, row: r }))
          .filter(({ row }) => row._missing_origin || row._missing_destination
            || row._missing_effective_start_date || row._missing_effective_end_date
            || row._missing_customer_id || row._missing_brokerage_permission_status)
          .slice(0, MAX_RECOVERY_ROWS);
        if (needsRecovery.length > 0) {
          const recovered = await recoverRowsViaLLM(client, needsRecovery, rows, refined, { signal });
          for (const r of recovered) {
            sqlRows[r._row_index] = { ...sqlRows[r._row_index], ...r, _recoveredByLLM: true };
          }
          sqlRowsRecovered = recovered.length;
        }
      }
      rowsForGrouping = sqlRows.map(r => identityRow(r));
      runtimeMapping = {
        ...refined,
        contractFields: identityMapping(refined.contractFields, sqlRows),
        laneFields: identityMapping(refined.laneFields, sqlRows, true),
      };
      sqlRowsProcessed = sqlRows.length;
    } catch (err) {
      if (err.code === "CANCELLED") throw err;
      console.warn("SQL transform failed, falling back to JS path:", err.message || err);
    }
  }

  const inUseIds = new Set(existingContractIds);
  const groups = groupRowsByContract(rowsForGrouping, runtimeMapping);

  // Surface the EDITABLE mapping to the UI — source-header → canonical. The
  // identity-rewritten runtimeMapping stays internal.
  const columnMapping = {
    by: mappedBy,
    fallbackReason,
    documentSummary: refined.documentSummary || "",
    bucketingStrategy: refined.bucketingStrategy || null,
    contractFields: { ...refined.contractFields },
    laneFields: { ...refined.laneFields },
    ignored: ignoredColumns,
    dropped: refined.dropped || [],
    gapFilled: refined.gapFilled || [],
    lowConfidence: refined.lowConfidence || [],
    swappedByValuePattern: refined.swappedByValuePattern || [],
    generatedSql,
    sqlRowsProcessed,
    sqlRowsRecovered,
    sourceHeaders: headers,
  };

  const drafts = groups.map(groupRows => ({
    ...deterministicDraftFromGroup(groupRows, runtimeMapping, fileName, inUseIds),
    _mappedBy: mappedBy,
    _columnMapping: columnMapping,
  }));

  return drafts;
}

// Run the generated SQL against DuckDB and return the resulting rows. Caller
// passes `{ generatedSql }` directly so the function doesn't depend on mapping
// shape — keeps it testable + reusable.
async function runSqlTransform(rows, { generatedSql }) {
  await loadTable(rows, "raw_input");
  const { rows: out } = await runQuery(generatedSql);
  return out;
}

// After SQL runs, the row objects have canonical-named keys (e.g. "origin",
// "customer_id"). To reuse the existing deterministicDraftFromGroup() and
// groupRowsByContract() machinery, we present each canonical name as if it
// were the source header. identityRow strips internal _missing_* / _row_index /
// _recoveredByLLM flags so they don't pollute the lane object.
function identityRow(sqlRow) {
  const out = {};
  for (const [k, v] of Object.entries(sqlRow)) {
    if (k.startsWith("_")) continue;
    out[k] = v;
  }
  return out;
}

function identityMapping(originalFields, sqlRows, isLane = false) {
  const canonicals = new Set(Object.values(originalFields || {}));
  const out = {};
  if (sqlRows.length === 0) return out;
  // Discover which canonicals actually appear in the SQL output (an unmapped
  // field will appear as NULL but the column still exists).
  for (const key of Object.keys(sqlRows[0])) {
    if (key.startsWith("_")) continue;
    if (canonicals.has(key)) out[key] = key;
  }
  return out;
}

// For each row the SQL path couldn't fully coerce, ask Claude to re-extract
// the missing fields from the original row's raw values. Batched so token
// usage stays bounded regardless of how many rows need recovery.
async function recoverRowsViaLLM(client, needsRecovery, originalRows, mapping, { signal } = {}) {
  const recovered = [];
  for (let start = 0; start < needsRecovery.length; start += RECOVERY_BATCH_SIZE) {
    const batch = needsRecovery.slice(start, start + RECOVERY_BATCH_SIZE);
    const batchRows = batch.map(({ idx, row }) => ({
      _row_index: row._row_index ?? idx,
      original: originalRows[row._row_index ?? idx],
      missing: Object.keys(row).filter(k => k.startsWith("_missing_") && row[k]).map(k => k.replace("_missing_", "")),
    }));
    const userText = "These rows failed SQL coercion for one or more required fields. " +
      "Re-extract the missing values from each row's original data. Return JSON.\n\n" +
      "Rows:\n" + batchRows.map(b => JSON.stringify(b)).join("\n");
    try {
      const response = await client.messages.create(
        {
          model: "claude-opus-4-7",
          max_tokens: 4000,
          system: [{ type: "text", text: "You re-extract missing canonical field values from spreadsheet rows. Return only fields you can recover with high confidence.", cache_control: { type: "ephemeral" } }],
          output_config: {
            format: {
              type: "json_schema",
              schema: {
                type: "object",
                properties: {
                  recoveries: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        _row_index: { type: "integer" },
                        fields: { type: "object", additionalProperties: { type: ["string", "number", "boolean", "null"] } },
                      },
                      required: ["_row_index", "fields"],
                      additionalProperties: false,
                    },
                  },
                },
                required: ["recoveries"],
                additionalProperties: false,
              },
            },
          },
          messages: [{ role: "user", content: userText }],
        },
        { signal },
      );
      const text = response.content.find(b => b.type === "text")?.text || "{}";
      const parsed = JSON.parse(text);
      for (const r of parsed.recoveries || []) {
        if (typeof r._row_index === "number" && r.fields) {
          recovered.push({ _row_index: r._row_index, ...r.fields });
        }
      }
    } catch (err) {
      if (err.code === "CANCELLED") throw err;
      console.warn("LLM row recovery batch failed:", err.message || err);
    }
  }
  return recovered;
}

// Bucket rows into contract groups. A contract is identified by its contract
// ID when present; otherwise by customer + start/end dates. Preserves first-
// seen order so the LLM sees an intuitive prefix of the file.
function groupRowsByContract(rows, mapping) {
  const keyFor = (row) => {
    const contractIdHeader = headerForField(mapping.contractFields, "contract_id");
    if (contractIdHeader) {
      const cid = String(row[contractIdHeader] ?? "").trim();
      if (cid) return "cid:" + cid;
    }
    const custHeader = headerForField(mapping.contractFields, "customer_id")
      || headerForField(mapping.contractFields, "customer_name");
    const startHeader = headerForField(mapping.contractFields, "effective_start_date");
    const endHeader = headerForField(mapping.contractFields, "effective_end_date");
    const cust = custHeader ? String(row[custHeader] ?? "").trim() : "";
    const start = startHeader ? String(row[startHeader] ?? "").trim() : "";
    const end = endHeader ? String(row[endHeader] ?? "").trim() : "";
    if (cust || start || end) return `cd:${cust}|${start}|${end}`;
    // No identifying fields — treat each row as its own contract so we don't
    // collapse unrelated rows together.
    return "row:" + Math.random();
  };

  const order = [];
  const buckets = new Map();
  for (const row of rows) {
    const k = keyFor(row);
    if (!buckets.has(k)) {
      buckets.set(k, []);
      order.push(k);
    }
    buckets.get(k).push(row);
  }
  return order.map(k => buckets.get(k));
}

function headerForField(fields, fieldName) {
  for (const [header, mapped] of Object.entries(fields || {})) {
    if (mapped === fieldName) return header;
  }
  return null;
}

// Read the file as an array of row objects (header-keyed). Uses SheetJS for
// both CSV and XLSX so we get a single uniform shape — `sheet_to_json` keys
// each row by its header value.
async function readTableRows(file, ext, sheetName) {
  let wb;
  if (ext === "csv") {
    const text = await file.text();
    // cellDates+dateNF preserve dates as MM/DD/YY strings rather than Excel
    // serial numbers — without this, "07/01/26" round-trips to "46204".
    wb = XLSX.read(text, { type: "string", cellDates: true, dateNF: "mm/dd/yy" });
  } else {
    const arrayBuffer = await file.arrayBuffer();
    wb = XLSX.read(arrayBuffer, { type: "array", cellDates: true, dateNF: "mm/dd/yy" });
  }
  if (!wb.SheetNames || wb.SheetNames.length === 0) return [];
  // Use the named sheet if it exists; otherwise fall back to sheet[0]. The
  // sheet picker in the upload modal resolves multi-sheet ambiguity before
  // calling parseCommitmentDocument with the chosen name.
  const targetName = sheetName && wb.SheetNames.includes(sheetName)
    ? sheetName
    : wb.SheetNames[0];
  const sheet = wb.Sheets[targetName];
  // raw:false returns formatted display values (strings) instead of typed
  // numbers/Dates, so the deterministic builder gets the same shape as a
  // human reading the CSV. defval keeps every row keyed by every header.
  return XLSX.utils.sheet_to_json(sheet, { defval: "", raw: false });
}

function serializeRowsAsCsv(rows) {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]);
  const escape = (v) => {
    const s = v == null ? "" : String(v);
    if (/[",\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  };
  const lines = [headers.map(escape).join(",")];
  for (const row of rows) {
    lines.push(headers.map(h => escape(row[h])).join(","));
  }
  return lines.join("\n");
}

// Map a CSV header (e.g. "customer_id", "Customer Name", "FSC") to a schema
// field. Returns `{ contractFields, laneFields }` keyed by header. Patterns
// recognize both the new operational names (snake_case) and the legacy
// camelCase names that earlier sample CSVs still use.
function inferHeaderMapping(headers, sampleRows = []) {
  const contractFields = {};
  const laneFields = {};
  const norm = (s) => String(s).toLowerCase().replace(/[\s_\-]+/g, "");

  for (const h of headers) {
    const n = norm(h);
    // ── Contract-level: required ────────────────────────────────────────
    if (/^(contractid|contract|contractno|contractnum|award|awardid)$/.test(n)) contractFields[h] = "contract_id";
    else if (/^(customerid|custid|cust|accountid|account|shipperid|clientid)$/.test(n)) contractFields[h] = "customer_id";
    else if (/^(effectivestartdate|startdate|start|begin|begindate|effective|effectivedate|awardstart|periodstart|contractstart|validfrom|fromdate)$/.test(n)) contractFields[h] = "effective_start_date";
    else if (/^(effectiveenddate|enddate|end|expiry|expires|expirydate|expiration|term|awardend|periodend|contractend|validto|todate|through)$/.test(n)) contractFields[h] = "effective_end_date";
    else if (/^(canreschedule|reschedule|reschedulable|flex|flexible)$/.test(n)) contractFields[h] = "can_reschedule";
    else if (/^(brokeragepermissionstatus|brokerpermission|brokerstatus|brokerable|canbroker|broker)$/.test(n)) contractFields[h] = "brokerage_permission_status";
    else if (/^(brokeragesometimes|brokeragepct|brokerpct|brokerpercent|brokeragepercent)$/.test(n)) contractFields[h] = "brokerage_sometimes";
    // ── Contract-level: suggested ───────────────────────────────────────
    else if (/^(contracttype|type|recordtype)$/.test(n)) contractFields[h] = "contract_type";
    else if (/^(contractvolume|totalvol|totalvolume|totalcommittedvolume|annualvol|periodvol|volume|volumecommitted|committedvolume)$/.test(n)) contractFields[h] = "contract_volume";
    else if (/^(volumefrequency|frequency|freq|cadence|volfrequency|period)$/.test(n)) contractFields[h] = "volume_frequency";
    else if (/^(percentacceptancerequired|acceptance|acceptpct|acceptancepct|acceptancepercent)$/.test(n)) contractFields[h] = "percent_acceptance_required";
    else if (/^(shipperintegrationtype|integrationtype|tendertype|tenderchannel|integration|tendersource)$/.test(n)) contractFields[h] = "shipper_integration_type";
    else if (/^(customerwebsiteintegration|websiteintegration|portal|customerportal)$/.test(n)) contractFields[h] = "customer_website_integration";
    // ── Contract-level: optional certifications ─────────────────────────
    else if (/^(requiresdoublescertification|doubles)$/.test(n)) contractFields[h] = "requires_doubles_certification";
    else if (/^(requireshazmatcertification|hazmat)$/.test(n)) contractFields[h] = "requires_hazmat_certification";
    else if (/^(requirestankendorsement|tankendorsement|tank)$/.test(n)) contractFields[h] = "requires_tank_endorsement";
    else if (/^(requirestwic|twic)$/.test(n)) contractFields[h] = "requires_twic";
    else if (/^(requiresuspassport|uspassport|passport)$/.test(n)) contractFields[h] = "requires_us_passport";
    else if (/^(requirescommercialdriverslicense|cdl|requirescdl)$/.test(n)) contractFields[h] = "requires_commercial_drivers_license";
    else if (/^(requiresdepartmentofdefenseclearance|dodclearance|dod)$/.test(n)) contractFields[h] = "requires_department_of_defense_clearance";
    else if (/^(requiresdepartmentofenergyclearance|doeclearance|doe)$/.test(n)) contractFields[h] = "requires_department_of_energy_clearance";
    else if (/^(requiresbirthcertificate|birthcertificate)$/.test(n)) contractFields[h] = "requires_birth_certificate";
    else if (/^(requirescanadapermission|canada|canadapermission)$/.test(n)) contractFields[h] = "requires_canada_permission";
    else if (/^(requiresteam|team|teamrequired)$/.test(n)) contractFields[h] = "requires_team";
    else if (/^(requirescovidvaccination|covid|vaccination)$/.test(n)) contractFields[h] = "requires_covid_vaccination";
    else if (/^(customerspecificrequiredpermits|specificpermits|customerpermits)$/.test(n)) contractFields[h] = "customer_specific_required_permits";
    // ── UI helper ────────────────────────────────────────────────────────
    else if (/^(customername|custname|customer|name|accountname|shipper|shippername|client|clientname)$/.test(n)) contractFields[h] = "customer_name";
    // ── Lane-level: locations ───────────────────────────────────────────
    else if (/^(origin|from|originlocation|originzip|originzipcode|originpostal|source|src|pickup|pickupzip|pickupcity|pickupstate|pickuplocation|origincity|originstate|fromzip|fromcity|fromstate|awardorigin)$/.test(n)) laneFields[h] = "origin";
    else if (/^(destination|dest|to|destlocation|destinationlocation|destzip|destinationzip|destzipcode|destinationzipcode|destpostal|destinationpostal|delivery|deliveryzip|deliverycity|deliverystate|deliverylocation|destcity|destinationcity|deststate|destinationstate|dropoff|dropoffzip|dropoffcity|dropoffstate|tozip|tocity|tostate|awarddest|awarddestination)$/.test(n)) laneFields[h] = "destination";
    else if (/^(originregion|fromregion|pickupregion)$/.test(n)) laneFields[h] = "origin_region";
    else if (/^(destinationregion|destregion|toregion|deliveryregion|dropoffregion)$/.test(n)) laneFields[h] = "destination_region";
    // ── Lane-level: identifiers + equipment ─────────────────────────────
    else if (/^(lanecid|lanecustomerid|customerlaneid|laneref|laneid)$/.test(n)) laneFields[h] = "lane_cid";
    else if (/^(equipmenttype|equipment|trucktype|trailertype)$/.test(n)) laneFields[h] = "equipment_type";
    else if (/^(facilityid|facility|dc|dccode|warehouse|warehouseid)$/.test(n)) laneFields[h] = "facility_id";
    else if (/^(isoriginliveload|originlive|liveload)$/.test(n)) laneFields[h] = "is_origin_live_load";
    else if (/^(isdestinationliveunload|destinationlive|liveunload)$/.test(n)) laneFields[h] = "is_destination_live_unload";
    // ── Lane-level: money ───────────────────────────────────────────────
    else if (/^(revenue|rate|committedrate|linehaul|price|cost)$/.test(n)) laneFields[h] = "revenue";
    else if (/^(revenuebasis|ratebasis|pricebasis)$/.test(n)) laneFields[h] = "revenue_basis";
    else if (/^(fuelsurcharge|fuel|fsc|fuelrate)$/.test(n)) laneFields[h] = "fuel_surcharge";
    else if (/^(fuelsurchargebasis|fuelbasis|fscbasis)$/.test(n)) laneFields[h] = "fuel_surcharge_basis";
    else if (/^(accessorialsurcharge|accessorial)$/.test(n)) laneFields[h] = "accessorial_surcharge";
    else if (/^(otherrevenuecharges|otherrevenue|othercharges)$/.test(n)) laneFields[h] = "other_revenue_charges";
    else if (/^(staticcost|fixedcost|carriercost)$/.test(n)) laneFields[h] = "static_cost";
    // ── Lane-level: dimensions ──────────────────────────────────────────
    else if (/^(totalloadedmileage|loadedmiles|totalmiles|mileage|miles)$/.test(n)) laneFields[h] = "total_loaded_mileage";
    else if (/^(weight|weightlbs|loadweight)$/.test(n)) laneFields[h] = "weight";
    else if (/^(numberofpallets|pallets|palletcount|palletsperload)$/.test(n)) laneFields[h] = "number_of_pallets";
    else if (/^(arepalletsrequired|palletsrequired|requirepallets)$/.test(n)) laneFields[h] = "are_pallets_required";
    else if (/^(drivertype|fleet|fleetscac|scac)$/.test(n)) laneFields[h] = "driver_type";
    // ── Lane-level: UI helper for legacy committed_vol column ───────────
    else if (/^(committedvol|committedvolume|lanevol|lanevolume|loads|laneloads)$/.test(n)) laneFields[h] = "lane_volume";
  }

  // ── Value-pattern fallback ────────────────────────────────────────────
  // For columns the header-based pass couldn't place, peek at up to 5 sample
  // values and claim them for the most likely schema field if the values
  // unambiguously belong to one. Only kicks in when the LLM mapping isn't
  // available (no sample rows) — this safety net keeps oddly-named CSVs
  // working without having to extend the regexes for every variation.
  if (sampleRows && sampleRows.length > 0) {
    const ZIP_RE = /^\d{5}(-\d{4})?$/;
    const DATE_RE = /^(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4})/;
    const sampleSize = Math.min(5, sampleRows.length);

    const valuesFor = (header) => {
      const out = [];
      for (let i = 0; i < sampleSize; i++) {
        const v = sampleRows[i]?.[header];
        if (v !== undefined && v !== null && String(v).trim() !== "") {
          out.push(String(v).trim());
        }
      }
      return out;
    };
    const allMatch = (vals, re) => vals.length > 0 && vals.every(v => re.test(v));
    const isAlreadyMapped = (h) => contractFields[h] || laneFields[h];

    for (const h of headers) {
      if (isAlreadyMapped(h)) continue;
      const vals = valuesFor(h);
      if (vals.length === 0) continue;

      // 5-digit zipcodes → origin then destination, in column order, only if
      // those slots aren't already filled.
      if (allMatch(vals, ZIP_RE)) {
        const originTaken = Object.values(laneFields).includes("origin");
        const destTaken = Object.values(laneFields).includes("destination");
        if (!originTaken) { laneFields[h] = "origin"; continue; }
        if (!destTaken) { laneFields[h] = "destination"; continue; }
      }

      // Date-shaped → effective_start_date then effective_end_date.
      if (allMatch(vals, DATE_RE)) {
        const startTaken = Object.values(contractFields).includes("effective_start_date");
        const endTaken = Object.values(contractFields).includes("effective_end_date");
        if (!startTaken) { contractFields[h] = "effective_start_date"; continue; }
        if (!endTaken) { contractFields[h] = "effective_end_date"; continue; }
      }
    }
  }

  return { contractFields, laneFields };
}

// Generate a meaningful unique contract ID from customer info. Format:
// <CUSTOMER>_<NNNN>, where CUSTOMER is the uppercased alphanumeric prefix of
// customerId (or, failing that, customerName), and NNNN is the lowest 4-digit
// sequence not already in `inUseIds`. Mutates `inUseIds` to track allocation.
function deterministicContractId(customerId, customerName, inUseIds) {
  let prefix = String(customerId || "").replace(/[^A-Z0-9]/gi, "").toUpperCase();
  if (!prefix) {
    prefix = String(customerName || "").replace(/[^A-Z0-9]/gi, "").toUpperCase().slice(0, 8);
  }
  if (!prefix) prefix = "UNKNOWN";
  let n = 1;
  let candidate;
  do {
    candidate = `${prefix}_${String(n).padStart(4, "0")}`;
    n++;
  } while (inUseIds.has(candidate));
  inUseIds.add(candidate);
  return candidate;
}

// Build a draft from a group of rows that share a contract. The first row
// drives the contract-level fields; every row in the group becomes a lane.
// Strict policy: don't fill in information the source doesn't provide. Empty
// source columns produce empty strings, null numbers, and null booleans. The
// only synthesized field is `contract_id`, which is auto-generated from the
// customer's id/name when the source omits it. `inUseIds` tracks IDs already
// allocated so generated IDs never collide with existing contracts or peers
// in this batch.
function deterministicDraftFromGroup(rows, mapping, sourceFile, inUseIds) {
  const num = (v) => {
    if (v === undefined || v === null || v === "") return null;
    const n = parseFloat(String(v).replace(/[$,]/g, ""));
    return Number.isFinite(n) ? n : null;
  };
  const intOrNull = (v) => {
    if (v === undefined || v === null || v === "") return null;
    const n = parseInt(String(v).replace(/[$,]/g, ""), 10);
    return Number.isFinite(n) ? n : null;
  };
  // Returns null when the source has no value, true/false when it does.
  // Lets the form/grid view show an "unset" state for missing booleans
  // rather than misrepresenting unstated data as `false`.
  const bool = (v) => {
    if (typeof v === "boolean") return v;
    if (v === undefined || v === null || v === "") return null;
    const s = String(v).toLowerCase().trim();
    if (!s) return null;
    if (s === "yes" || s === "true" || s === "y" || s === "1") return true;
    if (s === "no" || s === "false" || s === "n" || s === "0") return false;
    return null;
  };
  const str = (v) => (v === undefined || v === null) ? "" : String(v).trim();

  // Frequency normalization — pass-through with light legacy mapping. Returns
  // "" when the source doesn't say anything (no defaulting to BY-WEEK).
  const freq = (v) => {
    const s = str(v).toUpperCase();
    if (!s) return "";
    if (s === "DAILY") return "BY-DAY";
    if (s === "WEEKLY") return "BY-WEEK";
    if (s === "MONTHLY") return "BY-MONTH";
    if (s === "ANNUAL" || s === "ANNUALLY" || s === "YEARLY") return "BY-YEAR";
    return s;
  };
  // Brokerage Y/N/S — accepts boolean values from legacy `canBroker` columns
  // (true → "Y", false → "N") plus the explicit Y/N/S/yes/no/sometimes spellings.
  // Returns "" when the source doesn't state it (no defaulting to "N"); the
  // approve-gate validation then catches it as a missing required field.
  const brokerage = (v) => {
    if (typeof v === "boolean") return v ? "Y" : "N";
    const s = String(v ?? "").toLowerCase().trim();
    if (!s) return "";
    if (s === "y" || s === "yes" || s === "true" || s === "always") return "Y";
    if (s === "n" || s === "no" || s === "false" || s === "never") return "N";
    if (s === "s" || s === "sometimes" || s === "partial" || s === "limited") return "S";
    return "";
  };
  // Money basis enum (BY-MILE / BY-HOUR / FLAT). Returns "" when unstated —
  // operator sets it during review.
  const basis = (v) => {
    const s = String(v ?? "").toUpperCase().replace(/[\s_]+/g, "-");
    if (s === "BY-MILE" || s === "PER-MILE" || s === "/MI" || s === "MILE") return "BY-MILE";
    if (s === "BY-HOUR" || s === "PER-HOUR" || s === "HOUR") return "BY-HOUR";
    if (s === "FLAT" || s === "PER-LOAD") return "FLAT";
    return "";
  };
  // Contract type enum (BID / AWARD / CONTRACT). Returns "" when unstated.
  const contractType = (v) => {
    const s = String(v ?? "").toUpperCase().trim();
    if (s === "BID" || s === "AWARD" || s === "CONTRACT") return s;
    return "";
  };
  // Shipper integration enum (EMAIL/API/EDI/SFTP/FTP/OTHER). Returns "" when
  // the source doesn't state it.
  const integrationType = (v) => {
    const s = String(v ?? "").toUpperCase().trim();
    if (["EMAIL", "API", "EDI", "SFTP", "FTP", "OTHER"].includes(s)) return s;
    return "";
  };
  // Best-effort ISO datetime conversion. If the value already looks ISO-ish,
  // pass it through; otherwise try to parse common US formats.
  const toIsoDate = (v, endOfDay = false) => {
    const s = str(v);
    if (!s) return "";
    // Already ISO-shaped (YYYY-MM-DD or full datetime)
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s;
    // MM/DD/YY or MM/DD/YYYY
    const usMatch = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (usMatch) {
      const [, mm, dd, yy] = usMatch;
      const yyyy = yy.length === 2 ? (parseInt(yy, 10) >= 70 ? "19" + yy : "20" + yy) : yy.padStart(4, "0");
      const time = endOfDay ? "23:59:59" : "00:00:00";
      return `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}T${time}`;
    }
    // Anything else — let the operator fix it in the form.
    return s;
  };

  const getContract = (fieldName, row) => {
    const h = headerForField(mapping.contractFields, fieldName);
    return h ? row[h] : undefined;
  };
  const getLane = (fieldName, row) => {
    const h = headerForField(mapping.laneFields, fieldName);
    return h ? row[h] : undefined;
  };

  const head = rows[0];
  const contractVolumeFreq = freq(getContract("volume_frequency", head));

  const lanes = rows.map(row => {
    const driverTypeRaw = getLane("driver_type", row);
    let driverType = [];
    if (Array.isArray(driverTypeRaw)) driverType = driverTypeRaw.map(String);
    else if (driverTypeRaw) driverType = String(driverTypeRaw).split(/[,;|]/).map(s => s.trim()).filter(Boolean);

    return {
      origin: str(getLane("origin", row)),
      destination: str(getLane("destination", row)),
      lane_cid: str(getLane("lane_cid", row)),
      equipment_type: str(getLane("equipment_type", row)),
      facility_id: str(getLane("facility_id", row)),
      is_origin_live_load: bool(getLane("is_origin_live_load", row)),
      is_destination_live_unload: bool(getLane("is_destination_live_unload", row)),
      revenue: num(getLane("revenue", row)),
      revenue_basis: basis(getLane("revenue_basis", row)),
      fuel_surcharge: num(getLane("fuel_surcharge", row)),
      fuel_surcharge_basis: basis(getLane("fuel_surcharge_basis", row)),
      accessorial_surcharge: num(getLane("accessorial_surcharge", row)),
      other_revenue_charges: num(getLane("other_revenue_charges", row)),
      static_cost: num(getLane("static_cost", row)),
      total_loaded_mileage: num(getLane("total_loaded_mileage", row)),
      weight: num(getLane("weight", row)),
      number_of_pallets: intOrNull(getLane("number_of_pallets", row)),
      are_pallets_required: bool(getLane("are_pallets_required", row)),
      driver_type: driverType,
      // ── UI-only helpers (stripped from the operational save payload) ───
      origin_region: str(getLane("origin_region", row)),
      destination_region: str(getLane("destination_region", row)),
      lane_volume: num(getLane("lane_volume", row)),
    };
  });

  // ── Intra-bucket variance detection ────────────────────────────────────
  // Rule: a contract-level field whose values VARY across rows in the same
  // bucket isn't really contract-level for this file — it's lane-level data.
  // The classic case: source files where the "contract_volume" column
  // actually has per-lane volumes (e.g. ODAwardTracker.xlsx has 150, 350, 31
  // for three lanes of the same customer). Our column mapping put it in
  // contractVolume, leaving each lane.lane_volume null.
  //
  // Fix: for each row in the bucket, read the contract_volume column's
  // value and check if they vary. If they do AND lane_volume isn't already
  // populated from a different column, move per-row values into per-lane
  // lane_volume. The contract-level contract_volume becomes the sum (the
  // total commitment over the period).
  const contractVolumeHeader = headerForField(mapping.contractFields, "contract_volume");
  let contractVolume = num(getContract("contract_volume", head));
  let varianceMoveToLane = false;
  if (contractVolumeHeader && rows.length > 1 && lanes.every(l => l.lane_volume == null)) {
    const perRowVolumes = rows.map(r => num(r[contractVolumeHeader]));
    const uniqueValues = new Set(perRowVolumes.filter(v => v != null));
    if (uniqueValues.size > 1) {
      // Values vary across rows in this bucket → per-lane data, not per-contract.
      lanes.forEach((l, i) => { l.lane_volume = perRowVolumes[i]; });
      const sum = perRowVolumes.reduce((s, v) => s + (v || 0), 0);
      contractVolume = sum > 0 ? sum : null;
      varianceMoveToLane = true;
    }
  }

  const customerId = str(getContract("customer_id", head));
  const customerName = str(getContract("customer_name", head));

  // Resolve the contract ID. If the row provides one, use it (and reserve it
  // in the in-use set so a later row can't collide). Otherwise generate a
  // meaningful unique ID from customer info — flagged as auto-generated so
  // the optional LLM enhancement pass knows it can override it. This is the
  // ONE field the workflow synthesizes when the source omits it.
  const explicitContractId = str(getContract("contract_id", head));
  let contractId;
  let idAutoGenerated;
  if (explicitContractId) {
    contractId = explicitContractId;
    if (inUseIds) inUseIds.add(contractId);
    idAutoGenerated = false;
  } else {
    contractId = inUseIds
      ? deterministicContractId(customerId, customerName, inUseIds)
      : `ROW_${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    idAutoGenerated = true;
  }

  // Brokerage permission: if the column maps to a Y/N/S column, use that;
  // otherwise fall back to the legacy boolean canBroker representation.
  // Empty string when the source doesn't state it (validation catches it).
  const brokerageStatus = brokerage(getContract("brokerage_permission_status", head));
  const brokerageSometimesRaw = num(getContract("brokerage_sometimes", head));
  const brokerageSometimes = brokerageStatus === "S"
    ? (brokerageSometimesRaw != null ? brokerageSometimesRaw : null)
    : null;

  const startIso = toIsoDate(getContract("effective_start_date", head), false);
  const endIso = toIsoDate(getContract("effective_end_date", head), true);

  const operational = {
    // ── Operational required ─────────────────────────────────────────────
    contract_id: contractId,
    customer_id: customerId,
    effective_start_date: startIso,
    effective_end_date: endIso,
    can_reschedule: bool(getContract("can_reschedule", head)),
    brokerage_permission_status: brokerageStatus,
    brokerage_sometimes: brokerageSometimes,
    // ── Operational suggested ────────────────────────────────────────────
    contract_type: contractType(getContract("contract_type", head)),
    contract_volume: contractVolume,
    volume_frequency: contractVolumeFreq,
    percent_acceptance_required: intOrNull(getContract("percent_acceptance_required", head)),
    shipper_integration_type: integrationType(getContract("shipper_integration_type", head)),
    customer_website_integration: bool(getContract("customer_website_integration", head)),
    // ── Operational optional certifications (default false) ──────────────
    requires_doubles_certification: bool(getContract("requires_doubles_certification", head)),
    requires_hazmat_certification: bool(getContract("requires_hazmat_certification", head)),
    requires_tank_endorsement: bool(getContract("requires_tank_endorsement", head)),
    requires_twic: bool(getContract("requires_twic", head)),
    requires_us_passport: bool(getContract("requires_us_passport", head)),
    requires_commercial_drivers_license: bool(getContract("requires_commercial_drivers_license", head)),
    requires_department_of_defense_clearance: bool(getContract("requires_department_of_defense_clearance", head)),
    requires_department_of_energy_clearance: bool(getContract("requires_department_of_energy_clearance", head)),
    requires_birth_certificate: bool(getContract("requires_birth_certificate", head)),
    requires_canada_permission: bool(getContract("requires_canada_permission", head)),
    requires_team: bool(getContract("requires_team", head)),
    requires_covid_vaccination: bool(getContract("requires_covid_vaccination", head)),
    customer_specific_required_permits: bool(getContract("customer_specific_required_permits", head)),
    // ── UI helper ────────────────────────────────────────────────────────
    customer_name: customerName,
    // ── Lanes ────────────────────────────────────────────────────────────
    lanes,
    sourceFile,
    confidence: 0.5,
    parserNotes: [
      `Built deterministically from ${rows.length} row${rows.length === 1 ? "" : "s"} sharing the same ${headerForField(mapping.contractFields, "contract_id") ? "contract id" : "customer + date range"}.`,
      varianceMoveToLane ? `Per-row values from "${contractVolumeHeader}" varied within this bucket — moved to per-lane lane_volume; contract_volume is the sum.` : null,
      idAutoGenerated ? "Contract ID generated from customer info — review or rename." : "Review for accuracy.",
    ].filter(Boolean),
    _source: "deterministic",
    _idAutoGenerated: idAutoGenerated,
    _varianceMoveToLane: varianceMoveToLane,
  };
  return withLegacyAliases(operational);
}

// Convert ISO datetime back to MM/DD/YY for the legacy UI fields. Best-effort;
// if the value isn't ISO-shaped, pass through.
function legacyDateString(iso) {
  if (!iso) return "";
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso;
  const [, yyyy, mm, dd] = m;
  return `${mm}/${dd}/${yyyy.slice(2)}`;
}

// ── Bounded column-mapping LLM call (tabular path) ─────────────────────────

const MAPPING_SYSTEM_PROMPT = `You analyze freight-commitment CSV/spreadsheet uploads and produce a complete parsing plan. A contract is a customer-carrier agreement; each lane is one origin→destination route within a contract.

**Your job is holistic understanding, not piecemeal mapping.** Look at the entire document — headers, sample values, row count, repetition patterns — and decide three things:

1. **documentSummary** — what kind of document is this? (one sentence, e.g. "Q3 multi-customer carrier-of-choice award sheet with weekly per-O/D volumes")
2. **bucketingStrategy** — how do rows group into contracts?
   - \`by-contract-id\`: rows sharing the same contract/award/agreement identifier form one contract; multiple rows = multiple lanes within that contract.
   - \`by-customer-and-dates\`: no contract id column, but rows sharing the same customer + same effective dates form one contract.
   - \`one-row-per-contract\`: each row is its own standalone contract (no lane bucketing).
3. **columnAssignments** — every CSV column gets categorized. Either mapped to a schema field, or explicitly ignored. **No column may be omitted.** No duplicates either — exactly one entry per header.

**Think field-first, not column-first.** Don't walk the columns and pick a field for each one in isolation. Instead, for every schema field that's plausibly present in this file, **enumerate ALL candidate columns** and pick the strongest match per the field's description preference. Only then mark the unused columns as ignored.

Concrete process for high-signal fields:
1. \`origin\` and \`destination\`: scan ALL columns, collect every candidate (zip, city, state, "from", "pickup", "delivery", "dropoff" variants). The description prefers 5-digit zip > city+state > city alone. **A column literally called "origin" with city values is NOT the right pick if the file also has an "origin zip" column.** Pick the zip; mark city/state as ignored.
2. \`effective_start_date\` / \`effective_end_date\`: collect every date-shaped column. ISO format > MM/DD/YY > written-out months. Header keywords disambiguate start vs end (start/begin/from/effective vs end/expire/term/through).
3. \`contract_volume\` vs \`lane_volume\`: both are numeric — distinguish by **whether values vary within a bucket**. Look at the sample rows: do all rows that share the same customer (or contract id) have the SAME numeric value, or do they DIFFER per row? **If they differ within a customer group, that column is per-lane data → \`lane_volume\` (the contract-level total is the sum).** If they're constant per group, that column is \`contract_volume\`. A column literally named "contract_volume" with values that vary 150/350/31 across rows of the same customer is misnamed — it's actually lane-level. Apply this reasoning to any numeric per-row field that has both contract-level and lane-level analogues.
4. \`revenue\` vs the basis fields, \`fuel_surcharge\` vs its basis: keep paired columns paired.

**Lead with the data, not the header.** Spreadsheet columns from real customers rarely use schema-perfect names. The header text is a hint, but the cell values are the truth. If the values clearly belong to a schema field, map it — don't pass just because the header is unfamiliar. **Conversely, don't be fooled by a header text match when another column's values are a better fit.**

**Split-location columns (very common pattern).** Real spreadsheets routinely split an origin/destination into 3 separate columns — e.g. \`origin city\` / \`Origin State\` / \`Origin Zip\` (and the destination triple). Treat all three as origin candidates. Pick the ZIP column as the canonical \`origin\` (5-digit zip is the description's preferred shape), and emit BOTH city and state entries with \`schemaField: "ignored"\` and \`reason: "city/state superseded by zip column"\`. Same for destination. Never split the canonical \`origin\` across multiple columns — exactly one column wins.

Value patterns to recognize:
- Five-digit numeric strings ("60606", "30303") → zipcodes — \`origin\` or \`destination\` (pickup-style columns go to origin, delivery-style to destination)
- City + state strings ("Chicago, IL", "Atlanta GA") → also \`origin\` or \`destination\`
- Date-shaped values ("2026-07-01", "07/01/26", "Jul 1 2026") → \`effective_start_date\` or \`effective_end_date\` (Start/Begin/From/Effective → start; End/Expire/To/Through → end)
- **Numeric integer columns whose header contains "load", "loads", "volume", "vol", "units", "count", "qty", "quantity", "shipment", "shipments", "awarded", "committed", "tonnage" → \`contract_volume\` (one value per contract) or \`lane_volume\` (one value per lane row). Distinguish by the bucketing strategy: if rows are grouped (multiple rows per contract), per-row numeric volume = \`lane_volume\`; if each row is its own contract, the numeric volume = \`contract_volume\`.**
- Numeric monetary columns ($, rate, revenue, linehaul, price) → \`revenue\` (one per lane). Pair with revenue_basis.
- Numeric monetary columns mentioning fuel / FSC → \`fuel_surcharge\` (one per lane). Pair with fuel_surcharge_basis.
- Single letters Y/N/S, or yes/no/sometimes → \`brokerage_permission_status\` (when paired with broker keyword) or one of the boolean fields
- yes/no/true/false → one of the boolean fields (use the header to disambiguate which)
- BY-WEEK / BY-MONTH / weekly / monthly / annual / quarterly → \`volume_frequency\`
- BY-MILE / FLAT / BY-HOUR / per-mile / flat / per-hour → \`revenue_basis\` or \`fuel_surcharge_basis\` (use header context)
- DRY VAN, REEFER, FLATBED, TRACTOR-TRAILER → \`equipment_type\`
- Free-text customer/account/shipper names → \`customer_name\`
- Short uppercase codes that uniquely identify customer rows → \`customer_id\` (account, client, shipper headers)
- Short uppercase codes that uniquely identify contract/award rows → \`contract_id\` (award, contract, agreement headers)

**Confidence levels:**
- \`high\`: the values + header both clearly point at this field.
- \`medium\`: one of header or values matches; the other is ambiguous.
- \`low\`: best guess, operator should review.
Use \`ignored\` (with scope=\`ignored\`) when no schema field fits cleanly — for free-text notes columns, internal IDs, derived calculations, etc. A wrong mapping is worse than an honest "ignored".

The downstream code applies your plan deterministically: bucketing per your strategy, then for each bucket, copying mapped columns into the schema fields. Ignored columns stay in the source data but don't appear in the draft. Operators review every draft before saving.`;

// Mapping calls are tiny (a couple hundred tokens of output regardless of file
// size) and run with a short timeout so a hung mapping never blocks the
// deterministic build.
const MAPPING_TIMEOUT_MS = 30_000;

async function inferMapping(client, headers, sampleRows, { signal } = {}) {
  const userText =
    "Headers (in document order, " + headers.length + " total): " + JSON.stringify(headers) +
    "\n\nSample rows (first " + sampleRows.length + " — examine the values to recognize each column's meaning):\n" +
    sampleRows.map(r => JSON.stringify(r)).join("\n") +
    "\n\n**Each schema field maps to AT MOST ONE column.** When multiple columns could fit the same field (e.g. both `Origin City` and `Origin Zip` for origin), pick the one whose values match the field's description preference (zip beats city for origin/destination, etc.) and mark the others as `ignored`. Don't assign the same field to two columns — duplicates get dropped downstream and you'll lose the wrong one.\n\n" +
    "Use these per-field descriptions to disambiguate when multiple columns could map to the same field — pick the column whose values + header best match the description. " +
    "If a description prefers a specific value shape (e.g. zipcode over city), and the file has both options, choose the column that matches the preference.\n\n" +
    "Allowed contract fields:\n" + fieldGuidance(VALID_CONTRACT_FIELDS) +
    "\n\nAllowed lane fields:\n" + fieldGuidance(VALID_LANE_FIELDS) +
    "\n\nProduce the full parsing plan. Reminder: " + headers.length + " column entries, exactly — every CSV column appears once, mapped or 'ignored'.";

  const controller = new AbortController();
  if (signal) {
    if (signal.aborted) {
      const err = new Error("Mapping cancelled."); err.code = "CANCELLED"; throw err;
    }
    signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  let timedOut = false;
  const timeoutHandle = setTimeout(() => { timedOut = true; controller.abort(); }, MAPPING_TIMEOUT_MS);

  // Budget ~80 tokens per column for the structured output (header + schemaField
  // + scope + confidence + reason). The old 1500-token cap silently truncated
  // mid-array on files > ~18 columns — JSON.parse would throw and we'd fall back
  // to the heuristic with no visible reason. Floor of 4000 covers small files.
  const budgetedMaxTokens = Math.max(4000, headers.length * 100 + 1000);

  let response;
  try {
    response = await client.messages.create(
      {
        model: "claude-opus-4-7",
        max_tokens: budgetedMaxTokens,
        system: [{
          type: "text",
          text: MAPPING_SYSTEM_PROMPT,
          cache_control: { type: "ephemeral" },
        }],
        output_config: { format: { type: "json_schema", schema: MAPPING_SCHEMA } },
        messages: [{ role: "user", content: userText }],
      },
      { signal: controller.signal },
    );
  } catch (e) {
    if (controller.signal.aborted) {
      const err = new Error(timedOut ? "LLM mapping call timed out." : "Mapping cancelled.");
      err.code = timedOut ? "TIMEOUT" : "CANCELLED";
      throw err;
    }
    const err = new Error("LLM mapping API error: " + (e?.message || String(e)));
    err.code = "LLM_API_ERROR";
    err.cause = e;
    throw err;
  } finally {
    clearTimeout(timeoutHandle);
  }

  if (response.stop_reason === "refusal") {
    const err = new Error("LLM declined to map this file.");
    err.code = "LLM_REFUSAL";
    throw err;
  }
  if (response.stop_reason === "max_tokens") {
    const err = new Error("LLM mapping response truncated (max_tokens hit with " + budgetedMaxTokens + ").");
    err.code = "LLM_TRUNCATED";
    throw err;
  }

  const textBlock = response.content.find(b => b.type === "text");
  if (!textBlock?.text) {
    const err = new Error("LLM mapping returned no text (stop_reason: " + response.stop_reason + ")");
    err.code = "LLM_NO_OUTPUT";
    throw err;
  }
  let raw;
  try {
    raw = JSON.parse(textBlock.text);
  } catch (e) {
    const err = new Error("LLM mapping returned invalid JSON: " + e.message);
    err.code = "LLM_BAD_JSON";
    throw err;
  }
  // The value-pattern refinement runs in parseTabular instead of here so
  // both the LLM and heuristic paths get the same defense in depth.
  return planToMapping(raw, headers, sampleRows);
}

// Convert the comprehensive parsing plan into the header→field objects the
// rest of the parser already consumes, plus diagnostic metadata for the
// mapping panel. Catches:
//   - duplicate headers (uses first occurrence; flags rest as dropped)
//   - missing headers (any CSV column the LLM forgot is added to ignored)
//   - mismatched scope/field combos (e.g. scope=lane but field=customer_id) → dropped
//   - low-confidence assignments → flagged for the panel
// Helpers for value-pattern duplicate disambiguation. When the LLM assigns
// the same schema field to two columns (e.g. both `Origin City` and `Origin
// Zip` mapped to `origin`), we use these to pick the column whose values
// match the field description's preferred shape.
const ZIP_RE = /^\d{5}(-\d{4})?$/;
const NUMERIC_RE = /^-?[\d,.]+$/;
const FREQ_VALUE_RE = /^(BY-?DAY|BY-?WEEK|BY-?MONTH|BY-?YEAR|DAILY|WEEKLY|MONTHLY|ANNUAL|QUARTERLY|YEARLY|BI-?MONTHLY|SEMI-?ANNUAL)$/i;

function valuePatternScore(field, sampleValues) {
  // Higher score = better match for the field's description preference.
  // 0 = no signal; positive = matches preference; negative = anti-pattern.
  if (sampleValues.length === 0) return 0;
  const allMatch = (re) => sampleValues.every(v => re.test(v));

  switch (field) {
    case "origin":
    case "destination":
      // Description says "strongly prefer 5-digit US zipcodes". Zip values
      // beat city+state strings.
      if (allMatch(ZIP_RE)) return 10;
      if (sampleValues.every(v => /^[A-Za-z .-]+,?\s*[A-Z]{2}/.test(v))) return 1; // city+state
      return 0;
    case "effective_start_date":
    case "effective_end_date":
      if (sampleValues.every(v => /^\d{4}-\d{2}-\d{2}/.test(v))) return 10; // ISO
      if (sampleValues.every(v => /^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}/.test(v))) return 5; // US date
      return 0;
    case "contract_volume":
    case "lane_volume":
    case "revenue":
    case "fuel_surcharge":
    case "weight":
    case "total_loaded_mileage":
    case "number_of_pallets":
    case "percent_acceptance_required":
      return allMatch(NUMERIC_RE) ? 5 : -1; // strongly prefer pure numerics
    case "volume_frequency":
      return allMatch(FREQ_VALUE_RE) ? 10 : 0;
    case "brokerage_permission_status":
      return sampleValues.every(v => /^[YNS]$/i.test(v.trim())) ? 10 : 0;
    default:
      return 0;
  }
}

function sampleValuesFor(header, sampleRows) {
  const out = [];
  for (let i = 0; i < Math.min(5, sampleRows.length); i++) {
    const v = sampleRows[i]?.[header];
    if (v !== undefined && v !== null && String(v).trim() !== "") {
      out.push(String(v).trim());
    }
  }
  return out;
}

function planToMapping(plan, allHeaders, sampleRows = []) {
  const contractFields = {};
  const laneFields = {};
  const ignored = [];
  const dropped = [];
  const lowConfidence = [];
  const seen = new Set();
  // Track which header currently holds each field assignment so we can
  // reconsider when a later (or earlier) header has a stronger value pattern.
  const fieldOwnerContract = {}; // field → header
  const fieldOwnerLane = {};

  // Resolve a duplicate: between the existing owner header and the new candidate
  // header for the same field, keep whichever matches the field description
  // better via value patterns. The loser becomes `ignored`.
  const resolveDuplicate = (field, owners, newHeader) => {
    const oldHeader = owners[field];
    if (!oldHeader || oldHeader === newHeader) return newHeader;
    const oldScore = valuePatternScore(field, sampleValuesFor(oldHeader, sampleRows));
    const newScore = valuePatternScore(field, sampleValuesFor(newHeader, sampleRows));
    if (newScore > oldScore) {
      ignored.push(oldHeader);
      return newHeader;
    }
    ignored.push(newHeader);
    return oldHeader;
  };

  for (const a of plan?.columnAssignments || []) {
    const header = a?.header;
    const field = a?.schemaField;
    const scope = a?.scope;
    if (typeof header !== "string" || !header) continue;
    if (seen.has(header)) {
      dropped.push({ header, field, scope, reason: "duplicate-header" });
      continue;
    }
    seen.add(header);

    if (field === "ignored" || scope === "ignored") {
      ignored.push(header);
      continue;
    }

    const isContractField = VALID_CONTRACT_FIELDS.includes(field);
    const isLaneField = VALID_LANE_FIELDS.includes(field);

    if (isContractField) {
      const winner = resolveDuplicate(field, fieldOwnerContract, header);
      // If `header` lost, it was added to `ignored` already by resolveDuplicate.
      if (winner === header) {
        if (fieldOwnerContract[field] && fieldOwnerContract[field] !== header) {
          // Previous owner already lost; remove its assignment.
          delete contractFields[fieldOwnerContract[field]];
        }
        contractFields[header] = field;
        fieldOwnerContract[field] = header;
      }
    } else if (isLaneField) {
      const winner = resolveDuplicate(field, fieldOwnerLane, header);
      if (winner === header) {
        if (fieldOwnerLane[field] && fieldOwnerLane[field] !== header) {
          delete laneFields[fieldOwnerLane[field]];
        }
        laneFields[header] = field;
        fieldOwnerLane[field] = header;
      }
    } else {
      dropped.push({ header, field, scope, reason: "unknown-field" });
      continue;
    }

    if (a.confidence === "low") {
      lowConfidence.push({ header, field, reason: a.reason });
    }
  }

  // Defense in depth: catch any CSV header the LLM didn't return an entry for.
  if (Array.isArray(allHeaders)) {
    for (const h of allHeaders) {
      if (!seen.has(h)) ignored.push(h);
    }
  }

  return {
    contractFields,
    laneFields,
    ignored,
    dropped,
    lowConfidence,
    documentSummary: typeof plan?.documentSummary === "string" ? plan.documentSummary : "",
    bucketingStrategy: typeof plan?.bucketingStrategy === "string" ? plan.bucketingStrategy : null,
  };
}

// Fields where the schema description carries a strong value-shape preference
// (zip > city, ISO > US dates, pure numeric > formatted, Y/N/S over free
// text). These are the only fields where we'll let value patterns override
// the LLM's mapping — generic fields like equipment_type or customer_name
// don't have a "right" value pattern, so swapping them on value alone could
// regress correct mappings.
const VALUE_PREFERENCE_FIELDS = [
  { field: "origin", scope: "lane" },
  { field: "destination", scope: "lane" },
  { field: "effective_start_date", scope: "contract" },
  { field: "effective_end_date", scope: "contract" },
  { field: "contract_volume", scope: "contract" },
  { field: "lane_volume", scope: "lane" },
  { field: "revenue", scope: "lane" },
  { field: "fuel_surcharge", scope: "lane" },
  { field: "volume_frequency", scope: "contract" },
  { field: "brokerage_permission_status", scope: "contract" },
];

// Final-pass refinement: after the LLM's plan is resolved into header→field
// maps, walk the ignored columns and check whether any of them score higher
// on value patterns than the currently-mapped column for the same field. If
// so, swap them. This catches the case where the LLM picked the wrong column
// outright and never duplicated, so the in-plan disambiguation in
// planToMapping never fired. Records swaps on `mapping.swappedByValuePattern`
// for the parser-notes panel so operators see when code overrode the LLM.
// Candidates must have AT LEAST this score to be considered for a swap.
// valuePatternScore returns:
//   10 = strong match (e.g. all-zip values for origin)
//    5 = moderate match (e.g. all-numeric for revenue)
//    1 = weak match (e.g. city+state for origin)
//    0 = neutral / unrecognized
//   -1 = anti-pattern (e.g. non-numeric values for a numeric field)
// Requiring >= 1 prevents a value with negative score from "winning" against
// an unmapped field whose current score is -Infinity.
const MIN_SWAP_SCORE = 1;

// Find every header that's currently associated with `field`, whether it's
// the canonical owner in contractFields/laneFields or a leftover duplicate
// from the heuristic regex matching multiple columns. Doesn't include ignored
// columns — those are scanned separately so we know whether they're
// candidates to promote.
function headersForField(mapping, field, fieldsKey) {
  const out = [];
  for (const [header, mappedField] of Object.entries(mapping[fieldsKey] || {})) {
    if (mappedField === field) out.push(header);
  }
  return out;
}

// Comprehensive single-source-of-truth normalizer:
//   1. **Dedup multi-mapped fields.** When two or more headers in
//      contractFields/laneFields point to the same schema field (e.g. the
//      heuristic regex matched origin/origin city/origin state/origin zip
//      all to `origin`), pick the one whose values score highest on the
//      field's preferred shape. The others are demoted to `ignored`.
//   2. **Promote better ignored candidates.** For each value-preference
//      field, scan the ignored list and swap in any header that scores
//      strictly higher than the current mapping (with the MIN_SWAP_SCORE
//      guard to avoid anti-pattern swaps).
// Runs on both the LLM-mapped path and the heuristic-mapped path so both
// produce identical, value-pattern-aware mappings.
function refineMappingByValuePatterns(mapping, sampleRows) {
  if (!mapping || !Array.isArray(sampleRows) || sampleRows.length === 0) return mapping;
  const swaps = [];

  for (const { field, scope } of VALUE_PREFERENCE_FIELDS) {
    const fieldsKey = scope === "contract" ? "contractFields" : "laneFields";
    const fields = mapping[fieldsKey] || {};

    // Step 1: collect every candidate header — currently-mapped duplicates
    // PLUS ignored columns — and score each on the field's value pattern.
    const currentHeaders = headersForField(mapping, field, fieldsKey);
    const ignoredHeaders = mapping.ignored || [];
    const allCandidates = [
      ...currentHeaders.map(h => ({ header: h, source: "mapped", score: valuePatternScore(field, sampleValuesFor(h, sampleRows)) })),
      ...ignoredHeaders.map(h => ({ header: h, source: "ignored", score: valuePatternScore(field, sampleValuesFor(h, sampleRows)) })),
    ];

    if (allCandidates.length === 0) continue;

    // Step 2: pick the best candidate. Tie-break by source (mapped beats
    // ignored on equal scores — preserves the LLM/heuristic choice when
    // value patterns are inconclusive).
    allCandidates.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.source !== b.source) return a.source === "mapped" ? -1 : 1;
      return 0;
    });
    const winner = allCandidates[0];
    const losers = allCandidates.slice(1);

    // Step 3: skip when there's nothing to do — single mapped header, no
    // ignored candidates, OR an ignored candidate exists but doesn't clear
    // the MIN_SWAP_SCORE bar.
    const noOp =
      currentHeaders.length === 1 &&
      losers.every(l => l.source === "ignored" && (l.score < MIN_SWAP_SCORE || l.score <= winner.score));
    if (noOp) continue;

    // Step 4: if the winner is from `ignored`, it must clear MIN_SWAP_SCORE
    // to be promoted. Otherwise we'd promote anti-pattern columns into
    // unmapped/single-header fields.
    if (winner.source === "ignored" && winner.score < MIN_SWAP_SCORE) continue;

    // Step 5: apply. Winner becomes the only mapped header for the field;
    // losers get demoted to ignored. Track swaps for the parser-notes panel.
    for (const c of currentHeaders) delete fields[c];
    fields[winner.header] = field;
    mapping[fieldsKey] = fields;
    mapping.ignored = ignoredHeaders.filter(h => h !== winner.header);
    for (const l of losers) {
      if (l.source === "mapped" && !mapping.ignored.includes(l.header)) {
        mapping.ignored.push(l.header);
      }
    }
    // Record a swap when the winner wasn't already the sole mapped owner.
    const wasAlreadySoleOwner = currentHeaders.length === 1 && currentHeaders[0] === winner.header;
    if (!wasAlreadySoleOwner) {
      const previousOwner = currentHeaders.length === 1 ? currentHeaders[0] : null;
      swaps.push({ field, scope, promoted: winner.header, demoted: previousOwner });
    }
  }
  if (swaps.length > 0) mapping.swappedByValuePattern = swaps;
  return mapping;
}

// True when the LLM mapping covers enough of the canonical schema to trust.
// Returns { ok, reason } so the fallback banner can explain WHY the heuristic
// kicked in. Requires (a) at least one identifying contract field AND (b) at
// least 3 high-priority canonical fields mapped across the contract+lane sets.
// The 3-field floor catches "LLM returned plan but mostly marked columns as
// ignored" — a silent failure mode the old single-field check missed.
function mappingIsUsable(mapping) {
  const cf = Object.values(mapping?.contractFields || {});
  const lf = Object.values(mapping?.laneFields || {});
  const hasIdentifier = cf.includes("customer_id") || cf.includes("customer_name") || cf.includes("contract_id");
  if (!hasIdentifier) {
    return { ok: false, reason: "no customer_id / contract_id / customer_name mapped" };
  }
  const highPriorityMapped = HIGH_PRIORITY_FIELDS.filter(({ field, scope }) => {
    return scope === "contract" ? cf.includes(field) : lf.includes(field);
  }).length;
  if (highPriorityMapped < 3) {
    return { ok: false, reason: `only ${highPriorityMapped} high-priority field${highPriorityMapped === 1 ? "" : "s"} mapped (need ≥ 3)` };
  }
  return { ok: true };
}

// Convert an inferMapping/fillMissingMappings typed error into a short, plain-
// English fallback reason the review banner can surface to the operator.
function fallbackReasonFromError(err) {
  if (!err) return null;
  switch (err.code) {
    case "TIMEOUT": return "LLM mapping call timed out";
    case "LLM_API_ERROR": return "LLM API error — " + (err.message || "unknown");
    case "LLM_REFUSAL": return "LLM declined to map this file";
    case "LLM_TRUNCATED": return "LLM mapping response truncated (file too wide)";
    case "LLM_NO_OUTPUT": return "LLM returned empty mapping";
    case "LLM_BAD_JSON": return "LLM returned invalid JSON";
    case "MISSING_KEY": return "Anthropic API key not configured";
    default: return err.message ? ("LLM mapping failed — " + err.message) : "LLM mapping failed";
  }
}

// ── LLM gap-fill backup ────────────────────────────────────────────────────
//
// Strategy: even with a comprehensive parsing plan, Claude can still mis-tag
// a column as "ignored" when it should have mapped. The gap-fill pass is a
// focused second look — for each high-priority field that didn't get mapped
// in the plan, ask Claude specifically: "of these still-unmapped columns,
// which one (if any) is this field?" Tiny output (one line per missing
// field), bounded latency, and any future "Claude missed X" issue gets a
// free retry.

const HIGH_PRIORITY_FIELDS = [
  { field: "customer_id", scope: "contract" },
  { field: "contract_id", scope: "contract" },
  { field: "effective_start_date", scope: "contract" },
  { field: "effective_end_date", scope: "contract" },
  { field: "contract_volume", scope: "contract" },
  { field: "volume_frequency", scope: "contract" },
  { field: "origin", scope: "lane" },
  { field: "destination", scope: "lane" },
  { field: "lane_volume", scope: "lane" },
  { field: "revenue", scope: "lane" },
  { field: "fuel_surcharge", scope: "lane" },
];

const GAP_FILL_SCHEMA = {
  type: "object",
  properties: {
    fills: {
      type: "array",
      description: "Suggested mappings — one entry per missing field that you can confidently fill from an unmapped column. Skip fields where no column fits.",
      items: {
        type: "object",
        properties: {
          field: {
            type: "string",
            enum: HIGH_PRIORITY_FIELDS.map(f => f.field),
            description: "The schema field name to fill.",
          },
          header: { type: "string", description: "The exact CSV column name (must be one of the unmapped headers)." },
        },
        required: ["field", "header"],
        additionalProperties: false,
      },
    },
  },
  required: ["fills"],
  additionalProperties: false,
};

const GAP_FILL_TIMEOUT_MS = 30_000;

async function fillMissingMappings(client, headers, sampleRows, mapping, { signal } = {}) {
  const mappedFields = new Set([
    ...Object.values(mapping.contractFields || {}),
    ...Object.values(mapping.laneFields || {}),
  ]);
  const mappedHeaders = new Set([
    ...Object.keys(mapping.contractFields || {}),
    ...Object.keys(mapping.laneFields || {}),
  ]);

  const missingFields = HIGH_PRIORITY_FIELDS.filter(f => !mappedFields.has(f.field));
  const unmappedHeaders = headers.filter(h => !mappedHeaders.has(h));

  if (missingFields.length === 0 || unmappedHeaders.length === 0) {
    return { ...mapping, gapFilled: [] };
  }

  const sampleSize = Math.min(5, sampleRows.length);
  const userText =
    "An initial parsing plan missed some high-priority schema fields. " +
    "Re-examine the unmapped columns and pick the best fit for each missing field — or skip if no column fits.\n\n" +
    "Missing high-priority fields (with descriptions to help match):\n" +
    missingFields.map(f => {
      const desc = FIELD_DESCRIPTIONS[f.field];
      return desc ? `- ${f.field} (${f.scope}): ${desc}` : `- ${f.field} (${f.scope})`;
    }).join("\n") +
    "\n\nUnmapped columns (with up to " + sampleSize + " sample values each):\n" +
    unmappedHeaders.map(h => {
      const vals = [];
      for (let i = 0; i < sampleSize; i++) {
        const v = sampleRows[i]?.[h];
        if (v !== undefined && v !== null && String(v).trim() !== "") vals.push(String(v).trim());
      }
      return `- "${h}": [${vals.map(v => JSON.stringify(v)).join(", ")}]`;
    }).join("\n") +
    "\n\nMatch each unmapped column to the field whose description best fits its values. Return one entry per missing field that you can confidently fill (high or medium confidence). Skip fields where no unmapped column is a clear fit.";

  const controller = new AbortController();
  if (signal) {
    if (signal.aborted) {
      const err = new Error("Gap-fill cancelled."); err.code = "CANCELLED"; throw err;
    }
    signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  let timedOut = false;
  const timeoutHandle = setTimeout(() => { timedOut = true; controller.abort(); }, GAP_FILL_TIMEOUT_MS);

  let response;
  try {
    response = await client.messages.create(
      {
        model: "claude-opus-4-7",
        max_tokens: 4000,
        system: [{
          type: "text",
          text: "You assign unmapped CSV columns to high-priority schema fields based on their values. Be conservative — skip when no column fits cleanly.",
          cache_control: { type: "ephemeral" },
        }],
        output_config: { format: { type: "json_schema", schema: GAP_FILL_SCHEMA } },
        messages: [{ role: "user", content: userText }],
      },
      { signal: controller.signal },
    );
  } catch (e) {
    if (controller.signal.aborted) {
      const err = new Error(timedOut ? "Gap-fill timed out." : "Gap-fill cancelled.");
      err.code = timedOut ? "TIMEOUT" : "CANCELLED";
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timeoutHandle);
  }

  const textBlock = response.content.find(b => b.type === "text");
  if (!textBlock?.text) return { ...mapping, gapFilled: [] };
  let parsed;
  try { parsed = JSON.parse(textBlock.text); } catch { return { ...mapping, gapFilled: [] }; }
  const fills = Array.isArray(parsed?.fills) ? parsed.fills : [];

  const fieldToScope = Object.fromEntries(HIGH_PRIORITY_FIELDS.map(f => [f.field, f.scope]));
  const newContractFields = { ...mapping.contractFields };
  const newLaneFields = { ...mapping.laneFields };
  const newIgnored = [...(mapping.ignored || [])];
  const gapFilled = [];

  for (const fill of fills) {
    const header = fill?.header;
    const field = fill?.field;
    if (!header || !field) continue;
    if (mappedHeaders.has(header)) continue;
    if (mappedFields.has(field)) continue;
    const scope = fieldToScope[field];
    if (!scope) continue;
    if (scope === "contract") newContractFields[header] = field;
    else newLaneFields[header] = field;
    gapFilled.push({ header, field, scope });
    mappedHeaders.add(header);
    mappedFields.add(field);
    const ignoredIdx = newIgnored.indexOf(header);
    if (ignoredIdx >= 0) newIgnored.splice(ignoredIdx, 1);
  }

  return {
    ...mapping,
    contractFields: newContractFields,
    laneFields: newLaneFields,
    ignored: newIgnored,
    gapFilled,
  };
}

// ── Bounded contract-ID suggestion pass ────────────────────────────────────

const SUGGEST_IDS_SYSTEM_PROMPT = `You generate unique, meaningful contract IDs for freight commitment records when the source data didn't include one. Each ID should be UPPERCASE, derive from the customer name (e.g. WALMART, KRAFTHE, COSTCO), and follow the pattern <CUSTOMER>_<NUMBER> with the number zero-padded to four digits. Avoid collisions with the in-use IDs you're given.`;

const SUGGEST_IDS_SCHEMA = {
  type: "object",
  properties: {
    suggestions: {
      type: "array",
      description: "One entry per draft index in the input. Each entry pairs the draft's index (preserved verbatim) with a suggested unique contract ID.",
      items: {
        type: "object",
        properties: {
          index: { type: "integer", description: "0-based index of the draft as listed in the user prompt." },
          contractId: { type: "string", description: "Suggested contract ID — uppercase, format <CUSTOMER>_<NNNN>, unique against the in-use list." },
        },
        required: ["index", "contractId"],
        additionalProperties: false,
      },
    },
  },
  required: ["suggestions"],
  additionalProperties: false,
};

const SUGGEST_IDS_TIMEOUT_MS = 30_000;
// Cap how many drafts we send to Claude in one call. Anything beyond this
// keeps its deterministic ID; the cap bounds token usage even when a 2000-row
// file has no contract_id column at all.
const SUGGEST_IDS_BATCH_CAP = 100;

async function suggestContractIds(client, drafts, inUseIds, { signal } = {}) {
  // Collect candidates: drafts whose contract ID was auto-generated. Cap at
  // SUGGEST_IDS_BATCH_CAP so this call stays bounded.
  const candidates = [];
  for (let i = 0; i < drafts.length && candidates.length < SUGGEST_IDS_BATCH_CAP; i++) {
    if (drafts[i]?._idAutoGenerated) {
      candidates.push({
        index: i,
        customer_id: drafts[i].customer_id,
        customer_name: drafts[i].customer_name,
        effective_start_date: drafts[i].effective_start_date,
        effective_end_date: drafts[i].effective_end_date,
      });
    }
  }
  if (candidates.length === 0) return;

  // The model needs to know which IDs are taken so it can avoid them. Cap the
  // listed in-use IDs to keep the input bounded; the post-pass guard catches
  // any collisions the model misses anyway.
  const inUseList = [...inUseIds];
  const shownInUse = inUseList.slice(0, 200);
  const inUseNote = inUseList.length > shownInUse.length
    ? ` (+ ${inUseList.length - shownInUse.length} more not shown — avoid your own previous suggestions in this response too)`
    : "";

  const userText =
    `Generate unique contract IDs for ${candidates.length} draft${candidates.length === 1 ? "" : "s"} from a bulk freight-commitment upload.\n\n` +
    `Drafts:\n` +
    candidates.map(c =>
      `  index ${c.index}: customer="${c.customer_name || "?"}" customer_id="${c.customer_id || "?"}" dates=${c.effective_start_date || "?"}–${c.effective_end_date || "?"}`
    ).join("\n") +
    `\n\nIn-use IDs to avoid (do not reuse): ${shownInUse.join(", ") || "(none)"}${inUseNote}\n\n` +
    `Return one suggestion per draft index. Each contract ID must be uppercase, derive from the customer name, and not collide with any in-use ID or any other suggestion in this response.`;

  const controller = new AbortController();
  if (signal) {
    if (signal.aborted) {
      const err = new Error("Suggestion cancelled."); err.code = "CANCELLED"; throw err;
    }
    signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  let timedOut = false;
  const timeoutHandle = setTimeout(() => { timedOut = true; controller.abort(); }, SUGGEST_IDS_TIMEOUT_MS);

  let response;
  try {
    response = await client.messages.create(
      {
        model: "claude-opus-4-7",
        // ~50 tokens per suggestion is a generous upper bound; cap covers the
        // batch even when every draft needs an ID.
        max_tokens: Math.min(8000, candidates.length * 60 + 200),
        system: [{ type: "text", text: SUGGEST_IDS_SYSTEM_PROMPT }],
        output_config: { format: { type: "json_schema", schema: SUGGEST_IDS_SCHEMA } },
        messages: [{ role: "user", content: userText }],
      },
      { signal: controller.signal },
    );
  } catch (e) {
    if (controller.signal.aborted) {
      const err = new Error(timedOut ? "Suggestion timed out." : "Suggestion cancelled.");
      err.code = timedOut ? "TIMEOUT" : "CANCELLED";
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timeoutHandle);
  }

  const textBlock = response.content.find(b => b.type === "text");
  if (!textBlock?.text) return;
  let parsed;
  try {
    parsed = JSON.parse(textBlock.text);
  } catch {
    return;
  }
  const suggestions = Array.isArray(parsed?.suggestions) ? parsed.suggestions : [];

  // Apply suggestions, ensuring uniqueness with a numeric suffix on collision.
  // Mutates `drafts` and `inUseIds` in place. We also have to release the
  // draft's previous deterministic ID from `inUseIds` so the same number can
  // be reused if the LLM picks something different.
  for (const s of suggestions) {
    if (typeof s?.index !== "number") continue;
    const idx = s.index;
    const draft = drafts[idx];
    if (!draft || !draft._idAutoGenerated) continue;
    const raw = String(s.contractId || "").trim().toUpperCase();
    if (!raw) continue;

    let candidate = raw;
    let suffix = 2;
    while (inUseIds.has(candidate)) {
      candidate = `${raw}_${suffix}`;
      suffix++;
      if (suffix > 99) break; // give up; keep the deterministic ID
    }
    if (inUseIds.has(candidate)) continue;

    inUseIds.delete(draft.contract_id);
    inUseIds.add(candidate);
    draft.contract_id = candidate;
    draft._idAutoGenerated = false;
    draft._idSuggestedByLLM = true;
  }
}

// ── Single LLM extraction call (used by both flows) ────────────────────────

// Default whole-document parse timeout. Streaming + adaptive thinking on bulk
// inputs can legitimately take a couple of minutes, but anything past 3 min is
// almost always a hung connection rather than slow progress.
const DEFAULT_LLM_TIMEOUT_MS = 180_000;

async function runLLMExtract(client, userContent, { signal, timeoutMs = DEFAULT_LLM_TIMEOUT_MS } = {}) {
  // Compose the caller's AbortSignal with our own timeout signal so either can
  // tear down the in-flight stream. When the user clicks Cancel, signal fires;
  // when the model takes too long, the timeout fires.
  const controller = new AbortController();
  if (signal) {
    if (signal.aborted) {
      const err = new Error("Parse cancelled."); err.code = "CANCELLED"; throw err;
    }
    signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  let timedOut = false;
  const timeoutHandle = timeoutMs > 0
    ? setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs)
    : null;

  let response;
  try {
    const stream = client.messages.stream(
      {
        model: "claude-opus-4-7",
        // Sized to fit bulk uploads — N contracts × ~1.5K tokens of JSON, plus
        // adaptive-thinking tokens which count against the same budget. 4096 was
        // tuned for single-contract uploads and clipped real bulk runs.
        max_tokens: 32000,
        system: [
          {
            type: "text",
            text: SYSTEM_PROMPT,
            cache_control: { type: "ephemeral" },
          },
        ],
        output_config: {
          format: {
            type: "json_schema",
            schema: COMMITMENT_SCHEMA,
          },
        },
        thinking: { type: "adaptive" },
        messages: [
          { role: "user", content: userContent },
        ],
      },
      { signal: controller.signal },
    );
    response = await stream.finalMessage();
  } catch (e) {
    if (controller.signal.aborted) {
      if (timedOut) {
        const err = new Error(`Parse timed out after ${Math.round(timeoutMs / 1000)}s — the model didn't respond in time.`);
        err.code = "TIMEOUT";
        throw err;
      }
      const err = new Error("Parse cancelled.");
      err.code = "CANCELLED";
      throw err;
    }
    throw e;
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }

  const textBlock = response.content.find((b) => b.type === "text");

  // Stop-reason routing — refusal is its own typed error so the modal can
  // surface it specifically.
  if (response.stop_reason === "refusal") {
    const err = new Error("The AI declined to process this document. Try a different file.");
    err.code = "REFUSAL";
    throw err;
  }

  // Try to parse what we have. On truncation (e.g. stop_reason === "max_tokens"
  // mid-array), recover the contracts that completed before the cutoff so the
  // user gets a usable result instead of a hard failure.
  let contracts = [];
  let recoveredFromTruncation = false;
  if (textBlock?.text) {
    try {
      const parsed = JSON.parse(textBlock.text);
      contracts = Array.isArray(parsed?.contracts) ? parsed.contracts : [];
    } catch {
      contracts = recoverContractsFromTruncatedJson(textBlock.text);
      recoveredFromTruncation = contracts.length > 0;
    }
  }

  if (contracts.length === 0) {
    if (response.stop_reason === "max_tokens") {
      const err = new Error("Response too large — try a smaller sample or break the file into pieces.");
      err.code = "MAX_TOKENS";
      throw err;
    }
    const err = new Error(`AI returned no contracts (stop_reason: ${response.stop_reason || "unknown"}).`);
    err.code = "EMPTY";
    throw err;
  }

  return { contracts, response, recoveredFromTruncation };
}

// Best-effort recovery of complete `{...}` objects from a truncated structured-
// output JSON response. The schema is `{"contracts":[{...},{...},...]}`, so we
// find the array start and scan forward, pulling out balanced-brace objects
// until we hit truncation. Returns the parsed contract objects we managed to
// salvage. Pure string-walking — no regex (regex can't reliably balance braces
// inside string literals with escapes).
function recoverContractsFromTruncatedJson(text) {
  const m = text.match(/"contracts"\s*:\s*\[/);
  if (!m) return [];
  const recovered = [];
  let i = m.index + m[0].length;

  while (i < text.length) {
    // Skip whitespace + commas between objects.
    while (i < text.length && (text[i] === " " || text[i] === "\n" || text[i] === "\r" || text[i] === "\t" || text[i] === ",")) i++;
    if (i >= text.length || text[i] !== "{") break;

    // Walk to the matching closing brace, respecting strings and escapes.
    let depth = 0;
    let inStr = false;
    let esc = false;
    let end = -1;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (esc) { esc = false; continue; }
      if (ch === "\\" && inStr) { esc = true; continue; }
      if (ch === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) { end = j; break; }
      }
    }

    if (end === -1) break; // truncated mid-object — stop here

    try {
      recovered.push(JSON.parse(text.slice(i, end + 1)));
    } catch {
      break; // shouldn't happen if braces balance, but bail safely
    }
    i = end + 1;
  }
  return recovered;
}

// ── Build the message content from the file ────────────────────────────────

async function buildUserContent(file) {
  const ext = (file.name.split(".").pop() || "").toLowerCase();

  // PDF — pass to Claude as a native document content block. The model
  // ingests the raw PDF including any tables / images.
  if (ext === "pdf") {
    const base64 = await fileToBase64(file);
    return [
      {
        type: "document",
        source: {
          type: "base64",
          media_type: "application/pdf",
          data: base64,
        },
        title: file.name,
        cache_control: { type: "ephemeral" },
      },
      {
        type: "text",
        text:
          "Extract the commitment contract data from the attached PDF and return JSON matching the schema.",
      },
    ];
  }

  // Plain-text formats — read as text and embed in the prompt. CSV is handled
  // separately (parseTabular) so it doesn't reach this branch.
  if (["txt", "md", "json", "yml", "yaml"].includes(ext)) {
    const text = await file.text();
    return [
      {
        type: "text",
        text:
          "Extract the commitment contract data from the following " +
          ext.toUpperCase() +
          " document and return JSON matching the schema.\n\n```" +
          ext +
          "\n" +
          text +
          "\n```",
      },
    ];
  }

  // DOCX (Word, OOXML) — extract raw text in-browser via mammoth, then send
  // as a text block. mammoth preserves paragraph structure which is what
  // the model needs to identify commitment fields.
  if (ext === "docx") {
    const arrayBuffer = await file.arrayBuffer();
    const result = await mammoth.extractRawText({ arrayBuffer });
    if (!result.value || !result.value.trim()) {
      const err = new Error("DOCX appears to be empty or unreadable.");
      err.code = "EMPTY_DOC";
      throw err;
    }
    return [
      {
        type: "text",
        text:
          "Extract the commitment contract data from the following Word document (text extracted from .docx) and return JSON matching the schema.\n\nFile: " +
          file.name +
          "\n\n```\n" +
          result.value +
          "\n```",
      },
    ];
  }

  // XLSX/XLS are handled by parseTabular (the hybrid path) so they don't
  // reach this branch.

  // Legacy .doc (binary OLE2) — no maintained browser parser. Tell the user
  // exactly what to do instead.
  if (ext === "doc") {
    const err = new Error(
      "Legacy .doc (Word 97-2003 binary) isn't supported in the browser. Open in Word and Save As .docx, or export to PDF."
    );
    err.code = "UNSUPPORTED_TYPE";
    throw err;
  }

  const err = new Error(
    `File type ".${ext}" isn't supported. Use PDF, DOCX, XLSX, XLS, TXT, CSV, or MD.`
  );
  err.code = "UNSUPPORTED_TYPE";
  throw err;
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      // result is "data:<mime>;base64,<payload>" — slice off the prefix
      const comma = String(result).indexOf(",");
      resolve(comma >= 0 ? String(result).slice(comma + 1) : String(result));
    };
    reader.onerror = () => reject(reader.error || new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}
