// Minimal in-flight limiter. `createLimiter(max)` returns a function that
// takes an async fn and returns a promise resolving to its result. At most
// `max` wrapped fns are running at once; the rest queue in FIFO order.
//
// Used by the multi-file upload flow to cap concurrent parseCommitmentDocument
// calls — each parse fans out to 2–5 LLM calls, and the browser-side Anthropic
// client shares an API key with Atlas/customer-brief background work.

export function createLimiter(max) {
  if (!Number.isInteger(max) || max < 1) {
    throw new Error("createLimiter: max must be a positive integer");
  }
  let active = 0;
  const queue = [];

  const next = () => {
    if (active >= max || queue.length === 0) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    Promise.resolve().then(fn).then(
      (v) => { active--; resolve(v); next(); },
      (e) => { active--; reject(e); next(); },
    );
  };

  return (fn) => new Promise((resolve, reject) => {
    queue.push({ fn, resolve, reject });
    next();
  });
}
