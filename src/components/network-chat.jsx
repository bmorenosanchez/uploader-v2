import React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Icon, Spinner } from "./icons.jsx";
import { streamNetworkChat, isApiKeyConfigured } from "../lib/network-chat-client.js";
import { TOOL_LABELS, resolveDayIdx } from "../lib/network-chat-tools.js";
import { useHoldToConfirm } from "./confirm-modal.jsx";
import { NETWORK_DATA } from "../data/network-data.js";
import { LOAD_DATA } from "../data/load-data.js";

const { useState, useRef, useEffect, useCallback } = React;

const DEFAULT_PLACEHOLDER = "Ask anything about the network — loads, contracts, customers, regions…";
const DEFAULT_TITLE = "Ask the network";
const DEFAULT_SUBTITLE = "Loads, contracts, customers, regions · staged actions need approval";
const DEFAULT_HINTS = [
  "What are the top 3 actions I should take right now?",
  "Show me the worst-scoring 10 Walmart loads.",
  "Which deficit cells should I launch agents on today?",
  "Why is this region under pressure?",
];

// ── Helpers ────────────────────────────────────────────────────────────────

function regionLabel(region_id) {
  const r = NETWORK_DATA.regions.find(x => x.id === region_id);
  return r ? `${r.name} (${r.id})` : region_id;
}

function dayLabel(day_key) {
  const idx = resolveDayIdx(day_key);
  if (idx < 0) return day_key;
  const d = NETWORK_DATA.days[idx];
  return d ? `${d.label} ${d.date}` : day_key;
}

function loadLabel(load_id) {
  const l = LOAD_DATA.loads.find(x => x.id === load_id);
  if (!l) return load_id;
  return `${l.id} · ${l.customer.name} · ${l.origin.state}→${l.dest.state} (${l.recommendation.label})`;
}

function describeAction(a) {
  if (a.type === "launch_cell") return `Launch agent · ${regionLabel(a.region_id)} · ${dayLabel(a.day_key)}`;
  if (a.type === "launch_day") return `Sweep day · ${dayLabel(a.day_key)}`;
  if (a.type === "apply_launches") return "Apply all launched cells";
  if (a.type === "accept_load_recommendation") return `Accept load · ${loadLabel(a.load_id)}`;
  return a.type;
}

const ACTION_ICONS = {
  launch_cell: "bolt",
  launch_day: "calendar",
  apply_launches: "check",
  accept_load_recommendation: "truck",
};

// ── Action approve button (hold-to-confirm) ────────────────────────────────

function ActionApproveButton({ onConfirm, label = "Hold to approve" }) {
  const { holdProgress, startHold, cancelHold } = useHoldToConfirm(onConfirm);
  return (
    <button
      type="button"
      className="nc-action-approve"
      onMouseDown={startHold}
      onMouseUp={cancelHold}
      onMouseLeave={cancelHold}
      onTouchStart={startHold}
      onTouchEnd={cancelHold}
      onTouchCancel={cancelHold}
    >
      <span
        className="nc-action-approve-fill"
        style={{ width: `${holdProgress * 100}%` }}
      />
      <span className="nc-action-approve-label">{label}</span>
    </button>
  );
}

// ── Action card ────────────────────────────────────────────────────────────

function ActionCard({ proposal, onResolveAction, onSendOutcomes, onDismiss }) {
  if (!proposal || !proposal.actions || proposal.actions.length === 0) return null;

  const pendingCount = proposal.actions.filter(a => a.status === "pending").length;
  const allDone = pendingCount === 0;
  const outcomesSent = proposal.outcomesSent === true;

  return (
    <div className="nc-action-card">
      <div className="nc-action-card-head">
        <Icon.sparkle />
        <span className="nc-action-card-title">Proposed actions</span>
        <span className="nc-action-card-count">{proposal.actions.length}</span>
        <div style={{ flex: 1 }} />
        {!allDone && (
          <button type="button" className="nc-action-dismiss" onClick={onDismiss}>Dismiss all</button>
        )}
      </div>
      {proposal.summary && (
        <div className="nc-action-card-summary">{proposal.summary}</div>
      )}
      <div className="nc-action-list">
        {proposal.actions.map((a) => {
          const IconC = Icon[ACTION_ICONS[a.type]] || Icon.dot;
          return (
            <div key={a.id} className={`nc-action-row status-${a.status}`}>
              <div className="nc-action-icon"><IconC /></div>
              <div className="nc-action-body">
                <div className="nc-action-title">{describeAction(a)}</div>
                {a.rationale && <div className="nc-action-rationale">{a.rationale}</div>}
                {a.status === "failed" && a.error && (
                  <div className="nc-action-error">Failed: {a.error}</div>
                )}
                {!a.ok && a.reason && (
                  <div className="nc-action-error">Invalid: {a.reason}</div>
                )}
              </div>
              <div className="nc-action-controls">
                {a.status === "pending" && a.ok && (
                  <>
                    <ActionApproveButton
                      onConfirm={() => onResolveAction(a.id, "approve")}
                      label="Hold to approve"
                    />
                    <button
                      type="button"
                      className="nc-action-skip"
                      onClick={() => onResolveAction(a.id, "skip")}
                    >
                      Skip
                    </button>
                  </>
                )}
                {a.status === "pending" && !a.ok && (
                  <button
                    type="button"
                    className="nc-action-skip"
                    onClick={() => onResolveAction(a.id, "skip")}
                  >
                    Dismiss
                  </button>
                )}
                {a.status === "approved" && (
                  <span className="nc-action-status approved"><Icon.check /> Approved</span>
                )}
                {a.status === "skipped" && (
                  <span className="nc-action-status skipped"><Icon.dash /> Skipped</span>
                )}
                {a.status === "failed" && (
                  <span className="nc-action-status failed"><Icon.cross /> Failed</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {allDone && !outcomesSent && (
        <div className="nc-action-card-foot">
          <button
            type="button"
            className="nc-action-tell"
            onClick={onSendOutcomes}
          >
            Tell Claude what happened →
          </button>
        </div>
      )}
      {outcomesSent && (
        <div className="nc-action-card-foot resolved">All resolved.</div>
      )}
    </div>
  );
}

// ── Main NetworkChat ───────────────────────────────────────────────────────

export function NetworkChat({ uiState, actionHandlers, title, subtitle, placeholder, hints }) {
  const titleText = title || DEFAULT_TITLE;
  const subtitleText = subtitle || DEFAULT_SUBTITLE;
  const placeholderText = placeholder || DEFAULT_PLACEHOLDER;
  const hintList = hints && hints.length > 0 ? hints : DEFAULT_HINTS;
  const apiKeyOk = isApiKeyConfigured();
  const handlers = actionHandlers || {};

  // Conversation state. `messages` is what we render. Proposals live on
  // assistant messages that called propose_actions.
  const [messages, setMessages] = useState([]);
  // `apiHistory` is the Anthropic-shaped history we replay into streamNetworkChat.
  const [apiHistory, setApiHistory] = useState([]);
  const [input, setInput] = useState("");
  const [streamingText, setStreamingText] = useState("");
  const [pendingTool, setPendingTool] = useState(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState(null);
  // Holding spot for a proposal received mid-stream; attached to the
  // assistant message on stream completion.
  const pendingProposalRef = useRef(null);

  const abortRef = useRef(null);
  const textareaRef = useRef(null);
  const messagesEndRef = useRef(null);

  // Autosize the textarea on every input change.
  const autosize = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(200, el.scrollHeight) + "px";
  }, []);

  useEffect(() => {
    autosize();
  }, [input, autosize]);

  // Scroll to latest message on update.
  useEffect(() => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [messages.length, streamingText]);

  const stop = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setIsStreaming(false);
    setPendingTool(null);
  }, []);

  // Run a single approved action via the underlying handler. Throws on
  // missing handler or unknown type; returns success descriptor on success.
  const executeAction = useCallback(async (a) => {
    if (a.type === "launch_cell") {
      const idx = resolveDayIdx(a.day_key);
      if (idx < 0) throw new Error(`Unknown day_key: ${a.day_key}`);
      if (!handlers.launchAgent) throw new Error("launchAgent handler not wired");
      handlers.launchAgent(a.region_id, idx);
      return;
    }
    if (a.type === "launch_day") {
      const idx = resolveDayIdx(a.day_key);
      if (idx < 0) throw new Error(`Unknown day_key: ${a.day_key}`);
      if (!handlers.launchDay) throw new Error("launchDay handler not wired");
      handlers.launchDay(idx);
      return;
    }
    if (a.type === "apply_launches") {
      if (!handlers.applyLaunches) throw new Error("applyLaunches handler not wired");
      handlers.applyLaunches();
      return;
    }
    if (a.type === "accept_load_recommendation") {
      if (!handlers.acceptLoad) throw new Error("acceptLoad handler not wired");
      handlers.acceptLoad(a.load_id);
      return;
    }
    throw new Error(`Unknown action type: ${a.type}`);
  }, [handlers]);

  // Resolve a single proposed action (approve/skip). Updates message state.
  const resolveAction = useCallback(async (turnIndex, actionId, decision) => {
    // Snapshot the action so we can execute it outside the setState callback.
    let target = null;
    setMessages(prev => {
      const next = [...prev];
      const m = next[turnIndex];
      if (!m || !m.proposal) return prev;
      const actions = m.proposal.actions.map(a => {
        if (a.id !== actionId) return a;
        target = a;
        return { ...a, status: decision === "skip" ? "skipped" : a.status };
      });
      next[turnIndex] = { ...m, proposal: { ...m.proposal, actions } };
      return next;
    });
    if (decision !== "approve" || !target) return;

    try {
      await executeAction(target);
      setMessages(prev => {
        const next = [...prev];
        const m = next[turnIndex];
        if (!m || !m.proposal) return prev;
        const actions = m.proposal.actions.map(a =>
          a.id === actionId ? { ...a, status: "approved" } : a
        );
        next[turnIndex] = { ...m, proposal: { ...m.proposal, actions } };
        return next;
      });
    } catch (err) {
      const msg = err?.message || String(err);
      setMessages(prev => {
        const next = [...prev];
        const m = next[turnIndex];
        if (!m || !m.proposal) return prev;
        const actions = m.proposal.actions.map(a =>
          a.id === actionId ? { ...a, status: "failed", error: msg } : a
        );
        next[turnIndex] = { ...m, proposal: { ...m.proposal, actions } };
        return next;
      });
    }
  }, [executeAction]);

  // Send the outcomes of a resolved proposal back to Claude as a synthetic turn.
  const sendOutcomes = useCallback(async (turnIndex) => {
    const m = messages[turnIndex];
    if (!m || !m.proposal || m.proposal.outcomesSent) return;

    const outcomes = m.proposal.actions.map(a => ({
      type: a.type,
      region_id: a.region_id || undefined,
      day_key: a.day_key || undefined,
      load_id: a.load_id || undefined,
      status: a.status,
      error: a.error || undefined,
    }));

    // Mark proposal as sent so the button hides.
    setMessages(prev => {
      const next = [...prev];
      if (next[turnIndex] && next[turnIndex].proposal) {
        next[turnIndex] = {
          ...next[turnIndex],
          proposal: { ...next[turnIndex].proposal, outcomesSent: true },
        };
      }
      return next;
    });

    const userText = `The operator just resolved the proposed actions:\n\n\`\`\`outcomes\n${JSON.stringify({ summary: m.proposal.summary, outcomes }, null, 2)}\n\`\`\`\n\nAcknowledge what was approved/skipped/failed in 1-2 sentences and ask if anything else is needed. Do NOT call propose_actions again unless the operator asks for more.`;

    await runTurn(userText);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages]);

  // Mark all pending actions as dismissed in one shot.
  const dismissProposal = useCallback((turnIndex) => {
    setMessages(prev => {
      const next = [...prev];
      const m = next[turnIndex];
      if (!m || !m.proposal) return prev;
      const actions = m.proposal.actions.map(a =>
        a.status === "pending" ? { ...a, status: "skipped" } : a
      );
      next[turnIndex] = { ...m, proposal: { ...m.proposal, actions } };
      return next;
    });
  }, []);

  // Run a chat turn. `userText` is either a string (typed by the operator) or
  // a synthetic outcomes message generated by sendOutcomes.
  const runTurn = useCallback(async (text) => {
    if (typeof text !== "string" || !text.trim()) return;
    if (isStreaming) return;

    setError(null);
    setStreamingText("");
    setIsStreaming(true);
    pendingProposalRef.current = null;

    // Only show the user message in the visible thread if it came from a
    // human (not the synthetic outcomes feedback).
    const isUserTyped = !text.startsWith("The operator just resolved");
    if (isUserTyped) {
      setMessages(prev => [...prev, { role: "user", text: text.trim() }]);
    }

    const controller = new AbortController();
    abortRef.current = controller;

    let assembled = "";

    try {
      const { finalText, messages: fullMessages } = await streamNetworkChat({
        history: apiHistory,
        userText: text,
        uiState,
        signal: controller.signal,
        onText: (delta) => {
          assembled += delta;
          setStreamingText(assembled);
          setPendingTool(null);
        },
        onToolUse: (name) => {
          setPendingTool(TOOL_LABELS[name] || `Calling ${name}…`);
        },
        onPropose: (proposal) => {
          // Buffer the proposal — it gets attached to the assistant message
          // when the stream completes.
          const next = {
            summary: proposal.summary,
            actions: proposal.actions.map((a, idx) => ({
              id: `${Date.now()}-${idx}`,
              type: a.type,
              rationale: a.rationale,
              region_id: a.region_id,
              day_key: a.day_key,
              load_id: a.load_id,
              ok: a.ok,
              reason: a.reason,
              status: a.ok ? "pending" : "pending",
              error: null,
            })),
            outcomesSent: false,
          };
          pendingProposalRef.current = next;
        },
      });

      // Snapshot the proposal BEFORE the finally block clears the ref —
      // setMessages' updater runs later and would otherwise see null.
      const proposalSnapshot = pendingProposalRef.current;

      // Use the full message log returned by streamNetworkChat — it includes
      // tool_use → tool_result pairs that Anthropic requires to be adjacent.
      setApiHistory(fullMessages);

      setMessages(prev => [
        ...prev,
        {
          role: "assistant",
          text: finalText || assembled,
          proposal: proposalSnapshot,
        },
      ]);
    } catch (err) {
      if (err && err.name === "AbortError") {
        if (assembled) {
          setMessages(prev => [...prev, { role: "assistant", text: assembled, error: "Stopped." }]);
        }
      } else {
        const msg = err?.message || String(err);
        setError(msg);
        setMessages(prev => [...prev, { role: "assistant", text: assembled, error: msg }]);
      }
    } finally {
      setStreamingText("");
      setPendingTool(null);
      setIsStreaming(false);
      pendingProposalRef.current = null;
      abortRef.current = null;
    }
  }, [apiHistory, isStreaming, uiState]);

  const send = useCallback((text) => {
    const trimmed = (text || "").trim();
    if (!trimmed) return;
    setInput("");
    runTurn(trimmed);
  }, [runTurn]);

  const onKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send(input);
    }
  };

  const clear = () => {
    if (isStreaming) stop();
    setMessages([]);
    setApiHistory([]);
    setStreamingText("");
    setPendingTool(null);
    setError(null);
  };

  if (!apiKeyOk) {
    return (
      <div className="nc-shell nc-missing-key">
        <div className="nc-missing-key-icon"><Icon.warn /></div>
        <div>
          <div className="nc-missing-key-title">Network Chat is offline</div>
          <div className="nc-missing-key-body">
            Add <code>VITE_ANTHROPIC_API_KEY</code> to <code>.env.local</code> and restart the dev server.
          </div>
        </div>
      </div>
    );
  }

  const hasConversation = messages.length > 0 || streamingText || pendingTool;

  return (
    <div className="nc-shell">
      <div className="nc-header">
        <span className="nc-header-icon"><Icon.sparkle /></span>
        <span className="nc-header-title">{titleText}</span>
        <span className="nc-header-sub">{subtitleText}</span>
        <div style={{ flex: 1 }} />
        {messages.length > 0 && (
          <button type="button" className="nc-clear" onClick={clear}>Clear</button>
        )}
      </div>

      {hasConversation && (
        <div className="nc-messages">
          {messages.map((m, i) => (
            <React.Fragment key={i}>
              <div className={"nc-msg " + m.role}>
                <div className="nc-msg-bubble">
                  {m.role === "assistant" ? (
                    m.text
                      ? <div className="nc-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}>{m.text}</ReactMarkdown></div>
                      : (m.error ? "" : "…")
                  ) : (
                    m.text
                  )}
                  {m.error && <div className="nc-msg-error">{m.error}</div>}
                </div>
              </div>
              {m.proposal && (
                <ActionCard
                  proposal={m.proposal}
                  onResolveAction={(actionId, decision) => resolveAction(i, actionId, decision)}
                  onSendOutcomes={() => sendOutcomes(i)}
                  onDismiss={() => dismissProposal(i)}
                />
              )}
            </React.Fragment>
          ))}
          {(streamingText || pendingTool) && (
            <div className="nc-msg assistant streaming">
              <div className="nc-msg-bubble">
                <div className="nc-markdown">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{streamingText}</ReactMarkdown>
                </div>
                <span className="nc-caret" />
              </div>
              {pendingTool && (
                <div className="nc-tool-pill"><Spinner /> {pendingTool}</div>
              )}
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>
      )}

      {!hasConversation && (
        <div className="nc-hints">
          {hintList.map((h) => (
            <button key={h} type="button" className="nc-hint-chip" onClick={() => send(h)}>
              {h}
            </button>
          ))}
        </div>
      )}

      <div className="nc-input-row">
        <textarea
          ref={textareaRef}
          className="nc-textarea"
          placeholder={placeholderText}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          rows={1}
          disabled={false}
        />
        {isStreaming ? (
          <button type="button" className="nc-btn nc-stop" onClick={stop} title="Stop">
            <Icon.cross />
          </button>
        ) : (
          <button
            type="button"
            className="nc-btn nc-send"
            onClick={() => send(input)}
            disabled={!input.trim()}
            title="Send"
          >
            <Icon.arrowUp />
          </button>
        )}
      </div>

      {error && !messages.some(m => m.error === error) && (
        <div className="nc-error-bar">{error}</div>
      )}
    </div>
  );
}
