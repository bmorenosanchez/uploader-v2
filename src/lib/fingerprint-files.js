// Header-based fingerprinting for the multi-file upload flow.
//
// The upload modal calls these helpers to group tabular files (CSV/XLSX/XLS)
// by their column structure so a single column-mapping decision can apply to
// every file in the group. Non-tabular documents (PDF/DOCX/TXT/MD) bypass
// fingerprinting and each become their own one-file batch.
//
// Fingerprint shape:
//   `${ext}|${sortedNormalizedHeaders.join(",")}`
//
// Two files with the same column names in different orders (or with casing /
// punctuation differences) match the same fingerprint — this is what lets the
// operator map columns once and replay the mapping across the group.

import * as XLSX from "xlsx";

const TABULAR_EXTS = ["csv", "xlsx", "xls"];

// Normalize a header string for fingerprint comparison. Mirrors the
// normalization used by inferHeaderMapping in parse-commitment-llm.js so
// "Customer ID" and "customer_id" collapse to the same key.
export function normalizeHeader(h) {
  return String(h ?? "")
    .toLowerCase()
    .trim()
    .replace(/[\s_\-]+/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

export function getFileExt(name) {
  const parts = String(name || "").split(".");
  if (parts.length < 2) return "";
  return parts.pop().toLowerCase();
}

export function isTabularExt(ext) {
  return TABULAR_EXTS.includes(ext);
}

// Read the first row of a tabular file as the header set. CSV and single-sheet
// XLSX/XLS resolve immediately; multi-sheet XLSX returns `{ multiSheet: true,
// sheets: [...] }` so the caller can defer until the user picks a sheet.
export async function readTopHeaders(file, ext) {
  if (ext === "csv") {
    const text = await file.text();
    const wb = XLSX.read(text, { type: "string", cellDates: true, dateNF: "mm/dd/yy" });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet, { defval: "", raw: false });
    return { multiSheet: false, headers: rows.length > 0 ? Object.keys(rows[0]) : [] };
  }
  if (ext === "xlsx" || ext === "xls") {
    const arrayBuffer = await file.arrayBuffer();
    const wb = XLSX.read(arrayBuffer, { type: "array", cellDates: true, dateNF: "mm/dd/yy" });
    const sheetNames = wb.SheetNames || [];
    if (sheetNames.length === 0) return { multiSheet: false, headers: [] };
    if (sheetNames.length > 1) {
      // Defer fingerprinting — the user picks a sheet in triage and we
      // re-fingerprint with the chosen sheet's headers.
      const sheets = sheetNames.map(name => {
        const sheet = wb.Sheets[name];
        const rows = XLSX.utils.sheet_to_json(sheet, { defval: "", raw: false });
        return {
          name,
          headers: rows.length > 0 ? Object.keys(rows[0]) : [],
          rowCount: rows.length,
        };
      });
      // Same heuristic as inspectSheets: largest data wins as the default.
      const recommended = [...sheets]
        .sort((a, b) => (b.headers.length * b.rowCount) - (a.headers.length * a.rowCount))[0]?.name
        || sheetNames[0];
      return { multiSheet: true, sheets, recommended };
    }
    const sheet = wb.Sheets[sheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet, { defval: "", raw: false });
    return { multiSheet: false, headers: rows.length > 0 ? Object.keys(rows[0]) : [] };
  }
  return { multiSheet: false, headers: [] };
}

// Compute the fingerprint key for a list of headers. Returns null if there
// are no usable headers (file is empty / unsupported / multi-sheet pending).
export function fingerprintFromHeaders(ext, headers) {
  if (!headers || headers.length === 0) return null;
  const normalized = headers.map(normalizeHeader).filter(Boolean);
  if (normalized.length === 0) return null;
  const sorted = Array.from(new Set(normalized)).sort();
  return `${ext}|${sorted.join(",")}`;
}

// Inspect a file enough to compute a fingerprint. Returns:
//   { kind: "tabular",          ext, headers, key: string }              — ready to group
//   { kind: "tabular-pending",  ext, sheets, recommended }               — needs sheet pick
//   { kind: "document",         ext }                                    — bypass grouping
//   { kind: "error",            ext, message }                           — couldn't read
export async function inspectFileForGrouping(file) {
  const ext = getFileExt(file.name);
  if (!isTabularExt(ext)) {
    return { kind: "document", ext };
  }
  try {
    const result = await readTopHeaders(file, ext);
    if (result.multiSheet) {
      return { kind: "tabular-pending", ext, sheets: result.sheets, recommended: result.recommended };
    }
    const key = fingerprintFromHeaders(ext, result.headers);
    if (!key) {
      return { kind: "error", ext, message: "Empty or unreadable table." };
    }
    return { kind: "tabular", ext, headers: result.headers, key };
  } catch (err) {
    return { kind: "error", ext, message: err?.message || String(err) };
  }
}

// Re-map a user-edited column mapping (source-header keys) onto a different
// file's raw header strings within the same fingerprint group.
//
// Why this exists: two CSVs from different exporters can share a fingerprint
// ("Customer ID" and "customer_id" both normalize to "customerid") but the
// raw header strings differ. When we propagate a mapping from file A to file
// B, we need to translate the source-header keys from A's casing to B's.
//
// Returns a new mapping object. Any source headers in the input mapping that
// don't have a corresponding normalized match in `targetHeaders` are dropped
// — those columns simply don't exist on the target file.
export function realignMappingToFileHeaders(mapping, targetHeaders) {
  const normalizedToTarget = new Map();
  for (const h of targetHeaders) {
    const k = normalizeHeader(h);
    if (k && !normalizedToTarget.has(k)) normalizedToTarget.set(k, h);
  }
  const realignFieldGroup = (group) => {
    const out = {};
    for (const [srcHeader, canonical] of Object.entries(group || {})) {
      const k = normalizeHeader(srcHeader);
      const targetHeader = normalizedToTarget.get(k);
      if (targetHeader) out[targetHeader] = canonical;
    }
    return out;
  };
  return {
    ...mapping,
    contractFields: realignFieldGroup(mapping.contractFields),
    laneFields: realignFieldGroup(mapping.laneFields),
  };
}
