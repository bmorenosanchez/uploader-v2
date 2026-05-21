import React from "react";
import { Icon, Spinner } from "./icons.jsx";
import { LOAD_DATA } from "../data/load-data.js";
import { isAllFleets, matchesFleet } from "../data/fleets.js";
import { FleetScopeBanner } from "./fleet-scope-banner.jsx";
import { explainReason, explainRecommendation, isApiKeyConfigured } from "../lib/claude-explain.js";
// ──────────────────────────────────────────────────────────────
// Load Manager — per-load decision view driven by the Balance solver.
// Each row carries a recommended action + full reasoning chain so the
// dispatcher can accept / dismiss / drill in without leaving the list.
// ──────────────────────────────────────────────────────────────

const { useState: useStateLM, useMemo: useMemoLM } = React;

// -------- Reason / explainability primitives --------

const toneColor = {
  success: "var(--success)",
  danger: "var(--danger)",
  warning: "var(--warning)",
  primary: "var(--primary)",
  accent: "var(--purple)",
  neutral: "var(--text-mute)",
};

const toneSoft = {
  success: "var(--success-soft)",
  danger: "var(--danger-soft)",
  warning: "var(--warning-soft)",
  primary: "var(--primary-soft)",
  accent: "var(--purple-soft)",
  neutral: "var(--bg-subtle)",
};

const categoryIcon = {
  Network: "globe",
  Financial: "trend",
  Service: "shield",
  Schedule: "calendar",
};

function ReasonChip({ r }) {
  const IconC = Icon[categoryIcon[r.category]] || Icon.info;
  return (
    <span className={"lm-chip tone-" + r.tone} title={r.detail}>
      <IconC/>
      <span>{r.tag}</span>
    </span>
  );
}

function ActionPill({ rec, target }) {
  const map = {
    "switch-asset":      { label: "Switch → Asset",       icon: "swap",   tone: "primary" },
    "switch-brokerage":  { label: "Switch → Brokerage",   icon: "swap",   tone: "accent"  },
    "allocate-asset":    { label: "Allocate to Asset",    icon: "truck",  tone: "primary" },
    "allocate-brokerage":{ label: "Allocate to Brokerage",icon: "truck",  tone: "accent"  },
    "reschedule":        { label: "Reschedule",           icon: "calendar", tone: "warning"},
    "keep-asset":        { label: "Keep on Asset",        icon: "check",  tone: "success" },
    "keep-brokerage":    { label: "Keep on Brokerage",    icon: "check",  tone: "success" },
  };
  const m = map[rec.action] || map["keep-asset"];
  const IconC = Icon[m.icon] || Icon.target;
  // Pin the suggested day on the pill whenever the solver shifted the window
  // (reschedule action OR a PROCURE/BROKER_OUT recommendation that also
  // re-times pickup) so the operator sees *where* the shift goes without
  // opening the drawer.
  const suffix = target && target.fromDay && target.toDay && target.fromDay !== target.toDay
    ? ` ${target.fromDay} → ${target.toDay}`
    : "";
  return (
    <span className={"lm-action-pill tone-" + m.tone}>
      <IconC/>
      <span>{m.label}{suffix}</span>
    </span>
  );
}

function ConfidenceBar({ value }) {
  const tone = value >= 88 ? "success" : value >= 78 ? "primary" : "warning";
  return (
    <div className="lm-conf" title={`Solver confidence ${value}%`}>
      <div className="lm-conf-bar">
        <div className={"lm-conf-fill tone-" + tone} style={{width: value + "%"}}/>
      </div>
      <span className="lm-conf-val">{value}%</span>
    </div>
  );
}

// Source TMS pill
function TmsPill({ tms }) {
  const label = tms === "asset" ? "Asset fleet" : tms === "brokerage" ? "Brokerage" : "Unassigned";
  return <span className={"lm-tms-pill tms-" + tms}>{label}</span>;
}

// -------- Reasoning drawer --------
function ReasoningDrawer({ load, onClose, onAccept, onDismiss, onNavigate, accepted, dismissed }) {
  const [expandedReason, setExpandedReason] = React.useState(null);
  const [explanation, setExplanation] = React.useState({ status: "idle", text: "", reasonKey: null, error: null });
  const explainAbortRef = React.useRef(null);
  // Drawer-level "Ask Claude" — synthesizes across the whole recommendation
  // rather than a single reason. Independent state so the operator can ask
  // for a holistic summary without losing a per-reason audit they already
  // streamed.
  const [recExplanation, setRecExplanation] = React.useState({ status: "idle", text: "", error: null });
  const recAbortRef = React.useRef(null);

  // Aborting the in-flight stream when the operator collapses the row,
  // expands a different one, or closes the drawer entirely. Without this,
  // the stream keeps running and may write into a stale state.
  const cancelStream = React.useCallback(() => {
    if (explainAbortRef.current) {
      explainAbortRef.current.abort();
      explainAbortRef.current = null;
    }
  }, []);

  React.useEffect(() => {
    cancelStream();
    setExplanation({ status: "idle", text: "", reasonKey: null, error: null });
  }, [expandedReason, cancelStream]);

  React.useEffect(() => () => cancelStream(), [cancelStream]);

  const cancelRecStream = React.useCallback(() => {
    if (recAbortRef.current) {
      recAbortRef.current.abort();
      recAbortRef.current = null;
    }
  }, []);

  // Reset the drawer-level explanation when the load itself changes.
  React.useEffect(() => {
    cancelRecStream();
    setRecExplanation({ status: "idle", text: "", error: null });
  }, [load?.id, cancelRecStream]);

  React.useEffect(() => () => cancelRecStream(), [cancelRecStream]);

  const askClaudeRecommendation = async () => {
    if (recExplanation.status === "loading" || recExplanation.status === "streaming") return;
    const ctrl = new AbortController();
    recAbortRef.current = ctrl;
    setRecExplanation({ status: "loading", text: "", error: null });
    try {
      await explainRecommendation({
        load,
        signal: ctrl.signal,
        onChunk: (delta) => setRecExplanation((cur) => ({
          ...cur,
          status: "streaming",
          text: cur.text + delta,
        })),
      });
      setRecExplanation((cur) => ({ ...cur, status: "done" }));
    } catch (err) {
      if (ctrl.signal.aborted) return;
      const msg = err.code === "MISSING_KEY"
        ? "Anthropic API key not configured. Add VITE_ANTHROPIC_API_KEY to .env.local and restart the dev server."
        : (err?.message || String(err));
      setRecExplanation({ status: "error", text: "", error: msg });
    }
  };

  const askClaude = async (reason) => {
    if (explanation.status === "loading" || explanation.status === "streaming") return;
    const ctrl = new AbortController();
    explainAbortRef.current = ctrl;
    setExplanation({ status: "loading", text: "", reasonKey: reason.key, error: null });
    try {
      await explainReason({
        load,
        reason,
        signal: ctrl.signal,
        onChunk: (delta) => setExplanation((cur) => (
          cur.reasonKey === reason.key
            ? { ...cur, status: "streaming", text: cur.text + delta }
            : cur
        )),
      });
      setExplanation((cur) => (cur.reasonKey === reason.key ? { ...cur, status: "done" } : cur));
    } catch (err) {
      if (ctrl.signal.aborted) return;
      const msg = err.code === "MISSING_KEY"
        ? "Anthropic API key not configured. Add VITE_ANTHROPIC_API_KEY to .env.local and restart the dev server."
        : (err?.message || String(err));
      setExplanation({ status: "error", text: "", reasonKey: reason.key, error: msg });
    }
  };

  if (!load) return null;
  const r = load.recommendation;
  const grouped = {};
  load.reasons.forEach(reason => {
    (grouped[reason.category] = grouped[reason.category] || []).push(reason);
  });
  const catOrder = ["Network","Financial","Service","Schedule"];
  const resolved = accepted || dismissed;

  return (
    <div className="lm-drawer-wrap" onClick={onClose}>
      <div className="lm-drawer" onClick={e=>e.stopPropagation()}>
        <div className="lm-drawer-head">
          <div>
            <div className="lm-drawer-eyebrow">
              <code>{load.id}</code>
              <span className="lm-sep">·</span>
              <span>{load.customer.name}</span>
              <span className="lm-sep">·</span>
              <code className="lm-contract-code">{load.customer.contract}</code>
            </div>
            <div className="lm-drawer-title">
              {load.origin.city}, {load.origin.state}
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" style={{color:"var(--text-mute)"}}><path d="M8 5v14l11-7z"/></svg>
              {load.dest.city}, {load.dest.state}
            </div>
            <div className="lm-drawer-sub">
              {load.miles.toLocaleString()} mi · ${load.revenue.toLocaleString()} revenue · ${load.rate.toFixed(2)}/mi
            </div>
          </div>
          <button className="lm-drawer-close" onClick={onClose}><Icon.cross/></button>
        </div>

        <div className="lm-drawer-body">
          {/* Recommendation banner */}
          <div className={"lm-rec-banner tone-" + (resolved ? "success" : "primary")}>
            <div className="lm-rec-banner-l">
              <div className="lm-rec-banner-kicker">Solver recommendation</div>
              <div className="lm-rec-banner-title">
                <ActionPill rec={r} target={load.rescheduleTarget}/>
                <ConfidenceBar value={load.confidence}/>
              </div>
              <div className="lm-rec-banner-sub">
                Currently on <TmsPill tms={load.currentTMS}/> · proposed at {LOAD_DATA.meta.updated}
              </div>
            </div>
            <div className="lm-rec-banner-r">
              {accepted ? (
                <div className="lm-done-tag success"><Icon.check/> Accepted</div>
              ) : dismissed ? (
                <div className="lm-done-tag muted">Dismissed</div>
              ) : (
                <>
                  <button className="btn btn-secondary" onClick={() => onDismiss(load.id)}>Dismiss</button>
                  <button className="btn btn-success" onClick={() => onAccept(load.id)}>
                    <Icon.check/> Accept recommendation
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Impact — what changes if you accept */}
          <div className="lm-section">
            <div className="lm-section-head">
              <h4>Impact if accepted</h4>
              <span className="lm-section-sub">Quantified delta vs. keeping the status quo</span>
            </div>
            <div className="lm-impact-grid">
              <div className="lm-impact-cell">
                <div className="lm-impact-label">Margin delta</div>
                <div className={"lm-impact-val " + (load.impact.marginDelta > 0 ? "up" : "flat")}>
                  {load.impact.marginDelta > 0 ? "+" : ""}${load.impact.marginDelta.toLocaleString()}
                </div>
                <div className="lm-impact-sub">per load, after fuel & ops</div>
              </div>
              <div className="lm-impact-cell">
                <div className="lm-impact-label">On-time probability</div>
                <div className={"lm-impact-val " + (load.impact.onTimeLift > 0 ? "up" : load.impact.onTimeLift < 0 ? "down" : "flat")}>
                  {load.impact.onTimeLift > 0 ? "+" : ""}{load.impact.onTimeLift} pp
                </div>
                <div className="lm-impact-sub">vs. alternative routing</div>
              </div>
              <div className="lm-impact-cell">
                <div className="lm-impact-label">Deadhead miles</div>
                <div className={"lm-impact-val " + (load.impact.deadheadMilesDelta < 0 ? "up" : "down")}>
                  {load.impact.deadheadMilesDelta > 0 ? "+" : ""}{load.impact.deadheadMilesDelta} mi
                </div>
                <div className="lm-impact-sub">on next dispatch</div>
              </div>
              <div className="lm-impact-cell">
                <div className="lm-impact-label">Network fit</div>
                <div className="lm-impact-val neutral" style={{textTransform:"capitalize"}}>{load.impact.networkFit}</div>
                <div className="lm-impact-sub">balance across regions</div>
              </div>
            </div>
          </div>

          {/* Reasoning — grouped by category */}
          <div className="lm-section">
            <div className="lm-section-head lm-section-head-row">
              <div>
                <h4>Why the solver recommends this</h4>
                <span className="lm-section-sub">{load.reasons.length} signals across {catOrder.filter(c=>grouped[c]).length} categories</span>
              </div>
              <div className="lm-section-actions">
                {(recExplanation.status === "idle" || recExplanation.status === "error") && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={askClaudeRecommendation}
                    disabled={!isApiKeyConfigured()}
                    title={isApiKeyConfigured() ? "Get an Atlas-generated summary of this recommendation" : "Set VITE_ANTHROPIC_API_KEY in .env.local"}
                  >
                    <Icon.sparkle/> Ask Atlas
                  </button>
                )}
                {(recExplanation.status === "loading" || recExplanation.status === "streaming") && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => { cancelRecStream(); setRecExplanation({ status: "idle", text: "", error: null }); }}
                  >
                    Stop
                  </button>
                )}
                {recExplanation.status === "done" && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setRecExplanation({ status: "idle", text: "", error: null })}
                    title="Clear explanation"
                  >
                    <Icon.sparkle/> Ask again
                  </button>
                )}
              </div>
            </div>
            {(recExplanation.status === "loading" || recExplanation.status === "streaming" || recExplanation.status === "done") && (
              <div className="lm-reason-explanation lm-rec-explanation">
                <div className="lm-reason-audit-label">
                  Atlas summary
                  {recExplanation.status !== "done" && <span className="lm-reason-explanation-spinner" aria-hidden="true"/>}
                </div>
                <div className="lm-reason-explanation-body">
                  {recExplanation.text || (recExplanation.status === "loading" ? "Asking Atlas…" : "")}
                </div>
              </div>
            )}
            {recExplanation.status === "error" && (
              <div className="lm-reason-explanation lm-rec-explanation error">
                <div className="lm-reason-audit-label">Error</div>
                <div className="lm-reason-explanation-body">{recExplanation.error}</div>
              </div>
            )}
            <div className="lm-reason-stack">
              {catOrder.filter(c=>grouped[c]).map(cat => {
                const CatIcon = Icon[categoryIcon[cat]] || Icon.info;
                return (
                  <div key={cat} className="lm-reason-cat">
                    <div className="lm-reason-cat-head">
                      <div className="lm-reason-cat-icon"><CatIcon/></div>
                      <div className="lm-reason-cat-title">{cat}</div>
                    </div>
                    <div className="lm-reason-cat-body">
                      {grouped[cat].map((reason, i) => {
                        const isOpen = expandedReason === reason.key;
                        const hasAudit = reason.audit && (reason.audit.source?.length || reason.audit.rule);
                        return (
                          <React.Fragment key={reason.key + i}>
                            <div
                              className={"lm-reason-row tone-" + reason.tone + (hasAudit ? " auditable" : "") + (isOpen ? " open" : "")}
                              role={hasAudit ? "button" : undefined}
                              tabIndex={hasAudit ? 0 : undefined}
                              onClick={hasAudit ? () => setExpandedReason(isOpen ? null : reason.key) : undefined}
                              onKeyDown={hasAudit ? (e) => {
                                if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setExpandedReason(isOpen ? null : reason.key); }
                              } : undefined}
                              title={hasAudit ? (isOpen ? "Hide audit" : "Click to audit this signal") : undefined}
                            >
                              <div className="lm-reason-dot"/>
                              <div className="lm-reason-body">
                                <div className="lm-reason-tag">{reason.tag}</div>
                                <div className="lm-reason-detail">{reason.detail}</div>
                              </div>
                              {hasAudit && (
                                <div className="lm-reason-audit-toggle" aria-hidden="true">
                                  <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M8.6 6L7.2 7.4 11.8 12l-4.6 4.6L8.6 18l6-6z"/></svg>
                                </div>
                              )}
                            </div>
                            {isOpen && hasAudit && (
                              <div className="lm-reason-audit">
                                {reason.audit.rule && (
                                  <div className="lm-reason-audit-block">
                                    <div className="lm-reason-audit-label">Trigger rule</div>
                                    <div className="lm-reason-audit-rule">{reason.audit.rule}</div>
                                  </div>
                                )}
                                {reason.audit.source?.length > 0 && (
                                  <div className="lm-reason-audit-block">
                                    <div className="lm-reason-audit-label">Source data</div>
                                    <div className="lm-reason-audit-grid">
                                      {reason.audit.source.map((s, si) => (
                                        <div key={si} className="lm-reason-audit-cell">
                                          <div className="lm-reason-audit-k">{s.label}</div>
                                          <div className="lm-reason-audit-v">{s.value || "—"}</div>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                )}
                                <div className="lm-reason-audit-cta">
                                  {reason.audit.viewIn && onNavigate && (
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-sm"
                                      onClick={(e) => { e.stopPropagation(); onNavigate(reason.audit.viewIn.tab); onClose && onClose(); }}
                                    >
                                      {reason.audit.viewIn.label}
                                    </button>
                                  )}
                                  {(explanation.status === "idle" || explanation.reasonKey !== reason.key || explanation.status === "error") && (
                                    <button
                                      type="button"
                                      className="btn btn-primary btn-sm"
                                      onClick={(e) => { e.stopPropagation(); askClaude(reason); }}
                                      disabled={!isApiKeyConfigured()}
                                      title={isApiKeyConfigured() ? "Get a longer explanation from Atlas" : "Set VITE_ANTHROPIC_API_KEY in .env.local"}
                                    >
                                      <Icon.sparkle/> Ask Atlas
                                    </button>
                                  )}
                                  {explanation.reasonKey === reason.key && (explanation.status === "loading" || explanation.status === "streaming") && (
                                    <button
                                      type="button"
                                      className="btn btn-ghost btn-sm"
                                      onClick={(e) => { e.stopPropagation(); cancelStream(); setExplanation({ status: "idle", text: "", reasonKey: null, error: null }); }}
                                    >
                                      Stop
                                    </button>
                                  )}
                                </div>
                                {explanation.reasonKey === reason.key && (explanation.status === "loading" || explanation.status === "streaming" || explanation.status === "done") && (
                                  <div className="lm-reason-explanation">
                                    <div className="lm-reason-audit-label">
                                      Atlas explanation
                                      {explanation.status !== "done" && <span className="lm-reason-explanation-spinner" aria-hidden="true"/>}
                                    </div>
                                    <div className="lm-reason-explanation-body">
                                      {explanation.text || (explanation.status === "loading" ? "Asking Atlas…" : "")}
                                    </div>
                                  </div>
                                )}
                                {explanation.reasonKey === reason.key && explanation.status === "error" && (
                                  <div className="lm-reason-explanation error">
                                    <div className="lm-reason-audit-label">Error</div>
                                    <div className="lm-reason-explanation-body">{explanation.error}</div>
                                  </div>
                                )}
                              </div>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Suggested new lane — shown whenever the solver re-timed pickup
              or delivery, regardless of recommendation action. Mirrors
              `reschedule_recommendations.suggested_orig/dest` from upstream.
              Each row highlights whether the field changes vs. the current
              lane so operators see the delta at a glance. */}
          {load.rescheduleTarget && (
            <div className="lm-section">
              <div className="lm-section-head">
                <h4>Suggested new lane</h4>
                <span className="lm-section-sub">Where the solver wants to move this load</span>
              </div>
              <div className="lm-reschedule-grid">
                <div className="lm-reschedule-row">
                  <div className="lm-rr-label">Pickup day</div>
                  <div className="lm-rr-vals">
                    <span className="lm-rr-from">{load.rescheduleTarget.fromDay}</span>
                    <span className="lm-rr-arrow">→</span>
                    <span className="lm-rr-to change">{load.rescheduleTarget.toDay}</span>
                  </div>
                </div>
                <div className="lm-reschedule-row">
                  <div className="lm-rr-label">Pickup window</div>
                  <div className="lm-rr-vals">
                    <span className="lm-rr-from">{load.pickupWindow}</span>
                    <span className="lm-rr-arrow">→</span>
                    <span className="lm-rr-to change">{load.rescheduleTarget.newPickupWindow}</span>
                  </div>
                </div>
                <div className="lm-reschedule-row">
                  <div className="lm-rr-label">Origin region</div>
                  <div className="lm-rr-vals">
                    <span className="lm-rr-from">{load.rescheduleTarget.fromOriginRegion}</span>
                    <span className="lm-rr-arrow">→</span>
                    <span className={"lm-rr-to" + (load.rescheduleTarget.fromOriginRegion !== load.rescheduleTarget.toOriginRegion ? " change" : " same")}>
                      {load.rescheduleTarget.toOriginRegion}
                      {load.rescheduleTarget.fromOriginRegion === load.rescheduleTarget.toOriginRegion && (
                        <span className="lm-rr-unchanged"> · unchanged</span>
                      )}
                    </span>
                  </div>
                </div>
                <div className="lm-reschedule-row">
                  <div className="lm-rr-label">Destination region</div>
                  <div className="lm-rr-vals">
                    <span className="lm-rr-from">{load.rescheduleTarget.fromDestRegion}</span>
                    <span className="lm-rr-arrow">→</span>
                    <span className={"lm-rr-to" + (load.rescheduleTarget.fromDestRegion !== load.rescheduleTarget.toDestRegion ? " change" : " same")}>
                      {load.rescheduleTarget.toDestRegion}
                      {load.rescheduleTarget.fromDestRegion === load.rescheduleTarget.toDestRegion && (
                        <span className="lm-rr-unchanged"> · unchanged</span>
                      )}
                    </span>
                  </div>
                </div>
                {(load.rescheduleTarget.pickupAdjustmentReason || load.rescheduleTarget.deliveryAdjustmentReason) && (
                  <div className="lm-reschedule-row">
                    <div className="lm-rr-label">Adjustment reason</div>
                    <div className="lm-rr-vals">
                      <span className="lm-rr-to change" style={{textTransform: "capitalize"}}>
                        {(load.rescheduleTarget.pickupAdjustmentReason || load.rescheduleTarget.deliveryAdjustmentReason).replace(/_/g, " ")}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Load context */}
          <div className="lm-section">
            <div className="lm-section-head">
              <h4>Load detail</h4>
            </div>
            <div className="lm-detail-grid">
              <div><div className="lm-dd-label">Origin</div><div className="lm-dd-val">{load.origin.city}, {load.origin.state} <span className="lm-dd-meta">· {load.origin.region}</span></div></div>
              <div><div className="lm-dd-label">Destination</div><div className="lm-dd-val">{load.dest.city}, {load.dest.state} <span className="lm-dd-meta">· {load.dest.region}</span></div></div>
              <div><div className="lm-dd-label">Pickup window</div><div className="lm-dd-val">{load.pickupWindow} <span className="lm-dd-meta">· {load.pickType}</span></div></div>
              <div><div className="lm-dd-label">Delivery window</div><div className="lm-dd-val">{load.dropWindow} <span className="lm-dd-meta">· {load.dropType}</span></div></div>
              <div><div className="lm-dd-label">Asset cost</div><div className="lm-dd-val">${load.assetCost.toLocaleString()}</div></div>
              <div><div className="lm-dd-label">Brokerage cost</div><div className="lm-dd-val">${load.brokerCost.toLocaleString()}</div></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// -------- Tab definitions --------
const TABS = [
  { id: "reallocate", label: "Reallocate",         icon: "swap",     subtle: "Cross-division moves" },
  { id: "reschedule", label: "Reschedule",         icon: "calendar", subtle: "Day-shift, same O/D" },
  { id: "onAsset",    label: "On Asset",           icon: "truck",    subtle: "Your fleet" },
  { id: "onBrokerage",label: "On Brokerage",       icon: "globe",    subtle: "Carrier network" },
];

// -------- KPI banner --------
function LMBanner({ loads, decisions, netMargin, accepted, dismissed }) {
  const open = loads.filter(l => !accepted.has(l.id) && !dismissed.has(l.id)).length;
  const resolvedPct = Math.round(((accepted.size + dismissed.size) / Math.max(1, decisions)) * 100);
  return (
    <div className="lm-banner">
      <div className="lm-banner-l">
        <div className="lm-banner-icon"><Icon.truck/></div>
        <div>
          <div className="lm-banner-title">Load decisions · next 72 hours</div>
          <div className="lm-banner-sub">
            {loads.length} loads in plan{LOAD_DATA.meta.totalRowsAvailable > LOAD_DATA.meta.totalLoads ? ` (showing ${LOAD_DATA.meta.totalLoads} of ${LOAD_DATA.meta.totalRowsAvailable.toLocaleString()})` : ""} · {decisions} awaiting a decision · solver refreshed {LOAD_DATA.meta.updated}
          </div>
        </div>
      </div>
      <div className="lm-banner-r">
        <div className="lm-banner-stat">
          <div className="lm-banner-stat-label">Open decisions</div>
          <div className="lm-banner-stat-val">{open}</div>
        </div>
        <div className="lm-banner-stat">
          <div className="lm-banner-stat-label">Resolved</div>
          <div className="lm-banner-stat-val">{resolvedPct}<span className="lm-banner-stat-unit">%</span></div>
        </div>
        <div className="lm-banner-stat highlight">
          <div className="lm-banner-stat-label">Margin opportunity</div>
          <div className="lm-banner-stat-val">${(netMargin/1000).toFixed(1)}<span className="lm-banner-stat-unit">k</span></div>
        </div>
      </div>
    </div>
  );
}

// -------- Main component --------
function LoadManager({ logAction, selectedFleet, onNavigate, recordTrustSignal, acceptedLoads, dismissedLoads, setAcceptedLoads, setDismissedLoads }) {
  const data = LOAD_DATA;
  const [tab, setTab] = useStateLM("reallocate");
  const [expanded, setExpanded] = useStateLM(null); // load id
  const [drawer, setDrawer] = useStateLM(null);     // load id
  const accepted = acceptedLoads;
  const dismissed = dismissedLoads;
  const setAccepted = setAcceptedLoads;
  const setDismissed = setDismissedLoads;
  const [selected, setSelected] = useStateLM(new Set());
  const [search, setSearch] = useStateLM("");

  // Phase 2 fleet scope. For local fleets, narrow loads to those whose
  // customer is in the fleet's roster OR whose origin region is the fleet's
  // region. National and "all" fleets pass through.
  const fleetFilter = useMemoLM(() => {
    if (isAllFleets(selectedFleet) || selectedFleet?.scope !== "local") return () => true;
    return (l) => matchesFleet(selectedFleet, {
      customerId: l.customer?.id,
      regionId: l.origin?.region,
    });
  }, [selectedFleet]);

  // All-loads denominator after fleet scoping (used by the banner + LMBanner)
  const fleetScopedLoads = useMemoLM(() => data.loads.filter(fleetFilter), [data.loads, fleetFilter]);

  const tabLoads = useMemoLM(() => {
    const list = (data.tabs[tab] || []).filter(fleetFilter);
    if (!search.trim()) return list;
    const q = search.trim().toLowerCase();
    return list.filter(l =>
      l.id.toLowerCase().includes(q) ||
      l.customer.name.toLowerCase().includes(q) ||
      l.origin.city.toLowerCase().includes(q) ||
      l.dest.city.toLowerCase().includes(q)
    );
  }, [tab, search, fleetFilter]);

  const tabCount = (id) => {
    const list = (data.tabs[id] || []).filter(fleetFilter);
    return list.filter(l => !accepted.has(l.id) && !dismissed.has(l.id)).length;
  };

  const openDrawer = (id) => setDrawer(data.loads.find(l => l.id === id));
  const onAccept = (id) => {
    const next = new Set(accepted); next.add(id); setAccepted(next);
    const nextSel = new Set(selected); nextSel.delete(id); setSelected(nextSel);
    const l = data.loads.find(x => x.id === id);
    if (l && logAction) {
      logAction({
        icon: "truck",
        source: "Load Manager",
        title: `Accepted · ${l.recommendation.label}`,
        detail: `${l.id} · ${l.origin.state}→${l.dest.state} · ${l.customer.name}`,
        count: 1,
      });
    }
    if (recordTrustSignal) recordTrustSignal("loadAccept");
  };
  const onDismiss = (id) => {
    const next = new Set(dismissed); next.add(id); setDismissed(next);
    const nextSel = new Set(selected); nextSel.delete(id); setSelected(nextSel);
  };

  const bulkAccept = () => {
    if (selected.size === 0) return;
    const next = new Set(accepted);
    selected.forEach(id => next.add(id));
    setAccepted(next);
    const n = selected.size;
    if (logAction) {
      logAction({
        icon: "truck",
        source: "Load Manager",
        title: `Accepted ${n} load recommendation${n!==1?"s":""}`,
        detail: `Bulk decision · ${tab}`,
        count: n,
      });
    }
    if (recordTrustSignal) {
      for (let i = 0; i < n; i++) recordTrustSignal("loadAccept");
    }
    setSelected(new Set());
  };

  const toggleSel = (id) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSelected(next);
  };
  const toggleAllSel = () => {
    const avail = tabLoads.filter(l => !accepted.has(l.id) && !dismissed.has(l.id));
    const allOn = avail.length > 0 && avail.every(l => selected.has(l.id));
    setSelected(allOn ? new Set() : new Set(avail.map(l => l.id)));
  };

  return (
    <>
      <FleetScopeBanner
        fleet={selectedFleet}
        count={fleetScopedLoads.length}
        total={data.loads.length}
        noun="loads"
      />
      <LMBanner
        loads={fleetScopedLoads}
        decisions={data.meta.decisionsAvailable}
        netMargin={data.meta.netMarginOpportunity}
        accepted={accepted}
        dismissed={dismissed}
      />

      <div className="lm-tabs" role="tablist" aria-label="Load view">
        {TABS.map(t => {
          const IconC = Icon[t.icon] || Icon.truck;
          const n = tabCount(t.id);
          const on = tab === t.id;
          return (
            <button
              key={t.id}
              role="tab"
              aria-selected={on}
              className={"lm-tab" + (on ? " on" : "")}
              onClick={() => { setTab(t.id); setSelected(new Set()); setExpanded(null); }}
            >
              <div className="lm-tab-icon"><IconC/></div>
              <div className="lm-tab-body">
                <div className="lm-tab-label">{t.label}</div>
                <div className="lm-tab-sub">{t.subtle}</div>
              </div>
              <div className="lm-tab-count">{n}</div>
            </button>
          );
        })}
      </div>

      <div className="lm-toolbar">
        <div className="lm-search">
          <Icon.search/>
          <input
            type="text"
            placeholder="Search load ID, customer, origin, destination…"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          {search && <button className="lm-search-clear" onClick={()=>setSearch("")}><Icon.cross/></button>}
        </div>
        <div style={{flex:1}}/>
        <span className="lm-toolbar-meta">
          {tabLoads.length} load{tabLoads.length!==1?"s":""} in view
        </span>
      </div>

      <div className="lm-table-wrap">
        <table className="lm-table">
          <colgroup>
            <col style={{width:40}}/>
            <col style={{width:"14%"}}/>
            <col style={{width:"18%"}}/>
            <col style={{width:"12%"}}/>
            <col style={{width:"13%"}}/>
            <col style={{width:"23%"}}/>
            <col style={{width:"10%"}}/>
            <col style={{width:"10%"}}/>
          </colgroup>
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  className="lm-check"
                  checked={(() => {
                    const avail = tabLoads.filter(l => !accepted.has(l.id) && !dismissed.has(l.id));
                    return avail.length > 0 && avail.every(l => selected.has(l.id));
                  })()}
                  onChange={toggleAllSel}
                />
              </th>
              <th>Load</th>
              <th>Origin → Destination</th>
              <th>Pickup</th>
              <th>Customer</th>
              <th>Recommendation &amp; top signals</th>
              <th>Margin Δ</th>
              <th className="th-action">Decision</th>
            </tr>
          </thead>
          <tbody>
            {tabLoads.map(l => {
              const isAccepted = accepted.has(l.id);
              const isDismissed = dismissed.has(l.id);
              const resolved = isAccepted || isDismissed;
              const isExp = expanded === l.id;
              const isSel = selected.has(l.id);
              const topReasons = l.reasons.slice(0, 3);
              return (
                <React.Fragment key={l.id}>
                  <tr
                    className={"lm-row" + (isSel ? " selected" : "") + (resolved ? " resolved" : "") + (isExp ? " expanded" : "")}
                    onClick={() => setExpanded(isExp ? null : l.id)}
                  >
                    <td onClick={e=>e.stopPropagation()}>
                      <input
                        type="checkbox"
                        className="lm-check"
                        disabled={resolved}
                        checked={isSel}
                        onChange={()=>toggleSel(l.id)}
                      />
                    </td>
                    <td>
                      <div className="lm-id-cell">
                        <code className="lm-id">{l.id}</code>
                        <div className="lm-id-sub">
                          <TmsPill tms={l.currentTMS}/>
                          <span className="lm-id-meta">{l.miles.toLocaleString()} mi</span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className="lm-od">
                        <div className="lm-od-line">
                          <b>{l.origin.city}, {l.origin.state}</b>
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" style={{color:"var(--text-mute)",margin:"0 4px"}}><path d="M8 5v14l11-7z"/></svg>
                          <b>{l.dest.city}, {l.dest.state}</b>
                        </div>
                        <div className="lm-od-sub">
                          {l.origin.region} → {l.dest.region}
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className="lm-pick">
                        <div className="lm-pick-win">{l.pickupWindow}</div>
                        <div className="lm-pick-type">{l.pickType}</div>
                      </div>
                    </td>
                    <td>
                      <div className="lm-cust">
                        <div className="lm-cust-name">{l.customer.name}</div>
                        <div className="lm-cust-sub">
                          {l.customer.committed ? (
                            <span className="lm-cust-tag committed">
                              <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="10"/></svg>
                              Committed
                            </span>
                          ) : (
                            <span className="lm-cust-tag spot">Spot</span>
                          )}
                          <code>{l.customer.contract}</code>
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className="lm-rec-cell">
                        <div className="lm-rec-row">
                          <ActionPill rec={l.recommendation} target={l.rescheduleTarget}/>
                          <ConfidenceBar value={l.confidence}/>
                        </div>
                        <div className="lm-chips">
                          {topReasons.map((r,i) => <ReasonChip key={i} r={r}/>)}
                          {l.reasons.length > topReasons.length && (
                            <span className="lm-chip-more" onClick={(e)=>{e.stopPropagation(); openDrawer(l.id);}}>
                              +{l.reasons.length - topReasons.length} more
                            </span>
                          )}
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className={"lm-margin " + (l.impact.marginDelta > 0 ? "up" : "flat")}>
                        {l.impact.marginDelta > 0 ? "+" : ""}${l.impact.marginDelta.toLocaleString()}
                      </div>
                    </td>
                    <td className="td-action" onClick={e=>e.stopPropagation()}>
                      {isAccepted ? (
                        <span className="lm-status accepted"><Icon.check/> Accepted</span>
                      ) : isDismissed ? (
                        <span className="lm-status dismissed">Dismissed</span>
                      ) : (
                        <div className="lm-action-cell">
                          <button
                            className="btn btn-ghost btn-sm"
                            onClick={() => openDrawer(l.id)}
                            title="Open full reasoning"
                          >Review</button>
                          <button
                            className="btn btn-success btn-sm"
                            onClick={() => onAccept(l.id)}
                            title={l.recommendation.label}
                          >
                            <Icon.check/> Accept
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                  {isExp && (
                    <tr className="lm-exp-row">
                      <td colSpan={8}>
                        <div className="lm-exp">
                          <div className="lm-exp-col">
                            <div className="lm-exp-label">All signals the solver weighed</div>
                            <div className="lm-exp-reasons">
                              {l.reasons.map((r,i) => (
                                <div key={i} className={"lm-exp-reason tone-" + r.tone}>
                                  <div className="lm-exp-reason-head">
                                    <span className="lm-exp-cat">{r.category}</span>
                                    <span className="lm-exp-tag">{r.tag}</span>
                                  </div>
                                  <div className="lm-exp-detail">{r.detail}</div>
                                </div>
                              ))}
                            </div>
                          </div>
                          <div className="lm-exp-col side">
                            <div className="lm-exp-label">Impact if accepted</div>
                            <div className="lm-exp-impact">
                              <div className="lm-exp-imp-row">
                                <span>Margin</span>
                                <b className={l.impact.marginDelta > 0 ? "up" : "flat"}>
                                  {l.impact.marginDelta > 0 ? "+" : ""}${l.impact.marginDelta.toLocaleString()}
                                </b>
                              </div>
                              <div className="lm-exp-imp-row">
                                <span>On-time</span>
                                <b className={l.impact.onTimeLift > 0 ? "up" : l.impact.onTimeLift < 0 ? "down" : "flat"}>
                                  {l.impact.onTimeLift > 0 ? "+" : ""}{l.impact.onTimeLift} pp
                                </b>
                              </div>
                              <div className="lm-exp-imp-row">
                                <span>Deadhead</span>
                                <b className={l.impact.deadheadMilesDelta < 0 ? "up" : "down"}>
                                  {l.impact.deadheadMilesDelta > 0 ? "+" : ""}{l.impact.deadheadMilesDelta} mi
                                </b>
                              </div>
                              <div className="lm-exp-imp-row">
                                <span>Network fit</span>
                                <b className="neutral" style={{textTransform:"capitalize"}}>{l.impact.networkFit}</b>
                              </div>
                            </div>
                            <button
                              className="btn btn-secondary btn-sm lm-exp-full"
                              onClick={() => openDrawer(l.id)}
                            >Open full decision view</button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
            {tabLoads.length === 0 && (
              <tr><td colSpan={8}>
                <div className="lm-empty">
                  <div className="lm-empty-icon"><Icon.check/></div>
                  <div><b>Nothing in this tab right now.</b></div>
                  <div style={{color:"var(--text-mute)",fontSize:12}}>
                    When the solver surfaces decisions for this view, they'll appear here.
                  </div>
                </div>
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      {selected.size > 0 && (
        <div className="lm-bulk-bar">
          <div className="lm-bulk-info">
            <span className="lm-bulk-badge">{selected.size}</span>
            <span>{selected.size} load{selected.size!==1?"s":""} selected</span>
          </div>
          <button className="btn btn-secondary" onClick={() => setSelected(new Set())}>Clear</button>
          <button className="btn btn-success" onClick={bulkAccept}>
            <Icon.check/> Accept {selected.size} recommendation{selected.size!==1?"s":""}
          </button>
        </div>
      )}

      {drawer && (
        <ReasoningDrawer
          load={drawer}
          onClose={() => setDrawer(null)}
          onAccept={(id) => { onAccept(id); setDrawer(null); }}
          onDismiss={(id) => { onDismiss(id); setDrawer(null); }}
          onNavigate={onNavigate}
          accepted={accepted.has(drawer.id)}
          dismissed={dismissed.has(drawer.id)}
        />
      )}
    </>
  );
}

export { LoadManager };
