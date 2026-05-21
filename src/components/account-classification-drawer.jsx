import React, { useState } from "react";
import { Icon } from "./icons.jsx";
import { NETWORK_DATA } from "../data/network-data.js";

// New-account classification drawer. Mounted from the Balance Manager's
// "needs review" toast and the subtab count badge. The dispatcher reviews
// each unclassified customer and decides whether their loads come to us
// (passive — bumps customerLoadsIncoming on the affected cells) or whether
// we have to source them (active — bumps target). Selections stay local
// until the user clicks Confirm; passive rows then route to the commitment
// uploader so the missing contract can be filled in.

function pendingSummary(pendingDemand) {
  const totalUnits = pendingDemand.reduce((s, d) => s + d.units, 0);
  const cells = pendingDemand.length;
  const dayIdxs = [...new Set(pendingDemand.map(d => d.dayIdx))].sort((a, b) => a - b);
  const firstDay = NETWORK_DATA.days[dayIdxs[0]];
  const lastDay = NETWORK_DATA.days[dayIdxs[dayIdxs.length - 1]];
  const dayWindow = dayIdxs.length === 1
    ? firstDay.full
    : `${firstDay.label} ${firstDay.date} – ${lastDay.label} ${lastDay.date}`;
  return { totalUnits, cells, dayWindow };
}

function regionName(regionId) {
  return (NETWORK_DATA.regions.find(r => r.id === regionId) || {}).name || regionId;
}

export function AccountClassificationDrawer({ rows, onConfirm, onClose }) {
  const [pendingChoices, setPendingChoices] = useState({});
  const selectedCount = Object.keys(pendingChoices).length;
  const remaining = rows.length - selectedCount;
  const canConfirm = selectedCount > 0;

  const setChoice = (rowId, choice) => {
    setPendingChoices(prev => ({ ...prev, [rowId]: choice }));
  };

  const handleConfirm = () => {
    if (!canConfirm) return;
    onConfirm(pendingChoices);
  };

  return (
    <div className="ccm-backdrop" onClick={onClose}>
      <div className="ccm-dialog" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 720 }}>
        <div className="ccm-head tone-info">
          <div className="ccm-head-icon tone-info"><Icon.users/></div>
          <div className="ccm-head-text">
            <div className="ccm-head-kicker">
              <span className="ccm-sev tone-info">NEW ACCOUNTS</span>
              <span className="ccm-head-sep">·</span>
              <span>Sharpen the loads-to-procure number</span>
            </div>
            <div className="ccm-head-title">Classify {rows.length} new account{rows.length !== 1 ? "s" : ""}</div>
            <div className="ccm-head-sub">
              Mark each as <strong>passive</strong> (load comes to us) or <strong>active</strong> (we have to source it).
            </div>
          </div>
          <button className="ccm-close" onClick={onClose} aria-label="Close"><Icon.cross/></button>
        </div>

        <div className="ccm-body">
          {rows.length === 0 ? (
            <section className="ccm-section" style={{ textAlign: "center", padding: "32px 16px" }}>
              <div style={{ display: "inline-flex", color: "var(--success)", marginBottom: 8 }}><Icon.check/></div>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>All accounts classified</div>
              <div style={{ color: "var(--text-dim)", fontSize: 13 }}>
                Nothing pending. The to-procure number reflects every known customer.
              </div>
            </section>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {rows.map(row => {
                const summary = pendingSummary(row.pendingDemand);
                const choice = pendingChoices[row.id];
                return (
                  <section key={row.id} className="ccm-section" style={{ padding: 14 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 10 }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                          <span style={{ fontWeight: 600, fontSize: 15 }}>{row.customerName}</span>
                          <span className="tier-pill" style={{ fontSize: 11, padding: "1px 6px", border: "1px solid var(--border)", borderRadius: 4, color: "var(--text-dim)" }}>
                            {row.tier}
                          </span>
                          <span style={{ fontSize: 11, color: "var(--text-faint)" }}>{row.industry}</span>
                          <span style={{ fontSize: 11, color: "var(--text-faint)" }}>· {row.contractId}</span>
                        </div>
                        <div style={{ fontSize: 12, color: "var(--text-dim)" }}>
                          <Icon.truck style={{ verticalAlign: "-2px", marginRight: 4 }}/>
                          {summary.totalUnits} loads · {summary.cells} cell{summary.cells !== 1 ? "s" : ""} · {summary.dayWindow}
                        </div>
                        <div style={{ fontSize: 11, color: "var(--text-faint)", marginTop: 4 }}>
                          {row.pendingDemand.map((d, i) => (
                            <span key={i}>
                              {i > 0 && " · "}
                              {regionName(d.regionId)} <span style={{ color: "var(--text-dim)" }}>({NETWORK_DATA.days[d.dayIdx].label} +{d.units})</span>
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 8 }}>
                      <button
                        className={"ccm-btn ghost" + (choice === "passive" ? " on" : "")}
                        style={{
                          flex: 1,
                          justifyContent: "flex-start",
                          textAlign: "left",
                          padding: "10px 12px",
                          ...(choice === "passive" ? { borderColor: "var(--accent)", background: "var(--accent-bg)" } : null),
                        }}
                        aria-pressed={choice === "passive"}
                        onClick={() => setChoice(row.id, "passive")}
                        title="Their loads come to us automatically — count as incoming"
                      >
                        <Icon.bell/>
                        <span className="ccm-btn-label" style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 1 }}>
                          <span style={{ fontWeight: 600 }}>Passive</span>
                          <span style={{ fontSize: 11, color: "var(--text-dim)", fontWeight: 400 }}>Load comes to us</span>
                        </span>
                      </button>
                      <button
                        className={"ccm-btn ghost" + (choice === "active" ? " on" : "")}
                        style={{
                          flex: 1,
                          justifyContent: "flex-start",
                          textAlign: "left",
                          padding: "10px 12px",
                          ...(choice === "active" ? { borderColor: "var(--accent)", background: "var(--accent-bg)" } : null),
                        }}
                        aria-pressed={choice === "active"}
                        onClick={() => setChoice(row.id, "active")}
                        title="We have to source this capacity — adds to procurement target"
                      >
                        <Icon.target/>
                        <span className="ccm-btn-label" style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 1 }}>
                          <span style={{ fontWeight: 600 }}>Active</span>
                          <span style={{ fontSize: 11, color: "var(--text-dim)", fontWeight: 400 }}>We source it</span>
                        </span>
                      </button>
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </div>

        <div className="ccm-footer">
          <button className="ccm-btn ghost" onClick={onClose}>Skip for now</button>
          <div className="ccm-footer-spacer"/>
          {rows.length > 0 && (
            <>
              <div style={{ fontSize: 12, color: "var(--text-dim)", padding: "0 8px" }}>
                {selectedCount} of {rows.length} selected{remaining > 0 ? ` · ${remaining} remaining` : ""}
              </div>
              <button
                className="ccm-btn primary"
                onClick={handleConfirm}
                disabled={!canConfirm}
                title={canConfirm ? "" : "Select Passive or Active on at least one account"}
              >
                <Icon.check/> Confirm {selectedCount > 0 ? `${selectedCount} classification${selectedCount !== 1 ? "s" : ""}` : "classifications"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
