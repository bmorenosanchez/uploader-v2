// Agent manifest parsing + validation.
//
// Agents arrive as a folder (or a single .zip — not implemented yet, day 1
// is folder/file drop only) containing a `manifest.json` plus an entry JS
// module. We read both as text via FileReader, validate the manifest, then
// hand a normalized record to the install flow.

export const SCHEMA_VERSION = 1;

export const KNOWN_SCOPES = {
  "contracts:read": { label: "Read contracts", live: true },
  "contracts:write": { label: "Create draft contracts", live: true },
  "loads:read": { label: "Read loads", live: true },
  "loads:write": { label: "Accept loads", live: true },
  "customers:read": { label: "Read customers", live: true },
  "network:read": { label: "Read network state", live: true },
  // Reserved for future use — manifests can declare them, but calling the
  // matching SDK method at runtime throws "not yet supported".
  "commitments:read": { label: "Read commitments (future)", live: false },
  "commitments:write": { label: "Mutate commitments (future)", live: false },
  "classifications:read": { label: "Read customer classifications (future)", live: false },
  "classifications:write": { label: "Mutate classifications (future)", live: false },
  "audit:write": { label: "Append audit entries (future)", live: false },
};

export const MAX_SOURCE_BYTES = 256 * 1024;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const VALID_INPUT_TYPES = new Set(["string", "number", "boolean", "select"]);

export function validateManifest(json) {
  const errors = [];
  if (!json || typeof json !== "object") {
    return { ok: false, errors: ["manifest.json is not a JSON object"] };
  }
  if (json.schemaVersion !== SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${SCHEMA_VERSION} (got ${JSON.stringify(json.schemaVersion)})`);
  }
  if (typeof json.id !== "string" || !ID_RE.test(json.id)) {
    errors.push(`id must match ${ID_RE} (got ${JSON.stringify(json.id)})`);
  }
  if (typeof json.name !== "string" || !json.name.trim()) {
    errors.push("name is required");
  }
  if (typeof json.entry !== "string" || !json.entry.trim()) {
    errors.push("entry is required (path to ES module, e.g. \"index.js\")");
  }
  if (!Array.isArray(json.scopes)) {
    errors.push("scopes must be an array");
  } else {
    for (const s of json.scopes) {
      if (typeof s !== "string" || !KNOWN_SCOPES[s]) {
        errors.push(`unknown scope: ${JSON.stringify(s)}`);
      }
    }
  }
  if (json.inputs != null) {
    if (!Array.isArray(json.inputs)) {
      errors.push("inputs must be an array");
    } else {
      json.inputs.forEach((inp, i) => {
        if (!inp || typeof inp !== "object") {
          errors.push(`inputs[${i}] is not an object`);
          return;
        }
        if (typeof inp.key !== "string" || !inp.key) errors.push(`inputs[${i}].key is required`);
        if (!VALID_INPUT_TYPES.has(inp.type)) errors.push(`inputs[${i}].type must be one of ${[...VALID_INPUT_TYPES].join(", ")}`);
        if (inp.type === "select" && !Array.isArray(inp.options)) errors.push(`inputs[${i}].options[] required for select type`);
      });
    }
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    manifest: {
      schemaVersion: SCHEMA_VERSION,
      id: json.id,
      name: json.name.trim(),
      description: typeof json.description === "string" ? json.description : "",
      version: typeof json.version === "string" ? json.version : "0.0.0",
      entry: json.entry,
      scopes: json.scopes,
      inputs: Array.isArray(json.inputs) ? json.inputs : [],
    },
  };
}

// Read a single File object as UTF-8 text.
function readFileText(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error(`failed to read ${file.name}`));
    r.onload = () => resolve(String(r.result || ""));
    r.readAsText(file);
  });
}

// Walk a directory FileSystemEntry recursively and collect File objects.
function readDirectoryEntry(entry, prefix = "") {
  return new Promise((resolve, reject) => {
    if (entry.isFile) {
      entry.file((file) => resolve([{ path: prefix + entry.name, file }]), reject);
      return;
    }
    if (!entry.isDirectory) { resolve([]); return; }
    const reader = entry.createReader();
    const all = [];
    const readBatch = () => {
      reader.readEntries(async (entries) => {
        if (!entries.length) { resolve(all); return; }
        for (const e of entries) {
          const sub = await readDirectoryEntry(e, prefix + entry.name + "/");
          all.push(...sub);
        }
        readBatch();
      }, reject);
    };
    readBatch();
  });
}

// Parse a drop event's DataTransfer into a list of { path, file } records.
// Supports folder-drop (via webkitGetAsEntry) and individual file drops.
export async function readDataTransfer(dataTransfer) {
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  const out = [];
  if (items.length && typeof items[0].webkitGetAsEntry === "function") {
    for (const item of items) {
      if (item.kind !== "file") continue;
      const entry = item.webkitGetAsEntry();
      if (!entry) continue;
      const records = await readDirectoryEntry(entry);
      out.push(...records);
    }
    if (out.length) return out;
  }
  // Fallback — flat file list (no folder structure).
  const files = dataTransfer.files ? Array.from(dataTransfer.files) : [];
  return files.map(f => ({ path: f.name, file: f }));
}

// Given a list of { path, file } records, extract manifest + entry source.
// Returns { manifest, source, files } or throws on bad input.
export async function parseUpload(records) {
  if (!records.length) throw new Error("No files dropped.");
  // The manifest may be at the root or one level deep (folder-drop wraps).
  const manifestRecord = records.find(r => r.path.endsWith("manifest.json"));
  if (!manifestRecord) throw new Error("manifest.json missing from upload.");
  const manifestText = await readFileText(manifestRecord.file);
  let manifestJson;
  try {
    manifestJson = JSON.parse(manifestText);
  } catch (err) {
    throw new Error(`manifest.json is not valid JSON: ${err.message}`);
  }
  const v = validateManifest(manifestJson);
  if (!v.ok) throw new Error(v.errors.join("\n"));
  const { manifest } = v;
  // Locate entry file. Manifest path is relative; match by suffix.
  const entryRecord = records.find(r => r.path.endsWith("/" + manifest.entry) || r.path === manifest.entry);
  if (!entryRecord) throw new Error(`entry file "${manifest.entry}" not found in upload.`);
  const source = await readFileText(entryRecord.file);
  if (source.length > MAX_SOURCE_BYTES) {
    throw new Error(`entry source is ${source.length} bytes; max is ${MAX_SOURCE_BYTES}.`);
  }
  // Smoke check — parse with new Function in module mode is fragile, so we
  // just check it can be wrapped without throwing a syntax error.
  try {
    new Function(`return (async () => { ${source.replace(/^export\s+default\s+/m, "return ")} })`);
  } catch (err) {
    throw new Error(`entry "${manifest.entry}" failed to parse: ${err.message}`);
  }
  return { manifest, source };
}
