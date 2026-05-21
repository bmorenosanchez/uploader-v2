import React from "react";
import {
  TIERS,
  INITIAL_STATE,
  recordAction as recordActionPure,
  markCoachmarkSeen as markCoachmarkSeenPure,
  resetState,
  getTierDef,
  getNextTierDef,
  getProgressToNext,
  computeStats,
  getBiggestMove,
  storage,
} from "../lib/trust-progress.js";

const { useState, useEffect, useCallback, useRef, useMemo } = React;

// useTrustProgress — single-source-of-truth React hook for the Trust Progress
// system. Hydrates from storage on mount, persists on every change, and
// exposes `recordAction(kind)` whose return value indicates whether a tier
// just unlocked (so the caller can fire a celebratory toast).
export function useTrustProgress() {
  const [state, setState] = useState(() => {
    const loaded = storage.load();
    return loaded || INITIAL_STATE();
  });
  // Ref mirrors state so recordAction can compute against the freshest value
  // even when called multiple times synchronously (e.g. bulk-accept loops).
  const stateRef = useRef(state);
  stateRef.current = state;

  // `lastUnlock` is the most recent level-up event. The panel reads this to
  // decide whether to mount a one-shot coachmark. It clears once the
  // coachmark is dismissed (via markCoachmarkSeen).
  const [lastUnlock, setLastUnlock] = useState(null);

  // Persist on every state mutation.
  const hasMountedRef = useRef(false);
  useEffect(() => {
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      return;
    }
    storage.save(state);
  }, [state]);

  const recordAction = useCallback((kind) => {
    const result = recordActionPure(stateRef.current, kind);
    stateRef.current = result.state;
    setState(result.state);
    if (result.leveledUp) {
      setLastUnlock({ tier: result.newTier, at: Date.now() });
    }
    return result;
  }, []);

  const markCoachmarkSeen = useCallback((tierId) => {
    setState(prev => markCoachmarkSeenPure(prev, tierId));
    // Clear the lastUnlock pointer if it matches the dismissed tier so the
    // coachmark won't re-mount on the next render.
    setLastUnlock(prev => (prev && prev.tier === tierId ? null : prev));
  }, []);

  const reset = useCallback(() => {
    const fresh = INITIAL_STATE();
    setState(fresh);
    setLastUnlock(null);
    storage.save(fresh);
  }, []);

  const currentTierDef = useMemo(() => getTierDef(state.tier), [state.tier]);
  const nextTierDef = useMemo(() => getNextTierDef(state.tier), [state.tier]);
  const progress = useMemo(() => getProgressToNext(state), [state]);
  const stats = useMemo(() => computeStats(state.counts), [state.counts]);
  const biggestMoveKind = useMemo(() => getBiggestMove(state.counts), [state.counts]);

  // Pending coachmark: latest unlock whose tier hasn't been "seen" yet.
  const pendingCoachmark = useMemo(() => {
    if (!lastUnlock) return null;
    if (state.seenCoachmarks[lastUnlock.tier]) return null;
    return getTierDef(lastUnlock.tier);
  }, [lastUnlock, state.seenCoachmarks]);

  return {
    tier: state.tier,
    currentTierDef,
    nextTierDef,
    progress,
    counts: state.counts,
    unlockedAt: state.unlockedAt,
    pendingCoachmark,
    recordAction,
    markCoachmarkSeen,
    reset,
    stats,
    biggestMoveKind,
    // Expose raw tier list so the panel can render a ladder/summary.
    tiers: TIERS,
  };
}
