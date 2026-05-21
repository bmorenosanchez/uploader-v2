import React from "react";
import { Icon } from "./icons.jsx";
import { isAllFleets } from "../data/fleets.js";

// Small chip shown at the top of a tab when the active fleet narrows what's
// visible. Hidden for "All fleets". Use `count` + `total` to surface the
// filter's effect ("Filtered to 2 of 24 customers"); omit them when the
// numbers don't fit the tab (e.g. Command Center scopes regions, not rows).
export function FleetScopeBanner({ fleet, count, total, noun = "items" }) {
  if (isAllFleets(fleet)) return null;
  const showCounts = count != null && total != null;
  return (
    <div className={"fleet-scope-banner" + (fleet.scope === "local" ? " local" : "")}>
      <Icon.truck/>
      <span className="fsb-text">
        Scoped to <strong>{fleet.name}</strong>
        {fleet.scope === "local" && fleet.regionId && (
          <> · region <strong>{fleet.regionId}</strong></>
        )}
        {showCounts && (
          <> · <strong>{count}</strong> of <strong>{total}</strong> {noun}</>
        )}
      </span>
    </div>
  );
}
