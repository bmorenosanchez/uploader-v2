import React, { useEffect, useRef, useState } from "react";
import { Icon } from "./icons.jsx";

export const SEVERITY_META = {
  high:   { label: "HIGH IMPACT",   tone: "warn",   note: "Touches a large share of the network. Review carefully." },
  medium: { label: "MEDIUM IMPACT", tone: "accent", note: "Broad but bounded. Standard approval flow." },
  low:    { label: "LOW IMPACT",    tone: "success", note: "Reversible, limited blast radius." },
};

export const REVERSIBLE_META = {
  yes:     { label: "Reversible",           icon: "check", tone: "success" },
  partial: { label: "Partially reversible", icon: "warn",  tone: "warn" },
  no:      { label: "Not reversible",       icon: "cross", tone: "danger" },
};

export function ImpactRow({ row }) {
  const arrow = row.tone === "good" ? "↑" : row.tone === "warn" ? "!" : "→";
  return (
    <div className={"ccm-impact-row tone-" + row.tone}>
      <div className="ccm-impact-k">{row.k}</div>
      <div className="ccm-impact-vals">
        {row.from !== undefined && <span className="ccm-impact-from">{row.from}</span>}
        {row.from !== undefined && <span className="ccm-impact-sep">→</span>}
        <span className="ccm-impact-to">{row.to}</span>
        <span className="ccm-impact-dot">{arrow}</span>
      </div>
    </div>
  );
}

// Reusable hold-to-confirm state machine. Drives the filled progress
// bar on the primary button; runs `onExecute` once the button has been
// held for ~1.1s.
export function useHoldToConfirm(onExecute) {
  const [holdProgress, setHoldProgress] = useState(0);
  const holdTimer = useRef(null);
  const onExecuteRef = useRef(onExecute);
  useEffect(() => { onExecuteRef.current = onExecute; });

  const startHold = () => {
    setHoldProgress(0);
    const started = performance.now();
    const DUR = 1100;
    holdTimer.current = setInterval(() => {
      const p = Math.min(1, (performance.now() - started) / DUR);
      setHoldProgress(p);
      if (p >= 1) {
        clearInterval(holdTimer.current);
        holdTimer.current = null;
        const cb = onExecuteRef.current;
        if (cb) cb();
      }
    }, 16);
  };
  const cancelHold = () => {
    if (holdTimer.current) { clearInterval(holdTimer.current); holdTimer.current = null; }
    setHoldProgress(0);
  };
  useEffect(() => () => { if (holdTimer.current) clearInterval(holdTimer.current); }, []);

  return { holdProgress, startHold, cancelHold };
}

export function ConfirmModal({ action, holdProgress, startHold, cancelHold, onCancel, onExecuteClick }) {
  const IconC = Icon[action.icon] || Icon.target;
  const sev = SEVERITY_META[action.severity] || SEVERITY_META.medium;
  const rev = REVERSIBLE_META[action.explain.reversible] || REVERSIBLE_META.partial;
  const RevIcon = Icon[rev.icon] || Icon.info;

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const canConfirm = true;

  return (
    <div className="ccm-backdrop" onClick={onCancel}>
      <div className="ccm-dialog" onClick={(e) => e.stopPropagation()}>

        <div className={"ccm-head tone-" + action.tone}>
          <div className={"ccm-head-icon tone-" + action.tone}><IconC/></div>
          <div className="ccm-head-text">
            <div className="ccm-head-kicker">
              <span className={"ccm-sev tone-" + sev.tone}>{sev.label}</span>
              <span className="ccm-head-sep">·</span>
              <span>{action.explain.auth}</span>
            </div>
            <div className="ccm-head-title">{action.title}</div>
            <div className="ccm-head-sub">{action.sub}</div>
          </div>
          <button className="ccm-close" onClick={onCancel} aria-label="Close"><Icon.cross/></button>
        </div>

        <div className="ccm-body">
          <section className="ccm-section">
            <div className="ccm-section-head">
              <Icon.info/><span>Why this is being recommended</span>
            </div>
            <div className="ccm-why">{action.explain.why}</div>
          </section>

          <div className="ccm-two-col">
            <section className="ccm-section">
              <div className="ccm-section-head">
                <Icon.target/><span>Scope</span>
              </div>
              <div className="ccm-kv-list">
                {action.explain.scope.map((row, i) => (
                  <div key={i} className="ccm-kv">
                    <span className="ccm-kv-k">{row.k}</span>
                    <span className="ccm-kv-v">{row.v}</span>
                  </div>
                ))}
              </div>
            </section>

            <section className="ccm-section">
              <div className="ccm-section-head">
                <Icon.arrowUp/><span>Projected impact</span>
              </div>
              <div className="ccm-impact-list">
                {action.explain.impact.map((row, i) => <ImpactRow key={i} row={row}/>)}
              </div>
            </section>
          </div>

          <section className="ccm-section">
            <div className="ccm-section-head">
              <Icon.warn/><span>Risks &amp; assumptions</span>
            </div>
            <ul className="ccm-risks">
              {action.explain.risks.map((r, i) => <li key={i}>{r}</li>)}
            </ul>
            <div className="ccm-meta-row">
              <div className={"ccm-rev tone-" + rev.tone}>
                <RevIcon/><span>{rev.label}</span>
              </div>
              <div className="ccm-sev-note">{sev.note}</div>
            </div>
          </section>

          <section className="ccm-section ccm-approver">
            <div className="ccm-approver-avatar">JM</div>
            <div className="ccm-approver-text">
              <div className="ccm-approver-name">Jamie Moreno</div>
              <div className="ccm-approver-role">Senior Network Operations Manager · jamie.m@optimal.co</div>
            </div>
            <div className="ccm-approver-badge">
              <Icon.check/>
              <span>Authorized</span>
            </div>
          </section>
        </div>

        <div className="ccm-footer">
          <button className="ccm-btn ghost" onClick={onCancel}>Cancel</button>
          <div className="ccm-footer-spacer"/>
          <button
            className={"ccm-btn danger hold " + (canConfirm ? "" : "disabled")}
            onMouseDown={canConfirm ? startHold : undefined}
            onMouseUp={cancelHold}
            onMouseLeave={cancelHold}
            onTouchStart={canConfirm ? startHold : undefined}
            onTouchEnd={cancelHold}
            onClick={(e) => { if (canConfirm && holdProgress >= 1) onExecuteClick(e); }}
            disabled={!canConfirm}
            title="Hold to confirm"
          >
            <span className="ccm-hold-fill" style={{ width: (holdProgress * 100) + "%" }}/>
            <span className="ccm-btn-label">
              <Icon.check/>
              {holdProgress > 0 && holdProgress < 1
                ? "Hold to confirm… " + Math.round(holdProgress * 100) + "%"
                : "Hold to confirm · execute"}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
