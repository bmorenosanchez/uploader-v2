import React from "react";
import { Icon } from "./icons.jsx";

const { useState, useEffect } = React;

// TrustCoachmark — one-shot popover that anchors to the DOM element marked
// with `data-trust-anchor="<tierId>"` (or "<tier.cta.anchor>"). If no anchor
// is present in the DOM, it falls back to a centered toast-like position so
// the user still sees the unlock message.
//
// Auto-dismisses on click anywhere outside (capture-phase listener) or after
// 10 seconds. Re-positions on window resize.
export function TrustCoachmark({ tierDef, onDismiss }) {
  const [pos, setPos] = useState(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    if (!tierDef) return;
    const anchorKey = tierDef.cta?.anchor || ("L" + tierDef.id);

    const updatePos = () => {
      const el = document.querySelector(`[data-trust-anchor="${anchorKey}"]`);
      if (!el) {
        setMissing(true);
        return;
      }
      setMissing(false);
      const rect = el.getBoundingClientRect();
      // Position the coachmark below the target with a small gap. If the
      // target is in the bottom third of the viewport, place above instead.
      const placeBelow = rect.top < window.innerHeight * 0.66;
      setPos({
        top: placeBelow ? rect.bottom + 10 : rect.top - 10,
        left: rect.left + rect.width / 2,
        placeBelow,
      });
    };
    updatePos();
    window.addEventListener("resize", updatePos);
    window.addEventListener("scroll", updatePos, true);
    return () => {
      window.removeEventListener("resize", updatePos);
      window.removeEventListener("scroll", updatePos, true);
    };
  }, [tierDef]);

  // Auto-dismiss after 10s.
  useEffect(() => {
    if (!tierDef) return;
    const t = setTimeout(() => onDismiss(), 10000);
    return () => clearTimeout(t);
  }, [tierDef, onDismiss]);

  if (!tierDef) return null;

  // Fallback: anchor not found in DOM. Render as a centered banner so the
  // user still gets the celebratory message before dismissing.
  if (missing || !pos) {
    return (
      <div className="tp-coachmark tp-coachmark-centered" role="status" onClick={onDismiss}>
        <div className="tp-coachmark-head">
          <Icon.sparkle/>
          <strong>Tier unlocked · {tierDef.title}</strong>
        </div>
        <div className="tp-coachmark-body">{tierDef.scope}</div>
        <div className="tp-coachmark-dismiss">Click to dismiss</div>
      </div>
    );
  }

  const style = {
    top: pos.top,
    left: pos.left,
    transform: pos.placeBelow ? "translate(-50%, 0)" : "translate(-50%, -100%)",
  };

  return (
    <div
      className={"tp-coachmark" + (pos.placeBelow ? " tp-coachmark-below" : " tp-coachmark-above")}
      style={style}
      role="status"
      onClick={onDismiss}
    >
      <div className="tp-coachmark-arrow"/>
      <div className="tp-coachmark-head">
        <Icon.sparkle/>
        <strong>Tier unlocked · {tierDef.title}</strong>
      </div>
      <div className="tp-coachmark-body">{tierDef.scope}</div>
      <div className="tp-coachmark-dismiss">{tierDef.cta?.label} — click to dismiss</div>
    </div>
  );
}
