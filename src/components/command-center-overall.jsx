import React from "react";
import { Icon } from "./icons.jsx";
import { CUSTOMER_DATA } from "../data/customer-data.js";
import { COMMITMENT_DATA } from "../data/commitment-data.js";
import { CUSTOMER_INSIGHTS } from "../data/customer-insights-data.js";
import { FLEETS, isAllFleets } from "../data/fleets.js";
import { parseShortDate } from "../lib/commitment-health.js";
import { CommitmentCommandCenterView, KpiRow } from "./commitment-manager.jsx";
import { NetworkChat } from "./network-chat.jsx";
import { generatePersonaActions, mockPersonaActions } from "../lib/atlas-persona-actions.js";
import {
  streamKpiExplain, mockKpiExplain,
  streamActionNarrative, mockActionNarrative,
} from "../lib/atlas-commitment-actions.js";
const { useState, useMemo, useEffect, useRef } = React;

const NOW_MS = Date.parse("2026-05-16T09:42:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

const PERSONAS = [
  { id: "account-manager", label: "Account Manager", short: "AM", tintClass: "cco-persona-tint--am" },
  { id: "executive",       label: "Executive",       short: "Exec", tintClass: "cco-persona-tint--exec" },
  { id: "csr",             label: "Customer Service Rep", short: "CSR", tintClass: "cco-persona-tint--csr" },
];

function fmtMoney(n) {
  if (n == null || isNaN(n)) return "$0";
  if (n >= 1_000_000) return "$" + (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return "$" + Math.round(n / 1000) + "k";
  return "$" + Math.round(n);
}

const HOVER_OPEN_DELAY_MS = 500;
const HOVER_CLOSE_DELAY_MS = 160;

function renderInlineBold(text) {
  if (!text) return text;
  const parts = String(text).split(/\*\*(.+?)\*\*/g);
  return parts.map((p, i) => (i % 2 === 1 ? <strong key={i}>{p}</strong> : p));
}

const SPARK_BY_TONE = {
  ok:      { path: "M0,20 L14,18 L28,17 L42,15 L56,13 L70,11 L84,9 L100,7",  color: "var(--success)" },
  primary: { path: "M0,18 L14,17 L28,16 L42,15 L56,13 L70,12 L84,10 L100,8", color: "var(--primary)" },
  warn:    { path: "M0,15 L14,14 L28,16 L42,15 L56,14 L70,15 L84,14 L100,15", color: "var(--warning)" },
  danger:  { path: "M0,8 L14,9 L28,10 L42,12 L56,14 L70,15 L84,17 L100,19", color: "var(--danger)" },
};
function sparkForTile(tile) {
  if (tile.sparkPath && tile.sparkColor) return { path: tile.sparkPath, color: tile.sparkColor };
  return SPARK_BY_TONE[tile.valueTone] || SPARK_BY_TONE.primary;
}

function ago(ts, now) {
  const s = Math.max(1, Math.floor((now - ts) / 1000));
  if (s < 60) return s + "s ago";
  const m = Math.floor(s / 60);
  if (m < 60) return m + "m ago";
  const h = Math.floor(m / 60);
  return h + "h ago";
}

function insightsKeyForRow(row) {
  return String(row.customerId || "").split("_")[0];
}

function fleetMatchesRow(fleet, row) {
  if (isAllFleets(fleet) || !fleet?.customerIds) return true;
  return fleet.customerIds.includes(row.customerId);
}

function filterRowsByFleet(rows, fleet) {
  if (isAllFleets(fleet) || !fleet?.customerIds) return rows;
  return rows.filter(r => fleetMatchesRow(fleet, r));
}

function filterRegionsByFleet(regions, fleet) {
  if (isAllFleets(fleet) || fleet?.scope !== "local" || !fleet.regionId) return regions;
  return regions.filter(r => r.id === fleet.regionId);
}

// ───────── Account Manager builders ─────────

function buildAccountManagerMetrics(rows) {
  const strategic = rows.filter(r => r.tier === "Strategic");
  const strategicCustomers = new Set(strategic.map(r => r.customerName));
  const strategicAtRiskCustomers = new Set(
    strategic.filter(r => r.compliance === "at-risk" || r.compliance === "breach").map(r => r.customerName)
  );
  const revenueMTD = rows.reduce((s, r) => s + (r.revenueMTD || 0), 0);
  const totalTarget = rows.reduce((s, r) => s + (r.target || 0), 0);
  const totalDelivered = rows.reduce((s, r) => s + (r.delivered || 0), 0);
  const pacePct = totalTarget > 0 ? Math.round((totalDelivered / totalTarget) * 100) : 0;
  const activeTenders = rows.reduce((s, r) => s + (r.tenders || 0), 0);
  const sameDayTenders = rows.reduce(
    (s, r) => s + r.tenderList.filter(t => t.pickupDay === 0).length, 0
  );
  const committedRows = rows.filter(r => r.sourceType === "Committed");
  const onTrack = committedRows.filter(r => r.compliance === "on-track").length;
  const breach = committedRows.filter(r => r.compliance === "breach").length;
  const compliancePct = committedRows.length > 0
    ? Math.round((onTrack / committedRows.length) * 100)
    : 100;

  // Comms signals — negative or renewal/competition emails in last 7d
  let commsSignals7d = 0;
  const commsCustomers = new Set();
  const cutoff = NOW_MS - 7 * DAY_MS;
  rows.forEach(row => {
    const key = insightsKeyForRow(row);
    const block = CUSTOMER_INSIGHTS.byCustomer[key];
    if (!block) return;
    block.interactions.forEach(ix => {
      if (Date.parse(ix.ts) < cutoff) return;
      const isSignal = ix.sentiment === "neg" ||
        (Array.isArray(ix.topics) && ix.topics.some(t => t === "renewal" || t === "competition" || t === "complaint"));
      if (!isSignal) return;
      commsSignals7d++;
      commsCustomers.add(row.customerName);
    });
  });

  return [
    {
      label: "Strategic at risk",
      icon: "warn", tone: "danger", valueTone: "danger",
      value: strategicAtRiskCustomers.size,
      unit: strategicAtRiskCustomers.size === 1 ? "account" : "accounts",
      sub: `${strategicAtRiskCustomers.size} of ${strategicCustomers.size} Strategic book`,
    },
    {
      label: "Revenue MTD",
      icon: "dollar", tone: "success", valueTone: "ok",
      value: fmtMoney(revenueMTD),
      sub: `${pacePct}% of committed volume delivered`,
    },
    {
      label: "Open EDI tenders",
      icon: "edi", tone: "primary", valueTone: "primary",
      value: activeTenders, unit: "tenders",
      sub: `${sameDayTenders} same-day`,
    },
    {
      label: "Customer compliance",
      icon: "shield", tone: "success", valueTone: compliancePct >= 80 ? "ok" : "warn",
      value: compliancePct, unit: "%",
      sub: `${breach} breach · ${committedRows.length} committed`,
    },
    {
      label: "Comms signals · 7d",
      icon: "bell", tone: "accent", valueTone: commsSignals7d > 5 ? "warn" : "primary",
      value: commsSignals7d, unit: "items",
      sub: `${commsCustomers.size} customer${commsCustomers.size !== 1 ? "s" : ""} touched`,
    },
  ];
}

function buildAccountManagerActions(rows) {
  const breachStrategic = rows.filter(r => r.tier === "Strategic" && r.compliance === "breach");
  const breachCustomers = Array.from(new Set(breachStrategic.map(r => r.customerName)));

  const renewalAtRisk = rows.filter(r =>
    r.sourceType === "Committed" && r.daysLeft < 21 && r.deliveredPct < 0.6
  );
  const renewalCustomers = Array.from(new Set(renewalAtRisk.map(r => r.customerName)));

  // RFP-signal emails in last 14d
  const cutoff = NOW_MS - 14 * DAY_MS;
  const rfpCustomers = new Set();
  rows.forEach(row => {
    const key = insightsKeyForRow(row);
    const block = CUSTOMER_INSIGHTS.byCustomer[key];
    if (!block) return;
    const hit = block.interactions.some(ix =>
      ix.kind === "email" &&
      Date.parse(ix.ts) >= cutoff &&
      Array.isArray(ix.topics) &&
      (ix.topics.includes("renewal") || ix.topics.includes("competition"))
    );
    if (hit) rfpCustomers.add(row.customerName);
  });

  // Top 3 customers by tender volume with no acceptance today (proxy: still has tenders)
  const acceptTargets = rows
    .filter(r => r.tenders > 0)
    .sort((a, b) => b.tenders - a.tenders)
    .slice(0, 3);
  const acceptCustomers = Array.from(new Set(acceptTargets.map(r => r.customerName)));
  const acceptTotal = acceptTargets.reduce((s, r) => s + r.tenders, 0);

  return [
    {
      id: "am-call-breach",
      icon: "bell", tone: "danger",
      title: "Call strategic breach customers",
      sub: breachCustomers.length > 0
        ? `${breachCustomers.slice(0, 3).join(", ")}${breachCustomers.length > 3 ? "…" : ""} on commitment breach`
        : "All Strategic accounts on plan.",
      count: breachCustomers.length,
      cta: breachCustomers.length > 0 ? `Call ${breachCustomers.length} customer${breachCustomers.length !== 1 ? "s" : ""}` : "—",
    },
    {
      id: "am-renewals",
      icon: "contract", tone: "warning",
      title: "Renew at-risk contracts",
      sub: renewalAtRisk.length > 0
        ? `${renewalAtRisk.length} contract${renewalAtRisk.length !== 1 ? "s" : ""} expiring <21d under 60% delivered`
        : "No renewals at risk in the next 21 days.",
      count: renewalAtRisk.length,
      cta: renewalAtRisk.length > 0 ? `Renew ${renewalAtRisk.length}` : "—",
    },
    {
      id: "am-rfp",
      icon: "doc", tone: "accent",
      title: "Prep RFP responses",
      sub: rfpCustomers.size > 0
        ? `${Array.from(rfpCustomers).slice(0, 3).join(", ")} signaled bid activity in the last 14d`
        : "No RFP signals in the last 14d.",
      count: rfpCustomers.size,
      cta: rfpCustomers.size > 0 ? `Prep ${rfpCustomers.size} response${rfpCustomers.size !== 1 ? "s" : ""}` : "—",
    },
    {
      id: "am-accept",
      icon: "edi", tone: "primary",
      title: "Sweep top-3 tender queues",
      sub: acceptCustomers.length > 0
        ? `${acceptTotal} pending tenders across ${acceptCustomers.join(", ")}`
        : "All tender queues clear.",
      count: acceptTotal,
      cta: acceptTotal > 0 ? `Accept ${acceptTotal}` : "—",
    },
  ];
}

function buildAccountManagerPanel(rows) {
  const strategic = rows.filter(r => r.tier === "Strategic");
  // Aggregate by customer name (each customer may have 1-2 rows)
  const byCust = new Map();
  strategic.forEach(r => {
    const cur = byCust.get(r.customerName) || {
      customerName: r.customerName, tier: r.tier, contracts: 0,
      revenueMTD: 0, onTimeSum: 0, onTimeN: 0,
      compliance: "on-track", lastTopic: null,
    };
    cur.contracts += 1;
    cur.revenueMTD += r.revenueMTD || 0;
    if (r.onTime) { cur.onTimeSum += r.onTime; cur.onTimeN += 1; }
    if (r.compliance === "breach" || (r.compliance === "at-risk" && cur.compliance !== "breach")) {
      cur.compliance = r.compliance;
    }
    byCust.set(r.customerName, cur);
  });
  const items = Array.from(byCust.values()).map(c => {
    const key = insightsKeyForRow({ customerId: c.customerName.replace(/[^A-Za-z]/g, "").toUpperCase().slice(0, 7) });
    const block = CUSTOMER_INSIGHTS.byCustomer[key];
    const recent = block?.interactions?.[0];
    return {
      ...c,
      onTimePct: c.onTimeN > 0 ? Math.round(c.onTimeSum / c.onTimeN) : null,
      lastComms: recent ? recent.subject : null,
      lastSentiment: recent ? recent.sentiment : null,
    };
  });
  items.sort((a, b) => b.revenueMTD - a.revenueMTD);
  return {
    title: "Strategic accounts · book view",
    sub: "Top accounts by revenue MTD",
    columns: ["Customer", "Revenue MTD", "Contracts", "On-time", "Compliance", "Last comms"],
    rows: items.slice(0, 8).map(c => ({
      key: c.customerName,
      cells: [
        { kind: "name", text: c.customerName, badge: c.tier },
        { kind: "money", text: fmtMoney(c.revenueMTD) },
        { kind: "num", text: c.contracts },
        { kind: "num", text: c.onTimePct != null ? c.onTimePct + "%" : "—" },
        { kind: "pill", text: c.compliance, tone: c.compliance === "breach" ? "danger" : c.compliance === "at-risk" ? "warning" : "success" },
        { kind: "subject", text: c.lastComms || "—", sentiment: c.lastSentiment },
      ],
    })),
  };
}

// ───────── Executive builders ─────────

function buildExecutiveMetrics(rows, regions, networkData) {
  // Network on-plan %
  let totalCells = 0, onPlan = 0;
  regions.forEach(r => {
    networkData.days.forEach((_, di) => {
      const c = networkData.cells[r.id]?.[di];
      if (!c) return;
      totalCells++;
      if (c.target === c.balance) onPlan++;
    });
  });
  const onPlanPct = totalCells > 0 ? Math.round((onPlan / totalCells) * 100) : 100;

  const revenueMTD = rows.reduce((s, r) => s + (r.revenueMTD || 0), 0);
  const totalTarget = rows.reduce((s, r) => s + (r.target || 0), 0);
  const totalDelivered = rows.reduce((s, r) => s + (r.delivered || 0), 0);
  const deliveredPct = totalTarget > 0 ? Math.round((totalDelivered / totalTarget) * 100) : 0;

  const strategic = rows.filter(r => r.tier === "Strategic");
  const strategicCustomers = new Set(strategic.map(r => r.customerName));
  const strategicAtRisk = new Set(
    strategic.filter(r => r.compliance === "at-risk" || r.compliance === "breach").map(r => r.customerName)
  );

  const atRiskRevenue = rows
    .filter(r => r.compliance === "at-risk" || r.compliance === "breach")
    .reduce((s, r) => s + (r.revenueMTD || 0), 0);
  const atRiskContracts = rows.filter(r => r.compliance === "at-risk" || r.compliance === "breach").length;

  return [
    {
      id: "exec-network-onplan",
      label: "Network on-plan",
      icon: "shield", tone: "success", valueTone: onPlanPct >= 80 ? "ok" : "warn",
      value: onPlanPct, unit: "%",
      sub: `${onPlan} of ${totalCells} region-days`,
    },
    {
      id: "exec-revenue-mtd",
      label: "Revenue MTD",
      icon: "dollar", tone: "primary", valueTone: "primary",
      value: fmtMoney(revenueMTD),
      sub: `${rows.length} contracts in scope`,
    },
    {
      id: "exec-volume-delivered",
      label: "Committed volume delivered",
      icon: "trend", tone: "success", valueTone: "ok",
      value: deliveredPct, unit: "%",
      sub: `${totalDelivered} of ${totalTarget} loads`,
    },
    {
      id: "exec-strategic-at-risk",
      label: "Strategic at risk",
      icon: "warn", tone: "warning", valueTone: strategicAtRisk.size > 0 ? "warn" : "ok",
      value: strategicAtRisk.size, unit: "accounts",
      sub: `${strategicAtRisk.size} of ${strategicCustomers.size} Strategic`,
    },
    {
      id: "exec-revenue-at-risk",
      label: "Contract revenue at risk",
      icon: "ledger", tone: "danger", valueTone: atRiskRevenue > 0 ? "danger" : "ok",
      value: fmtMoney(atRiskRevenue),
      sub: `${atRiskContracts} contract${atRiskContracts !== 1 ? "s" : ""}`,
    },
  ];
}

function buildExecutiveActions(rows) {
  // Contract renewals expiring ≤30d under 70%
  const now = new Date(NOW_MS);
  const renewals = COMMITMENT_DATA.contracts.filter(c => {
    const end = parseShortDate(c.endDate);
    if (!end) return false;
    const daysToEnd = (end.getTime() - now.getTime()) / DAY_MS;
    if (daysToEnd < 0 || daysToEnd > 30) return false;
    const t = c.progress?.target || 0;
    const d = c.progress?.delivered || 0;
    return t > 0 && d / t < 0.7;
  });

  // Revenue pace check (this month — synthetic linear pace target)
  const revenueMTD = rows.reduce((s, r) => s + (r.revenueMTD || 0), 0);
  const totalTarget = rows.reduce((s, r) => s + (r.target || 0), 0);
  const avgRate = (() => {
    let total = 0, n = 0;
    rows.forEach(r => r.lanes.forEach(l => { total += l.rate; n++; }));
    return n > 0 ? total / n : 2400;
  })();
  const targetRevenue = totalTarget * avgRate;
  const pacePct = targetRevenue > 0 ? revenueMTD / targetRevenue : 1;
  const underPace = pacePct < 0.92;

  const breachStrategic = rows.filter(r => r.tier === "Strategic" && r.compliance === "breach");
  const breachCustomers = Array.from(new Set(breachStrategic.map(r => r.customerName)));

  return [
    {
      id: "exec-renewals",
      icon: "contract", tone: "warning",
      title: "Review renewals at risk",
      sub: renewals.length > 0
        ? `${renewals.length} contract${renewals.length !== 1 ? "s" : ""} expire in ≤30d under 70% delivered`
        : "No renewals in jeopardy in the next 30 days.",
      count: renewals.length,
      cta: renewals.length > 0 ? `Review ${renewals.length}` : "—",
    },
    {
      id: "exec-brief",
      icon: "doc", tone: "danger",
      title: "Brief leadership on revenue gap",
      sub: underPace
        ? `Revenue MTD tracking ${Math.round(pacePct * 100)}% of pace · ${fmtMoney(targetRevenue - revenueMTD)} gap`
        : `Revenue MTD on pace (${Math.round(pacePct * 100)}%).`,
      count: underPace ? 1 : 0,
      cta: underPace ? "Prepare brief" : "—",
    },
    {
      id: "exec-escalate",
      icon: "warn", tone: "danger",
      title: "Escalate strategic breaches",
      sub: breachCustomers.length > 0
        ? `${breachCustomers.join(", ")} in breach`
        : "No strategic accounts in breach.",
      count: breachCustomers.length,
      cta: breachCustomers.length > 0 ? `Escalate ${breachCustomers.length}` : "—",
    },
  ];
}

function buildExecutivePanel(rows, networkData) {
  const fleets = FLEETS.filter(f => f.id !== "all");
  const items = fleets.map(f => {
    let totalCells = 0, onPlan = 0;
    const inRegions = f.scope === "local" && f.regionId
      ? networkData.regions.filter(r => r.id === f.regionId)
      : networkData.regions;
    inRegions.forEach(r => {
      networkData.days.forEach((_, di) => {
        const c = networkData.cells[r.id]?.[di];
        if (!c) return;
        totalCells++;
        if (c.target === c.balance) onPlan++;
      });
    });
    const onPlanPct = totalCells > 0 ? Math.round((onPlan / totalCells) * 100) : null;

    // Revenue attributable: if fleet filters customers, sum those rows; else proportionate split
    let fleetRev;
    let topAtRisk = null;
    if (f.customerIds) {
      const fleetRows = rows.filter(r => f.customerIds.includes(r.customerId));
      fleetRev = fleetRows.reduce((s, r) => s + (r.revenueMTD || 0), 0);
      const atRisk = fleetRows.filter(r => r.compliance === "at-risk" || r.compliance === "breach")
        .sort((a, b) => (b.revenueMTD || 0) - (a.revenueMTD || 0))[0];
      topAtRisk = atRisk ? atRisk.customerName : null;
    } else {
      // Split network revenue evenly across non-customer-scoped fleets
      const networkRev = rows.reduce((s, r) => s + (r.revenueMTD || 0), 0);
      const wholeFleets = fleets.filter(x => !x.customerIds).length || 1;
      fleetRev = Math.round(networkRev / wholeFleets);
      const atRisk = rows.filter(r => r.compliance === "at-risk" || r.compliance === "breach")
        .sort((a, b) => (b.revenueMTD || 0) - (a.revenueMTD || 0))[0];
      topAtRisk = atRisk ? atRisk.customerName : null;
    }
    return {
      key: f.id,
      cells: [
        { kind: "name", text: f.name, badge: f.scope },
        { kind: "subject", text: f.type, sentiment: null },
        { kind: "num", text: onPlanPct != null ? onPlanPct + "%" : "—" },
        { kind: "money", text: fmtMoney(fleetRev) },
        { kind: "subject", text: topAtRisk || "—", sentiment: topAtRisk ? "neu" : null },
      ],
    };
  });
  return {
    title: "Fleet performance",
    sub: "Network roll-up across asset, brokerage, and dedicated fleets",
    columns: ["Fleet", "Type", "On-plan", "Revenue MTD", "Top at-risk customer"],
    rows: items,
  };
}

// ───────── CSR builders ─────────

function buildCSRMetrics(rows, regions, networkData) {
  // Tenders to accept today (pickupDay === 0)
  let sameDayTenders = 0;
  let exceptionTenders = 0;
  rows.forEach(r => {
    const contractRate = r.lanes?.[0]?.rate || 0;
    r.tenderList.forEach(t => {
      if (t.pickupDay === 0) sameDayTenders++;
      if (t.matchScore < 70 || (contractRate > 0 && t.rate < contractRate - 200)) {
        exceptionTenders++;
      }
    });
  });

  // Inbound negative-sentiment emails in last 48h as callback proxy
  const cutoff48 = NOW_MS - 2 * DAY_MS;
  let callbacks = 0;
  rows.forEach(row => {
    const key = insightsKeyForRow(row);
    const block = CUSTOMER_INSIGHTS.byCustomer[key];
    if (!block) return;
    block.interactions.forEach(ix => {
      if (ix.direction !== "in") return;
      if (Date.parse(ix.ts) < cutoff48) return;
      if (ix.sentiment === "neg") callbacks++;
    });
  });

  // Loads needing reschedule: same-day tenders against deficit cells in scope
  let deficitCells = 0;
  regions.forEach(r => {
    networkData.days.forEach((_, di) => {
      const c = networkData.cells[r.id]?.[di];
      if (c && c.target > c.balance) deficitCells++;
    });
  });
  const reschedule = Math.min(sameDayTenders, Math.max(1, Math.floor(sameDayTenders * deficitCells / Math.max(1, regions.length * networkData.days.length))));

  return [
    {
      id: "csr-tenders-today",
      label: "Tenders to accept · today",
      icon: "edi", tone: "primary", valueTone: "primary",
      value: sameDayTenders, unit: "tenders",
      sub: `${rows.reduce((s, r) => s + r.tenders, 0)} pending overall`,
    },
    {
      id: "csr-edi-exceptions",
      label: "EDI exceptions",
      icon: "warn", tone: "warning", valueTone: exceptionTenders > 0 ? "warn" : "ok",
      value: exceptionTenders, unit: "exceptions",
      sub: "Low match score or rate gap ≥ $200",
    },
    {
      id: "csr-callbacks",
      label: "Callbacks pending",
      icon: "bell", tone: "danger", valueTone: callbacks > 0 ? "danger" : "ok",
      value: callbacks, unit: callbacks === 1 ? "callback" : "callbacks",
      sub: "Inbound negative-sentiment in last 48h",
    },
    {
      id: "csr-reschedule",
      label: "Loads needing reschedule",
      icon: "swap", tone: "accent", valueTone: reschedule > 0 ? "warn" : "ok",
      value: reschedule, unit: "loads",
      sub: `${deficitCells} deficit region-day${deficitCells !== 1 ? "s" : ""} in scope`,
    },
  ];
}

function buildCSRActions(rows, regions, networkData) {
  // Same-day tenders pool
  const sameDayPool = [];
  rows.forEach(r => r.tenderList.forEach(t => {
    if (t.pickupDay === 0) sameDayPool.push({ row: r, t });
  }));
  // Worst deficit lane
  let worstCell = null;
  regions.forEach(r => {
    networkData.days.forEach((day, di) => {
      const c = networkData.cells[r.id]?.[di];
      if (!c) return;
      const short = c.target - c.balance;
      if (short > 0 && (!worstCell || short > worstCell.short)) {
        worstCell = { regionId: r.id, regionName: r.name || r.code || r.id, day: day.label || day.full || ("Day " + (di + 1)), short };
      }
    });
  });
  // Oldest pending inbound across customers
  let oldest = null;
  rows.forEach(row => {
    const key = insightsKeyForRow(row);
    const block = CUSTOMER_INSIGHTS.byCustomer[key];
    if (!block) return;
    block.interactions.forEach(ix => {
      if (ix.direction !== "in" || ix.sentiment !== "neg") return;
      if (!oldest || Date.parse(ix.ts) < Date.parse(oldest.ix.ts)) {
        oldest = { customerName: row.customerName, ix };
      }
    });
  });

  const reschedTarget = Math.min(sameDayPool.length, Math.max(0, Math.floor(sameDayPool.length / 2)));

  return [
    {
      id: "csr-accept",
      icon: "edi", tone: "primary",
      title: "Accept same-day tenders",
      sub: sameDayPool.length > 0
        ? `${sameDayPool.length} tender${sameDayPool.length !== 1 ? "s" : ""} pickup today across ${new Set(sameDayPool.map(x => x.row.customerName)).size} customers`
        : "No same-day tenders pending.",
      count: sameDayPool.length,
      cta: sameDayPool.length > 0 ? `Accept ${sameDayPool.length}` : "—",
    },
    {
      id: "csr-reschedule",
      icon: "swap", tone: "warning",
      title: "Reschedule deficit loads",
      sub: reschedTarget > 0
        ? `Move ${reschedTarget} same-day load${reschedTarget !== 1 ? "s" : ""} off deficit region-days`
        : "No loads need rescheduling.",
      count: reschedTarget,
      cta: reschedTarget > 0 ? `Reschedule ${reschedTarget}` : "—",
    },
    {
      id: "csr-spot",
      icon: "target", tone: "danger",
      title: "Source spot capacity",
      sub: worstCell
        ? `Worst gap: ${worstCell.regionName} · ${worstCell.day} · short ${worstCell.short} load${worstCell.short !== 1 ? "s" : ""}`
        : "No deficit cells in scope.",
      count: worstCell ? worstCell.short : 0,
      cta: worstCell ? "Source capacity" : "—",
    },
    {
      id: "csr-callback",
      icon: "bell", tone: "accent",
      title: "Return inbound call",
      sub: oldest
        ? `${oldest.customerName} · "${oldest.ix.subject}"`
        : "Inbox quiet — no pending callbacks.",
      count: oldest ? 1 : 0,
      cta: oldest ? "Return call" : "—",
    },
  ];
}

function buildCSRPanel(rows) {
  // Flatten today's tenders across customers, sort by receivedMinsAgo desc
  const items = [];
  rows.forEach(r => r.tenderList.forEach(t => {
    if (t.pickupDay !== 0) return;
    items.push({
      key: r.customerName + ":" + t.id,
      customerName: r.customerName,
      origin: t.origin, destination: t.destination,
      rate: t.rate, matchScore: t.matchScore,
      receivedMinsAgo: t.receivedMinsAgo,
    });
  }));
  items.sort((a, b) => b.receivedMinsAgo - a.receivedMinsAgo);
  return {
    title: "Inbound tender queue",
    sub: "Same-day pickups, oldest first",
    columns: ["Customer", "Origin → Destination", "Rate", "Match", "Age", ""],
    rows: items.slice(0, 12).map(it => ({
      key: it.key,
      cells: [
        { kind: "name", text: it.customerName },
        { kind: "subject", text: `${it.origin} → ${it.destination}` },
        { kind: "money", text: fmtMoney(it.rate) },
        { kind: "pill", text: it.matchScore + "%", tone: it.matchScore >= 80 ? "success" : it.matchScore >= 70 ? "warning" : "danger" },
        { kind: "num", text: it.receivedMinsAgo + "m" },
        { kind: "action", text: "Accept", actionKey: it.key, actionData: it },
      ],
    })),
  };
}

// ───────── Shared subcomponents ─────────

function PersonaPicker({ persona, onChange }) {
  return (
    <div className="cco-persona-picker" title="Demo: switch persona view">
      <span className="cco-persona-label">View as</span>
      <Icon.users/>
      <select value={persona} onChange={(e) => onChange(e.target.value)} aria-label="Persona selector">
        {PERSONAS.map(p => (
          <option key={p.id} value={p.id}>{p.label}</option>
        ))}
      </select>
      <Icon.chevronDown/>
    </div>
  );
}

function KpiStrip({ tiles, contracts }) {
  const [narratives, setNarratives] = useState({});
  const [hoveredId, setHoveredId] = useState(null);
  const abortsRef = useRef(new Map());
  const hoverTimeoutRef = useRef(null);

  useEffect(() => () => {
    abortsRef.current.forEach((c) => c.abort());
    abortsRef.current.clear();
    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
  }, []);

  const ensureNarrative = (tile) => {
    if (narratives[tile.id]) return;
    const value = typeof tile.value === "string"
      ? `${tile.value}${tile.unit ? ` ${tile.unit}` : ""}`
      : `${tile.value}${tile.unit ? ` ${tile.unit}` : ""}`;
    const kpi = { id: tile.id, label: tile.label, value, sub: tile.sub };
    const safeContracts = contracts || [];
    const apiKeyMissing = !import.meta.env.VITE_ANTHROPIC_API_KEY;
    if (apiKeyMissing || safeContracts.length === 0) {
      const text = mockKpiExplain({ kpi, contracts: safeContracts });
      setNarratives((prev) => ({ ...prev, [tile.id]: { text, status: "done" } }));
      return;
    }
    const controller = new AbortController();
    abortsRef.current.set(tile.id, controller);
    setNarratives((prev) => ({ ...prev, [tile.id]: { text: "", status: "streaming" } }));
    streamKpiExplain({
      kpi, contracts: safeContracts, signal: controller.signal,
      onChunk: (delta) => {
        setNarratives((prev) => {
          const cur = prev[tile.id] || { text: "", status: "streaming" };
          return { ...prev, [tile.id]: { text: cur.text + delta, status: "streaming" } };
        });
      },
    })
      .then(({ text }) => {
        if (controller.signal.aborted) return;
        setNarratives((prev) => ({ ...prev, [tile.id]: { text, status: "done" } }));
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        const fallback = mockKpiExplain({ kpi, contracts: safeContracts });
        setNarratives((prev) => ({ ...prev, [tile.id]: { text: fallback, status: "error" } }));
        // eslint-disable-next-line no-console
        console.warn("KPI explain failed for", tile.id, err);
      });
  };

  const onEnter = (tile) => {
    if (hoverTimeoutRef.current) { clearTimeout(hoverTimeoutRef.current); hoverTimeoutRef.current = null; }
    if (hoveredId) { setHoveredId(tile.id); ensureNarrative(tile); return; }
    hoverTimeoutRef.current = setTimeout(() => { setHoveredId(tile.id); ensureNarrative(tile); }, HOVER_OPEN_DELAY_MS);
  };
  const onLeave = () => {
    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
    hoverTimeoutRef.current = setTimeout(() => setHoveredId(null), HOVER_CLOSE_DELAY_MS);
  };

  return (
    <div className="cc-kpi-strip" style={{ gridTemplateColumns: `repeat(${tiles.length}, 1fr)` }}>
      {tiles.map((t, i) => {
        const IconC = Icon[t.icon] || Icon.target;
        const tileId = t.id || `kpi-${i}`;
        const spark = sparkForTile(t);
        const narrative = narratives[tileId];
        const showPop = hoveredId === tileId;
        return (
          <div
            key={tileId}
            className="cc-kpi-card cmt-kpi-card-hoverable"
            role="button"
            tabIndex={0}
            onMouseEnter={() => onEnter({ ...t, id: tileId })}
            onMouseLeave={onLeave}
            onFocus={() => onEnter({ ...t, id: tileId })}
            onBlur={onLeave}
          >
            <div className="cc-kpi-head">
              <span className="cc-kpi-label">{t.label}</span>
              <span className={"cc-kpi-icon tone-" + (t.tone || "primary")}><IconC/></span>
            </div>
            <div className={"cc-kpi-value " + (t.valueTone || "primary")}>
              {t.value}{t.unit && <span className="unit">{t.unit}</span>}
            </div>
            <div className="cc-kpi-sub">{t.sub}</div>
            <svg className="cc-kpi-spark" viewBox="0 0 100 28" preserveAspectRatio="none">
              <path d={spark.path} fill="none" stroke={spark.color} strokeWidth="1.5"/>
            </svg>
            {showPop && (
              <div className="cc-hero-action-narrative cmt-kpi-narrative" role="tooltip">
                <div className="cc-hero-action-narrative-head">
                  <Icon.sparkle/>
                  <span>Why this matters</span>
                </div>
                <div className="cc-hero-action-narrative-body">
                  {!narrative || narrative.status === "pending" || (narrative.status === "streaming" && !narrative.text)
                    ? <span className="cc-hero-action-narrative-dim">Atlas is thinking…</span>
                    : renderInlineBold(narrative.text)}
                  {narrative?.status === "streaming" && narrative.text && <span className="cc-hero-action-narrative-cursor">▍</span>}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function PersonaActionsHero({ persona, customerRows, contracts, networkData, scopedRegionIds, networkStats, fallbackCards, onAct }) {
  const [cards, setCards] = useState([]);
  const [loading, setLoading] = useState(true);
  const [usedMock, setUsedMock] = useState(false);
  const [focusSeed, setFocusSeed] = useState(0);
  const abortRef = useRef(null);
  const reqIdRef = useRef(0);

  // Hover-narrative state for action cards (mirrors AM CommitmentActionsHero).
  const [narratives, setNarratives] = useState({});
  const [hoveredId, setHoveredId] = useState(null);
  const narrativeAbortsRef = useRef(new Map());
  const hoverTimeoutRef = useRef(null);

  useEffect(() => () => {
    narrativeAbortsRef.current.forEach((c) => c.abort());
    narrativeAbortsRef.current.clear();
    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
  }, []);

  // Reset narratives when the underlying card set changes (regenerate, persona switch).
  useEffect(() => { setNarratives({}); }, [persona, focusSeed]);

  const ensureCardNarrative = (action) => {
    if (narratives[action.id]) return;
    const safeContracts = contracts || [];
    const apiKeyMissing = !import.meta.env.VITE_ANTHROPIC_API_KEY;
    if (apiKeyMissing || usedMock || !action.contractIds?.length) {
      const text = mockActionNarrative({ action, contracts: safeContracts });
      setNarratives((prev) => ({ ...prev, [action.id]: { text, status: "done" } }));
      return;
    }
    const controller = new AbortController();
    narrativeAbortsRef.current.set(action.id, controller);
    setNarratives((prev) => ({ ...prev, [action.id]: { text: "", status: "streaming" } }));
    streamActionNarrative({
      action, contracts: safeContracts, signal: controller.signal,
      onChunk: (delta) => {
        setNarratives((prev) => {
          const cur = prev[action.id] || { text: "", status: "streaming" };
          return { ...prev, [action.id]: { text: cur.text + delta, status: "streaming" } };
        });
      },
    })
      .then(({ text }) => {
        if (controller.signal.aborted) return;
        setNarratives((prev) => ({ ...prev, [action.id]: { text, status: "done" } }));
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        const fallback = mockActionNarrative({ action, contracts: safeContracts });
        setNarratives((prev) => ({ ...prev, [action.id]: { text: fallback, status: "error" } }));
        // eslint-disable-next-line no-console
        console.warn("Action narrative failed for", action.id, err);
      });
  };

  const onCardEnter = (action) => {
    if (hoverTimeoutRef.current) { clearTimeout(hoverTimeoutRef.current); hoverTimeoutRef.current = null; }
    if (hoveredId) { setHoveredId(action.id); ensureCardNarrative(action); return; }
    hoverTimeoutRef.current = setTimeout(() => { setHoveredId(action.id); ensureCardNarrative(action); }, HOVER_OPEN_DELAY_MS);
  };
  const onCardLeave = () => {
    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
    hoverTimeoutRef.current = setTimeout(() => setHoveredId(null), HOVER_CLOSE_DELAY_MS);
  };

  // Stable dependency signature so we only re-fetch when something material changes.
  const dataKey = useMemo(() => {
    if (persona === "executive") {
      return `exec|${contracts?.length || 0}|${customerRows.length}|${networkStats?.onPlanPct ?? 0}|${focusSeed}`;
    }
    const sameDay = customerRows.reduce((s, r) => s + r.tenderList.filter((t) => t.pickupDay === 0).length, 0);
    return `csr|${sameDay}|${customerRows.length}|${scopedRegionIds.length}|${focusSeed}`;
  }, [persona, contracts, customerRows, networkStats, scopedRegionIds, focusSeed]);

  useEffect(() => {
    const reqId = ++reqIdRef.current;
    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setUsedMock(false);

    const fallback = () => {
      if (reqId !== reqIdRef.current) return;
      setCards(mockPersonaActions({ persona, fallbackCards }));
      setUsedMock(true);
      setLoading(false);
    };

    let cancelled = false;
    (async () => {
      try {
        const { actions } = await generatePersonaActions({
          persona,
          customerRows,
          contracts,
          networkData,
          scopedRegionIds,
          networkStats,
          focusSeed,
          signal: controller.signal,
        });
        if (cancelled || reqId !== reqIdRef.current) return;
        if (!actions.length) {
          fallback();
          return;
        }
        setCards(actions);
        setUsedMock(false);
        setLoading(false);
      } catch (err) {
        if (err?.name === "AbortError") return;
        fallback();
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataKey]);

  return (
    <div className="cc-hero-actions">
      <div className="cc-hero-actions-head">
        <div>
          <div className="cc-hero-kicker">
            <Icon.sparkle/> Atlas · {persona === "executive" ? "Strategic actions" : "Today's queue"}
          </div>
          <div className="cc-hero-headline">
            {persona === "executive" ? "Top moves for leadership this week" : "Top tasks to clear before end of shift"}
          </div>
          <div className="cc-hero-sub">
            {loading
              ? "Atlas is reading the network…"
              : usedMock
              ? "Showing offline fallback — Atlas couldn't reach the API."
              : "Bundled by Atlas from contracts, comms, tenders, and capacity in scope."}
          </div>
        </div>
        <button
          className="cc-hero-meta-btn"
          onClick={() => setFocusSeed((s) => s + 1)}
          disabled={loading}
          title="Regenerate with Atlas"
        >
          <Icon.sparkle/> Regenerate
        </button>
      </div>
      {loading ? (
        <div className="cc-hero-actions-grid">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="cc-hero-action-tile" style={{ opacity: 0.4, pointerEvents: "none" }}>
              <div className="cc-hero-action-top">
                <div className="cc-hero-action-icon tone-neutral"><Icon.sparkle/></div>
                <span className="cc-hero-action-count zero">…</span>
              </div>
              <div className="cc-hero-action-title">Loading…</div>
              <div className="cc-hero-action-sub">Atlas is drafting this card.</div>
            </div>
          ))}
        </div>
      ) : cards.length === 0 ? (
        <div className="cco-empty">Nothing rises above the noise right now.</div>
      ) : (
        <div className="cc-hero-actions-grid">
          {cards.map((c) => {
            const IconC = Icon[c.icon] || Icon.target;
            const disabled = c.count === 0;
            const narrative = narratives[c.id];
            const showPop = hoveredId === c.id && !disabled;
            return (
              <button
                key={c.id}
                className={"cc-hero-action-tile tone-" + c.tone + (disabled ? " disabled" : "")}
                onClick={disabled ? undefined : () => onAct(c)}
                onMouseEnter={() => !disabled && onCardEnter(c)}
                onMouseLeave={() => onCardLeave()}
                onFocus={() => !disabled && onCardEnter(c)}
                onBlur={() => onCardLeave()}
                disabled={disabled}
              >
                <div className="cc-hero-action-top">
                  <div className={"cc-hero-action-icon tone-" + c.tone}><IconC/></div>
                  <span className={"cc-hero-action-count" + (disabled ? " zero" : "")}>{c.count}</span>
                </div>
                <div className="cc-hero-action-title">{c.title}</div>
                <div className="cc-hero-action-sub">{c.sub}</div>
                <div className="cc-hero-action-cta">
                  <span>{c.cta}</span>
                  <Icon.chevronR/>
                </div>
                {showPop && (
                  <div className="cc-hero-action-narrative" role="tooltip">
                    <div className="cc-hero-action-narrative-head">
                      <Icon.sparkle/>
                      <span>Why this matters</span>
                    </div>
                    <div className="cc-hero-action-narrative-body">
                      {!narrative || narrative.status === "pending" || (narrative.status === "streaming" && !narrative.text)
                        ? <span className="cc-hero-action-narrative-dim">Atlas is thinking…</span>
                        : renderInlineBold(narrative.text)}
                      {narrative?.status === "streaming" && narrative.text && <span className="cc-hero-action-narrative-cursor">▍</span>}
                    </div>
                  </div>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ActionGrid({ cards, onAct }) {
  return (
    <div className="cc-hero-actions">
      <div className="cc-hero-actions-head">
        <div>
          <div className="cc-hero-kicker"><Icon.sparkle/> Persona actions</div>
          <div className="cc-hero-headline">Top tasks for this role today</div>
          <div className="cc-hero-sub">Each card is computed from contracts, tenders, comms, and network state in scope.</div>
        </div>
      </div>
      <div className="cc-hero-actions-grid">
        {cards.map(c => {
          const IconC = Icon[c.icon] || Icon.target;
          const disabled = c.count === 0;
          return (
            <button
              key={c.id}
              className={"cc-hero-action-tile tone-" + c.tone + (disabled ? " disabled" : "")}
              onClick={disabled ? undefined : () => onAct(c)}
              disabled={disabled}
            >
              <div className="cc-hero-action-top">
                <div className={"cc-hero-action-icon tone-" + c.tone}><IconC/></div>
                <span className={"cc-hero-action-count" + (disabled ? " zero" : "")}>{c.count}</span>
              </div>
              <div className="cc-hero-action-title">{c.title}</div>
              <div className="cc-hero-action-sub">{c.sub}</div>
              <div className="cc-hero-action-cta">
                <span>{c.cta}</span>
                <Icon.chevronR/>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function SupportPanel({ panel, onRowAction }) {
  if (!panel) return null;
  return (
    <div className="cc-panel">
      <div className="cc-panel-head">
        <Icon.grid style={{ color: "var(--primary)" }}/>
        <span className="cc-panel-title">{panel.title}</span>
        <span className="cc-panel-sub">{panel.sub}</span>
      </div>
      <div className="cc-panel-body">
        {panel.rows.length === 0 ? (
          <div className="cco-empty">No items in scope.</div>
        ) : (
          <div className="cco-support-list">
            <div className="cco-support-row cco-support-row--head">
              {panel.columns.map((col, i) => (
                <div key={i} className="cco-support-col">{col}</div>
              ))}
            </div>
            {panel.rows.map(r => (
              <div key={r.key} className="cco-support-row">
                {r.cells.map((cell, i) => (
                  <div key={i} className={"cco-support-col cco-cell-" + cell.kind}>
                    {cell.kind === "name" && (
                      <>
                        <span className="cco-cell-name">{cell.text}</span>
                        {cell.badge && <span className={"cco-cell-badge cco-badge-" + String(cell.badge).toLowerCase()}>{cell.badge}</span>}
                      </>
                    )}
                    {cell.kind === "money" && <span className="cco-cell-money">{cell.text}</span>}
                    {cell.kind === "num" && <span className="cco-cell-num">{cell.text}</span>}
                    {cell.kind === "subject" && (
                      <span className={"cco-cell-subject" + (cell.sentiment ? " cco-sent-" + cell.sentiment : "")}>
                        {cell.text}
                      </span>
                    )}
                    {cell.kind === "pill" && (
                      <span className={"cco-cell-pill cco-pill-" + (cell.tone || "neutral")}>{cell.text}</span>
                    )}
                    {cell.kind === "action" && (
                      <button
                        className="cco-action-btn"
                        onClick={() => onRowAction(cell.actionData)}
                      >{cell.text}</button>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function ExecutiveNetworkPanels({ data, launched, actionableCell, isLaunched, actionHistory, updateTweak }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const metrics = useMemo(() => {
    let totalCells = 0, onPlan = 0, deficitCells = 0, surplusCells = 0;
    let actionableOpen = 0, actionableLaunched = 0;
    data.regions.forEach(r => {
      data.days.forEach((_, di) => {
        totalCells++;
        const c = data.cells[r.id]?.[di];
        if (!c) return;
        if (c.target === c.balance) { onPlan++; return; }
        if (c.target > c.balance) deficitCells++;
        else surplusCells++;
        if (actionableCell?.(r.id, di)) {
          if (isLaunched?.(r.id, di)) actionableLaunched++;
          else actionableOpen++;
        }
      });
    });
    const onPlanPct = totalCells > 0 ? Math.round((onPlan / totalCells) * 100) : 100;
    return { totalCells, onPlan, deficitCells, surplusCells, actionableOpen, actionableLaunched, onPlanPct };
  }, [data, launched, actionableCell, isLaunched]);

  const hotspotCells = useMemo(() => {
    const cells = [];
    data.regions.forEach(r => {
      data.days.forEach((d, di) => {
        const c = data.cells[r.id]?.[di];
        if (!c) return;
        const shortCount = Math.max(0, c.target - c.balance);
        const committedShort = Math.min(c.customerLoadsIncoming || 0, shortCount);
        const toProcure = Math.max(0, shortCount - committedShort);
        const surplus = Math.max(0, c.balance - c.target);
        const launchedHere = isLaunched?.(r.id, di) ?? false;
        if (toProcure > 0) {
          cells.push({ region: r, day: d, dayIdx: di, cell: c, kind: "deficit", toProcure, shortCount, committedShort, magnitude: toProcure, score: toProcure * 10, launched: launchedHere });
        } else if (surplus > 0) {
          cells.push({ region: r, day: d, dayIdx: di, cell: c, kind: "surplus", surplus, magnitude: surplus, score: surplus, launched: launchedHere });
        }
      });
    });
    return cells.sort((a, b) => b.score - a.score).slice(0, 6);
  }, [data, launched, isLaunched]);

  const dayStrip = useMemo(() => {
    return data.days.map((d, di) => {
      const cells = data.regions.map(r => {
        const c = data.cells[r.id]?.[di];
        if (!c) return { kind: "balanced", small: false, launched: false, magnitude: 0 };
        const shortCount = Math.max(0, c.target - c.balance);
        const committedShort = Math.min(c.customerLoadsIncoming || 0, shortCount);
        const toProcure = Math.max(0, shortCount - committedShort);
        const surplus = Math.max(0, c.balance - c.target);
        let kind, magnitude;
        if (surplus > 0) { kind = "surplus"; magnitude = surplus; }
        else if (toProcure > 0) { kind = "deficit"; magnitude = toProcure; }
        else { kind = "balanced"; magnitude = 0; }
        const small = magnitude > 0 && magnitude <= 3;
        const launchedHere = isLaunched?.(r.id, di) ?? false;
        return { kind, small, launched: launchedHere, magnitude };
      });
      const gaps = cells.filter(c => c.kind === "deficit").length;
      const launchedCt = cells.filter(c => c.launched).length;
      return { d, di, cells, gaps, launchedCt };
    });
  }, [data, launched, isLaunched]);

  const [feed, setFeed] = useState(() => [
    { id: "seed-1", source: "system", title: "Optimizer solved network plan", detail: "12 regions · 7 days · " + data.meta.totalLoads + " loads", ts: Date.now() - 47 * 1000, dot: "done", icon: "check" },
    { id: "seed-2", source: "agent",  title: "Inbound EDI burst detected", detail: "23 tenders · Kroger, Target, Walmart", ts: Date.now() - 2 * 60 * 1000, dot: "info", icon: "edi" },
    { id: "seed-3", source: "loads",  title: "Brokerage settlement completed", detail: "$14,280 · 8 loads · lane AL→GA", ts: Date.now() - 4 * 60 * 1000, dot: "done", icon: "dollar" },
    { id: "seed-4", source: "system", title: "Weather advisory ingested", detail: "I-70 corridor — reduced speeds Thu–Fri", ts: Date.now() - 6 * 60 * 1000, dot: "warn", icon: "warn" },
  ]);

  const mergedFeed = useMemo(() => {
    const hist = (actionHistory || []).map(h => ({
      id: "hist-" + h.id,
      source: (h.source || "Procurement Agent").toLowerCase().includes("customer") ? "customer"
           : (h.source || "").toLowerCase().includes("load") ? "loads"
           : "agent",
      title: h.title,
      detail: h.detail,
      ts: h.ts,
      dot: "running",
      icon: h.icon || "target",
    }));
    return [...hist, ...feed].sort((a, b) => b.ts - a.ts).slice(0, 12);
  }, [feed, actionHistory]);

  useEffect(() => {
    const tick = () => {
      const pool = [
        { source: "agent", title: "Capacity check · WEST cluster", detail: "No action needed — within tolerance", dot: "info", icon: "check" },
        { source: "loads", title: "Load MX-9244 self-dispatched", detail: "DAL → HOU · driver #2817 · on-time", dot: "done", icon: "truck" },
        { source: "customer", title: "Target tender accepted", detail: "4 loads · $6,120 · CHI → IN", dot: "done", icon: "edi" },
        { source: "agent", title: "Spot-market scan completed", detail: "14 lanes · best ask $1.82/mi", dot: "info", icon: "search" },
        { source: "system", title: "Driver hours-of-service sync", detail: "67 drivers · 3 approaching limit", dot: "warn", icon: "clock" },
        { source: "agent", title: "Broker bid responded", detail: "Accepted · DSV · lane GA-N → FL", dot: "done", icon: "check" },
      ];
      const pick = pool[Math.floor(Math.random() * pool.length)];
      setFeed(prev => [{ ...pick, id: "auto-" + Date.now(), ts: Date.now() }, ...prev].slice(0, 10));
    };
    const delay = () => 7000 + Math.random() * 5000;
    let handle;
    const schedule = () => { handle = setTimeout(() => { tick(); schedule(); }, delay()); };
    schedule();
    return () => clearTimeout(handle);
  }, []);

  const ringR = 56;
  const ringC = 2 * Math.PI * ringR;
  const ringPct = metrics.onPlanPct / 100;
  const ringTotal = Math.max(1, metrics.totalCells);

  return (
    <div className="cc-main-grid">
      <div className="cc-panel cc-hero-panel">
        <div className="cc-panel-head">
          <Icon.globe style={{ color: "var(--primary)" }}/>
          <span className="cc-panel-title">Network Health</span>
          <span className="cc-panel-sub">{data.meta.windowLabel}</span>
        </div>
        <div className="cc-panel-body">

          <div className="cc-health-summary">
            <div className="cc-ring">
              <svg width="128" height="128" viewBox="0 0 128 128">
                <circle cx="64" cy="64" r={ringR} fill="none" stroke="var(--bg-subtle)" strokeWidth="12"/>
                <circle
                  cx="64" cy="64" r={ringR}
                  fill="none"
                  stroke="var(--success)"
                  strokeWidth="12"
                  strokeLinecap="round"
                  strokeDasharray={`${ringC * ringPct} ${ringC}`}
                />
              </svg>
              <div className="cc-ring-center">
                <div>
                  <div className="cc-ring-big">{metrics.onPlanPct}<span style={{fontSize:14, color:'var(--text-mute)'}}>%</span></div>
                  <div className="cc-ring-lbl">On plan</div>
                </div>
              </div>
            </div>
            <div className="cc-health-breakdown">
              <div className="cc-health-row">
                <span className="sw" style={{background:"var(--success)"}}/>
                <span className="lbl">On plan</span>
                <span className="bar"><span className="bar-fill" style={{width: (metrics.onPlan / ringTotal * 100) + "%", background: "var(--success)"}}/></span>
                <span className="val">{metrics.onPlan} / {ringTotal}</span>
              </div>
              <div className="cc-health-row">
                <span className="sw" style={{background:"var(--danger)"}}/>
                <span className="lbl">Deficit</span>
                <span className="bar"><span className="bar-fill" style={{width: (metrics.deficitCells / ringTotal * 100) + "%", background: "var(--danger)"}}/></span>
                <span className="val">{metrics.deficitCells} region-days</span>
              </div>
              <div className="cc-health-row">
                <span className="sw" style={{background:"var(--primary)"}}/>
                <span className="lbl">Surplus</span>
                <span className="bar"><span className="bar-fill" style={{width: (metrics.surplusCells / ringTotal * 100) + "%", background: "var(--primary)"}}/></span>
                <span className="val">{metrics.surplusCells} region-days</span>
              </div>
              <div className="cc-health-row">
                <span className="sw" style={{background:"var(--warning)"}}/>
                <span className="lbl">Agents on-task</span>
                <span className="bar"><span className="bar-fill" style={{width: (metrics.actionableLaunched / Math.max(1, metrics.actionableOpen + metrics.actionableLaunched) * 100) + "%", background: "var(--warning)"}}/></span>
                <span className="val">{metrics.actionableLaunched} / {metrics.actionableOpen + metrics.actionableLaunched}</span>
              </div>
            </div>
          </div>

          <div className="cc-daystrip">
            <div className="cc-daystrip-head">
              <span>Week at a glance</span>
              <span>Hover a cell for detail · launch from the tooltip</span>
            </div>
            <div className="cc-daystrip-grid">
              {dayStrip.map(col => (
                <div key={col.di} className="cc-day-col">
                  <div className="cc-day-col-head">
                    <span className="d">{col.d.label}</span>
                    <span className="dt">{col.d.date}</span>
                  </div>
                  <div className="cc-day-col-stack">
                    {col.cells.map((cell, ci) => (
                      <div
                        key={ci}
                        className={"cc-day-cell " + cell.kind + (cell.small ? " small" : "") + (cell.launched ? " launched" : "")}
                      />
                    ))}
                  </div>
                  <div className={"cc-day-col-foot" + (col.gaps > col.launchedCt ? " warn" : col.gaps === 0 ? " ok" : "")}>
                    {col.gaps === 0 ? "✓" : `${col.gaps - col.launchedCt} open`}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="cc-hotspots">
            <div className="cc-hotspots-head">
              <span>Top hotspots — region × day</span>
              <span>Sorted by impact</span>
            </div>
            {hotspotCells.length === 0 && (
              <div className="cc-hotspot" style={{color:"var(--text-mute)"}}>
                <div className="cc-hotspot-body">
                  <div className="cc-hotspot-name">No open hotspots</div>
                  <div className="cc-hotspot-meta">All region/day cells are on plan.</div>
                </div>
              </div>
            )}
            {hotspotCells.map((h, i) => (
              <div
                key={h.region.id + ":" + h.dayIdx}
                className="cc-hotspot"
                onClick={() => { updateTweak?.("topTab", "balance"); updateTweak?.("selectedDay", h.dayIdx); }}
              >
                <div className={"cc-hotspot-rank" + (i < 3 ? " top" : "")}>{i + 1}</div>
                <div className="cc-hotspot-body">
                  <div className="cc-hotspot-name">
                    {h.region.name}
                    {h.region.hub && <span className="hub-tag">HUB</span>}
                    <span style={{color:"var(--text-mute)",fontWeight:400,fontSize:12,marginLeft:6}}>· {h.day.full}</span>
                  </div>
                  <div className="cc-hotspot-meta">
                    {h.region.cluster}
                    {h.kind === "deficit" && (
                      <> · {h.shortCount} short · {h.committedShort} covered by customers</>
                    )}
                    {h.kind === "surplus" && (
                      <> · target {h.cell.target} / capacity {h.cell.balance}</>
                    )}
                    {h.launched && " · launched"}
                  </div>
                </div>
                <div className="cc-hotspot-metric">
                  <div className={"v" + (h.kind === "surplus" ? " surplus" : "")}>
                    {h.kind === "deficit" ? h.toProcure : "+" + h.surplus}
                  </div>
                  <div className="l">{h.kind === "deficit" ? "to procure" : "over"}</div>
                </div>
              </div>
            ))}
          </div>

        </div>
      </div>

      <div className="cc-panel">
        <div className="cc-panel-head">
          <Icon.bell style={{color:"var(--primary)"}}/>
          <span className="cc-panel-title">Activity</span>
          <span className="cc-feed-live-dot"/>
          <span className="cc-panel-sub">live</span>
        </div>
        <div className="cc-panel-body">
          {mergedFeed.length === 0 ? (
            <div className="cc-feed-empty">
              <div className="cc-feed-empty-icon"><Icon.bell/></div>
              Nothing yet — all quiet on the network.
            </div>
          ) : (
            <div className="cc-feed-list">
              {mergedFeed.map(item => {
                const IconC = Icon[item.icon] || Icon.dot;
                return (
                  <div key={item.id} className="cc-feed-item">
                    <div className={"cc-feed-dot " + item.dot}><IconC/></div>
                    <div className="cc-feed-body">
                      <div className="cc-feed-meta">
                        <span className={"cc-feed-source " + item.source}>
                          {item.source === "agent" ? "Agent"
                            : item.source === "customer" ? "Customer"
                            : item.source === "loads" ? "Loads"
                            : "System"}
                        </span>
                        <span className="cc-feed-time">{ago(item.ts, now)}</span>
                      </div>
                      <div className="cc-feed-title">{item.title}</div>
                      {item.detail && <div className="cc-feed-detail">{item.detail}</div>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ───────── Main component ─────────

export function CommandCenterOverall({
  data, selectedFleet, showToast, logAction,
  commitmentContracts, commitmentAuditLog, implicitCommitments,
  openCommitmentManager,
  launched, actionableCell, isLaunched, actionHistory, updateTweak,
}) {
  const [persona, setPersona] = useState("account-manager");

  const scopedRows = useMemo(
    () => filterRowsByFleet(CUSTOMER_DATA.rows, selectedFleet),
    [selectedFleet]
  );
  const scopedRegions = useMemo(
    () => filterRegionsByFleet(data.regions, selectedFleet),
    [data.regions, selectedFleet]
  );

  const built = useMemo(() => {
    if (persona === "executive") {
      return {
        tiles: buildExecutiveMetrics(scopedRows, scopedRegions, data),
        cards: buildExecutiveActions(scopedRows),
        panel: buildExecutivePanel(scopedRows, data),
      };
    }
    if (persona === "csr") {
      return {
        tiles: buildCSRMetrics(scopedRows, scopedRegions, data),
        cards: buildCSRActions(scopedRows, scopedRegions, data),
        panel: buildCSRPanel(scopedRows),
      };
    }
    return null;
  }, [persona, scopedRows, scopedRegions, data]);

  const onAct = (card) => {
    if (!card || card.count === 0) return;
    showToast(`${card.cta} · ${card.title}`, card.count);
    logAction({
      icon: card.icon,
      source: "Command Center Overall · " + PERSONAS.find(p => p.id === persona)?.short,
      title: card.title,
      detail: card.sub,
      count: card.count,
    });
  };

  const onRowAction = (data) => {
    if (!data) return;
    showToast(`Accepted tender · ${data.customerName} · ${data.origin}→${data.destination}`, 1);
    logAction({
      icon: "edi",
      source: "Command Center Overall · CSR",
      title: "Accepted tender",
      detail: `${data.customerName} · ${data.origin}→${data.destination} · ${fmtMoney(data.rate)}`,
      count: 1,
    });
  };

  const personaMeta = PERSONAS.find(p => p.id === persona) || PERSONAS[0];

  // Live clock for the status bar
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const nowStr = new Date(now).toLocaleTimeString("en-US", {
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });

  // Open-gap count: deficit region-days in scope (target > balance)
  const openGaps = useMemo(() => {
    let n = 0;
    scopedRegions.forEach(r => {
      data.days.forEach((_, di) => {
        const c = data.cells[r.id]?.[di];
        if (c && c.target > c.balance) n++;
      });
    });
    return n;
  }, [scopedRegions, data.cells, data.days]);

  // Data-quality counts from network data
  const dqCounts = useMemo(() => {
    const rows = data.dataInaccuracies || [];
    return {
      dropped: rows.filter(r => r.outcome === "dropped").length,
      warnings: rows.filter(r => r.outcome === "warning").length,
    };
  }, [data.dataInaccuracies]);

  return (
    <div className={"cco-wrap " + personaMeta.tintClass}>
      <div className="cc-status-bar">
        <span className="cc-pulse"/>
        <div>
          <span className="cc-status-title">Network operational</span>
          <span className="cc-status-sub">· {data.meta.windowLabel} · {scopedRegions.length} of {data.meta.totalRegionsInNetwork} regions in view</span>
        </div>
        <div style={{ flex: 1 }}/>
        <span className="cc-status-chip ok"><Icon.check/> Optimizer solved</span>
        {openGaps > 0 && (
          <span className="cc-status-chip warn"><Icon.warn/> {openGaps} open gaps</span>
        )}
        {(dqCounts.dropped > 0 || dqCounts.warnings > 0) && (
          <span className="cc-data-quality-chip" title="Upstream data quality">
            <Icon.warn/>
            {dqCounts.dropped > 0 && <><span className="dq-drop">{dqCounts.dropped} dropped</span>{dqCounts.warnings > 0 && " · "}</>}
            {dqCounts.warnings > 0 && <span>{dqCounts.warnings} warning{dqCounts.warnings !== 1 ? "s" : ""}</span>}
          </span>
        )}
        <span className="cc-status-sep">|</span>
        <span className="cc-status-time">{nowStr} ET</span>
        <PersonaPicker persona={persona} onChange={setPersona}/>
      </div>

      {persona === "account-manager" ? (
        <>
          <KpiRow
            contracts={commitmentContracts || COMMITMENT_DATA.contracts}
            onJumpToContracts={() => openCommitmentManager?.({ view: "contracts" })}
          />
          <CommitmentCommandCenterView
            contracts={commitmentContracts || COMMITMENT_DATA.contracts}
            auditLog={commitmentAuditLog || []}
            customers={COMMITMENT_DATA.customers}
            implicitCommitments={implicitCommitments || []}
            onJumpToContracts={() => openCommitmentManager?.({ view: "contracts" })}
            onJumpToContractsForCustomer={(customerId) => openCommitmentManager?.({ view: "contracts", customerId })}
            onSelectContract={(contractId) => openCommitmentManager?.({ view: "contract", contractId })}
            onJumpToReview={(candidateId) => openCommitmentManager?.({ view: "review", candidateId })}
          />
        </>
      ) : built ? (
        <>
          <KpiStrip tiles={built.tiles} contracts={commitmentContracts || COMMITMENT_DATA.contracts}/>
          <div className="cco-chat-wrap">
            <NetworkChat
              title={persona === "executive" ? "Ask about the portfolio" : "Ask about today's queue"}
              subtitle={persona === "executive"
                ? "Revenue, renewals, fleet performance, strategic accounts"
                : "Tenders, exceptions, callbacks · tactical operations"}
              placeholder={persona === "executive"
                ? "Ask anything about the portfolio — revenue, renewals, fleets…"
                : "Ask anything about today's queue — tenders, callbacks, exceptions…"}
              hints={persona === "executive" ? [
                "Which contracts are up for renewal this quarter?",
                "Where is revenue tracking against pace?",
                "Which strategic accounts are at risk?",
                "How is each fleet performing this week?",
              ] : [
                "What tenders need acceptance today?",
                "Which loads should I reschedule first?",
                "Where is capacity shortest right now?",
                "Which customers are waiting on a callback?",
              ]}
            />
          </div>
          <PersonaActionsHero
            persona={persona}
            customerRows={scopedRows}
            contracts={commitmentContracts || COMMITMENT_DATA.contracts}
            networkData={data}
            scopedRegionIds={scopedRegions.map((r) => r.id)}
            networkStats={{
              onPlanPct: (() => {
                let total = 0, onPlan = 0;
                scopedRegions.forEach((r) => data.days.forEach((_, di) => {
                  const c = data.cells[r.id]?.[di];
                  if (c) { total++; if (c.target === c.balance) onPlan++; }
                }));
                return total > 0 ? Math.round((onPlan / total) * 100) : 100;
              })(),
              onPlanCells: 0,
              totalCells: scopedRegions.length * data.days.length,
            }}
            fallbackCards={built.cards}
            onAct={onAct}
          />
          {persona === "executive" ? (
            <ExecutiveNetworkPanels
              data={{ ...data, regions: scopedRegions }}
              launched={launched}
              actionableCell={actionableCell}
              isLaunched={isLaunched}
              actionHistory={actionHistory}
              updateTweak={updateTweak}
            />
          ) : (
            <SupportPanel panel={built.panel} onRowAction={onRowAction}/>
          )}
        </>
      ) : null}
    </div>
  );
}

export default CommandCenterOverall;
