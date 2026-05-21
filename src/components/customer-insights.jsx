// Customer insights surface for the Commitment Manager contracts side.
//
// Exports two components:
//   - <CustomerActivityStrip />  → Gong-style dot timeline embedded in the
//                                   contract detail header. Whole strip is a
//                                   button; click opens the panel.
//   - <CustomerInsightsPanel />  → Slide-in panel from the right with two
//                                   tabs: Activity (interaction feed) and
//                                   Briefs (LLM-generated structured brief).
//
// Mock interaction data comes from src/data/customer-insights-data.js.
// LLM briefs come from src/lib/customer-brief-llm.js (per-customer cache,
// resolves instantly on re-open).

import React from "react";
import { getCustomerInsights, lookupContact } from "../data/customer-insights-data.js";
import { getCustomerBrief, isApiKeyConfigured } from "../lib/customer-brief-llm.js";
import { Icon, Spinner } from "./icons.jsx";

const { useState, useEffect, useMemo, useCallback, useRef } = React;

const DAY_MS = 24 * 60 * 60 * 1000;

function formatRelative(ts) {
  if (!ts) return "";
  const ms = Date.now() - Date.parse(ts);
  const mins = Math.round(ms / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.round(days / 30);
  return `${months}mo ago`;
}

function formatDateLabel(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatTimeLabel(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

// ─── Inline icons (no Icon.* entries exist for mail / phone yet) ───
function MailIcon({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="5" width="18" height="14" rx="2"/>
      <path d="M3 7l9 6 9-6"/>
    </svg>
  );
}
function PhoneIcon({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 4h3l2 5-2.5 1.5a11 11 0 0 0 5 5L14 13l5 2v3a2 2 0 0 1-2 2A14 14 0 0 1 3 6a2 2 0 0 1 2-2z"/>
    </svg>
  );
}
function WarnIcon({ size = 10 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 2L1 21h22L12 2zm0 6l8 14H4l8-14zm-1 4v4h2v-4h-2zm0 5v2h2v-2h-2z"/>
    </svg>
  );
}

// ─── Activity strip (embedded in detail view) ─────────────────────
//
// 30-day dot rail. Each day slot can contain 0..N dots stacked vertically;
// dot tone differentiates email (purple) vs call (pink). Dot size grows
// with daily count (s/m/l tiers). Whole strip is a button.

const STRIP_DAYS = 30;

// ─── Two-row dot rail with axis + clickable warning markers ───
//
// Top row: customer activity (incoming, pink).
// Axis line in the middle.
// Bottom row: our activity (outgoing, purple).
// Above the customer row: red warning markers for any day that had a negative-
// sentiment interaction. Clicking a warning opens the panel with that specific
// interaction expanded.

function sizeTier(n) {
  if (n <= 0) return null;
  if (n === 1) return "s";
  if (n === 2) return "m";
  return "l";
}

function DotRail({ interactions, now, onWarningClick }) {
  // Bucket interactions into per-day slots by direction; collect warnings.
  const slots = useMemo(() => {
    const arr = Array.from({ length: STRIP_DAYS }, () => ({ customer: [], us: [], warning: null }));
    const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    for (const it of interactions) {
      const d = new Date(it.ts);
      const dayUtc = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
      const daysAgo = Math.round((todayUtc - dayUtc) / DAY_MS);
      if (daysAgo < 0 || daysAgo >= STRIP_DAYS) continue;
      const slot = arr[STRIP_DAYS - 1 - daysAgo];
      if (it.direction === "in") slot.customer.push(it);
      else slot.us.push(it);
      if (it.sentiment === "neg") {
        // Keep the newest neg interaction as the warning target for that day.
        if (!slot.warning || slot.warning.ts < it.ts) slot.warning = it;
      }
    }
    return arr;
  }, [interactions, now]);

  return (
    <div className="cas-rail" aria-label={`Activity over the last ${STRIP_DAYS} days`}>
      <div className="cas-axis-line"/>
      <div className="cas-track">
        {slots.map((slot, i) => {
          const cN = slot.customer.length;
          const uN = slot.us.length;
          const hasBoth = cN > 0 && uN > 0;
          return (
            <div key={i} className="cas-cell">
              {/* Warnings are the most important signal — on at-risk days,
                  render the warning marker centered on the line in place of
                  the dot. Clicking it opens the panel focused on that
                  interaction. */}
              {slot.warning ? (
                <button
                  type="button"
                  className="cas-warn"
                  title={`At-risk signal · ${slot.warning.subject || slot.warning.summary || "negative sentiment"}`}
                  aria-label={`View at-risk interaction: ${slot.warning.subject || slot.warning.summary}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onWarningClick(slot.warning.id);
                  }}
                >
                  <WarnIcon size={16}/>
                </button>
              ) : (
                <>
                  {cN > 0 && (
                    <span
                      className={
                        "cas-dot cas-dot-customer cas-dot-" + sizeTier(cN) +
                        (hasBoth ? " cas-dot-left" : "")
                      }
                      title={`${cN} from customer`}
                    />
                  )}
                  {uN > 0 && (
                    <span
                      className={
                        "cas-dot cas-dot-us cas-dot-" + sizeTier(uN) +
                        (hasBoth ? " cas-dot-right" : "")
                      }
                      title={`${uN} from us`}
                    />
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function CustomerActivityStrip({ customerId, onOpen }) {
  const data = customerId ? getCustomerInsights(customerId) : null;
  const now = useMemo(() => new Date(), []);

  if (!data) return null;

  const { interactions, hasCallIntegration } = data;
  const incoming = interactions.filter(i => i.direction === "in").length;
  const outgoing = interactions.filter(i => i.direction === "out").length;
  const callCount = interactions.filter(i => i.kind === "call").length;
  const riskCount = interactions.filter(i => i.sentiment === "neg").length;
  const latest = interactions[0];
  const recencyLabel = latest ? formatRelative(latest.ts) : "no activity yet";

  const handleOpen = (focusId) => {
    if (onOpen) onOpen(focusId);
  };
  const onKeyDown = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      handleOpen();
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      className="cas-strip"
      onClick={() => handleOpen()}
      onKeyDown={onKeyDown}
      aria-label="View customer insights"
    >
      <div className="cas-meta">
        <div className="cas-meta-label">Customer activity</div>
        <div className="cas-meta-counts">
          <span className="cas-count cas-count-customer" title="From customer">
            <span className="cas-legend-dot cas-dot-customer cas-dot-s"/>
            {incoming} in
          </span>
          <span className="cas-count cas-count-us" title="From us">
            <span className="cas-legend-dot cas-dot-us cas-dot-s"/>
            {outgoing} out
          </span>
          {hasCallIntegration && callCount > 0 && (
            <span className="cas-count cas-count-call">
              <PhoneIcon size={11}/> {callCount}
            </span>
          )}
          {riskCount > 0 && (
            <span className="cas-count cas-count-warn" title={`${riskCount} at-risk signal${riskCount > 1 ? "s" : ""}`}>
              <WarnIcon size={10}/> {riskCount} at risk
            </span>
          )}
        </div>
        <div className="cas-recency">last {recencyLabel}</div>
      </div>
      <DotRail
        interactions={interactions}
        now={now}
        onWarningClick={(id) => handleOpen(id)}
      />
      <div className="cas-cta">
        View insights <Icon.chevronR/>
      </div>
    </div>
  );
}

// ─── Slide-in insights panel ──────────────────────────────────────

function ActivityFeed({ customerId, interactions, focusInteractionId }) {
  const [expandedId, setExpandedId] = useState(focusInteractionId || null);
  const focusedRef = useRef(null);

  // When the focused id changes (e.g. the user clicked a warning marker on
  // the strip), auto-expand that row and scroll it into view.
  useEffect(() => {
    if (!focusInteractionId) return;
    setExpandedId(focusInteractionId);
    // Give React a tick to render the expanded row before scrolling.
    const t = setTimeout(() => {
      focusedRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 50);
    return () => clearTimeout(t);
  }, [focusInteractionId]);

  if (!interactions.length) {
    return (
      <div className="cip-empty">
        <div className="cip-empty-title">No interactions yet</div>
        <div className="cip-empty-sub">Emails and calls will appear here as they happen.</div>
      </div>
    );
  }
  return (
    <div className="cip-feed">
      {interactions.map(it => {
        const expanded = expandedId === it.id;
        const isFocused = focusInteractionId === it.id;
        const dotTone = it.sentiment === "neg" ? "warn" : it.sentiment === "pos" ? "done" : "info";
        const sourceClass = it.kind === "call" ? "customer" : "system";
        const sourceLabel = it.kind === "call" ? "Call" : (it.direction === "in" ? "Email in" : "Email out");
        const contact = it.participants?.find(p => p !== "us");
        const contactInfo = contact ? lookupContact(customerId, contact) : null;
        return (
          <div
            key={it.id}
            ref={isFocused ? focusedRef : null}
            className={"cip-feed-item" + (expanded ? " expanded" : "") + (isFocused ? " focused" : "")}
          >
            <button
              type="button"
              className="cip-feed-head"
              onClick={() => setExpandedId(expanded ? null : it.id)}
              aria-expanded={expanded}
            >
              <span className={"cc-feed-dot " + dotTone}>
                {it.kind === "call" ? <PhoneIcon size={12}/> : <MailIcon size={12}/>}
              </span>
              <div className="cip-feed-body">
                <div className="cc-feed-meta">
                  <span className={"cc-feed-source " + sourceClass}>{sourceLabel}</span>
                  <span className="cc-feed-time">{formatTimeLabel(it.ts)}</span>
                </div>
                <div className="cc-feed-title">{it.subject || it.summary}</div>
                {contactInfo && (
                  <div className="cc-feed-detail">
                    {contactInfo.name}{contactInfo.role ? ` · ${contactInfo.role}` : ""}
                  </div>
                )}
                <div className="cc-feed-detail">{it.summary}</div>
              </div>
              <span className={"cip-chev" + (expanded ? " open" : "")}>
                <Icon.chevronDown/>
              </span>
            </button>
            {expanded && (
              <div className="cip-feed-expanded">
                {it.kind === "call" ? (
                  <>
                    {it.durationMin != null && (
                      <div className="cip-meta-row">{it.durationMin} min · outbound</div>
                    )}
                    <pre className="cip-transcript">{it.transcript || "(no transcript)"}</pre>
                  </>
                ) : (
                  <div className="cip-email-body">{it.body || it.summary}</div>
                )}
                {it.topics?.length > 0 && (
                  <div className="cip-tags">
                    {it.topics.map(t => <span key={t} className="cip-tag">{t}</span>)}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function BriefSection({ title, items, renderItem }) {
  if (!items || items.length === 0) return null;
  return (
    <div className="cip-brief-section">
      <div className="cip-brief-section-title">{title}</div>
      <ul className="cip-brief-list">
        {items.map((item, i) => <li key={i}>{renderItem(item)}</li>)}
      </ul>
    </div>
  );
}

function Briefs({ customerId, customerName, contracts, interactions }) {
  const [state, setState] = useState({ status: "idle", brief: null, error: null });

  // Capture latest payload via ref so the effect can re-fetch when customerId
  // changes without firing on every re-render (contracts/interactions get new
  // array identities each render and would trigger cleanup/abort otherwise).
  const payloadRef = useRef({ customerName, contracts, interactions });
  useEffect(() => {
    payloadRef.current = { customerName, contracts, interactions };
  });

  useEffect(() => {
    if (!customerId) return;
    if (!isApiKeyConfigured()) {
      setState({ status: "no-key", brief: null, error: null });
      return;
    }
    let cancelled = false;
    setState({ status: "loading", brief: null, error: null });
    const { customerName: cn, contracts: cs, interactions: its } = payloadRef.current;
    getCustomerBrief(customerId, { customerName: cn, contracts: cs, interactions: its })
      .then(brief => { if (!cancelled) setState({ status: "ready", brief, error: null }); })
      .catch(err => {
        if (cancelled) return;
        if (err?.name === "AbortError") return;
        setState({ status: "error", brief: null, error: err?.message || String(err) });
      });
    return () => { cancelled = true; };
  }, [customerId]);

  if (state.status === "no-key") {
    return (
      <div className="cip-empty">
        <div className="cip-empty-title">API key not configured</div>
        <div className="cip-empty-sub">
          Set <code>VITE_ANTHROPIC_API_KEY</code> in <code>.env.local</code> and restart the dev server to enable LLM-generated briefs.
        </div>
      </div>
    );
  }

  if (state.status === "loading" || state.status === "idle") {
    return (
      <div className="cip-brief-loading">
        <div className="cip-brief-skeleton-summary"/>
        <div className="cip-brief-skeleton-section"/>
        <div className="cip-brief-skeleton-section"/>
        <div className="cip-brief-skeleton-section"/>
        <div className="cip-brief-loading-row">
          <Spinner/>
          <span>Analyzing interactions…</span>
        </div>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="cip-empty">
        <div className="cip-empty-title">Couldn't generate brief</div>
        <div className="cip-empty-sub">{state.error}</div>
      </div>
    );
  }

  const b = state.brief;
  return (
    <div className="cip-brief">
      {b.summary && <div className="cip-brief-summary">{b.summary}</div>}
      <BriefSection
        title="Pain points"
        items={b.painPoints}
        renderItem={(it) => (
          <>
            <strong>{it.title}</strong>
            <span className="cip-brief-detail">{it.evidence}</span>
          </>
        )}
      />
      <BriefSection
        title="Risks"
        items={b.risks}
        renderItem={(it) => (
          <>
            <strong>{it.title}</strong>
            <span className={"cip-sev cip-sev-" + (it.severity || "low")}>{it.severity}</span>
            <span className="cip-brief-detail">{it.note}</span>
          </>
        )}
      />
      <BriefSection
        title="Opportunities"
        items={b.opportunities}
        renderItem={(it) => (
          <>
            <strong>{it.title}</strong>
            <span className="cip-brief-detail">{it.note}</span>
          </>
        )}
      />
      <BriefSection
        title="Competition"
        items={b.competition}
        renderItem={(it) => (
          <>
            <strong>{it.competitor}</strong>
            <span className="cip-brief-detail">{it.signal}</span>
          </>
        )}
      />
      <BriefSection
        title="Stakeholders"
        items={b.stakeholders}
        renderItem={(it) => (
          <>
            <strong>{it.name}</strong>
            <span className="cip-brief-detail">{it.role} · <em>{it.posture}</em></span>
          </>
        )}
      />
    </div>
  );
}

export function CustomerInsightsPanel({ customerId, customerName, contracts, focusInteractionId, onClose }) {
  const [tab, setTab] = useState("activity");
  const data = customerId ? getCustomerInsights(customerId) : null;
  const interactions = data?.interactions || [];
  const open = Boolean(customerId);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // Reset to Activity tab whenever the customer changes, OR when a specific
  // interaction is being focused (warning click should always land on Activity).
  useEffect(() => { setTab("activity"); }, [customerId, focusInteractionId]);

  if (!open) return null;

  return (
    <>
      <div className="history-scrim cip-scrim" onClick={onClose}/>
      <aside className="history-panel cip-panel open" role="dialog" aria-label={`Customer insights for ${customerName || customerId}`}>
        <div className="history-head cip-head">
          <div className="history-head-left">
            <div className="history-head-icon"><Icon.sparkle/></div>
            <div>
              <div className="history-title">{customerName || customerId}</div>
              <div className="history-sub">{customerId} · {interactions.length} interactions{data?.hasCallIntegration ? "" : " · email only"}</div>
            </div>
          </div>
          <button className="cmt-icon-btn" onClick={onClose} aria-label="Close"><Icon.cross/></button>
        </div>
        <div className="cip-tabs" role="tablist">
          <button
            role="tab"
            className={"cip-tab" + (tab === "activity" ? " active" : "")}
            onClick={() => setTab("activity")}
          >
            Activity
          </button>
          <button
            role="tab"
            className={"cip-tab" + (tab === "briefs" ? " active" : "")}
            onClick={() => setTab("briefs")}
          >
            <Icon.sparkle/> Briefs
          </button>
        </div>
        <div className="cip-body">
          {tab === "activity" ? (
            <ActivityFeed
              customerId={customerId}
              interactions={interactions}
              focusInteractionId={focusInteractionId}
            />
          ) : (
            <Briefs
              customerId={customerId}
              customerName={customerName}
              contracts={contracts}
              interactions={interactions}
            />
          )}
        </div>
      </aside>
    </>
  );
}
