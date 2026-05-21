# Commitment Uploader — Team Guide

This is the multi-file document uploader inside the Commitment Manager. It
ingests up to 50 PDFs / Word docs / spreadsheets / CSVs at once, groups
tabular files by schema, lets Claude pick the right sheet from multi-sheet
workbooks, parses everything in parallel, surfaces conflicts, and produces
contract drafts the operator approves batch-by-batch.

Use this doc to:
- Understand the uploader end-to-end before touching code.
- Mount it in another app or extract just the bits you need.
- Onboard a new engineer to the parse pipeline + UI.

A broader extraction guide for the whole Commitment Manager lives at
[CLAUDE.md](CLAUDE.md). This file is focused only on the uploader.

## What it does, in one paragraph

Operator clicks the upload button → drag-drops one or many files (or picks
via the OS dialog) → modal shows an **inspecting** loader (rotating status
messages) while we read headers and ask Claude which sheet to use for any
multi-sheet xlsx → modal shows a **triage view** grouping tabular files by
header fingerprint and listing one-off documents → operator can drop more
files into the triage list, override the sheet pick, or remove files →
press **Parse N files** → files parse in parallel (≤4 in flight) → modal
goes to **review** with per-batch tabs, per-file chips inside each batch, and
the existing contract-grid editor → operator approves one batch at a time.
The X close button becomes "Close uploader — processing will continue"
during parsing, the upload icon shows a spinning ring (loading) then a green
checkmark + radiating pulse (done) while the modal is hidden, and a toast
fires when parsing finishes minimized.

## Files

**Required:**

- [src/components/commitment-manager.jsx](src/components/commitment-manager.jsx) — holds the entire UI. The uploader-specific bits live here:
  - `UploadModal` — the modal shell + state machine.
  - `UploadFab` — the upload button with progress ring + done pulse.
  - `TriageView` — the post-pick grouping view (drop more files, override sheet, remove).
  - `TriageLoading` — the rotating-message loader during inspection.
  - `BatchTabBar`, `FileChipBar`, `BatchConflictBanner`, `FailedFileTile` — batch/file navigation in the review stage.
  - `GridView`, `MapFieldsView`, `SqlView`, `SourceView`, `SheetPickerView`, `ContractForm`, `ParserNotes` — review-stage surfaces.
  - `validateDraft`, `buildPassiveSeedDrafts`, `mockParseDocument`, helpers (`makeFileEntry`, `groupFilesIntoBatches`, `regroupAfterSheetPicks`, `detectBatchConflict`, `batchTitle`, `batchStatusLabel`, `sampleHeadersLabel`).
- [src/lib/parse-commitment-llm.js](src/lib/parse-commitment-llm.js) — Claude pipeline. Exports `parseCommitmentDocument`, `inspectSheets`, `buildDraftsFromMapping`, `withLegacyAliases`, `VALID_CONTRACT_FIELDS`, `VALID_LANE_FIELDS`.
- [src/lib/fingerprint-files.js](src/lib/fingerprint-files.js) — hash a file's headers into a fingerprint key so two files with the same schema bucket together. Exports `inspectFileForGrouping`, `fingerprintFromHeaders`, `realignMappingToFileHeaders`, `readTopHeaders`, `normalizeHeader`, `isTabularExt`, `getFileExt`.
- [src/lib/concurrency-limit.js](src/lib/concurrency-limit.js) — `createLimiter(max)` semaphore that caps in-flight parses.
- [src/lib/sql-from-mapping.js](src/lib/sql-from-mapping.js) — DuckDB SQL generator from a column mapping. Used by the large-file path.
- [src/lib/duckdb-runner.js](src/lib/duckdb-runner.js) — loads DuckDB-WASM, exposes `loadTable()` and `runQuery()`.
- [src/lib/commitment-health.js](src/lib/commitment-health.js) — `validateContract` powers the per-draft "missing required fields" gate.

**Styles:** all uploader classes are prefixed `cmt-` in [src/styles.css](src/styles.css). Grep + copy by prefix:
- `cmt-modal-*`, `cmt-dropzone*`, `cmt-parsing*`, `cmt-error*`
- `cmt-triage*`, `cmt-batch-tabs`, `cmt-batch-tab*`, `cmt-batch-conflict-banner`
- `cmt-file-chips`, `cmt-file-chip*`, `cmt-file-failed*`
- `cmt-bulk-switcher`, `cmt-bulk-chip*`
- `cmt-review-banner*`, `cmt-review-tabs`, `cmt-review-tab*`
- `cmt-grid-*` (includes `cmt-grid-fill-btn` for the fill-down ↓ button + tooltip)
- `cmt-upload-fab*` (includes `is-loading` ring and `is-done` pulse)
- `cmt-overall-progress*`
- `cmt-modal-minimize-btn` (the "Close uploader — processing will continue" button)

## Dependencies

From [package.json](package.json):

```
@anthropic-ai/sdk     # Claude client (dangerouslyAllowBrowser: true)
mammoth               # DOCX → HTML for the Source view
xlsx                  # XLSX/XLS reader for sheet inspection + extraction
@duckdb/duckdb-wasm   # In-browser SQL for the large-file transform path
react, react-dom
```

CSVs parse inline (no library). PDFs go to Claude as native document blocks.

## Environment

- `VITE_ANTHROPIC_API_KEY` — needed for: smart sheet pick, column mapping, full extraction, row recovery, contract-ID generation. Without it: header fingerprinting + grouping still works (deterministic); each file falls back to `mockParseDocument` for parse results.

`dangerouslyAllowBrowser: true` is OK for an internal tool. **If shipping to external users, proxy Claude through your backend** — don't ship the key.

## Mounting the modal

The uploader is rendered by `CommitmentManager`, but you can extract just
`UploadModal` and run it standalone. Wire it up like this:

```jsx
import { UploadModal } from "./commitment-manager.jsx";

const [uploadOpen, setUploadOpen] = useState(false);
const [uploadActive, setUploadActive] = useState(false);
const [uploadProgress, setUploadProgress] = useState(null);

return (
  <>
    <UploadFab
      onClick={() => { setUploadOpen(true); setUploadActive(true); }}
      progress={uploadProgress}
      isMinimized={uploadActive && !uploadOpen}
    />
    {(uploadOpen || uploadActive) && (
      <UploadModal
        // Visibility — modal stays mounted (preserves session) but hides
        // when visible=false. The parse keeps running in the background.
        visible={uploadOpen}

        // Required callbacks
        onApprove={(drafts) => createContracts(drafts)}
        onCancel={() => { setUploadOpen(false); setUploadActive(false); setUploadProgress(null); }}

        // Background-session callbacks (optional but recommended)
        onMinimize={() => setUploadOpen(false)}
        onProgress={setUploadProgress}
        onParsingComplete={({ ready, failed, total }) => {
          if (!uploadOpen) toast(`Parsing complete — ${ready} of ${total} files ready to review`);
        }}

        // Required context
        existingContractIds={contracts.map(c => c.contractId)}

        // Optional: pre-seed (e.g. passive-account classification)
        initialDrafts={null}
      />
    )}
  </>
);
```

## State model (UploadModal)

The modal walks through these stages:

```
idle → inspecting → triage → parsing → review
                         ↘            ↗
                          (cancel-all returns to triage)
```

- **idle** — dropzone, waiting for files.
- **inspecting** — reading headers + running `inspectSheets()` per multi-sheet xlsx. Shows `TriageLoading` with 5 rotating messages (~2s each, one's a joke).
- **triage** — `TriageView` shows detected batches; operator can drop more files, swap sheets, remove files. Parsing doesn't start until they click "Parse N files".
- **parsing** — parallel parses run via the `createLimiter(4)` semaphore. Operator can:
  - Wait, OR
  - Click "Close uploader — processing will continue" (top-right) to minimize. The upload FAB now shows a spinning ring; click it to come back.
- **review** — per-batch tab bar + per-file chip bar + draft chip switcher + existing Grid / Source / Map fields / SQL tabs. Approve one batch → modal stays open with remaining batches. Approve last batch → modal closes.
- **error** — for whole-modal-fatal failures (>50 files, file-read crash). Per-file errors don't reach this stage; they show inline `FailedFileTile`.

Closing the modal during inspecting/triage/parsing/review **minimizes**
(preserves session). Closing during idle/error fully discards. Footer
"Cancel" button always fully discards.

### Batches & files

State shape (simplified):

```js
batches: [
  {
    id, kind: "tabular" | "tabular-pending" | "document" | "error",
    fingerprint: "csv|cust,end,id,..." | null,
    representativeHeaders: [...],
    files: [
      {
        id, file: File, name, ext, size,
        headers, sheetName, sheetInfo,
        inspectionKind, inspectionError,
        status: "queued" | "parsing" | "ready" | "failed" | "cancelled",
        progress: { stage },
        drafts: Draft[] | null,
        parsedBy: "claude" | "mock" | null,
        error: { code, message } | null,
      },
    ],
    conflict: null | { kind: "mapping-disagreement", details: [...] },
    appliedMapping: null | { contractFields, laneFields },
  },
],
activeBatchId, activeFileId, activeIdx
```

Each `Draft` carries `_columnMapping`, `_rawRows`, `_originalMapping` on
`drafts[0]` so the Map fields tab can re-derive without re-reading the file.
Stripped before `onApprove` is called.

## Key features

### 1. Multi-file upload with schema grouping

Drop up to **50 files** at once (hard cap; 51+ rejects with an explanatory
error). Tabular files (csv / xlsx / xls) are grouped by an extension +
normalized-header-set fingerprint. Two files with the same column names in
different order match. Two files with the same logical schema but one extra
"Notes" column do NOT match. PDFs / DOCX / TXT / MD bypass fingerprinting —
each becomes its own one-file `document` batch.

Fingerprint normalization (mirrors `parse-commitment-llm.js` header heuristic
so the fingerprint matches what the parser will see):
- lowercase
- trim
- strip whitespace, underscores, hyphens, punctuation
- dedup + sort

### 2. Smart sheet picker for multi-sheet xlsx

For every multi-sheet xlsx in the upload, we call `inspectSheets()` in
parallel during the inspecting stage. The function returns `{ sheets,
recommended, llmCalled }`:
- Each sheet gets a `score` and `reasoning` from Claude.
- The recommended sheet's headers are used to fingerprint the file, so files
  whose "real" sheet schemas match get grouped — even if the source sheet has
  a different display name.
- The triage row shows a dropdown pre-selected to the recommendation, marked
  with ★ in the option list, with a ✨ sparkle next to it when the LLM made
  the call. Hover tooltip shows the reasoning. Operator can override.

Without an API key, falls back to a deterministic recommendation (sheet with
the most non-trivial size).

### 3. Add more files during triage

The triage view is itself a drop target. Drop more files anywhere on the
list to add them — they inspect in the background (inline "Adding N files…"
pill at the top), then merge into existing batches by fingerprint. The
"Add more files" button next to Cancel does the same via the OS picker.

50-file cap is enforced on add. Slot counter in the summary ("48 slots
left") gives the operator visibility before they overflow.

### 4. Parallel parsing + concurrency cap

`createLimiter(4)` caps in-flight `parseCommitmentDocument` calls at 4.
Justification:
- Each parse can fan out to 2–5 Claude calls (column mapping, gap-fill,
  contract IDs, row recovery).
- The browser-side Anthropic client shares the API key with Atlas, customer
  brief, and network chat.
- DuckDB-WASM is single-threaded — files >200 rows queue inside it anyway.

Per-file failures don't block the batch's other files. Failed files show a
`FailedFileTile` in their slot with Retry / Remove actions.

### 5. Conflict detection + mapping propagation

After all files in a tabular batch reach `ready`, we scan each file's
`_columnMapping.contractFields` + `laneFields` and flag conflicts when:
- A required canonical field (`customer_id`, `contract_id`,
  `effective_start_date`, `effective_end_date`, lane `origin`,
  `destination`) maps from >1 distinct source header, OR
- An optional field maps from >1 distinct source header across >30% of files.

Conflicts surface in a `BatchConflictBanner` at the top of the review.
Resolve by editing the mapping on any file in **Map fields**; the edit
auto-propagates to every other ready file in the batch via
`buildDraftsFromMapping` + `realignMappingToFileHeaders` (handles header
casing/punctuation differences between files in the same fingerprint group).

LLM row-recovery is skipped during propagation (`runLLMRowRecovery: false`)
to keep remaps fast. DuckDB re-runs internally per file for the >200-row
SQL path.

### 6. Per-batch approve

Approve is **all-or-nothing per batch**, not per upload. Each batch has its
own approve button that flips to disabled until every ready file's drafts
validate. The other batches stay editable in the background. After approving
a batch, that batch is removed from the modal and the next one becomes
active. Approve the last batch → modal closes.

### 7. Fill-down in the lane grid

Every editable lane cell (text input, number input, basis dropdown, Yes/No
select) has a hover-revealed ↓ button in its top-right corner. Click it to
copy that cell's value into every lane **below** it (handy for setting
`revenue_basis = BY-MILE` or `equipment_type = DRY VAN` across 50 lanes at
once). Tooltip: "Apply all to below". Toast confirms: `Filled equipment_type
into 3 lanes below`. Button is suppressed on the last row (nothing below)
and when there's only one lane.

### 8. Minimize during parsing

The X close button in the modal head becomes a labeled button reading
**"✕ Close uploader — processing will continue"** while
`stage === "parsing"`. Clicking it:
- Hides the modal (session stays alive).
- Upload FAB switches to `is-loading` state: spinning conic-gradient ring
  around the button, upload arrow stays put in the center, badge shows
  `done/total` count.
- When parsing finishes while minimized, the FAB switches to `is-done`
  state: green background, checkmark icon, two radiating pulse rings
  emanating outward. A toast fires: `Parsing complete — N of M files ready
  to review`.
- Click the FAB → modal re-opens to the review screen with all drafts
  intact.

Escape key and backdrop click follow the same "minimize if there's work,
discard if idle" rule.

## Where Claude is called

All calls use `claude-opus-4-7` for structure-heavy work and
`claude-sonnet-4-6` for narrative streaming. Every call uses prompt caching
on the system prompt and `{ signal }` for cancellation.

In [src/lib/parse-commitment-llm.js](src/lib/parse-commitment-llm.js):
- **Sheet picker** (~line 500) — picks the most-likely sheet from a multi-sheet workbook.
- **Column mapping** (~line 1600) — source header → canonical field with confidence scores.
- **Full extraction** (~line 2100) — small-file fast path; produces fully-formed drafts.
- **Row recovery** (~line 1010) — fills gaps after the SQL transform.
- **Contract-ID generation** (~line 2250) — smarter IDs when the source has none.
- **Document classification + tabular parse** (~line 2340) — used for non-table documents.

### Schema constraints (Anthropic structured output)

- No `oneOf` / `anyOf` / `allOf`.
- Every object must have `additionalProperties: false`.
- Max 24 optional parameters across the entire schema tree.

Hit these → 400s. Keep schemas flat when extending.

## Contract draft shape

Drafts produced by the uploader (matches the contract shape used by the
broader Commitment Manager):

```js
{
  // Operational (snake_case)
  customer_id, customer_name, contract_id,
  effective_start_date, effective_end_date,
  contract_type, contract_volume, volume_frequency,
  brokerage_permission_status, brokerage_sometimes, can_reschedule,
  internal_source, can_reallocate, equipment_type, percent_acceptance_required,
  lanes: [
    {
      lane_cid, origin, destination, origin_region, destination_region,
      facility_id, equipment_type, lane_volume,
      revenue, revenue_basis, fuel_surcharge, fuel_surcharge_basis,
      accessorial_surcharge, other_revenue_charges, static_cost,
      total_loaded_mileage, weight, number_of_pallets, are_pallets_required,
      is_origin_live_load, is_destination_live_unload, driver_type,
    },
  ],
  parserNotes: [...],
  sourceFile, _source, _mappedBy,

  // Legacy aliases (camelCase) added by withLegacyAliases — keep the
  // existing review form / list / detail views rendering unchanged.
  customerId, contractId, startDate, endDate, volFrequency, canBroker,
  totalCommittedVolume, totalLanes, lanes (with dest, originRegion, etc.),
}
```

`validateDraft()` (commitment-manager.jsx) gates approve on required fields:
`customer_id`, `contract_id`, `effective_start_date`,
`effective_end_date`, `can_reschedule`, `brokerage_permission_status`
(+ `brokerage_sometimes` when status is `S`).

## Customization points

| Want to change… | Where |
|---|---|
| 50-file limit | `MAX_FILES_PER_UPLOAD` in commitment-manager.jsx |
| Concurrency cap | `PARSE_CONCURRENCY` in commitment-manager.jsx |
| Loading messages (rotating) | `TRIAGE_LOADING_STATEMENTS` in commitment-manager.jsx |
| Required fields for approve gate | `REQUIRED_FIELDS` in commitment-health.js + `validateDraft` |
| Fingerprint normalization | `normalizeHeader` in fingerprint-files.js |
| Sheet picker prompt | `inspectSheets` userText in parse-commitment-llm.js |
| Column mapping prompt | `inferMapping` in parse-commitment-llm.js |
| Accepted file types | `<input accept="…">` in UploadModal dropzone + add-more-files input |

## Gotchas

- **Stale Vite error logs after a parse error**: if you see "Unterminated regular expression" or similar in Vite logs for a file that compiles fine — those are usually stale errors from an in-progress edit. The most recent `hmr update` log is the source of truth.
- **DuckDB cold start**: ~1.5s on first SQL transform. Subsequent files reuse the loaded instance. Across 50 large files this is ~50s wall-clock; we show progress.
- **Memory**: 50 XLSX × 1000 rows × `_rawRows` stash ≈ ~250MB JS heap. v1 keeps the existing "stash only on `drafts[0]`" rule; flag for v2 if it bites.
- **API rate limits**: 4 in-flight × ~3 Claude calls each ≈ 12 concurrent. Rate-limit errors surface per file; operator retries.
- **Fingerprint false negatives**: one extra "Notes" column splits otherwise-identical files. Operator can manually merge by overriding the sheet or removing the outlier in triage.
- **Document batches with multiple drafts**: a single PDF can yield multiple drafts (Book of Business). The file chip bar is hidden when `files.length === 1` to keep the UX clean — dive straight to draft chips.
- **Passive-seed path**: `initialDrafts` pre-fills with passive-account customer rows, bypasses triage entirely, mounts straight in review with one synthetic batch + file.
- **Per-file `_rawRows` on `drafts[0]` only**: required by the Map fields propagation flow. Drafts 1..N within the same file share the same rawRows reference — don't deep-clone.

## Suggested extraction steps

1. Copy the core files into your repo, mirroring `src/components/` and `src/lib/`.
2. Add the npm deps to your `package.json`.
3. Copy the `cmt-*`-prefixed CSS classes into your stylesheet.
4. Set `VITE_ANTHROPIC_API_KEY` (or rename for your bundler's env-var prefix; the code reads `import.meta.env.VITE_ANTHROPIC_API_KEY`).
5. Mount `<UploadModal>` from a button in your app using the prop wiring above.
6. Verify by:
   - Uploading a single CSV (smoke).
   - Uploading 10 CSVs with mixed schemas (verifies grouping + per-batch approve).
   - Uploading a multi-sheet xlsx (verifies smart sheet picker).
   - Minimizing mid-parse and confirming the FAB ring + done pulse + toast (verifies the background-session flow).
   - Triggering a conflict (two files with the same headers but Claude maps "Customer" differently) and confirming the banner + propagation resolution.

## Things to know before changing things

- The parser is treated as a black box from the modal's perspective. We call
  `parseCommitmentDocument(file, { signal, existingContractIds, sheetName })`
  once per file with a per-file AbortController.
- Mapping edits flow through `buildDraftsFromMapping(client, rows, mapping,
  fileName, existingContractIds, { mappedBy: "user-edited", runLLMRowRecovery:
  false })`. The function re-runs `refineMappingByValuePatterns` internally,
  so the propagated mapping may diverge slightly per file's sample rows.
  That's intended (data-aware refinement); the displayed "applied mapping" is
  the pre-refinement user edit, consistent across the batch.
- Don't mount UploadModal conditionally on parsing state — keep it mounted
  whenever `uploadActive` is true so the session survives close/open. Toggle
  the `visible` prop, not the mount.
