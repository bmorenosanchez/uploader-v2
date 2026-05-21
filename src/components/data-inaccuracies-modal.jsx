import React, { useEffect, useMemo } from "react";
import { Icon } from "./icons.jsx";

// Modal that lists records flagged by the upstream solver — loads and
// driver events that were dropped or warned during the most recent solve.
// Mirrors the `data_inaccuracies` parquet stream (resource_type / reason /
// outcome / orig+dest space-time ids).
export function DataInaccuraciesModal({ rows, regions, days, onClose, filterCell }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const regionById = useMemo(() => {
    const m = {};
    (regions || []).forEach(r => { m[r.id] = r; });
    return m;
  }, [regions]);
  const dayByKey = useMemo(() => {
    const m = {};
    (days || []).forEach(d => { m[d.key] = d; });
    return m;
  }, [days]);

  const filtered = useMemo(() => {
    if (!filterCell) return rows;
    const { regionId, dayKey } = filterCell;
    return rows.filter(r =>
      (r.origRegion === regionId && r.origDayKey === dayKey) ||
      (r.destRegion === regionId && r.destDayKey === dayKey)
    );
  }, [rows, filterCell]);

  const dropped  = filtered.filter(r => r.outcome === "dropped");
  const warnings = filtered.filter(r => r.outcome === "warning");

  const reasonLabel = (r) =>
    r === "window_shifted" ? "Window shifted" :
    r === "athena_rejected" ? "Athena rejected" : r;

  const resourceLabel = (t) => t === "driver_event" ? "Driver event" : "Load";

  const fmtSpaceTime = (regionId, dayKey) => {
    const reg = regionById[regionId];
    const d = dayByKey[dayKey];
    const regStr = reg ? reg.code || reg.id : regionId;
    const dayStr = d ? d.date : dayKey;
    return `${regStr} · ${dayStr}`;
  };

  const renderRow = (r) => (
    <div key={r.id} className={"dim-row outcome-" + r.outcome}>
      <div className="dim-cell resource">
        <span className={"dim-badge resource-" + r.resourceType}>{resourceLabel(r.resourceType)}</span>
      </div>
      <div className="dim-cell reason">{reasonLabel(r.reason)}</div>
      <div className="dim-cell route">
        <span className="dim-route-pair">
          <span className="dim-st">{fmtSpaceTime(r.origRegion, r.origDayKey)}</span>
          <span className="dim-arrow">→</span>
          <span className="dim-st">{fmtSpaceTime(r.destRegion, r.destDayKey)}</span>
        </span>
      </div>
      <div className="dim-cell outcome">
        <span className={"dim-outcome-badge " + r.outcome}>
          {r.outcome === "dropped" ? "DROPPED" : "WARNING"}
        </span>
      </div>
      <div className="dim-cell note">{r.note || ""}</div>
    </div>
  );

  return (
    <div className="ccm-backdrop" onClick={onClose}>
      <div className="ccm-dialog dim-dialog" onClick={(e) => e.stopPropagation()}>

        <div className="ccm-head tone-warning">
          <div className="ccm-head-icon tone-warning"><Icon.warn/></div>
          <div className="ccm-head-text">
            <div className="ccm-head-kicker">
              <span className="ccm-sev tone-warn">DATA QUALITY</span>
              <span className="ccm-head-sep">·</span>
              <span>from latest solve</span>
            </div>
            <div className="ccm-head-title">
              {filterCell
                ? `Upstream issues affecting ${fmtSpaceTime(filterCell.regionId, filterCell.dayKey)}`
                : "Upstream data issues"}
            </div>
            <div className="ccm-head-sub">
              {dropped.length} dropped · {warnings.length} warning{warnings.length !== 1 ? "s" : ""}
              {filtered.length === 0 && " · no issues for this scope"}
            </div>
          </div>
          <button className="ccm-close" onClick={onClose} aria-label="Close"><Icon.cross/></button>
        </div>

        <div className="ccm-body">
          {filtered.length === 0 && (
            <div style={{padding:"24px 4px", textAlign:"center", color:"var(--text-mute)", fontSize:13}}>
              No upstream issues touched this region-day. The plan here is built on clean data.
            </div>
          )}

          {dropped.length > 0 && (
            <section className="ccm-section">
              <div className="ccm-section-head" style={{color:"var(--danger)"}}>
                <Icon.warn/><span>Dropped ({dropped.length}) — excluded from the solve</span>
              </div>
              <div className="dim-table">
                <div className="dim-row dim-head">
                  <div className="dim-cell">Resource</div>
                  <div className="dim-cell">Reason</div>
                  <div className="dim-cell">Lane · day</div>
                  <div className="dim-cell">Outcome</div>
                  <div className="dim-cell">Note</div>
                </div>
                {dropped.map(renderRow)}
              </div>
            </section>
          )}

          {warnings.length > 0 && (
            <section className="ccm-section">
              <div className="ccm-section-head" style={{color:"var(--warning)"}}>
                <Icon.warn/><span>Warnings ({warnings.length}) — included but flagged</span>
              </div>
              <div className="dim-table">
                <div className="dim-row dim-head">
                  <div className="dim-cell">Resource</div>
                  <div className="dim-cell">Reason</div>
                  <div className="dim-cell">Lane · day</div>
                  <div className="dim-cell">Outcome</div>
                  <div className="dim-cell">Note</div>
                </div>
                {warnings.map(renderRow)}
              </div>
            </section>
          )}
        </div>

        <div className="ccm-footer">
          <div className="ccm-footer-spacer"/>
          <button className="btn btn-secondary btn-sm" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
