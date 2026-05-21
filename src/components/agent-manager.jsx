import React from "react";
import { Icon } from "./icons.jsx";
import { AgentRunLog, StatusDot } from "./agent-run-log.jsx";
import { parseUpload, readDataTransfer, KNOWN_SCOPES } from "../lib/agent-manifest.js";
import { AGENT_AUTHORING_INSTRUCTIONS } from "../lib/agent-authoring-instructions.js";

const { useState, useMemo, useRef, useCallback } = React;

function copyTextFallback(text) {
  // execCommand('copy') works even when the document isn't focused — used as
  // a last resort when navigator.clipboard.writeText() throws.
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.top = "0";
  ta.style.left = "0";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  document.body.removeChild(ta);
  return ok;
}

function CopyInstructionsButton({ variant = "default" }) {
  const [copied, setCopied] = useState(false);
  const handleClick = async (e) => {
    e.stopPropagation();
    let ok = false;
    try {
      await navigator.clipboard.writeText(AGENT_AUTHORING_INSTRUCTIONS);
      ok = true;
    } catch {
      ok = copyTextFallback(AGENT_AUTHORING_INSTRUCTIONS);
    }
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } else {
      // Final fallback — open a new tab with the text the user can copy.
      const w = window.open("", "_blank");
      if (w) { w.document.body.innerText = AGENT_AUTHORING_INSTRUCTIONS; }
    }
  };
  const className = variant === "ghost" ? "agent-btn agent-btn-ghost" : "agent-btn";
  return (
    <button className={className} onClick={handleClick} title="Copy a brief you can paste into Claude Code to author a compatible agent">
      <Icon.doc/> {copied ? "Copied!" : "Copy authoring instructions"}
    </button>
  );
}

function lastRunStatus(runs, agentId) {
  const list = runs[agentId] || [];
  return list[0]?.status || null;
}

function formatDate(iso) {
  if (!iso) return "";
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}

// ─── Install modal ─────────────────────────────────────────────────────────
function AgentInstallModal({ existingIds, onInstall, onClose }) {
  const [parsed, setParsed] = useState(null);     // { manifest, source }
  const [error, setError] = useState(null);
  const [granted, setGranted] = useState({});      // { [scope]: true }
  const [overwrite, setOverwrite] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef(null);

  const handleRecords = useCallback(async (records) => {
    setError(null);
    try {
      const out = await parseUpload(records);
      setParsed(out);
      // Pre-tick all live scopes so the user only has to confirm.
      const next = {};
      out.manifest.scopes.forEach(s => { next[s] = false; });
      setGranted(next);
      setOverwrite(false);
    } catch (err) {
      setError(err?.message || String(err));
      setParsed(null);
    }
  }, []);

  const onDrop = async (e) => {
    e.preventDefault();
    setDragOver(false);
    const records = await readDataTransfer(e.dataTransfer);
    await handleRecords(records);
  };

  const onPickFiles = async (e) => {
    const files = Array.from(e.target.files || []);
    const records = files.map(f => ({ path: f.webkitRelativePath || f.name, file: f }));
    await handleRecords(records);
  };

  const allScopesApproved = parsed
    ? parsed.manifest.scopes.length === 0 || parsed.manifest.scopes.every(s => granted[s])
    : false;

  const idCollision = parsed && existingIds.includes(parsed.manifest.id);
  const canInstall = parsed && allScopesApproved && (!idCollision || overwrite);

  const doInstall = () => {
    if (!canInstall) return;
    onInstall({
      manifest: parsed.manifest,
      source: parsed.source,
      grantedScopes: parsed.manifest.scopes.slice(),
    });
  };

  return (
    <div className="agent-modal-backdrop" onClick={onClose}>
      <div className="agent-modal" onClick={(e) => e.stopPropagation()}>
        <div className="agent-modal-head">
          <h3>Install agent</h3>
          <button className="agent-icon-btn" onClick={onClose}><Icon.cross/></button>
        </div>

        <div className="agent-warning">
          <Icon.warn/> Agents run with full page privileges. Only install agents you wrote or trust.
        </div>

        {!parsed && (
          <div className="agent-modal-hint">
            <span>Haven't built one yet?</span>
            <CopyInstructionsButton/>
          </div>
        )}

        {!parsed && (
          <>
            <div
              className={"agent-dropzone" + (dragOver ? " agent-dropzone-over" : "")}
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={onDrop}
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon.upload/>
              <div>Drop an agent folder here, or click to browse.</div>
              <div className="agent-dropzone-hint">Folder must contain <code>manifest.json</code> + the entry file.</div>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                webkitdirectory=""
                directory=""
                style={{ display: "none" }}
                onChange={onPickFiles}
              />
            </div>
            {error && <div className="agent-modal-error"><Icon.warn/> {error}</div>}
          </>
        )}

        {parsed && (
          <div className="agent-install-review">
            <div className="agent-install-meta">
              <div><span className="agent-meta-label">Name</span><span>{parsed.manifest.name}</span></div>
              <div><span className="agent-meta-label">ID</span><code>{parsed.manifest.id}</code></div>
              <div><span className="agent-meta-label">Version</span><span>{parsed.manifest.version}</span></div>
              {parsed.manifest.description && (
                <div><span className="agent-meta-label">Description</span><span>{parsed.manifest.description}</span></div>
              )}
            </div>

            {idCollision && (
              <div className="agent-modal-warn">
                <Icon.warn/> An agent with ID <code>{parsed.manifest.id}</code> is already installed.
                <label className="agent-overwrite">
                  <input
                    type="checkbox"
                    checked={overwrite}
                    onChange={(e) => setOverwrite(e.target.checked)}
                  /> Overwrite the existing install
                </label>
              </div>
            )}

            <h4>Requested permissions</h4>
            {parsed.manifest.scopes.length === 0 ? (
              <div className="agent-scope-empty">This agent requests no scopes.</div>
            ) : (
              <ul className="agent-scope-list">
                {parsed.manifest.scopes.map(s => {
                  const meta = KNOWN_SCOPES[s];
                  return (
                    <li key={s}>
                      <label>
                        <input
                          type="checkbox"
                          checked={!!granted[s]}
                          onChange={(e) => setGranted(g => ({ ...g, [s]: e.target.checked }))}
                        />
                        <code>{s}</code>
                        <span className="agent-scope-label">— {meta?.label || s}</span>
                        {meta && !meta.live && <span className="agent-scope-future">future</span>}
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="agent-modal-foot">
              <button className="agent-btn" onClick={() => { setParsed(null); setError(null); }}>Back</button>
              <button
                className="agent-btn agent-btn-primary"
                disabled={!canInstall}
                onClick={doInstall}
              >Approve & install</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Run-input form ────────────────────────────────────────────────────────
function RunInputForm({ inputs, onSubmit, disabled }) {
  const [values, setValues] = useState(() => {
    const out = {};
    (inputs || []).forEach(inp => {
      out[inp.key] = inp.default ?? (inp.type === "boolean" ? false : inp.type === "number" ? 0 : "");
    });
    return out;
  });
  const submit = (e) => {
    e.preventDefault();
    const coerced = {};
    (inputs || []).forEach(inp => {
      const v = values[inp.key];
      if (inp.type === "number") coerced[inp.key] = Number(v);
      else if (inp.type === "boolean") coerced[inp.key] = Boolean(v);
      else coerced[inp.key] = v;
    });
    onSubmit(coerced);
  };
  return (
    <form className="agent-input-form" onSubmit={submit}>
      {(inputs || []).map(inp => (
        <label key={inp.key} className="agent-input-row">
          <span>{inp.label || inp.key}</span>
          {inp.type === "boolean" ? (
            <input
              type="checkbox"
              checked={!!values[inp.key]}
              onChange={(e) => setValues(v => ({ ...v, [inp.key]: e.target.checked }))}
            />
          ) : inp.type === "select" ? (
            <select
              value={values[inp.key]}
              onChange={(e) => setValues(v => ({ ...v, [inp.key]: e.target.value }))}
            >
              {(inp.options || []).map(opt => (
                <option key={opt.value ?? opt} value={opt.value ?? opt}>{opt.label ?? opt.value ?? opt}</option>
              ))}
            </select>
          ) : (
            <input
              type={inp.type === "number" ? "number" : "text"}
              value={values[inp.key]}
              onChange={(e) => setValues(v => ({ ...v, [inp.key]: e.target.value }))}
            />
          )}
        </label>
      ))}
      <button className="agent-btn agent-btn-primary" type="submit" disabled={disabled}>Run now</button>
    </form>
  );
}

// ─── Past-runs list ────────────────────────────────────────────────────────
function PastRuns({ runs }) {
  const [openId, setOpenId] = useState(null);
  if (!runs?.length) return <div className="agent-empty">No runs yet.</div>;
  return (
    <div className="agent-runs-list">
      {runs.map(r => {
        const open = openId === r.id;
        return (
          <div key={r.id} className={"agent-run-row" + (open ? " open" : "")}>
            <div className="agent-run-row-head" onClick={() => setOpenId(open ? null : r.id)}>
              <StatusDot status={r.status}/>
              <span className="agent-run-row-status">{r.status}</span>
              <span className="agent-run-row-time">{formatDate(r.startedAt)}</span>
              <span className="agent-run-row-id">{r.id}</span>
              <Icon.chevronDown/>
            </div>
            {open && <AgentRunLog run={r} onStop={null}/>}
          </div>
        );
      })}
    </div>
  );
}

// ─── Main component ────────────────────────────────────────────────────────
export function AgentManager({
  agents, runs, activeRun, busy,
  onInstall, onRun, onStop, onUninstall,
}) {
  const agentList = useMemo(() => Object.values(agents || {}), [agents]);
  const [selectedId, setSelectedId] = useState(() => agentList[0]?.id || null);
  const [installOpen, setInstallOpen] = useState(false);
  const [tab, setTab] = useState("overview");

  // Auto-select first agent if current selection disappears.
  if (selectedId && !agents[selectedId] && agentList.length > 0) {
    setSelectedId(agentList[0].id);
  } else if (selectedId && agentList.length === 0) {
    setSelectedId(null);
  }

  const selected = selectedId ? agents[selectedId] : null;
  const selectedRuns = selected ? (runs[selected.id] || []) : [];
  const isActiveForSelected = activeRun && selected && activeRun.agentId === selected.id;

  const handleInstall = (payload) => {
    onInstall(payload);
    setInstallOpen(false);
    setSelectedId(payload.manifest.id);
    setTab("overview");
  };

  const handleRun = (input) => {
    if (!selected) return;
    onRun(selected, input || {});
    setTab("active");
  };

  return (
    <div className="agent-mgr">
      <div className="agent-mgr-left">
        <div className="agent-mgr-left-head">
          <span className="agent-mgr-title">Installed agents</span>
          <div className="agent-mgr-left-actions">
            <CopyInstructionsButton variant="ghost"/>
            <button className="agent-btn agent-btn-primary" onClick={() => setInstallOpen(true)}>
              <Icon.upload/> Install agent
            </button>
          </div>
        </div>
        {agentList.length === 0 ? (
          <div
            className="agent-empty-list"
            onClick={() => setInstallOpen(true)}
          >
            <Icon.bolt/>
            <div>No agents installed</div>
            <div className="agent-empty-hint">Drop a folder (or click) to install your first agent.</div>
          </div>
        ) : (
          <div className="agent-list">
            {agentList.map(a => {
              const lr = lastRunStatus(runs, a.id);
              return (
                <div
                  key={a.id}
                  className={"agent-list-row" + (a.id === selectedId ? " active" : "")}
                  onClick={() => { setSelectedId(a.id); setTab("overview"); }}
                >
                  <div className="agent-list-row-top">
                    <Icon.bolt/>
                    <span className="agent-list-name">{a.manifest.name}</span>
                    <span className="agent-list-version">v{a.manifest.version}</span>
                  </div>
                  <div className="agent-list-row-bot">
                    {lr ? <><StatusDot status={lr}/><span>{lr}</span></> : <span className="agent-list-norun">no runs</span>}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="agent-mgr-right">
        {!selected ? (
          <div className="agent-empty-detail">
            <Icon.sparkle/>
            <div>Install an agent to get started.</div>
            <div className="agent-empty-hint">
              Agents are folders containing <code>manifest.json</code> + an ES-module entry file
              that exports a default async function. Author them in Claude Code, then drop them in here.
            </div>
            <div className="agent-empty-cta">
              <CopyInstructionsButton/>
              <span className="agent-empty-cta-hint">Paste into Claude Code to get a compatible agent.</span>
            </div>
          </div>
        ) : (
          <>
            <div className="agent-detail-head">
              <div>
                <h2>{selected.manifest.name}</h2>
                <div className="agent-detail-sub">
                  <code>{selected.id}</code> · v{selected.manifest.version}
                </div>
              </div>
              <button
                className="agent-btn agent-btn-ghost"
                onClick={() => {
                  if (confirm(`Uninstall "${selected.manifest.name}"? This removes the agent and all past runs.`)) {
                    onUninstall(selected.id);
                  }
                }}
              >Uninstall</button>
            </div>

            <div className="agent-tabs">
              <button
                className={"agent-tab" + (tab === "overview" ? " active" : "")}
                onClick={() => setTab("overview")}
              >Overview</button>
              <button
                className={"agent-tab" + (tab === "runs" ? " active" : "")}
                onClick={() => setTab("runs")}
              >Runs <span className="agent-tab-count">{selectedRuns.length}</span></button>
              {isActiveForSelected && (
                <button
                  className={"agent-tab agent-tab-active-pulse" + (tab === "active" ? " active" : "")}
                  onClick={() => setTab("active")}
                >Live run</button>
              )}
            </div>

            {tab === "overview" && (
              <div className="agent-overview">
                {selected.manifest.description && (
                  <p className="agent-description">{selected.manifest.description}</p>
                )}
                <h4>Granted scopes</h4>
                {selected.grantedScopes.length === 0 ? (
                  <div className="agent-empty">No scopes granted.</div>
                ) : (
                  <ul className="agent-scope-list-readonly">
                    {selected.grantedScopes.map(s => (
                      <li key={s}><code>{s}</code><span> — {KNOWN_SCOPES[s]?.label || s}</span></li>
                    ))}
                  </ul>
                )}

                <h4>Run now</h4>
                {busy && !isActiveForSelected && (
                  <div className="agent-busy-note">
                    Another agent is currently running. Wait for it to finish (or stop it) before starting a new run.
                  </div>
                )}
                {(selected.manifest.inputs?.length || 0) > 0 ? (
                  <RunInputForm
                    inputs={selected.manifest.inputs}
                    onSubmit={handleRun}
                    disabled={busy}
                  />
                ) : (
                  <button
                    className="agent-btn agent-btn-primary"
                    disabled={busy}
                    onClick={() => handleRun({})}
                  >Run now</button>
                )}

                <details className="agent-source">
                  <summary>View source ({selected.source.length.toLocaleString()} bytes)</summary>
                  <pre>{selected.source}</pre>
                </details>
              </div>
            )}

            {tab === "runs" && <PastRuns runs={selectedRuns}/>}

            {tab === "active" && isActiveForSelected && (
              <AgentRunLog
                run={activeRun.run}
                onStop={() => onStop(activeRun.runId)}
              />
            )}
          </>
        )}
      </div>

      {installOpen && (
        <AgentInstallModal
          existingIds={Object.keys(agents || {})}
          onInstall={handleInstall}
          onClose={() => setInstallOpen(false)}
        />
      )}
    </div>
  );
}
