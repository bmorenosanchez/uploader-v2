// Scope-gated SDK exposed to agents as `ctx.platform`. Each namespace is
// built lazily based on grantedScopes — un-granted scopes throw.
//
// `appHandles` is a closure bag passed from app.jsx. Functions take "getters"
// for state (so the agent reads live values, not a snapshot from install
// time) and "setters" for writes (so mutations flow through the same
// setState path as the rest of the app).

import { deriveHealth } from "./commitment-health.js";

export class ScopeDeniedError extends Error {
  constructor(scope) {
    super(`Agent did not request scope "${scope}". Re-install with this scope to use it.`);
    this.name = "ScopeDeniedError";
    this.scope = scope;
  }
}

export class FutureScopeError extends Error {
  constructor(scope) {
    super(`Scope "${scope}" is reserved for a future release and not yet implemented.`);
    this.name = "FutureScopeError";
    this.scope = scope;
  }
}

function requireScope(scope, scopes) {
  if (!scopes.has(scope)) throw new ScopeDeniedError(scope);
}

// Decorate a contract with its derived health state so agents don't need to
// import the commitment-health module themselves.
function decorateContract(c) {
  try {
    const h = deriveHealth(c);
    return { ...c, health: h.state, healthReasons: h.reasons };
  } catch {
    return { ...c, health: "unknown", healthReasons: [] };
  }
}

export function buildPlatform(grantedScopes, appHandles) {
  const scopes = new Set(grantedScopes);
  const { getContracts, setContracts, getLoads, setAcceptedLoads, getCustomers, getNetworkSnapshot } = appHandles;

  const platform = {
    contracts: {
      list: async () => {
        requireScope("contracts:read", scopes);
        return (getContracts() || []).map(decorateContract);
      },
      get: async (id) => {
        requireScope("contracts:read", scopes);
        const c = (getContracts() || []).find(x => x.contractId === id);
        return c ? decorateContract(c) : null;
      },
      createDraft: async (draft) => {
        requireScope("contracts:write", scopes);
        if (!draft || typeof draft !== "object") throw new Error("createDraft requires an object");
        const id = draft.contractId || `AGENT-${Date.now().toString(36).toUpperCase()}`;
        const record = {
          ...draft,
          contractId: id,
          source: draft.source || "agent",
          createdAt: draft.createdAt || new Date().toISOString(),
        };
        setContracts(prev => [record, ...prev]);
        return { contractId: id };
      },
    },
    loads: {
      list: async () => {
        requireScope("loads:read", scopes);
        return getLoads() || [];
      },
      get: async (id) => {
        requireScope("loads:read", scopes);
        return (getLoads() || []).find(l => l.id === id || l.loadId === id) || null;
      },
      accept: async (id) => {
        requireScope("loads:write", scopes);
        if (!id) throw new Error("accept requires a load id");
        setAcceptedLoads(prev => {
          const next = new Set(prev);
          next.add(id);
          return next;
        });
        return { ok: true, id };
      },
    },
    customers: {
      list: async () => {
        requireScope("customers:read", scopes);
        return getCustomers() || [];
      },
    },
    network: {
      snapshot: async () => {
        requireScope("network:read", scopes);
        return getNetworkSnapshot();
      },
    },
  };

  // Stub the reserved-but-not-live scopes so manifests that declare them
  // get a clear error at runtime instead of silently succeeding.
  const reserved = ["commitments", "classifications", "audit"];
  reserved.forEach(ns => {
    if (!platform[ns]) {
      platform[ns] = new Proxy({}, {
        get: (_t, method) => async () => {
          // Throw FutureScopeError regardless of whether the scope was granted
          // — these namespaces have no implementation today.
          throw new FutureScopeError(`${ns}:${String(method)}`);
        },
      });
    }
  });

  return platform;
}
