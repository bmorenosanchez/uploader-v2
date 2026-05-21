// AgentsHub — single surface that contains both kinds of "agent" work:
//   • Procurement Agents (cell-launched per-region/per-day, simulated execution)
//   • Installed Agents (user-uploaded code that runs in the browser)
//
// They're materially different products, so we keep them as separate views,
// but unify them under one top-level tab with a sub-nav.

import React from "react";
import { ProcurementManager } from "./procurement-manager.jsx";
import { AgentManager } from "./agent-manager.jsx";

const { useState, useMemo } = React;

// Map an installed-agent + its last/active run to the shape ProcurementManager's
// "Background agents" grid expects.
function buildInstalledBackgroundCards({ agents, agentRuns, activeAgentRun, onClick }) {
  return Object.values(agents || {}).map(agent => {
    const runs = agentRuns?.[agent.id] || [];
    const isRunning = activeAgentRun && activeAgentRun.agentId === agent.id;
    const lastRun = runs[0];

    let status = "cancelled";   // muted "Cancelled" reads as idle-never-run
    let activity = "Never run";
    if (isRunning) {
      status = "active";
      const p = activeAgentRun.run?.progress;
      activity = p?.label
        ? (p.total ? `${p.label} · ${p.step}/${p.total}` : p.label)
        : "Running…";
    } else if (lastRun) {
      if (lastRun.status === "succeeded") { status = "complete"; activity = "Last run · succeeded"; }
      else if (lastRun.status === "failed") { status = "warn"; activity = "Last run · failed"; }
      else if (lastRun.status === "stopped") { status = "paused"; activity = "Last run · stopped"; }
      else { status = "active"; activity = "Running…"; }
    }

    const launchTs = (() => {
      try { return agent.installedAt ? new Date(agent.installedAt).getTime() : null; }
      catch { return null; }
    })();

    return {
      key: `installed:${agent.id}`,
      kind: "installed",
      title: agent.manifest.name,
      subtitle: agent.manifest.description || "Installed agent",
      status,
      mode: "system",
      activity,
      launchTs,
      icon: "bolt",
      throughput: `${runs.length} run${runs.length === 1 ? "" : "s"}`,
      onClick: () => onClick(agent.id),
    };
  });
}

export function AgentsHub({
  // Sub-nav initial state (legacy "procurement" topTab lands here).
  initialView = "procurement",
  // Procurement props
  data, launched, setLaunched, logAction, showToast, updateTweak, actionableCell, selectedFleet,
  // Installed-agent props
  agents, agentRuns, activeAgentRun,
  onAgentInstall, onAgentRun, onAgentStop, onAgentUninstall,
}) {
  const [view, setView] = useState(initialView);
  const procurementCount = launched?.size || 0;
  const installedCount = Object.keys(agents || {}).length;
  const activeInstalledRun = activeAgentRun ? 1 : 0;

  // Surface installed agents inside ProcurementManager's "Background agents"
  // grid so the user has a single overview of every running thing. Clicking a
  // card jumps to the Installed sub-tab.
  const installedBackgroundCards = useMemo(
    () => buildInstalledBackgroundCards({
      agents, agentRuns, activeAgentRun,
      onClick: () => setView("installed"),
    }),
    [agents, agentRuns, activeAgentRun]
  );

  return (
    <div className="agents-hub">
      <div className="agents-hub-nav">
        <div className="agents-hub-tabs">
          <button
            className={"agents-hub-tab" + (view === "procurement" ? " active" : "")}
            onClick={() => setView("procurement")}
          >
            Procurement
            {procurementCount > 0 && <span className="agents-hub-count">{procurementCount}</span>}
          </button>
          <button
            className={"agents-hub-tab" + (view === "installed" ? " active" : "")}
            onClick={() => setView("installed")}
          >
            Installed
            {installedCount > 0 && <span className="agents-hub-count">{installedCount}</span>}
          </button>
        </div>
        <div className="agents-hub-summary">
          <span>{procurementCount} procurement {procurementCount === 1 ? "agent" : "agents"}</span>
          <span className="agents-hub-sep">·</span>
          <span>{installedCount} installed</span>
          <span className="agents-hub-sep">·</span>
          <span className={activeInstalledRun ? "agents-hub-active" : ""}>
            {activeInstalledRun} active run{activeInstalledRun === 1 ? "" : "s"}
          </span>
        </div>
      </div>

      {view === "procurement" ? (
        <ProcurementManager
          data={data}
          launched={launched}
          setLaunched={setLaunched}
          logAction={logAction}
          showToast={showToast}
          updateTweak={updateTweak}
          actionableCell={actionableCell}
          selectedFleet={selectedFleet}
          extraBackgroundAgents={installedBackgroundCards}
        />
      ) : (
        <AgentManager
          agents={agents}
          runs={agentRuns}
          activeRun={activeAgentRun}
          busy={!!activeAgentRun}
          onInstall={onAgentInstall}
          onRun={onAgentRun}
          onStop={onAgentStop}
          onUninstall={onAgentUninstall}
        />
      )}
    </div>
  );
}
