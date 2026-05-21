/* Customer Manager data — contracts, commitments, EDI tenders, compliance. */

export const CUSTOMER_DATA = (() => {
  // Seeded PRNG for deterministic generation
  let _s = 2024;
  const rand = () => { _s = (_s * 9301 + 49297) % 233280; return _s / 233280; };
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const int = (a, b) => a + Math.floor(rand() * (b - a + 1));

  const customers = [
    { name: "Walmart",        tier: "Strategic",   industry: "Retail" },
    { name: "Target",         tier: "Strategic",   industry: "Retail" },
    { name: "Home Depot",     tier: "Strategic",   industry: "Retail" },
    { name: "Kroger",         tier: "Strategic",   industry: "Grocery" },
    { name: "Costco",         tier: "Strategic",   industry: "Retail" },
    { name: "Lowe's",         tier: "Core",        industry: "Retail" },
    { name: "Amazon",         tier: "Strategic",   industry: "E-commerce" },
    { name: "PepsiCo",        tier: "Core",        industry: "CPG" },
    { name: "Coca-Cola",      tier: "Core",        industry: "CPG" },
    { name: "General Mills",  tier: "Core",        industry: "CPG" },
    { name: "Tyson Foods",    tier: "Core",        industry: "CPG" },
    { name: "Procter & Gamble",tier: "Core",       industry: "CPG" },
    { name: "Unilever",       tier: "Spot",        industry: "CPG" },
    { name: "Kraft Heinz",    tier: "Core",        industry: "CPG" },
    { name: "Hershey",        tier: "Spot",        industry: "CPG" },
    { name: "Best Buy",       tier: "Spot",        industry: "Retail" },
    { name: "IKEA",           tier: "Core",        industry: "Retail" },
    { name: "FedEx Supply",   tier: "Core",        industry: "Logistics" },
  ];

  // New-account classification seed. Customers listed here surface in the
  // Balance Manager's "needs review" prompt and contribute their pending
  // demand to a region/day cell only after the user marks them as
  // passive (load comes to us → bumps customerLoadsIncoming) or active
  // (we have to source it → bumps target). Region IDs match
  // network-data.js cell keys; dayIdx is 0..6.
  const UNCLASSIFIED_DEMAND = {
    "Hershey":      [ { regionId: "CHICAGO", dayIdx: 1, units: 8 }, { regionId: "OH", dayIdx: 2, units: 5 } ],
    "Best Buy":     [ { regionId: "TX-N",    dayIdx: 3, units: 10 } ],
    "IKEA":         [ { regionId: "NJ-S/PA-SE/DE", dayIdx: 0, units: 7 }, { regionId: "PA-C", dayIdx: 4, units: 6 } ],
    "FedEx Supply": [ { regionId: "FL",      dayIdx: 2, units: 12 }, { regionId: "GA-N", dayIdx: 5, units: 4 } ],
  };

  const regions = [
    "Nebraska Central","Chicago","Pennsylvania Central","Nebraska East",
    "West","South Jersey","Florida","Georgia North","Memphis","Ohio",
    "Texas North","California South",
  ];

  const shortName = (n) =>
    n.replace(/[^A-Za-z]/g, "").toUpperCase().slice(0, 7);

  const rows = [];
  let contractSeq = 1;
  customers.forEach((cust, ci) => {
    // 1-2 contracts per customer
    const nc = cust.tier === "Strategic" ? 2 : 1;
    for (let k = 0; k < nc; k++) {
      const sn = shortName(cust.name) + (nc > 1 ? (k === 0 ? "_1A" : "_1B") : "_1A");
      const code = "" + String(contractSeq).padStart(4, "0");
      contractSeq++;
      const isCommitted = cust.tier === "Spot"
        ? rand() > 0.5   // Spot customers mixed
        : rand() > 0.15; // Strategic/Core mostly committed
      const target = isCommitted ? [10,20,25,30,40,50,60][int(0,6)] : 0;
      const deliveredPct = isCommitted ? [0.15, 0.25, 0.40, 0.55, 0.70, 0.90, 1.00][int(0,6)] : 0;
      const delivered = isCommitted ? Math.round(target * deliveredPct) : 0;
      // EDI tenders waiting for acceptance
      const tenders = isCommitted
        ? (deliveredPct < 1 ? int(0, 24) : int(0, 3))
        : int(0, 4);
      // Lanes: 1-3 per contract
      const laneCount = int(1, 3);
      const lanes = [];
      for (let l = 0; l < laneCount; l++) {
        lanes.push({
          origin: pick(regions),
          destination: pick(regions.filter(r => true)),
          rate: int(1850, 3400),
          miles: int(280, 1600),
          weeklyVolume: int(3, 18),
        });
      }

      // Per-day commitment burn (last 14 days) — for compliance chart
      const burn = [];
      let acc = 0;
      for (let d = 0; d < 14; d++) {
        const per = isCommitted ? Math.max(0, int(0, Math.max(1, Math.round(target/14)))) : 0;
        acc += per;
        burn.push({ day: d, committed: per, cumulative: Math.min(acc, target) });
      }

      // On-time % and compliance
      const onTime = isCommitted ? 82 + Math.floor(rand() * 17) : 88 + Math.floor(rand() * 11);
      const daysLeft = int(2, 23);
      // Compliance rule:
      // - breach: committed & daysLeft < 7 & deliveredPct < 0.6
      // - at-risk: committed & daysLeft < 14 & deliveredPct < (daysLeft/30 + 0.3)
      // - on-track: otherwise
      let compliance = "on-track";
      if (isCommitted) {
        const expected = Math.min(1, (30 - daysLeft) / 30 + 0.15);
        if (daysLeft < 7 && deliveredPct < 0.6) compliance = "breach";
        else if (deliveredPct < expected - 0.15) compliance = "at-risk";
      }
      if (!isCommitted) compliance = "—";

      // EDI tender list
      const tenderList = [];
      for (let t = 0; t < tenders; t++) {
        const lane = lanes[t % lanes.length];
        tenderList.push({
          id: "T-" + (1000 + contractSeq*50 + t),
          origin: lane.origin,
          destination: lane.destination,
          pickupDay: int(0, 4), // 0=today
          rate: lane.rate + int(-150, 150),
          miles: lane.miles,
          weight: int(18000, 44000),
          equipment: rand() > 0.8 ? "Reefer" : "Dry Van",
          receivedMinsAgo: int(3, 180),
          matchScore: int(62, 98), // how well it fits the contract
        });
      }

      // Revenue MTD (rough)
      const avgRate = lanes.reduce((s, l) => s + l.rate, 0) / Math.max(1, lanes.length);
      const revenueMTD = Math.round(delivered * avgRate);

      // Recommendation: accept most/all/some
      const accepted = Math.min(tenders, isCommitted ? Math.max(1, Math.floor(tenders * 0.9)) : int(0, tenders));

      const pendingDemand = UNCLASSIFIED_DEMAND[cust.name] || [];
      const classification = pendingDemand.length > 0 ? "unclassified" : "passive";

      rows.push({
        id: sn,
        customerId: sn,
        customerName: cust.name,
        tier: cust.tier,
        industry: cust.industry,
        contractId: shortName(cust.name) + "_" + code,
        sourceType: isCommitted ? "Committed" : "Non-Committed",
        classification,
        pendingDemand,
        target,
        delivered,
        deliveredPct: target > 0 ? delivered / target : 0,
        tenders,
        recommendedAccept: accepted,
        lanes,
        burn,
        onTime,
        daysLeft,
        compliance,
        revenueMTD,
        tenderList,
        contractStart: "Oct 28, 2024",
        contractEnd: daysLeft > 0 ? `${daysLeft} day${daysLeft!==1?"s":""} left` : "Ended",
      });
    }
  });

  // Commitment progress timeline for the KPI sparkline.
  // X axis spans the full commitment cycle: 0 = start, 1 = end (deadline).
  // The actual line covers the burn window (~last 14 days) and stops at
  // `todayX` — the weighted-average position across active commitments.
  // The expected line is a simple 0→1 diagonal drawn by the chart itself,
  // representing the ideal linear pace from contract start to deadline.
  const WINDOW = 14;
  const CONTRACT_LIFE = 30;
  const cumActual = Array(WINDOW).fill(0);
  let weightedTodayNumerator = 0;
  let weightedTargetSum = 0;
  rows.forEach(r => {
    if (!r.target) return;
    const burnEnd = r.burn[WINDOW - 1].cumulative;
    const scale = burnEnd > 0 ? r.delivered / burnEnd : 0;
    for (let d = 0; d < WINDOW; d++) {
      cumActual[d] += r.burn[d].cumulative * scale;
    }
    weightedTodayNumerator += (CONTRACT_LIFE - r.daysLeft) * r.target;
    weightedTargetSum += r.target;
  });
  const todayX = weightedTargetSum > 0
    ? weightedTodayNumerator / (CONTRACT_LIFE * weightedTargetSum)
    : 0;
  const totalTargetLocal    = rows.reduce((s, r) => s + r.target, 0);
  const totalDeliveredLocal = rows.reduce((s, r) => s + r.delivered, 0);
  const progressPoints = [];
  for (let d = 0; d < WINDOW; d++) {
    const x = Math.max(0, todayX - (WINDOW - 1 - d) / CONTRACT_LIFE);
    const y = totalTargetLocal > 0 ? cumActual[d] / totalTargetLocal : 0;
    progressPoints.push({ x, y });
  }
  if (totalTargetLocal > 0) {
    progressPoints[WINDOW - 1] = { x: todayX, y: totalDeliveredLocal / totalTargetLocal };
  }
  const progressTimeline = { points: progressPoints, todayX };

  // Aggregate meta
  const meta = {
    windowLabel: "Feb 3 – Feb 9, 2025",
    totalContracts: rows.length,
    committedContracts: rows.filter(r => r.sourceType === "Committed").length,
    activeTenders: rows.reduce((s, r) => s + r.tenders, 0),
    atRiskContracts: rows.filter(r => r.compliance === "at-risk" || r.compliance === "breach").length,
    breachContracts: rows.filter(r => r.compliance === "breach").length,
    totalTarget: rows.reduce((s, r) => s + r.target, 0),
    totalDelivered: rows.reduce((s, r) => s + r.delivered, 0),
    totalRevenueMTD: rows.reduce((s, r) => s + r.revenueMTD, 0),
    progressTimeline,
    solvedAt: "2025-01-26T01:00:00-05:00",
    unclassifiedCount: rows.filter(r => r.classification === "unclassified").length,
  };

  return { rows, meta };
})();
