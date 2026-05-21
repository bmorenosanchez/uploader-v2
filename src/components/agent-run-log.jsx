import React from "react";
import { Icon } from "./icons.jsx";

const { useEffect, useRef, useState } = React;

function fmtTime(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour12: false }) + "." + String(d.getMilliseconds()).padStart(3, "0");
  } catch { return ""; }
}

function fmtDuration(start, end) {
  if (!start) return "";
  const ms = (end ? new Date(end) : new Date()).getTime() - new Date(start).getTime();
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function StatusDot({ status }) {
  return <span className={`agent-status-dot agent-status-${status || "idle"}`} />;
}

export function AgentRunLog({ run, onStop }) {
  const logsRef = useRef(null);
  const [autoScroll, setAutoScroll] = useState(true);

  useEffect(() => {
    if (autoScroll && logsRef.current) {
      logsRef.current.scrollTop = logsRef.current.scrollHeight;
    }
  }, [run?.logs?.length, autoScroll]);

  if (!run) return null;
  const { status, progress, logs, usage, output, error, startedAt, endedAt } = run;
  const isActive = status === "running";
  const pct = progress && progress.total ? Math.round((progress.step / progress.total) * 100) : null;

  return (
    <div className="agent-run-panel">
      <div className="agent-run-head">
        <div className="agent-run-status">
          <StatusDot status={status}/>
          <span className="agent-run-label">{status}</span>
          <span className="agent-run-time">{fmtDuration(startedAt, endedAt)}</span>
        </div>
        <div className="agent-run-usage">
          <span>Claude calls: <b>{usage?.calls || 0}</b></span>
          <span>Tokens in / out: <b>{usage?.input_tokens || 0}</b> / <b>{usage?.output_tokens || 0}</b></span>
        </div>
        {isActive && (
          <button className="agent-btn agent-btn-danger" onClick={onStop}>Stop</button>
        )}
      </div>

      {progress && (
        <div className="agent-progress">
          <div className="agent-progress-track">
            <div className="agent-progress-bar" style={{ width: `${pct ?? 0}%` }}/>
          </div>
          <div className="agent-progress-label">
            <span>{progress.label || "in progress"}</span>
            {progress.total ? <span>{progress.step}/{progress.total}</span> : null}
          </div>
        </div>
      )}

      <div className="agent-log-toolbar">
        <label className="agent-log-toggle">
          <input
            type="checkbox"
            checked={autoScroll}
            onChange={(e) => setAutoScroll(e.target.checked)}
          /> auto-scroll
        </label>
        <span className="agent-log-count">{(logs || []).length} log lines</span>
      </div>

      <div className="agent-log-list" ref={logsRef}>
        {(logs || []).length === 0 && (
          <div className="agent-log-empty">No log lines yet.</div>
        )}
        {(logs || []).map((line, i) => (
          <div key={i} className={`agent-log-line agent-log-${line.level}`}>
            <span className="agent-log-time">{fmtTime(line.at)}</span>
            <span className="agent-log-level">{line.level}</span>
            <span className="agent-log-msg">{line.message}</span>
            {line.data != null && (
              <details className="agent-log-data">
                <summary><Icon.chevronDown/> data</summary>
                <pre>{JSON.stringify(line.data, null, 2)}</pre>
              </details>
            )}
          </div>
        ))}
      </div>

      {error && (
        <div className="agent-run-error">
          <Icon.warn/> {error}
        </div>
      )}
      {!isActive && output != null && (
        <details className="agent-run-output">
          <summary>Output</summary>
          <pre>{JSON.stringify(output, null, 2)}</pre>
        </details>
      )}
    </div>
  );
}
