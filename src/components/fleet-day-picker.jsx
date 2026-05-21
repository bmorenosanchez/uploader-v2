import React from "react";

// Status the picker chip surfaces. Mirrors fleetDayStatus() in fleet-operations.jsx
// — kept here so the picker is self-contained.
function dayStatus(entry, weekTotals) {
  const delta = entry.loads - (weekTotals?.loadsPerDay || entry.loads);
  if (delta < -0.5) return "deficit";
  if (delta > 0.5) return "surplus";
  return "balanced";
}

function breachCount(entry, t) {
  let n = 0;
  if (t.utilizationPct != null && entry.utilizationPct < t.utilizationPct) n++;
  if (t.deadheadPct != null && entry.deadheadPct > t.deadheadPct) n++;
  if (t.onTimePct != null && entry.onTimePct < t.onTimePct) n++;
  return n;
}

export function FleetDayPicker({ days, weekly, kpiThresholds, weekTotals, selectedDay, onSelectDay }) {
  return (
    <div className="fleet-day-tabs" role="tablist" aria-label="Select day">
      {days.map((d, i) => {
        const e = weekly[i];
        if (!e) {
          return (
            <button key={i} className="fleet-day-tab empty" disabled>
              <span className="fdt-label">{d.label}</span>
              <span className="fdt-date">{d.date}</span>
            </button>
          );
        }
        const status = dayStatus(e, weekTotals);
        const breaches = breachCount(e, kpiThresholds || {});
        const selected = selectedDay === i;
        return (
          <button
            key={i}
            type="button"
            role="tab"
            aria-selected={selected}
            className={
              "fleet-day-tab status-" + status +
              (selected ? " selected" : "") +
              (breaches > 0 ? " has-breach" : "")
            }
            onClick={() => onSelectDay(i)}
            title={`${d.full} — ${e.loads} loads · ${e.utilizationPct}% util${breaches > 0 ? ` · ${breaches} breach${breaches !== 1 ? "es" : ""}` : ""}`}
          >
            <span className="fdt-label">{d.label}</span>
            <span className="fdt-date">{d.date}</span>
            <span className={"fdt-dot status-" + status} aria-hidden="true"/>
            {breaches > 0 && <span className="fdt-breach-badge">{breaches}</span>}
          </button>
        );
      })}
    </div>
  );
}
