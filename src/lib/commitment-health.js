// Commitment Manager — health classification + validation utilities.
//
// Operates on v1's camelCase contract shape (see src/data/commitment-data.js).
// Re-ports the algorithms from the abandoned v2 schema (deriveHealth,
// validateContract) adapted for camelCase fields and v1's "MM/DD/YY" date
// strings. No role or tender logic here — that lives outside this module
// (and isn't built yet).

const DAY = 24 * 60 * 60 * 1000;

// ── Field catalog ──────────────────────────────────────────────────────────
//
// The strategy doc names "required contract fields" several times but never
// enumerates them. The list below is the operational minimum needed for
// downstream pricing / AM / CSR decisions: identity (customer + contract),
// effective window, brokerage/asset ownership, and reschedule policy.

export const REQUIRED_FIELDS = [
  "customerId",
  "contractId",
  "startDate",
  "endDate",
  "canReschedule",
  "internalSource",
  "canReallocate",
];

export const SUGGESTED_FIELDS = [
  "contractType",
  "equipmentType",
  "percentAcceptanceRequired",
  "totalCommittedVolume",
  "volFrequency",
];

// Human-readable labels for field names, used in audit entries + missing-field
// warnings. Falls back to a title-cased version of the camelCase identifier.
const FIELD_LABELS = {
  customerId: "Customer ID",
  contractId: "Contract ID",
  startDate: "Start Date",
  endDate: "End Date",
  canReschedule: "Can Reschedule",
  canBroker: "Can Broker",
  internalSource: "Internal Source",
  canReallocate: "Can Reallocate",
  contractType: "Contract Type",
  equipmentType: "Equipment Type",
  percentAcceptanceRequired: "% Acceptance Required",
  totalCommittedVolume: "Total Committed Volume",
  volFrequency: "Volume Frequency",
  lastReviewedAt: "Last Reviewed",
  createdAt: "Created",
  source: "Source",
};

export function formatFieldLabel(name) {
  if (FIELD_LABELS[name]) return FIELD_LABELS[name];
  return name
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, c => c.toUpperCase())
    .trim();
}

// ── Date parsing ───────────────────────────────────────────────────────────
//
// v1 dates are "MM/DD/YY" or "MM/DD/YYYY" strings. `new Date(...)` parses these
// on Chromium but is engine-dependent; explicit parser keeps behavior portable.

export function parseShortDate(s) {
  if (!s) return null;
  if (s instanceof Date) return isNaN(s.getTime()) ? null : s;
  const str = String(s).trim();
  // Try MM/DD/YY or MM/DD/YYYY
  const slashMatch = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (slashMatch) {
    let [, mm, dd, yy] = slashMatch;
    let year = parseInt(yy, 10);
    if (yy.length === 2) year = year < 70 ? 2000 + year : 1900 + year;
    const d = new Date(year, parseInt(mm, 10) - 1, parseInt(dd, 10));
    return isNaN(d.getTime()) ? null : d;
  }
  // Try ISO
  const d = new Date(str);
  return isNaN(d.getTime()) ? null : d;
}

// ── Health derivation ──────────────────────────────────────────────────────

export function deriveHealth(contract, now = new Date()) {
  const reasons = [];
  const end = parseShortDate(contract.endDate);
  const nowMs = now.getTime();

  if (!end) {
    reasons.push("Missing End Date");
  } else if (end.getTime() < nowMs) {
    return { state: "expired", reasons: [`Ended ${formatDateShort(end)}`] };
  }

  const daysToEnd = end ? Math.round((end.getTime() - nowMs) / DAY) : null;
  if (daysToEnd != null && daysToEnd <= 30) {
    reasons.push(`Expires in ${daysToEnd} day${daysToEnd === 1 ? "" : "s"}`);
  }

  const missingRequired = REQUIRED_FIELDS.filter(f => {
    const v = contract[f];
    if (typeof v === "boolean") return false;
    return v == null || v === "";
  });
  if (missingRequired.length) {
    const shown = missingRequired.slice(0, 3).map(formatFieldLabel).join(", ");
    const more = missingRequired.length > 3 ? `, +${missingRequired.length - 3}` : "";
    reasons.push(`Missing required: ${shown}${more}`);
  }

  // Underperformance — only meaningful when both progress and required acceptance exist.
  const target = contract.progress && contract.progress.target;
  const delivered = contract.progress && contract.progress.delivered;
  const reqAccept = contract.percentAcceptanceRequired;
  let underperforming = false;
  if (typeof reqAccept === "number" && target > 0) {
    const actualPct = Math.round((delivered / target) * 100);
    if (actualPct < reqAccept) {
      reasons.push(`Acceptance ${actualPct}% < required ${reqAccept}%`);
      underperforming = true;
    }
  }

  // Freshness — stale if not reviewed in >180 days.
  let stale = false;
  if (contract.lastReviewedAt) {
    const reviewed = new Date(contract.lastReviewedAt);
    if (!isNaN(reviewed.getTime())) {
      const staleDays = Math.round((nowMs - reviewed.getTime()) / DAY);
      if (staleDays > 180) {
        reasons.push(`Last reviewed ${staleDays} days ago`);
        stale = true;
      }
    }
  }

  if (daysToEnd != null && daysToEnd <= 30) return { state: "expiring_soon", reasons };
  if (missingRequired.length) return { state: "at_risk", reasons };
  if (underperforming) return { state: "underperforming", reasons };
  if (stale) return { state: "at_risk", reasons };
  return { state: "healthy", reasons: reasons.length ? reasons : ["All required fields present, active dates"] };
}

export const HEALTH_LABELS = {
  healthy:         { label: "Healthy",         color: "#3fa46a" },
  expiring_soon:   { label: "Expiring soon",   color: "#d49120" },
  at_risk:         { label: "At risk",         color: "#d97757" },
  underperforming: { label: "Underperforming", color: "#c25450" },
  expired:         { label: "Expired",         color: "#7a7a7a" },
};

// Ordering used for sorting health columns — worst → best so a sort-desc
// surfaces problems first.
export const HEALTH_ORDER = {
  expired: 0,
  underperforming: 1,
  at_risk: 2,
  expiring_soon: 3,
  healthy: 4,
};

// ── Validation ─────────────────────────────────────────────────────────────

export function validateContract(contract) {
  const missing = [];
  for (const f of REQUIRED_FIELDS) {
    const v = contract[f];
    const blank = v == null || v === "";
    const isBool = typeof v === "boolean";
    if (blank && !isBool) missing.push(f);
  }
  return { ok: missing.length === 0, missing };
}

export function isRequired(field) {
  return REQUIRED_FIELDS.includes(field);
}

// ── Formatting helpers ─────────────────────────────────────────────────────

function pad2(n) { return n < 10 ? "0" + n : "" + n; }

export function formatDateShort(d) {
  if (!d) return "";
  const date = d instanceof Date ? d : parseShortDate(d);
  if (!date) return "";
  const yy = String(date.getFullYear()).slice(-2);
  return `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}/${yy}`;
}

export function formatIsoToShort(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return formatDateShort(d);
}

// ── Progress pace ──────────────────────────────────────────────────────────
//
// Captures "is delivery pacing matching expectations" — a different dimension
// from health (expired / at-risk / etc.). Drives the progress bar's expected
// tick marker and the on-track / behind / ahead / over pill.

export function deriveProgressPace(contract, now = new Date()) {
  const target = contract.progress?.target ?? 0;
  const delivered = contract.progress?.delivered ?? 0;
  const start = parseShortDate(contract.startDate);
  const end = parseShortDate(contract.endDate);
  const nowMs = now.getTime();

  const pct = target > 0 ? (delivered / target) * 100 : 0;

  let expectedPct = null;
  let daysLeft = null;
  let totalDays = null;
  if (start && end) {
    const totalMs = end.getTime() - start.getTime();
    totalDays = Math.max(1, Math.round(totalMs / DAY));
    const elapsedMs = Math.max(0, Math.min(totalMs, nowMs - start.getTime()));
    expectedPct = (elapsedMs / totalMs) * 100;
    daysLeft = Math.round((end.getTime() - nowMs) / DAY);
  }

  let pace = "no_target";
  let paceLabel = "—";
  if (target > 0) {
    if (pct >= 100) {
      pace = "over";
      paceLabel = "Over target";
    } else if (expectedPct == null) {
      pace = "on_track";
      paceLabel = "On-track";
    } else if (pct - expectedPct >= 10) {
      pace = "ahead";
      paceLabel = "Ahead";
    } else if (pct - expectedPct >= -5) {
      pace = "on_track";
      paceLabel = "On-track";
    } else {
      pace = "behind";
      paceLabel = "Behind";
    }
  }

  return {
    pct: Math.round(pct),
    expectedPct: expectedPct == null ? null : Math.round(expectedPct),
    daysLeft,
    totalDays,
    pace,
    paceLabel,
    delivered,
    target,
  };
}

export const PACE_LABELS = {
  on_track: { label: "On-track",   color: "#3fa46a" },
  ahead:    { label: "Ahead",      color: "#3fa46a" },
  behind:   { label: "Behind",     color: "#d49120" },
  over:     { label: "Over target", color: "#3fa46a" },
  no_target: { label: "No target", color: "#7a7a7a" },
};

export function formatRelativeDays(iso, now = new Date()) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  const days = Math.round((now.getTime() - d.getTime()) / DAY);
  if (days <= 0) return "Today";
  if (days === 1) return "1 day ago";
  if (days < 30) return `${days} days ago`;
  if (days < 60) return "1 month ago";
  if (days < 365) return `${Math.round(days / 30)} months ago`;
  return `${Math.round(days / 365)} year${days >= 730 ? "s" : ""} ago`;
}
