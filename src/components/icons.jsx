import React from "react";

// ──────────────────────────────────────────────────────────────
// Icons (inline SVG — matches IBM Plex / Material sizing from Figma)
// ──────────────────────────────────────────────────────────────
const Icon = {
  menu: (p) => <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M3 6h18v2H3zm0 5h18v2H3zm0 5h18v2H3z"/></svg>,
  target: (p) => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" {...p}><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/></svg>,
  calendar: (p) => <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M19 3h-1V1h-2v2H8V1H6v2H5c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 18H5V8h14v13z"/></svg>,
  filter: (p) => <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M10 18h4v-2h-4v2zM3 6v2h18V6H3zm3 7h12v-2H6v2z"/></svg>,
  grid: (p) => <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M3 3v8h8V3H3zm6 6H5V5h4v4zm-6 4v8h8v-8H3zm6 6H5v-4h4v4zm4-16v8h8V3h-8zm6 6h-4V5h4v4zm-6 4v8h8v-8h-8zm6 6h-4v-4h4v4z"/></svg>,
  bell: (p) => <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.9 2 2 2zm6-6V11c0-3.07-1.63-5.64-4.5-6.32V4a1.5 1.5 0 1 0-3 0v.68C7.64 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z"/></svg>,
  clock: (p) => <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.2 14.4L11 13V7h1.5v5.2l4.5 2.7-.8 1.5z"/></svg>,
  globe: (p) => <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-1 17.9a8 8 0 0 1-5.3-3.4h2.9a6.5 6.5 0 0 0 .8 1.8c.5.8 1 1.4 1.6 1.6zm-4-5.4a8.1 8.1 0 0 1 0-5h2.6a17 17 0 0 0 0 5H7zm1.3-7.5h-2.6A8 8 0 0 1 11 4a5.5 5.5 0 0 0-2.7 3zm9 7.5h-2.6a17 17 0 0 0 0-5H17a8.1 8.1 0 0 1 0 5zm-1.3-7.5A5.5 5.5 0 0 0 13 4a8 8 0 0 1 5.3 3.5H16z"/></svg>,
  arrowDown: (p) => <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M20 12l-1.4-1.4L13 16.2V4h-2v12.2l-5.6-5.6L4 12l8 8 8-8z"/></svg>,
  arrowUp: (p) => <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M4 12l1.4 1.4L11 7.8V20h2V7.8l5.6 5.6L20 12l-8-8-8 8z"/></svg>,
  chevronL: (p) => <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M15.4 7.4L14 6l-6 6 6 6 1.4-1.4L10.8 12z"/></svg>,
  chevronR: (p) => <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M8.6 16.6L10 18l6-6-6-6-1.4 1.4L13.2 12z"/></svg>,
  chevronDown: (p) => <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M7.4 8.6L12 13.2l4.6-4.6L18 10l-6 6-6-6z"/></svg>,
  check: (p) => <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-2 15l-5-5 1.4-1.4L10 14.2l7.6-7.6L19 8l-9 9z"/></svg>,
  cross: (p) => <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm5 13.6L15.6 17 12 13.4 8.4 17 7 15.6 10.6 12 7 8.4 8.4 7 12 10.6 15.6 7 17 8.4 13.4 12z"/></svg>,
  dash: (p) => <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm5 11H7v-2h10v2z"/></svg>,
  dot: (p) => <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" {...p}><circle cx="12" cy="12" r="5"/></svg>,
  users: (p) => <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M16 11c1.7 0 3-1.3 3-3s-1.3-3-3-3-3 1.3-3 3 1.3 3 3 3zm-8 0c1.7 0 3-1.3 3-3S9.7 5 8 5 5 6.3 5 8s1.3 3 3 3zm0 2c-2.3 0-7 1.2-7 3.5V19h14v-2.5c0-2.3-4.7-3.5-7-3.5zm8 0c-.3 0-.6 0-1 .1 1.2.8 2 2 2 3.4V19h6v-2.5c0-2.3-4.7-3.5-7-3.5z"/></svg>,
  truck: (p) => <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M20 8h-3V5c0-.6-.4-1-1-1H3c-.6 0-1 .4-1 1v11h2c0 1.7 1.3 3 3 3s3-1.3 3-3h6c0 1.7 1.3 3 3 3s3-1.3 3-3h2v-5l-4-3zM7 18a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm12 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm0-4h-1.5l-2 2H9.3c-.3-.6-.9-1-1.5-1s-1.2.4-1.5 1H4V6h12v8z"/></svg>,
  wrench: (p) => <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M22.7 19l-9.1-9.1a5 5 0 0 0-6.4-6.2l3.7 3.7-2.8 2.8-3.7-3.7a5 5 0 0 0 6.2 6.4l9.1 9.1c.4.4 1 .4 1.4 0l1.6-1.6c.4-.4.4-1 0-1.4z"/></svg>,
  pin: (p) => <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M12 2C8 2 5 5 5 9c0 5 7 13 7 13s7-8 7-13c0-4-3-7-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z"/></svg>,
  info: (p) => <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z"/></svg>,
  warn: (p) => <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z"/></svg>,
  settings: (p) => <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M19.4 13c0-.3.1-.6.1-1s0-.7-.1-1l2-1.6-1.9-3.3-2.4 1a7 7 0 0 0-1.7-1l-.4-2.6h-4l-.4 2.6a7 7 0 0 0-1.7 1l-2.4-1-2 3.3L6.5 11c0 .3-.1.6-.1 1s0 .7.1 1L4.5 14.6l1.9 3.3 2.4-1a7 7 0 0 0 1.7 1l.4 2.6h4l.4-2.6a7 7 0 0 0 1.7-1l2.4 1 2-3.3L19.4 13zM12 15a3 3 0 1 1 0-6 3 3 0 0 1 0 6z"/></svg>,
  bolt: (p) => <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M11 21h-1l1-7H7.5c-.6 0-.6-.3-.4-.7l.4-.6L13 3h1l-1 7h3.5c.4 0 .6.2.3.7L11 21z"/></svg>,
  park: (p) => <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M13 3H6v18h4v-6h3a6 6 0 1 0 0-12zm.2 8H10V7h3.2a2 2 0 1 1 0 4z"/></svg>,
  bell2: (p) => <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.9 2 2 2zm6-6V11c0-3.07-1.63-5.64-4.5-6.32V4a1.5 1.5 0 1 0-3 0v.68C7.64 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z"/></svg>,
  trend: (p) => <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M16 6l2.3 2.3-4.9 4.9-4-4L2 16.6 3.4 18l6-6 4 4 6.3-6.3L22 12V6h-6z"/></svg>,
  swap: (p) => <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M7.5 2L3 6.5 7.5 11V8H15V5H7.5V2zm9 11v3H9v3h7.5v3L21 17.5 16.5 13z"/></svg>,
  doc: (p) => <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6zm0 7V3.5L18.5 8H14z"/></svg>,
  contract: (p) => <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm-1 7V3.5L18.5 9H13zm-5 5h8v2H8v-2zm0 4h8v2H8v-2zm0-8h4v2H8V10z"/></svg>,
  ledger: (p) => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M4 5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5z"/><path d="M4 8h15"/><path d="M4 12h15"/><path d="M4 16h15"/><path d="M8 3v17"/></svg>,
  upload: (p) => <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M9 16h6v-6h4l-7-7-7 7h4v6zm-4 2h14v2H5v-2z"/></svg>,
  arrowLeft: (p) => <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20v-2z"/></svg>,
  sparkle: (p) => <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M12 1.5l1.5 4.7L18 7.5l-4.5 1.3L12 13.5l-1.5-4.7L6 7.5l4.5-1.3zM5 14.5l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6L1.5 18l2.6-.9zm14 0l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z"/></svg>,
  shield: (p) => <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M12 2L4 5v6c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V5l-8-3zm-1.2 14.4L7 12.6l1.4-1.4 2.4 2.4 5-5 1.4 1.4-6.4 6.4z"/></svg>,
  search: (p) => <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M15.5 14h-.8l-.3-.3a6.5 6.5 0 1 0-.7.7l.3.3v.8l5 5 1.5-1.5-5-5zm-6 0a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9z"/></svg>,
  edi: (p) => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M4 7h11"/><path d="M9 12h11"/><path d="M4 17h11"/><circle cx="19" cy="7" r="1.5" fill="currentColor"/><circle cx="5" cy="12" r="1.5" fill="currentColor"/><circle cx="19" cy="17" r="1.5" fill="currentColor"/></svg>,
  dollar: (p) => <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" {...p}><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1.4 15.3v1.8h-2v-1.7c-1.7-.3-3-1.3-3.2-3.2h1.7c.1 1 .8 1.8 2.5 1.8 1.8 0 2.2-.9 2.2-1.5 0-.8-.4-1.5-2.5-2-2.3-.5-3.9-1.4-3.9-3.3 0-1.6 1.3-2.7 3-3V4.7h2v1.7c1.9.4 2.8 1.8 2.9 3.3h-1.7c0-1-.6-1.7-2.1-1.7-1.5 0-2.3.6-2.3 1.5s.7 1.4 2.5 1.8c1.8.4 3.9 1.2 3.9 3.5 0 1.7-1.3 2.7-3 3z"/></svg>,
};

// ──────────────────────────────────────────────────────────────
// Status helpers
// ──────────────────────────────────────────────────────────────
const cellStatus = (cell) => {
  const diff = cell.target - cell.balance;
  if (diff === 0) return { kind: "balanced", label: "Balanced", diff: 0 };
  if (diff > 0)  return { kind: "deficit",  label: `${diff} short`, diff };
  return { kind: "surplus", label: `+${-diff} surplus`, diff };
};

// ──────────────────────────────────────────────────────────────
// Unified primary-value descriptor so the Balance Manager grid and the
// Balance Manager map render identical numbers for the same cell.
// Returns either:
//   { kind: "pill",   label }                      — "On plan" states where
//                                                    showing a number would
//                                                    be misleading.
//   { kind: "number", value, unit, color }         — every other case. Color
//                                                    is a class suffix
//                                                    ("warn" | "danger" |
//                                                    "ok" | "primary") that
//                                                    callers translate to
//                                                    CSS/SVG fills.
// primaryMetric: "toProcure" (default) | "loadsShort".
// ──────────────────────────────────────────────────────────────
const cellPrimary = (cell, primaryMetric = "toProcure") => {
  const diff = cell.target - cell.balance;
  if (diff < 0) {
    const over = -diff;
    return { kind: "number", value: `+${over}`, unit: `load${over !== 1 ? "s" : ""} over`, color: "primary" };
  }
  if (diff === 0) {
    if (cell.target > 0) {
      return { kind: "number", value: `${cell.target}`, unit: "on plan", color: "ok" };
    }
    return { kind: "pill", label: "On plan" };
  }
  // deficit
  const shortCount = diff;
  const committedShort = Math.min(cell.customerLoadsIncoming || 0, shortCount);
  const toProcure = Math.max(0, shortCount - committedShort);
  if (primaryMetric === "loadsShort") {
    return { kind: "number", value: `${shortCount}`, unit: `load${shortCount !== 1 ? "s" : ""} short`, color: "danger" };
  }
  if (toProcure > 0) {
    return { kind: "number", value: `${toProcure}`, unit: "to procure", color: "warn" };
  }
  return { kind: "pill", label: "On plan" };
};

// Export for scope sharing
function Spinner() {
  return (
    <span className="spinner" aria-label="working">
      <svg viewBox="0 0 24 24" fill="none">
        <circle className="track" cx="12" cy="12" r="9" strokeWidth="2.5"/>
        <circle className="head" cx="12" cy="12" r="9" strokeWidth="2.5" fill="none"/>
      </svg>
    </span>
  );
}
export { Icon, cellStatus, cellPrimary, Spinner };
