# Commitment Manager — Extraction Guide

This repo is a network operations dashboard, but the piece worth extracting is the **Commitment Manager**: a self-contained React modal that gives an operator three coordinated views over freight contract commitments.

1. **Command Center** — KPI strip + Atlas-generated "Top tasks to act on now" action cards over the contract portfolio.
2. **Contracts** — sortable/filterable table of every logged contract, drilling into a per-contract Detail view with inline editing + document upload-to-replace.
3. **Needs Review** — repeating-pattern detector that surfaces customer + lane + rate clusters that aren't logged as contracts yet. Parent/child drill-through: parent rows are customers; child detail view lists every detected lane. Approve at parent → bundles every lane into one multi-lane commitment; approve at child → single-lane commitment. Either way lands on the existing Detail view (inline edit OR upload a doc to replace).

There's also an **Atlas tasks** page outside the modal that surfaces the same implicit-commitment candidates as a new task kind. Clicking the card deep-links into the Needs Review tab focused on the candidate.

This file helps you (with Claude Code) extract these flows into another codebase. Read it first, then ask Claude to plan the extraction.

## What it does, in one paragraph

Operator opens Commitment Manager → Atlas calls produce 2–4 dynamic action cards over the contract portfolio (mixing contract-data, communications, and Needs Review signals; refresh rotates the lens). Operator can drill into the Contracts list, the Needs Review queue (where the deterministic detector groups loads by customer+lane+rate), or click an action card to deep-link into either. Approving a Needs Review candidate (or a bundle of them) creates a draft contract and routes into the existing Detail view, where the operator can fill in missing fields inline or upload a contract document to replace the draft (kicking off the existing Claude-powered upload + parse + review flow).

## Files to pull

**Core UI (required):**
- [src/components/commitment-manager.jsx](src/components/commitment-manager.jsx) — ~4400 LoC. Holds the whole modal. Key sub-components: `CommitmentManager` (public export, the orchestrator), `CmtPageHeader`, `KpiRow`, `CommitmentActionsHero`, `CommitmentCommandCenterView`, `CommitmentListView`, `CommitmentReviewView` (parent), `CommitmentReviewDetailView` (child), `CommitmentDetailView` (per-contract), `UploadModal` (file ingest), plus the parse views (`GridView`, `SourceView`, `MapFieldsView`, `SheetPickerView`, `SqlView`).
- [src/components/icons.jsx](src/components/icons.jsx) — `Icon.*` SVG components + `Spinner`. Take the whole file or grep `Icon\.` to slim it down.
- [src/components/customer-insights.jsx](src/components/customer-insights.jsx) — `CustomerInsightsPanel` + `CustomerActivityStrip`. Side panel shown from the Customer roll-up on the Command Center.
- [src/components/network-chat.jsx](src/components/network-chat.jsx) — `NetworkChat` is mounted at the top of the Command Center ("Ask about commitments"). Optional — drop it if you don't want a chat UI on this page.

**Core logic (required):**
- [src/lib/parse-commitment-llm.js](src/lib/parse-commitment-llm.js) — ~2576 LoC. Document parse pipeline. Claude calls: sheet picking, column mapping, full extraction, row recovery, contract-ID generation, passive-seed classification. Exports: `parseCommitmentDocument`, `buildDraftsFromMapping`, `inspectSheets`, `withLegacyAliases`, `VALID_CONTRACT_FIELDS`, `VALID_LANE_FIELDS`.
- [src/lib/sql-from-mapping.js](src/lib/sql-from-mapping.js) — DuckDB SQL generator from a column mapping. Used by the large-file path.
- [src/lib/duckdb-runner.js](src/lib/duckdb-runner.js) — Loads DuckDB-WASM, exposes `loadTable()` and `runQuery()`.
- [src/lib/commitment-health.js](src/lib/commitment-health.js) — `deriveHealth(contract)`, `validateContract(contract)`, `parseShortDate`. Drives the health pill, the at-risk filter, and the Detail-view "missing required fields" banner.
- [src/lib/atlas-commitment-actions.js](src/lib/atlas-commitment-actions.js) — Atlas dynamic action cards for the Command Center hero. Exports: `generateCommitmentActions`, `mockCommitmentActions`, `streamActionNarrative`, `mockActionNarrative`, `streamKpiExplain`, `mockKpiExplain`. Includes a 5-lens focus rotation for refresh variety.
- [src/lib/detect-implicit-commitments.js](src/lib/detect-implicit-commitments.js) — Deterministic detector for the Needs Review tab. Pure function over `loads + contracts`. Exports: `detectImplicitCommitments`, `DETECTION_DEFAULTS`. Default thresholds: ≥4 loads, ±5% rate-per-mile CV, trailing 90 days, customer+lane not already covered by an existing contract.

**Atlas tasks integration (optional — only if you want Atlas tasks to surface implicit-commitment candidates):**
- [src/lib/atlas-tasks.js](src/lib/atlas-tasks.js) — has been extended with an `implicit-commitment` kind (deterministically injected; the LLM is told not to generate it).
- [src/components/tasks-manager.jsx](src/components/tasks-manager.jsx) — renders the implicit-commitment cards alongside LLM tasks. New props: `implicitCommitments`, `onReviewImplicitCommitment`.

**Styles:**
- [src/styles.css](src/styles.css) — all Commitment-Manager-scoped classes are prefixed `cmt-` (~1300 lines). Atlas hero card classes are prefixed `cc-hero-`. The task-card styles (`task-card`, `task-card-implicit`, etc.) are needed only if you take the Atlas-tasks side. Grep + copy by prefix.

## npm dependencies

From [package.json](package.json):

```
@anthropic-ai/sdk     # Claude client (uses dangerouslyAllowBrowser)
mammoth               # DOCX → HTML for the Source view in UploadModal
xlsx                  # XLSX/XLS reader for sheet inspection + row extraction
@duckdb/duckdb-wasm   # In-browser SQL for the large-file transform path
react, react-dom      # 19.x in this project; 18.x should work
```

CSV is parsed inline (no library). PDFs are passed to Claude as a native document block — no PDF library needed.

## Environment

- `VITE_ANTHROPIC_API_KEY` — needed for the real LLM-driven flows. Without it: the uploader falls back to a mock parser, Atlas hero falls back to 4 static action cards + a Needs Review card when candidates exist, and Atlas tasks fall back to a mock bundle. The deterministic Needs Review detector and the manual approve flow work without the key.

Client is constructed with `dangerouslyAllowBrowser: true` because this is an internal tool. **If you're shipping to external users, proxy the API through your backend** — don't expose the key in the browser bundle.

## Mounting the component

```jsx
import { CommitmentManager } from "./components/commitment-manager.jsx";

<CommitmentManager
  // ── Required ───────────────────────────────────────────────
  contracts={contracts}              // your contract records, see "Contract shape" below
  setContracts={setContracts}        // called with prepended new contracts on approve
  onClose={() => setOpen(false)}     // called when the modal closes
  loads={loads}                      // load history — drives Needs Review detection
  customers={customers}              // [{id, name, color?}] — used in roll-ups and chat

  // ── Optional ───────────────────────────────────────────────
  auditLog={auditLog}                // array of audit entries (see "Audit log shape")
  appendAudit={appendAudit}          // (entry) => void — called when fields change
  logAction={action => ...}          // audit/activity hook (used by Atlas + tasks side)
  showToast={msg => ...}             // confirmation toast hook
  initialPassiveSeed={null}          // pre-fills the upload form (passive-classification hand-off)
  initialReviewCandidateId={null}    // deep-link target for the Needs Review tab
/>
```

The manager is **self-contained for business logic** — it doesn't fetch from a backend. It reads from the props you pass, mutates `contracts` via `setContracts`, and emits side-effect callbacks (`logAction`, `appendAudit`, `showToast`) you can wire to your audit log / observability stack.

### Contract shape

Each contract in `contracts[]` looks like ([src/data/commitment-data.js](src/data/commitment-data.js) is the seed fixture):

```js
{
  customerId, contractId,
  startDate, endDate,                            // MM/DD/YY strings
  totalLanes, totalCommittedVolume, volFrequency,
  canBroker, canReschedule,
  contractType, internalSource, canReallocate,   // strategy fields (health-derived)
  equipmentType, percentAcceptanceRequired,
  source,                                        // "upload" | "seed" | "detected-pattern" | "detected-pattern-bundle"
  createdAt, lastReviewedAt,                     // ISO datetimes
  progress: { delivered, target },
  lanes: [
    {
      origin, originRegion, dest, destRegion, facilityId,
      committedVol, volFrequency, committedRate, fuelSurcharge,
      delivered, target,
    },
    ...
  ],
  _operational?,                                 // canonical save payload (from uploader)
}
```

The Detail view edits these fields inline via `EditableField`. Health derivation in `commitment-health.js` is what flags "missing required fields", "at risk", etc.

### Load shape (for Needs Review)

Loads need at minimum: `customer.id`, `customer.name`, `origin.market`, `dest.market`, `rate` ($/mi), `miles`, `revenue`, `pickupDay` (Date) — see [src/data/load-data.js:405](src/data/load-data.js:405) for the full synthesized shape. The detector also uses `origin.region`, `origin.city`, `origin.state` (mirrors on `dest`) for the duplicate-contract check and for seeding the Detail view's lane row.

### Audit log shape

```js
{ contractId, user, field, before, after, reason, at }   // at = ISO timestamp
```

The Detail view renders `auditEntries.filter(e => e.contractId === selectedId)` as a Change History panel. If you don't need audit, pass `auditLog = []` and `appendAudit = () => {}` — everything still works.

## Where Claude is called

All calls use `claude-opus-4-7` for structure-heavy work and `claude-sonnet-4-6` for narrative streaming. Every call uses prompt caching (`cache_control: { type: "ephemeral" }`) on the system prompt and `{ signal }` for cancellation.

**In [src/lib/parse-commitment-llm.js](src/lib/parse-commitment-llm.js):**
- Sheet picker (~line 500) — picks the most-likely sheet from a multi-sheet workbook.
- Column mapping (~1600) — source header → canonical field with confidence scores.
- Full extraction (~2100) — small-file fast path; LLM produces fully-formed drafts.
- Row recovery (~1010) — fills gaps after the SQL transform.
- Contract-ID generation (~2250).
- Document classification + tabular parse (~2340).

**In [src/lib/atlas-commitment-actions.js](src/lib/atlas-commitment-actions.js):**
- `generateCommitmentActions({ contracts, implicitCommitments, focusSeed })` — Opus call returning 2–4 action cards. Reads contract digest + customer comms + needs-review candidates. Five rotating "focus lenses" advance the seed each refresh for variety.
- `streamActionNarrative` — Sonnet stream, hover narrative for each card.
- `streamKpiExplain` — Sonnet stream, hover narrative for each KPI tile.

**In [src/lib/atlas-tasks.js](src/lib/atlas-tasks.js):**
- `generateTasks` (Opus) and `streamTaskNarrative` (Sonnet) — load-level Atlas tasks. The `implicit-commitment` kind is NOT generated by the LLM; it's injected by `tasks-manager.jsx` from the deterministic detector output.

**Schema constraints (from the Anthropic structured-output API):**
- No `oneOf`/`anyOf`/`allOf`.
- Every object must have `additionalProperties: false`.
- Max 24 optional parameters across the entire schema tree.

Hit these and you'll get 400s. When you extend any Claude call, keep schemas flat and minimal.

## Wiring up to live data — fake sources to replace

The codebase intentionally avoids a backend so the demo runs offline. Before connecting to your real systems, you'll need to replace these fixture modules. Tell your Claude Code: "swap each of these for a real fetch / hook / store".

| File | What it fakes | What to replace it with |
|---|---|---|
| [src/data/commitment-data.js](src/data/commitment-data.js) | The seed contract portfolio (`COMMITMENT_DATA.contracts`, `COMMITMENT_DATA.customers`, `COMMITMENT_DATA.meta`). 31 fixture contracts across 5 customers, seeded to produce a realistic mix of health states. | Your contracts API / store. Match the shape under "Contract shape" above. The Commitment Manager mutates this via `setContracts`. |
| [src/data/load-data.js](src/data/load-data.js) | Synthesizes 200 loads from `load-recommendations.json` + a hardcoded customer list. Used by the Needs Review detector and the Atlas-tasks side. | Your loads API. Match the shape under "Load shape" above. The detector reads the full array on every render — if you have thousands of loads, paginate or pre-filter to the trailing 90-day window before passing in. |
| [src/data/load-recommendations.json](src/data/load-recommendations.json) | Frozen 745 KB parquet export of the recommendation feed (origins/destinations/dates/scores). | Your live recommendation feed (or just real load history if you don't have a separate recommendation system). |
| [src/data/demo-implicit-loads.js](src/data/demo-implicit-loads.js) | Hand-seeded clusters that make the Needs Review tab pop in demos — 19 loads across 4 customers, designed to pass the strict detector thresholds. **Remove this entirely before going live** — and remove the import + `loads.push(...DEMO_IMPLICIT_LOADS)` from `load-data.js`. Real load history will produce real candidates. |
| [src/data/commitment-data.js](src/data/commitment-data.js) `audit` | The Commitment Manager keeps an in-memory `commitmentAuditLog` array in `app.jsx`. | Persist via your audit/event-log service. Wire `appendAudit` to POST + cache locally for the Detail view's change-history panel. |
| [src/data/customer-data.js](src/data/customer-data.js) | Customer roster + per-customer pending-demand bookkeeping (drives the Customer Manager and parts of Command Center). | Your CRM / customer-master data. |
| [src/data/customer-insights-data.js](src/data/customer-insights-data.js) | Fake email + call interactions per customer ("RFP flagged for July", "missed Knoxville tender" etc.). Atlas reads this to surface communications-driven cards. | Real inbox / CRM activity feed. Match the shape Atlas expects in `CUSTOMER_INSIGHTS.byCustomer[customerId].interactions[]` — see `summarizeCommunicationsForPrompt` in `atlas-commitment-actions.js` for the read sites. If you don't have this data yet, pass an empty `byCustomer` map; Atlas just won't emit comms-driven cards. |
| [src/data/network-data.js](src/data/network-data.js) | Region grid + per-region capacity targets. **Not needed** for the Commitment Manager — only the Atlas-tasks side reads this. |
| [src/data/fleets.js](src/data/fleets.js) | Fleet definitions (national, brokerage, local). Atlas tasks include the fleet in narrative context. **Not needed** for the Commitment Manager itself. |

### Minimum wiring to get a working extraction

If you only want the modal up and running against your real data, you need:

1. A `contracts` array + `setContracts` mutator (matching the Contract shape).
2. A `loads` array (matching the Load shape) — or an empty array if you're not using Needs Review yet.
3. A `customers` array of `{ id, name }`.
4. The Anthropic API key in `VITE_ANTHROPIC_API_KEY` (or proxy the calls through your backend — see Environment section).

Everything else is optional. The detector + Atlas calls degrade gracefully when their inputs are empty or the API is missing.

## Suggested extraction steps

1. Copy the core files into your repo, mirroring the `src/components/` and `src/lib/` layout (or flatten — just update imports).
2. Add the npm deps to your `package.json`.
3. Copy the `cmt-*` and `cc-hero-*` CSS rules into your stylesheet (or import a dedicated `commitment-manager.css`).
4. Set `VITE_ANTHROPIC_API_KEY` (or whichever env-var prefix your bundler uses; the code reads `import.meta.env.VITE_ANTHROPIC_API_KEY` — rename if needed).
5. Replace the fake data sources per the table above. Start with `contracts`, `loads`, and `customers`; the rest can come later.
6. **Delete `src/data/demo-implicit-loads.js` and the `loads.push(...)` block in `load-data.js`** — these exist purely to make Needs Review demo-worthy.
7. Mount `<CommitmentManager>` from a button in your app.
8. Verify by:
   - Uploading a real contract document (kicks off the parse flow).
   - Confirming the Needs Review tab surfaces patterns against your real loads.
   - Confirming Atlas hero cards reference real contractIds and customerIds.

## Things to know before changing things

- **Draft shape (uploader)**: see the JSDoc at the top of `parse-commitment-llm.js` and the inline schema constants (`VALID_CONTRACT_FIELDS`, `VALID_LANE_FIELDS`). Operational fields are snake_case; legacy camelCase aliases are layered on via `withLegacyAliases` for UI back-compat.
- **SQL path vs JS path (uploader)**: files larger than `SQL_ROW_THRESHOLD` rows go through DuckDB SQL for the column transform; smaller files run the JS path directly. Both converge on `deterministicDraftFromGroup`. The SQL path also has an LLM row-recovery pass for rows where coercion failed.
- **Bulk upload mode**: a single file can yield multiple contract drafts (e.g. a Book of Business). The chip switcher above the review tabs flips between drafts; each draft is independently editable; **Approve & create** writes all of them.
- **Detector thresholds (Needs Review)**: defaults are strict (≥4 loads, CV ≤ 0.05, 90 days). To loosen, pass `options` to `detectImplicitCommitments` or change `DETECTION_DEFAULTS`. Atlas commitment-actions reads the same candidate list.
- **Approve flow (Needs Review)**: parent-row Approve on a multi-lane customer creates a single contract with `source: "detected-pattern-bundle"` and multiple lanes. Child-row Approve on a single lane creates a single-lane contract with `source: "detected-pattern"`. Both land on the existing Detail view; the operator fills in missing fields inline or clicks Upload to re-seed from a document.
- **Refresh variety (Atlas hero)**: each Regenerate click advances a `focusSeed` ref. The prompt builder picks one of five "focus lenses" — time-sensitive, revenue-protection, comms-driven, implicit-patterns, structural gaps — so the same portfolio surfaces different cards across refreshes. The mock fallback also rotates its Needs Review card title using the same seed.
- **No tests**: there's no test harness in this repo for the commitment flow. Verification is manual.

## Open known issues

- **Anthropic structured-output schema limits**: 24 optional params max, no combinators, strict `additionalProperties: false`. When extending Claude calls, keep schemas flat.
- **Browser DuckDB cold start**: ~1–2s on first use. The first column remap after upload pays this cost.
- **Detector dedup against existing contracts is loose**: load-side markets are 3-letter codes (e.g. `MIL`, `DAL`) while contract lane.origin/dest are city-state strings (`Milwaukee, WI`). The check tries multiple aliases but isn't exhaustive — it errs on showing more candidates over fewer. Adjust `laneOriginMatches` / `laneDestMatches` in `detect-implicit-commitments.js` to match your data's conventions.
- **In-session-only state**: dismissed Needs Review candidates and the rotating focus seed are kept in component memory, not persisted. A page reload re-surfaces dismissed candidates and resets the seed to 0. Persist via your store if that matters.

## Quick map of recent additions (vs. the original uploader-only export)

Recent work added these pieces on top of the original uploader:

- **Needs Review tab** with parent (by customer) and child (per lane) views — see `CommitmentReviewView` and `CommitmentReviewDetailView` in [commitment-manager.jsx](src/components/commitment-manager.jsx).
- **Implicit-commitment detector** at [src/lib/detect-implicit-commitments.js](src/lib/detect-implicit-commitments.js). Strict defaults.
- **Atlas hero now considers Needs Review candidates** alongside contracts and communications — see `atlas-commitment-actions.js`. Cards target either `"contracts"` or `"needs-review"`; the click handler routes accordingly.
- **Refresh variety**: 5-lens focus rotation in the Atlas prompt.
- **Atlas tasks integration**: `implicit-commitment` task kind, deterministically injected — see `atlas-tasks.js` `KIND_VALUES` and `tasks-manager.jsx` `ImplicitCommitmentCard`.
- **Demo seed**: [src/data/demo-implicit-loads.js](src/data/demo-implicit-loads.js) — 4 customer clusters (3 multi-lane, 1 single-lane) so the Needs Review flow has something to show during demos. **Delete before going live.**
