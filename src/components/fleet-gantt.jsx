import React from "react";
import { Icon } from "./icons.jsx";
import { synthesizeFleetWeek, GANTT_KINDS } from "../data/fleet-gantt-synth.js";
import { computeWeekTotals } from "../data/fleets.js";

const { useMemo, useState } = React;

const cellKey = (regionId, dayIdx) => regionId + ":" + dayIdx;

function formatDuration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return s + "s";
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return m + "m " + r + "s";
}

function formatHour(h) {
  const hh = Math.floor(h);
  const mm = Math.round((h - hh) * 60);
  const period = hh >= 12 ? "p" : "a";
  const display = ((hh + 11) % 12) + 1;
  return display + (mm ? ":" + String(mm).padStart(2, "0") : "") + period;
}

const KIND_LABELS = {
  [GANTT_KINDS.BOOKED]: "Booked",
  [GANTT_KINDS.FORECASTED]: "Forecasted committed",
  [GANTT_KINDS.PROCURE]: "Need to source",
};

// Outcome banner — view-agnostic. Always reflects the full-week plan
// totals, not the currently-drilled day.
export function FleetOutcomePanel({ fleet, planTotals, dayTotals, days, launched, regionId, nowTick }) {
  const weekTotals = useMemo(() => computeWeekTotals(fleet), [fleet]);
  const covered = planTotals.booked + planTotals.forecasted;
  const total = planTotals.total;
  const toProcure = planTotals.procure;

  const launchedDays = useMemo(() => {
    const set = new Set();
    days.forEach((_, i) => {
      if (launched && launched.has(cellKey(regionId, i))) set.add(i);
    });
    return set;
  }, [launched, regionId, days]);

  const inFlight = dayTotals.reduce(
    (s, d, i) => s + (launchedDays.has(i) ? d.procure : 0),
    0
  );
  const remaining = Math.max(0, toProcure - inFlight);

  let headline;
  let headlineTone;
  if (toProcure === 0) {
    headline = `Full plan covered — $${Math.round(weekTotals?.revenuePerDay || 0).toLocaleString()} projected daily revenue.`;
    headlineTone = "success";
  } else if (launchedDays.size === 0) {
    headline = `${toProcure} loads need sourcing across the week. Use the day picker above to focus, or click any orange bar to launch an agent.`;
    headlineTone = "warning";
  } else if (remaining === 0) {
    headline = `All gaps under agent control — tracking to plan.`;
    headlineTone = "success";
  } else {
    headline = `${inFlight} in flight, ${remaining} still need attention.`;
    headlineTone = "primary";
  }

  return (
    <div className="fg-outcome">
      <div className={"fg-outcome-headline tone-" + headlineTone}>
        {headlineTone === "success" ? <Icon.check/> : headlineTone === "warning" ? <Icon.warn/> : <Icon.bolt/>}
        <span>{headline}</span>
      </div>
      <div className="fg-outcome-tiles">
        <div className="fg-outcome-tile">
          <div className="fg-tile-label">Coverage</div>
          <div className="fg-tile-value">
            <strong>{covered.toLocaleString()}</strong>
            <span className="fg-tile-of"> / {total.toLocaleString()}</span>
          </div>
          <div className="fg-tile-sub">loads covered by fleet</div>
        </div>
        <div className="fg-outcome-tile">
          <div className="fg-tile-label">Need to source</div>
          <div className={"fg-tile-value " + (toProcure > 0 ? "warn" : "ok")}>
            <strong>{toProcure.toLocaleString()}</strong>
            <span className="fg-tile-of"> loads</span>
          </div>
          <div className="fg-tile-sub">
            {launchedDays.size > 0
              ? `${inFlight} in flight via ${launchedDays.size} agent${launchedDays.size !== 1 ? "s" : ""}`
              : "0 agents launched"}
          </div>
        </div>
        <div className="fg-outcome-tile">
          <div className="fg-tile-label">Projected utilization</div>
          <div className="fg-tile-value primary">
            <strong>{Math.round(weekTotals?.utilizationPct || 0)}</strong>
            <span className="fg-tile-of">%</span>
          </div>
          <div className="fg-tile-sub">7-day average</div>
        </div>
        <div className="fg-outcome-tile">
          <div className="fg-tile-label">Projected on-time</div>
          <div className="fg-tile-value ok">
            <strong>{Math.round(weekTotals?.onTimePct || 0)}</strong>
            <span className="fg-tile-of">%</span>
          </div>
          <div className="fg-tile-sub">7-day average</div>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────────── Week view ─────────────────────────────
function WeekGrid({ rows, days, dayTotals, isCellLaunched, onDayDrill }) {
  return (
    <div className="fg-grid fg-week" style={{ gridTemplateColumns: `56px repeat(${days.length}, 1fr)` }}>
      <div className="fg-axis-corner"/>
      {days.map((d, i) => {
        const dt = dayTotals[i];
        const launchedHere = isCellLaunched(i);
        const hasDeficit = dt.procure > 0 && !launchedHere;
        return (
          <button
            key={"axis-" + i}
            type="button"
            className={"fg-axis-day fg-axis-day-btn" + (launchedHere ? " is-launched" : "") + (hasDeficit ? " has-deficit" : "")}
            onClick={() => onDayDrill(i)}
            aria-label={`Open ${d.full} timeline${hasDeficit ? `, ${dt.procure} loads need sourcing` : ""}`}
          >
            <div className="fg-axis-day-label">{d.label}</div>
            <div className="fg-axis-day-date">{d.date}</div>
            {hasDeficit && (
              <div className="fg-axis-day-procure">
                <Icon.warn/> {dt.procure} to source
              </div>
            )}
            {launchedHere && dt.procure > 0 && (
              <div className="fg-axis-day-procure is-launched">
                <Icon.check/> agent on {dt.procure}
              </div>
            )}
            <div className="fg-axis-day-drill">Open day →</div>
          </button>
        );
      })}

      {rows.map((row, rowIdx) => (
        <React.Fragment key={row.rowId}>
          <div className="fg-row-label" aria-hidden="true">·</div>
          {days.map((day, dayIdx) => {
            const cell = row.days[dayIdx];
            const launchedHere = isCellLaunched(dayIdx);
            const status = cell.status;
            const isDeficit = status === "deficit" && !launchedHere;
            const isCovered = status === "covered" || (status === "deficit" && launchedHere);
            const cls =
              "fg-week-cell" +
              (status === "none" ? " is-empty" : "") +
              (isDeficit ? " is-deficit" : "") +
              (isCovered ? " is-covered" : "");
            const loadCount = cell.loads.length;
            const procureCount = cell.loads.filter((l) => l.kind === GANTT_KINDS.PROCURE).length;
            return (
              <button
                key={dayIdx}
                type="button"
                className={cls}
                onClick={() => onDayDrill(dayIdx)}
                title={
                  status === "none"
                    ? "No loads scheduled"
                    : isDeficit
                      ? `${procureCount} of ${loadCount} loads need sourcing — click to drill in`
                      : `${loadCount} load${loadCount !== 1 ? "s" : ""} covered — click for hourly detail`
                }
                aria-label={`Driver row ${rowIdx + 1}, ${day.full}: ${cls.replace("fg-week-cell", "").trim() || "no loads"}`}
              >
                {status !== "none" && <span className="fg-week-bar"/>}
                {loadCount > 0 && <span className="fg-week-count">{loadCount}</span>}
              </button>
            );
          })}
        </React.Fragment>
      ))}
    </div>
  );
}

// ───────────────────────────── Day view ─────────────────────────────
const HOUR_START = 5;
const HOUR_END = 21;
const HOUR_SPAN = HOUR_END - HOUR_START;
const HOUR_TICKS = [5, 7, 9, 11, 13, 15, 17, 19, 21];

function pctFromHour(h) {
  return ((h - HOUR_START) / HOUR_SPAN) * 100;
}

function DayGrid({ rows, day, dayTotal, dayIdx, isLaunched, onLaunch, onLoadHover, onLoadLeave }) {
  const dayHasLoads = rows.some((r) => r.days[dayIdx].loads.length > 0);
  return (
    <div className="fg-day">
      <div className="fg-day-axis">
        <div className="fg-day-axis-corner"/>
        <div className="fg-day-axis-track">
          {HOUR_TICKS.map((h) => (
            <div key={h} className="fg-day-axis-tick" style={{ left: pctFromHour(h) + "%" }}>
              <span>{formatHour(h)}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="fg-day-rows">
        {rows.map((row, rowIdx) => {
          const loads = row.days[dayIdx].loads;
          if (!loads.length && !dayHasLoads) return null;
          return (
            <div className="fg-day-row" key={row.rowId}>
              <div className="fg-day-row-label" aria-hidden="true">·</div>
              <div className="fg-day-row-track">
                {loads.map((load) => {
                  const left = pctFromHour(load.start);
                  const width = ((load.end - load.start) / HOUR_SPAN) * 100;
                  const launched = isLaunched && load.kind === GANTT_KINDS.PROCURE;
                  const interactive = load.kind === GANTT_KINDS.PROCURE && !launched;
                  return (
                    <button
                      key={load.id}
                      type="button"
                      className={
                        "fg-day-load kind-" + load.kind + (launched ? " is-launched" : "")
                      }
                      style={{ left: left + "%", width: width + "%" }}
                      disabled={!interactive}
                      onMouseEnter={(e) => onLoadHover(e, load, rowIdx)}
                      onMouseLeave={onLoadLeave}
                      onClick={interactive ? () => onLaunch(dayIdx) : undefined}
                      aria-label={`${KIND_LABELS[load.kind]}: ${load.origin} → ${load.destination}, ${formatHour(load.start)} to ${formatHour(load.end)}`}
                    />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function LoadTooltip({ tip, isLaunched, onLaunch }) {
  if (!tip) return null;
  const { load, x, y } = tip;
  return (
    <div className="fg-tooltip" style={{ left: x, top: y }} role="tooltip">
      <div className="fg-tt-head">
        <span className={"fg-tt-kind kind-" + load.kind}>{KIND_LABELS[load.kind]}</span>
      </div>
      <div className="fg-tt-lane">
        {load.origin} <Icon.swap/> {load.destination}
      </div>
      <div className="fg-tt-meta">
        <span><strong>{formatHour(load.start)}</strong> – <strong>{formatHour(load.end)}</strong></span>
        <span>{load.miles} mi</span>
      </div>
      <div className="fg-tt-meta">
        <span>Customer · <strong>{load.customer}</strong></span>
      </div>
      {load.kind === GANTT_KINDS.PROCURE && !isLaunched && (
        <button type="button" className="fg-tt-btn" onClick={onLaunch}>
          <Icon.bolt/> Launch sourcing agent for this day
        </button>
      )}
      {load.kind === GANTT_KINDS.PROCURE && isLaunched && (
        <div className="fg-tt-status">
          <Icon.check/> Agent running for this day
        </div>
      )}
    </div>
  );
}

// Demo cap on rendered driver rows — local fleets in real life have many more,
// but the gantt becomes unreadable past ~40. Aggregate totals (FleetOutcomePanel)
// still reflect the full fleet.
const GANTT_DRIVER_CAP = 40;

// ───────────────────────────── Root ─────────────────────────────
export function FleetGantt({ fleet, days, cells, selectedDay = 0, launched, onLaunchAgent, nowTick }) {
  const plan = useMemo(
    () => synthesizeFleetWeek(fleet, days, cells),
    [fleet, days, cells]
  );

  const visibleRows = useMemo(
    () => plan.rows.slice(0, GANTT_DRIVER_CAP),
    [plan.rows]
  );

  const [tip, setTip] = useState(null);

  const dayIdx = Math.max(0, Math.min(selectedDay, days.length - 1));

  const isCellLaunched = (i) =>
    !!(launched && launched.has(cellKey(fleet.regionId, i)));

  const launch = (i, ev) => {
    onLaunchAgent && onLaunchAgent(fleet.regionId, i, ev);
  };

  const showLoadTip = (e, load) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setTip({
      load,
      x: rect.left + rect.width / 2,
      y: rect.top - 8,
    });
  };
  const hideTip = () => setTip(null);

  const isLaunched = isCellLaunched(dayIdx);
  const dayTotal = plan.dayTotals[dayIdx];

  return (
    <div className="fleet-gantt">
      <FleetOutcomePanel
        fleet={fleet}
        planTotals={plan.planTotals}
        dayTotals={plan.dayTotals}
        days={days}
        launched={launched}
        regionId={fleet.regionId}
        nowTick={nowTick}
      />

      <div className="fg-meta">
        <span><Icon.users/> Showing {visibleRows.length} of {fleet.drivers} drivers — identities masked</span>
        <div className="fg-legend">
          <span className="fg-legend-item"><span className="fg-swatch kind-booked"/> Booked</span>
          <span className="fg-legend-item"><span className="fg-swatch kind-forecasted"/> Forecasted committed</span>
          <span className="fg-legend-item"><span className="fg-swatch kind-procure"/> Need to source</span>
        </div>
      </div>

      <div className="fg-day-header">
        <div className="fg-day-title">
          <strong>{days[dayIdx].full}</strong>
          <span className="fg-day-counts">
            {dayTotal.booked} booked · {dayTotal.forecasted} forecasted · <span className={dayTotal.procure > 0 && !isLaunched ? "warn" : ""}>{dayTotal.procure} need to source</span>
          </span>
        </div>
        {dayTotal.procure > 0 && !isLaunched && (
          <button type="button" className="fg-day-launch-btn" onClick={(ev) => launch(dayIdx, ev)}>
            <Icon.bolt/> Launch sourcing agent for {days[dayIdx].label}
          </button>
        )}
        {isLaunched && dayTotal.procure > 0 && (
          <div className="fg-day-launched-pill">
            <Icon.check/> Agent running — covers all {dayTotal.procure} sourcing loads
          </div>
        )}
      </div>

      <div className="fg-scroll">
        <DayGrid
          rows={visibleRows}
          day={days[dayIdx]}
          dayTotal={dayTotal}
          dayIdx={dayIdx}
          isLaunched={isLaunched}
          onLaunch={launch}
          onLoadHover={showLoadTip}
          onLoadLeave={hideTip}
        />
      </div>

      <div className="fg-footnote">
        Driver identities masked — synthesized from fleet aggregates. Each row represents one modeled driver.
      </div>

      <LoadTooltip
        tip={tip}
        isLaunched={tip ? isLaunched : false}
        onLaunch={() => { launch(dayIdx); hideTip(); }}
      />
    </div>
  );
}
