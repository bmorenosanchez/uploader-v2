// Mock customer-insights data — drives the Customer Activity strip + Insights
// panel on the Commitment Manager contracts side.
//
// Shape: { meta, byCustomer: { [customerId]: { hasCallIntegration, contacts, interactions } } }
//
// Generated deterministically with a seeded PRNG so dot timelines stay stable
// across refreshes (matches the seeding convention in commitment-data.js and
// customer-data.js). All five customers in COMMITMENT_DATA.customers get a
// per-customer block; three have the (mock) call integration enabled.

const NOW_ISO = "2026-05-16T09:42:00Z";
const NOW_MS = Date.parse(NOW_ISO);
const DAY_MS = 24 * 60 * 60 * 1000;

function makeRand(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rand, arr) => arr[Math.floor(rand() * arr.length)];
const intIn = (rand, a, b) => a + Math.floor(rand() * (b - a + 1));

// Customer profiles. Bias drives which template pool is sampled; counts are
// upper bounds (final count is randomized within ±2 to keep things lively).
const CUSTOMER_PROFILES = {
  KIMKTN:  { hasCallIntegration: true,  bias: "concerned", emailCount: 16, callCount: 5 },
  WALMART: { hasCallIntegration: true,  bias: "positive",  emailCount: 14, callCount: 4 },
  TARGET:  { hasCallIntegration: true,  bias: "mixed",     emailCount: 12, callCount: 3 },
  KRAFTHE: { hasCallIntegration: false, bias: "stable",    emailCount: 10, callCount: 0 },
  COSTCO:  { hasCallIntegration: false, bias: "positive",  emailCount: 9,  callCount: 0 },
};

const CONTACTS = {
  KIMKTN: [
    { id: "kim-1", name: "Marc-Antoine Beaulieu", role: "Director of Transportation", email: "ma.beaulieu@kimberly-clark.com" },
    { id: "kim-2", name: "Sarah Patel",            role: "Procurement Manager",        email: "sarah.patel@kimberly-clark.com" },
    { id: "kim-3", name: "Isabelle Wright",        role: "Logistics Coordinator",      email: "isabelle.wright@kimberly-clark.com" },
  ],
  WALMART: [
    { id: "wmt-1", name: "James Liu",         role: "VP Inbound Logistics", email: "james.liu@walmart.com" },
    { id: "wmt-2", name: "Renee Carter",      role: "Carrier Manager",      email: "renee.carter@walmart.com" },
  ],
  TARGET: [
    { id: "tgt-1", name: "Dana Ortiz",        role: "Sr. Transportation Manager", email: "dana.ortiz@target.com" },
    { id: "tgt-2", name: "Howard Rogers",     role: "Procurement Lead",           email: "howard.rogers@target.com" },
  ],
  KRAFTHE: [
    { id: "khz-1", name: "Renee Vogel",       role: "Director, Inbound",    email: "renee.vogel@kraftheinz.com" },
    { id: "khz-2", name: "Tomas Alvarez",     role: "Carrier Operations",   email: "tomas.alvarez@kraftheinz.com" },
  ],
  COSTCO: [
    { id: "cos-1", name: "Ahmed Saleh",       role: "Senior Carrier Manager", email: "ahmed.saleh@costco.com" },
  ],
};

// Email templates by bias. Each yields { subject, summary, body, sentiment, topics }.
const EMAIL_TEMPLATES = {
  concerned: [
    { subject: "Re: Q2 rate review — pushing back on proposed 4.2% increase",
      summary: "Marc-Antoine asked for benchmarking data before agreeing to the rate hike.",
      body: "Hi team — we're not ready to sign off on the 4.2% across-the-board increase you proposed. We'd like to see lane-level benchmarking data from at least two comparable carriers before this goes to procurement. Can you send by EOW? — MA",
      sentiment: "neg", topics: ["pricing", "renewal"] },
    { subject: "Missed tender — KIMKTN_06 Knoxville → Chicago last Tuesday",
      summary: "Customer flagged a missed tender on a high-volume lane; asked for root cause.",
      body: "Hey — load 884420 on KIMKTN_06 tendered Tuesday wasn't accepted. That's the second one this month on the Knoxville lane. Can you walk us through what's happening with capacity there? We need to brief our COO on Friday.",
      sentiment: "neg", topics: ["capacity", "service"] },
    { subject: "Service complaint: late delivery + driver communication",
      summary: "Receiver flagged a 6-hour late delivery and no proactive update from the driver.",
      body: "Our Mobile facility logged a 6h late arrival yesterday and the receiver didn't get any ETA update. This is the third service incident this quarter. We need a real action plan, not another apology.",
      sentiment: "neg", topics: ["service", "complaint"] },
    { subject: "RFP heads-up — we're going to bid in July",
      summary: "Procurement signaled an upcoming bid event covering current contract lanes.",
      body: "FYI — we'll be putting our southeast lanes (incl. KIMKTN_01-04) out to bid in July. You'll get the invite, but wanted to give you advance notice given the missed tenders this quarter. Pricing aggressiveness will matter.",
      sentiment: "neg", topics: ["renewal", "competition"] },
    { subject: "Following up on outstanding invoice dispute",
      summary: "Accessorial invoice from March is still in dispute; finance asking for backup.",
      body: "Our finance team is still holding the $3,200 in detention charges from invoice 4421. We need POD timestamps and signed dwell-time logs. Can you send today? It's now 60 days past due on our books.",
      sentiment: "neu", topics: ["billing"] },
    { subject: "Re: Friday's QBR — agenda changes",
      summary: "Customer wants service performance moved to the top of the agenda.",
      body: "Quick ask — can we move service performance to the top of Friday's agenda? Our COO is joining and wants to start there. Happy to extend by 15 min if needed.",
      sentiment: "neu", topics: ["qbr"] },
    { subject: "Capacity ask — peak shipping starts mid-June",
      summary: "Operator asking if we can flex capacity for peak season.",
      body: "Quick one — peak starts June 17 for our paper-goods lines. We're projecting +35% volume on the Knoxville→Chicago lane through August. Can your fleet absorb that or should we plan to broker the overflow?",
      sentiment: "neu", topics: ["capacity", "expansion"] },
  ],
  positive: [
    { subject: "Capacity ask — new DC opening in Phoenix",
      summary: "New DC opens August; customer is interested in primary status on the inbound lanes.",
      body: "Hi all — we're standing up a new DC in Phoenix in August. Inbound volume from our Texas suppliers will hit ~120 loads/week. Would love to talk about giving you primary status on those lanes. Available next week?",
      sentiment: "pos", topics: ["expansion", "capacity"] },
    { subject: "Re: Q1 scorecard — 98.4% on-time, great work",
      summary: "Customer highlighted strong service metrics and asked about expanding scope.",
      body: "Just got the Q1 scorecard back — 98.4% on-time and 0 service incidents. That's the best quarter we've had with any partner. Let's talk about expanding scope to the West region; calendar tomorrow?",
      sentiment: "pos", topics: ["service", "expansion"] },
    { subject: "Renewal discussion — would like to lock in 3 years",
      summary: "Procurement open to multi-year renewal with modest annual escalators.",
      body: "Procurement is open to a 3-year renewal with 2.5% annual escalators if we can hold the current acceptance commitment. Wanted to flag before our March QBR so you can pressure-test internally.",
      sentiment: "pos", topics: ["renewal"] },
    { subject: "Thank you — Wednesday's demo was very well received",
      summary: "Stakeholders gave positive feedback on the platform demo.",
      body: "Marc-Antoine and Sylvain — thank you both for taking the time to meet with Kyle and I on Wednesday. The team came away impressed; we'll be looping in our COO for the follow-up next week.",
      sentiment: "pos", topics: ["qbr", "expansion"] },
    { subject: "New origin add — request for rate on Fresno",
      summary: "Customer asking for a quote on a new Fresno origin lane.",
      body: "We're adding a new packer in Fresno starting May 1 — projecting ~8 loads/week to our Riverside DC. Can you quote? Same equipment + acceptance spec as KIMKTN_07.",
      sentiment: "pos", topics: ["expansion", "pricing"] },
    { subject: "Re: Fuel surcharge schedule for 2026",
      summary: "Operator confirmed the updated fuel surcharge schedule was acceptable.",
      body: "Confirmed — the FSC schedule you sent works. Procurement signed off this morning. Effective date June 1. Thanks for getting this turned around so quickly.",
      sentiment: "pos", topics: ["pricing"] },
  ],
  mixed: [
    { subject: "Q1 scorecard attached — mixed picture",
      summary: "On-time strong, but tender acceptance dropped below SLA in February.",
      body: "Scorecard attached. On-time is 96.1% (above target), but tender acceptance dipped to 78% in February which is below our 85% floor. We'd like to understand what happened and the plan to bring it back up.",
      sentiment: "neu", topics: ["service", "capacity"] },
    { subject: "RFP invitation: Midwest lanes Q3",
      summary: "Formal RFP coming for the Midwest lane bundle; current contract holders invited.",
      body: "The procurement team is opening a Midwest lane bundle to bid in Q3. As incumbent on 4 of these lanes, you'll get the invite next week. Bid window is 3 weeks. Reach out with any questions.",
      sentiment: "neu", topics: ["renewal", "competition"] },
    { subject: "Service recovery plan from your last note",
      summary: "Customer acknowledged the recovery plan but wants weekly check-ins.",
      body: "Got your recovery plan — appreciate the detail. We'd like to do weekly check-ins for the next 6 weeks to make sure execution stays on track. Tuesday 10am ET work? Dana would join.",
      sentiment: "neu", topics: ["service"] },
    { subject: "Expansion: would you bid on our Atlanta DC inbound?",
      summary: "Operator exploring whether we'd bid on a new lane bundle.",
      body: "Quick exploratory question — we're putting our Atlanta DC inbound lanes out to bid soon. Given how things are going I want to make sure you're aware and can decide whether to bid. Let me know.",
      sentiment: "pos", topics: ["expansion"] },
    { subject: "Re: Driver shortage during ELD transition",
      summary: "Customer aware of industry headwinds; flexible on tender lead time.",
      body: "We've been hearing the same from other carriers re: driver retention. Happy to extend tender lead times to 36h for the next 60 days if it helps you keep acceptance up. Send me a list of impacted lanes.",
      sentiment: "neu", topics: ["capacity", "service"] },
  ],
  stable: [
    { subject: "Q4 QBR — agenda + dial-in",
      summary: "Routine QBR planning email; standard agenda.",
      body: "Hi all — attached is the Q4 QBR deck and the dial-in. Standard agenda: service review, financials, lane changes, then forward look. Looking forward to seeing everyone Thursday.",
      sentiment: "neu", topics: ["qbr"] },
    { subject: "Re: Holiday week tendering",
      summary: "Confirmed holiday week schedule and reduced volume window.",
      body: "Confirmed — we'll suspend regular tendering Dec 23–27 and resume the 30th. Holiday volumes will be ~20% of normal. Driver call-outs covered separately.",
      sentiment: "neu", topics: ["service"] },
    { subject: "Annual contract renewal — auto-extend signed",
      summary: "Customer signed the auto-extension; no changes to terms.",
      body: "Renewal signed and on file. No changes to terms or rates. Effective 1/1. Have a great holiday season.",
      sentiment: "pos", topics: ["renewal"] },
    { subject: "Lane volume update — slight uptick in March",
      summary: "Volumes trending modestly above forecast for the quarter.",
      body: "FYI — March volumes are running ~6% above forecast on our top lanes. Nothing dramatic but wanted to flag in case it affects your capacity planning. Will share weekly going forward.",
      sentiment: "pos", topics: ["capacity"] },
    { subject: "Compliance update — annual insurance certs",
      summary: "Routine compliance request; needs current COI before May 15.",
      body: "Annual reminder — please send a current certificate of insurance to compliance@kraftheinz.com before May 15. Same template as last year. Thanks.",
      sentiment: "neu", topics: ["compliance"] },
  ],
};

// Call templates — only used when hasCallIntegration is true.
const CALL_TEMPLATES = {
  concerned: [
    { subject: "Service recovery call",
      summary: "Tense call covering missed tenders and the Mobile late delivery; agreed on a 30-day plan.",
      transcript: "Customer (Marc-Antoine): \"We can't keep doing this. The Mobile incident was avoidable.\"\nUs: \"Agreed. We're putting a dedicated dispatcher on the Southeast lanes starting Monday.\"\nCustomer: \"Fine. But if we see another miss in the next 30 days, we'll have to start brokering.\"\nUs: \"Understood. We'll send a written plan tomorrow with weekly check-ins.\"",
      sentiment: "neg", topics: ["service"] },
    { subject: "Rate review prep call",
      summary: "Procurement wanted to understand cost drivers behind the proposed increase.",
      transcript: "Sarah: \"Walk me through why the increase is 4.2 and not closer to 2.\"\nUs: \"Fuel up 11% YoY on the southeast lanes, plus driver wage inflation tracking 6%. Net we're absorbing about 1.5 points.\"\nSarah: \"OK. Send me the underlying data and I'll take it to my director.\"",
      sentiment: "neu", topics: ["pricing", "renewal"] },
    { subject: "Bid prep — July RFP scope",
      summary: "Customer walked through scope of the upcoming RFP; suggested aggressive pricing.",
      transcript: "Customer: \"You'll see 18 lanes in the bid. Six are net-new. We're expecting at least three bidders per lane.\"\nUs: \"Got it. We'll do scenario pricing for primary vs. backup. Anything we should know about the new lanes?\"\nCustomer: \"They feed our new DC. Volume's flexible early but locks in by Q4.\"",
      sentiment: "neu", topics: ["renewal", "competition"] },
  ],
  positive: [
    { subject: "Phoenix DC expansion call",
      summary: "Customer enthusiastic about giving us primary on the new Phoenix inbound lanes.",
      transcript: "James: \"You're our top performer on the Texas lanes — we'd love you to take Phoenix primary.\"\nUs: \"Thanks. We can commit on 4 of the 6 lanes immediately, the other 2 we'd want to phase in.\"\nJames: \"Works for me. Let's get a formal commitment doc by end of month.\"",
      sentiment: "pos", topics: ["expansion", "capacity"] },
    { subject: "Renewal kickoff",
      summary: "Both sides aligned on a 3-year renewal with modest escalators.",
      transcript: "Renee: \"Procurement is comfortable with a 3-year at 2.5% annual.\"\nUs: \"Great. We'd want acceptance commitment held at 85%. Any flexibility on the new origin add-ons?\"\nRenee: \"Yes — happy to bake those into the renewal so you don't have to bid them later.\"",
      sentiment: "pos", topics: ["renewal", "expansion"] },
    { subject: "Q1 scorecard review",
      summary: "Glowing review of Q1 service; brief discussion of expansion to West region.",
      transcript: "James: \"98.4% on-time, zero claims — that's the best we've seen.\"\nUs: \"Appreciate that. Want to talk about adding the West region lanes?\"\nJames: \"Yes. Send me a proposal — we can run it past procurement next week.\"",
      sentiment: "pos", topics: ["service", "expansion"] },
  ],
  mixed: [
    { subject: "Weekly check-in — service recovery",
      summary: "Standing weekly call; modest improvement noted, plan still on track.",
      transcript: "Dana: \"Acceptance is back up to 84%, still below floor but trending right.\"\nUs: \"We added two more drivers on the Midwest pool last week. Should see 87%+ this week.\"\nDana: \"Good. Same time next week.\"",
      sentiment: "neu", topics: ["service"] },
    { subject: "RFP debrief — Midwest bundle",
      summary: "Customer walked through how the bid was scored; we won 3 of 4 lanes.",
      transcript: "Dana: \"You won the Indianapolis, Columbus, and Detroit lanes. Lost the Chicago lane on price.\"\nUs: \"Thanks for the transparency. What was the spread on Chicago?\"\nDana: \"About 4% — Schneider came in aggressive.\"",
      sentiment: "neu", topics: ["renewal", "competition"] },
    { subject: "Atlanta expansion sounding",
      summary: "Exploratory discussion about bidding on Atlanta DC inbound.",
      transcript: "Howard: \"The Atlanta bundle is 12 lanes, ~140 loads/week. RFP opens in 6 weeks.\"\nUs: \"What's your incumbent situation?\"\nHoward: \"Two carriers split it. Both struggling on the southeast turns.\"",
      sentiment: "pos", topics: ["expansion"] },
  ],
};

const CUSTOMER_INSIGHTS = (() => {
  const out = { meta: { generatedAt: NOW_ISO, seed: 0xC057 }, byCustomer: {} };

  Object.entries(CUSTOMER_PROFILES).forEach(([cid, profile], custIdx) => {
    const rand = makeRand(0xC057 + custIdx * 1009);
    const contacts = CONTACTS[cid] || [];
    const interactions = [];

    const emailTpls = EMAIL_TEMPLATES[profile.bias] || EMAIL_TEMPLATES.stable;
    const callTpls = CALL_TEMPLATES[profile.bias] || CALL_TEMPLATES.mixed;

    // Final email count: profile.emailCount ± 2 (deterministic via rand).
    const emailCount = Math.max(6, profile.emailCount + intIn(rand, -2, 2));
    for (let i = 0; i < emailCount; i++) {
      const tpl = pick(rand, emailTpls);
      // Skew toward recent: square the uniform random so daysAgo concentrates near 0.
      const r = rand();
      const daysAgo = Math.floor(r * r * 120);
      const hourOffset = intIn(rand, 0, 23);
      const minuteOffset = intIn(rand, 0, 59);
      const ts = new Date(
        NOW_MS - daysAgo * DAY_MS - hourOffset * 60 * 60 * 1000 - minuteOffset * 60 * 1000
      ).toISOString();
      const direction = rand() < 0.45 ? "in" : "out";
      const contact = pick(rand, contacts);
      interactions.push({
        id: `${cid}-em-${i}`,
        customerId: cid,
        kind: "email",
        ts,
        direction,
        subject: tpl.subject,
        participants: direction === "in" ? [contact?.id || "customer"] : ["us", contact?.id || "customer"],
        summary: tpl.summary,
        body: tpl.body,
        sentiment: tpl.sentiment,
        topics: tpl.topics,
      });
    }

    if (profile.hasCallIntegration && profile.callCount > 0) {
      const callCount = Math.max(2, profile.callCount + intIn(rand, -1, 1));
      for (let i = 0; i < callCount; i++) {
        const tpl = pick(rand, callTpls);
        const r = rand();
        const daysAgo = Math.floor(r * r * 90);
        const hourOffset = intIn(rand, 9, 17);
        const minuteOffset = pick(rand, [0, 15, 30, 45]);
        const ts = new Date(
          NOW_MS - daysAgo * DAY_MS - hourOffset * 60 * 60 * 1000 - minuteOffset * 60 * 1000
        ).toISOString();
        const contact = pick(rand, contacts);
        interactions.push({
          id: `${cid}-call-${i}`,
          customerId: cid,
          kind: "call",
          ts,
          direction: "out",
          subject: tpl.subject,
          participants: ["us", contact?.id || "customer"],
          summary: tpl.summary,
          transcript: tpl.transcript,
          sentiment: tpl.sentiment,
          topics: tpl.topics,
          durationMin: intIn(rand, 18, 52),
        });
      }
    }

    interactions.sort((a, b) => (a.ts < b.ts ? 1 : -1));

    out.byCustomer[cid] = {
      hasCallIntegration: profile.hasCallIntegration,
      contacts,
      interactions,
    };
  });

  return out;
})();

export { CUSTOMER_INSIGHTS };

export function getCustomerInsights(customerId) {
  return CUSTOMER_INSIGHTS.byCustomer[customerId] || null;
}

export function lookupContact(customerId, contactId) {
  const block = CUSTOMER_INSIGHTS.byCustomer[customerId];
  if (!block) return null;
  if (contactId === "us") return { id: "us", name: "You", role: null };
  return block.contacts.find(c => c.id === contactId) || null;
}
