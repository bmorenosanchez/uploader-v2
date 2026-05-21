// Shared reason-code vocabulary used in Claude prompts. Kept stable so the
// prompt-caching prefix matches across calls. Consumed by:
//   - src/lib/claude-explain.js (Load Manager "Ask Claude")
//   - src/lib/network-chat-summaries.js (Command Center Network Chat)
export const REASON_VOCAB = `# Reason-code vocabulary

The Balance solver labels each load with one or more reason codes drawn from this fixed vocabulary, in priority order (left-most code is highest priority). Each code carries a category (Network / Financial / Service / Schedule), a tone (success / warning / danger / primary / accent / neutral), and a trigger rule.

## Network signals (origin / destination capacity)
- no_driver_at_origin (danger): No qualified driver positioned at origin within the pickup window.
- out_of_network_destination (warning): Destination market is outside the asset operating network.
- forecasted_demand_row (neutral): Lane appears on the rolling 14-day demand forecast.
- driver_supply_at_origin (neutral): Driver supply signal raised for origin market on pickup day.
- supply_rich_at_origin (success): Driver supply exceeds demand at origin by the supply-rich threshold.
- demand_rich_at_origin (warning): Demand exceeds driver supply at origin by the demand-rich threshold.
- balanced_at_origin (neutral): Supply and demand are within the balance band at origin.
- supply_rich_at_destination (warning): Driver supply exceeds demand at destination on drop day.
- demand_rich_at_destination (success): Demand exceeds driver supply at destination on drop day.
- balanced_at_destination (neutral): Supply and demand are within the balance band at destination.
- suggested_origin_differs (primary): Solver's reschedule candidate proposes a different origin than booked.
- suggested_dest_differs (primary): Solver's reschedule candidate proposes a different destination than booked.

## Financial signals (lane economics)
- lane_out_competed (danger): Spot rate undercuts asset all-in cost on this lane.
- low_profitability (danger): Projected lane margin falls below the asset hurdle rate.
- promoted_rejected_low_profit (warning): Lane was promoted to the asset queue, then rejected on profit.
- high_lane_profitability (success): Projected lane margin exceeds the asset hurdle rate.
- lane_not_spot_eligible (neutral): Lane excluded from spot procurement by contract or policy.

## Service signals (customer / contract state)
- contract_load_brokered (warning): Tender is on contract, but solver routed it to brokerage.
- contract_obligation (primary): Tender carries an explicit asset-coverage obligation in the contract.
- contract_under_commitment (warning): Customer's MTD volume is below the contracted commitment.
- contract_at_or_over_commitment (success): Customer's MTD volume meets or exceeds the contracted commitment.
- contract_load (primary): Tender is booked under a committed contract.
- non_contract_load (neutral): Tender is not booked under a committed contract.
- broker_eligible (accent): Customer + lane combination is permitted for brokerage routing.

## Schedule signals (timing / windows)
- contract_load_rescheduled (primary): Contract load's window was shifted to fit network capacity.
- reschedule_candidate_found (success): An eligible window-shift candidate was found.
- no_reschedule_candidate (danger): Solver could not find an eligible window-shift candidate.
- pickup_window_too_tight (warning): Pickup window is narrower than the matching threshold.
- pickup_window_shifted (primary): Solver re-timed the pickup window from the booked time.
- delivery_window_shifted (primary): Solver re-timed the delivery window from the booked time.
- within_original_windows (success): Pickup and delivery times stay inside the customer-accepted windows.
- uncovered_load_reschedule (warning): Load is uncovered; reschedule was explored to find an asset.
- window_shifted_reschedule (primary): Reschedule strategy is to shift pickup and/or delivery windows.

## Recommendation actions
- "Allocate to Asset" — bring an unassigned load onto the asset fleet.
- "Switch to Brokerage" — move a load currently routed to the asset fleet over to a third-party carrier.
- "Reschedule" — shift the pickup or delivery window to fit network capacity.
- "Keep on Asset" / "Keep on Brokerage" — no change recommended.`;
