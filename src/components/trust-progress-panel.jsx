import React from "react";
import { Icon } from "./icons.jsx";
import { TrustCoachmark } from "./trust-coachmark.jsx";

const { useState, useEffect, useRef } = React;

// AnimatedNumber — renders a number and flashes (CSS pop) whenever it changes.
// Kept deliberately simple: the engaging moment is the pulse, not a count-up
// animation, which would compete with the toast/coachmark on level-up.
function AnimatedNumber({ value, prefix = "", format }) {
  const [flash, setFlash] = useState(false);
  const prevRef = useRef(value);

  useEffect(() => {
    if (prevRef.current === value) return;
    prevRef.current = value;
    setFlash(true);
    const t = setTimeout(() => setFlash(false), 700);
    return () => clearTimeout(t);
  }, [value]);

  const rendered = format ? format(value) : Math.round(value).toLocaleString();
  return (
    <span className={"tp-stat-value" + (flash ? " tp-stat-flash" : "")}>
      {prefix}{rendered}
    </span>
  );
}

const formatCurrency = (n) => {
  const rounded = Math.round(n);
  if (rounded >= 1_000_000) return "$" + (rounded / 1_000_000).toFixed(1) + "M";
  if (rounded >= 1_000) return "$" + Math.round(rounded / 1000) + "K";
  return "$" + rounded.toLocaleString();
};

const BIGGEST_MOVE_LABELS = {
  loadAccept: "Reviewing loads",
  tenderAccept: "Accepting tenders",
  cellLaunch: "Launching cell agents",
  dayLaunch: "Day-wide sweeps",
  weekLaunch: "Full-week sweeps",
};

// TrustProgressPanel — sticky bottom-right panel that shows the user's
// current tier, progress toward the next tier, and a CTA to try the next
// action. Also hosts the one-shot coachmark that fires on tier unlock.
//
// Props:
//   trust — the useTrustProgress() return value
//   onNavigate(tabKey) — switch the app to a top-tab (used by the CTA button)
export function TrustProgressPanel({ trust, onNavigate }) {
  const [collapsed, setCollapsed] = useState(false);
  const {
    tier,
    currentTierDef,
    nextTierDef,
    progress,
    pendingCoachmark,
    markCoachmarkSeen,
    reset,
    stats,
    biggestMoveKind,
  } = trust;

  if (!currentTierDef) return null;

  const isTerminal = !nextTierDef;
  // CTA is the *current* tier's CTA. Tier T earns T+1 by doing T's signal —
  // e.g. at L1 you do load-accepts to unlock L2 — so the action the panel
  // coaches toward is the current tier's defined action.
  const cta = nextTierDef ? currentTierDef.cta : null;

  const handleCtaClick = () => {
    if (cta && onNavigate) onNavigate(cta.tab);
  };

  return (
    <>
      <div
        className={"tp-panel" + (collapsed ? " tp-panel-collapsed" : "")}
        role="complementary"
        aria-label="Trust Progress"
      >
        <button
          className="tp-toggle"
          onClick={() => setCollapsed(c => !c)}
          aria-label={collapsed ? "Expand Trust Progress" : "Collapse Trust Progress"}
          title={collapsed ? "Expand Trust Progress" : "Collapse"}
        >
          <span className="tp-toggle-spark"><Icon.sparkle/></span>
          {collapsed && (
            <span className="tp-toggle-label">
              Trust · L{tier}
            </span>
          )}
        </button>

        {!collapsed && (
          <div className="tp-body">
            <div className="tp-head">
              <div className="tp-tier-tag">Tier {tier}</div>
              <div className="tp-tier-title">{currentTierDef.title}</div>
              <div className="tp-tier-scope">{currentTierDef.scope}</div>
            </div>

            {isTerminal ? (
              <div className="tp-terminal">
                <Icon.shield/>
                <span>All scopes unlocked — agents at full delegation.</span>
              </div>
            ) : (
              <>
                <div className="tp-progress">
                  <div className="tp-progress-meta">
                    <span>Next: <strong>{nextTierDef.title}</strong></span>
                    <span className="tp-progress-count">
                      {progress.current}/{progress.threshold}
                    </span>
                  </div>
                  <div className="tp-bar" role="progressbar"
                    aria-valuemin="0" aria-valuemax={progress.threshold}
                    aria-valuenow={progress.current}>
                    <div className="tp-bar-fill" style={{ width: `${progress.fraction * 100}%` }}/>
                  </div>
                </div>
                <div className="tp-next">
                  <div className="tp-next-label">Try this next</div>
                  <button className="tp-cta" onClick={handleCtaClick}>
                    {cta?.label || "Continue"}
                  </button>
                </div>
              </>
            )}

            <div className="tp-stats">
              <div className="tp-stats-head">
                <Icon.sparkle/>
                <span>Your impact</span>
              </div>
              <div className="tp-stats-grid">
                <div className="tp-stat">
                  <div className="tp-stat-label">Decisions</div>
                  <AnimatedNumber value={stats.decisions}/>
                </div>
                <div className="tp-stat">
                  <div className="tp-stat-label">Loads moved</div>
                  <AnimatedNumber value={stats.loadsMoved}/>
                </div>
                <div className="tp-stat tp-stat-wide">
                  <div className="tp-stat-label">Revenue secured</div>
                  <AnimatedNumber value={stats.revenue} format={formatCurrency}/>
                </div>
                <div className="tp-stat tp-stat-wide">
                  <div className="tp-stat-label">Region-days managed</div>
                  <AnimatedNumber value={stats.regionDays}/>
                </div>
              </div>
              {biggestMoveKind && (
                <div className="tp-best-move">
                  <span className="tp-best-move-label">Biggest play</span>
                  <span className="tp-best-move-value">
                    {BIGGEST_MOVE_LABELS[biggestMoveKind] || biggestMoveKind}
                  </span>
                </div>
              )}
            </div>

            <div className="tp-ladder">
              {trust.tiers.map(t => {
                const earned = tier >= t.id;
                const active = tier === t.id;
                return (
                  <div
                    key={t.id}
                    className={
                      "tp-rung"
                      + (earned ? " tp-rung-earned" : "")
                      + (active ? " tp-rung-active" : "")
                    }
                    title={`${t.title} — ${t.scope}`}
                  >
                    {earned ? <Icon.check/> : <span className="tp-rung-dot"/>}
                  </div>
                );
              })}
            </div>

            <div className="tp-footer">
              <button
                className="tp-reset"
                onClick={reset}
                title="Reset trust progress back to Tier 1"
              >
                Reset progress
              </button>
            </div>
          </div>
        )}
      </div>

      {pendingCoachmark && (
        <TrustCoachmark
          tierDef={pendingCoachmark}
          onDismiss={() => markCoachmarkSeen(pendingCoachmark.id)}
        />
      )}
    </>
  );
}
