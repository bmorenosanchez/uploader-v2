// Mock commitment / contract data — drives the Commitment Manager screen.
// Shape:
//   contract → header-level fields (id, dates, totals, can-broker, can-reschedule)
//             → operational fields (contractType, internalSource, canReallocate,
//               equipmentType, percentAcceptanceRequired) — strategy fields used
//               for health classification + downstream pricing/CSR decisions
//             → provenance (source, createdAt, lastReviewedAt) — strategy:
//               freshness + auditability
//             → lanes[] with origin/dest/facility/rate/progress
//
// Numbers are seeded to produce a realistic mix of health states so the
// list view's Health column renders meaningfully. Mix (today = 2026-05-16):
//   ~4 expired, ~4 expiring-soon, ~6 at-risk (5 missing required fields, 1
//   stale review), ~3 underperforming, ~4 healthy.

const NOW_ISO = "2026-05-16T09:42:00Z";

export const COMMITMENT_DATA = {
  meta: {
    updated: "Apr 24, 2026 · 09:42 ET",
    totalCustomers: 5,
    totalContracts: 31,
    totalCommittedVolume: 4271,
  },
  customers: [
    { id: "KIMKTN",  name: "Kimberly-Clark · Knoxville",   color: "blue"   },
    { id: "WALMART", name: "Walmart Inc.",                  color: "indigo" },
    { id: "TARGET",  name: "Target Corporation",            color: "red"    },
    { id: "KRAFTHE", name: "Kraft Heinz",                   color: "orange" },
    { id: "COSTCO",  name: "Costco Wholesale",              color: "green"  },
  ],
  contracts: [
    // ── KIMKTN_01–04: EXPIRED (endDate before today 2026-05-16) ──
    {
      customerId: "KIMKTN", contractId: "KIMKTN_01",
      startDate: "03/23/25", endDate: "03/14/26",
      totalLanes: 1, totalCommittedVolume: 2, volFrequency: "BY-WEEK",
      canBroker: false, canReschedule: false,
      contractType: "CONTRACT", internalSource: "ASSET", canReallocate: false,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 80,
      source: "seed", createdAt: "2025-03-23T00:00:00Z", lastReviewedAt: "2026-02-10T00:00:00Z",
      progress: { delivered: 13, target: 37 },
      lanes: [
        { origin: "Fort Wayne, IN", originRegion: "Mid-Atlantic", dest: "Neenah, WI", destRegion: "Great Lakes", facilityId: "N/A", committedVol: 2, volFrequency: "BY-WEEK", committedRate: 645.00, fuelSurcharge: null, delivered: 13, target: 2 },
      ],
    },
    {
      customerId: "KIMKTN", contractId: "KIMKTN_02",
      startDate: "03/23/25", endDate: "03/14/26",
      totalLanes: 1, totalCommittedVolume: 4, volFrequency: "BY-WEEK",
      canBroker: false, canReschedule: false,
      contractType: "CONTRACT", internalSource: "ASSET", canReallocate: false,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 80,
      source: "seed", createdAt: "2025-03-23T00:00:00Z", lastReviewedAt: "2026-01-20T00:00:00Z",
      progress: { delivered: 0, target: 0 },
      lanes: [{ origin: "Knoxville, TN", originRegion: "Southeast", dest: "Memphis, TN", destRegion: "Southeast", facilityId: "KNX-12", committedVol: 4, volFrequency: "BY-WEEK", committedRate: 580.00, fuelSurcharge: 0.42, delivered: 0, target: 4 }],
    },
    {
      customerId: "KIMKTN", contractId: "KIMKTN_03",
      startDate: "03/23/25", endDate: "03/14/26",
      totalLanes: 1, totalCommittedVolume: 5, volFrequency: "BY-WEEK",
      canBroker: false, canReschedule: false,
      contractType: "CONTRACT", internalSource: "ASSET", canReallocate: false,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 80,
      source: "seed", createdAt: "2025-03-23T00:00:00Z", lastReviewedAt: "2026-02-28T00:00:00Z",
      progress: { delivered: 3, target: 148 },
      lanes: [{ origin: "Mobile, AL", originRegion: "Southeast", dest: "Atlanta, GA", destRegion: "Southeast", facilityId: "MOB-04", committedVol: 5, volFrequency: "BY-WEEK", committedRate: 720.00, fuelSurcharge: 0.38, delivered: 3, target: 148 }],
    },
    {
      customerId: "KIMKTN", contractId: "KIMKTN_04",
      startDate: "03/23/25", endDate: "03/14/26",
      totalLanes: 1, totalCommittedVolume: 4, volFrequency: "BY-WEEK",
      canBroker: false, canReschedule: false,
      contractType: "CONTRACT", internalSource: "ASSET", canReallocate: false,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 80,
      source: "seed", createdAt: "2025-03-23T00:00:00Z", lastReviewedAt: "2026-03-01T00:00:00Z",
      progress: { delivered: 0, target: 0 },
      lanes: [{ origin: "Charlotte, NC", originRegion: "Southeast", dest: "Richmond, VA", destRegion: "Mid-Atlantic", facilityId: "CHR-09", committedVol: 4, volFrequency: "BY-WEEK", committedRate: 612.50, fuelSurcharge: null, delivered: 0, target: 4 }],
    },

    // ── KIMKTN_05–08: EXPIRING SOON (endDate within 30 days of today) ──
    {
      customerId: "KIMKTN", contractId: "KIMKTN_05",
      startDate: "03/23/25", endDate: "06/10/26",
      totalLanes: 1, totalCommittedVolume: 3, volFrequency: "BY-WEEK",
      canBroker: false, canReschedule: false,
      contractType: "CONTRACT", internalSource: "ASSET", canReallocate: false,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 80,
      source: "seed", createdAt: "2025-03-23T00:00:00Z", lastReviewedAt: "2026-04-15T00:00:00Z",
      progress: { delivered: 0, target: 0 },
      lanes: [{ origin: "Indianapolis, IN", originRegion: "Mid-Atlantic", dest: "Cincinnati, OH", destRegion: "Great Lakes", facilityId: "IND-21", committedVol: 3, volFrequency: "BY-WEEK", committedRate: 525.00, fuelSurcharge: 0.40, delivered: 0, target: 3 }],
    },
    {
      customerId: "KIMKTN", contractId: "KIMKTN_06",
      startDate: "03/23/25", endDate: "06/01/26",
      totalLanes: 1, totalCommittedVolume: 26, volFrequency: "BY-WEEK",
      canBroker: false, canReschedule: false,
      contractType: "CONTRACT", internalSource: "ASSET", canReallocate: false,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 80,
      source: "seed", createdAt: "2025-03-23T00:00:00Z", lastReviewedAt: "2026-05-01T00:00:00Z",
      progress: { delivered: 334, target: 877 },
      lanes: [{ origin: "Knoxville, TN", originRegion: "Southeast", dest: "Chicago, IL", destRegion: "Great Lakes", facilityId: "KNX-44", committedVol: 26, volFrequency: "BY-WEEK", committedRate: 1820.00, fuelSurcharge: 0.45, delivered: 334, target: 877 }],
    },
    {
      customerId: "KIMKTN", contractId: "KIMKTN_07",
      startDate: "03/23/25", endDate: "06/12/26",
      totalLanes: 1, totalCommittedVolume: 7, volFrequency: "BY-WEEK",
      canBroker: false, canReschedule: false,
      contractType: "CONTRACT", internalSource: "ASSET", canReallocate: false,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 80,
      source: "seed", createdAt: "2025-03-23T00:00:00Z", lastReviewedAt: "2026-04-22T00:00:00Z",
      progress: { delivered: 42, target: 242 },
      lanes: [{ origin: "Lincoln, NE", originRegion: "Central Plains", dest: "Des Moines, IA", destRegion: "Central Plains", facilityId: "LNK-02", committedVol: 7, volFrequency: "BY-WEEK", committedRate: 488.00, fuelSurcharge: 0.36, delivered: 42, target: 242 }],
    },
    {
      customerId: "KIMKTN", contractId: "KIMKTN_08",
      startDate: "03/23/25", endDate: "05/30/26",
      totalLanes: 1, totalCommittedVolume: 1, volFrequency: "BY-WEEK",
      canBroker: false, canReschedule: false,
      contractType: "CONTRACT", internalSource: "ASSET", canReallocate: false,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 80,
      source: "seed", createdAt: "2025-03-23T00:00:00Z", lastReviewedAt: "2026-04-30T00:00:00Z",
      progress: { delivered: 0, target: 0 },
      lanes: [{ origin: "Tampa, FL", originRegion: "Southeast", dest: "Miami, FL", destRegion: "Southeast", facilityId: "TPA-31", committedVol: 1, volFrequency: "BY-WEEK", committedRate: 410.00, fuelSurcharge: null, delivered: 0, target: 1 }],
    },

    // ── KIMKTN_09–13: AT-RISK (missing required strategy fields) ──
    // Five contracts missing internalSource and/or canReallocate. These are
    // the kind of incomplete records the strategy doc says we must surface
    // before they impact downstream decisions.
    {
      customerId: "KIMKTN", contractId: "KIMKTN_09",
      startDate: "03/23/25", endDate: "09/30/26",
      totalLanes: 1, totalCommittedVolume: 27, volFrequency: "BY-WEEK",
      canBroker: false, canReschedule: false,
      contractType: "CONTRACT", internalSource: null, canReallocate: false,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 80,
      source: "seed", createdAt: "2025-03-23T00:00:00Z", lastReviewedAt: "2026-03-15T00:00:00Z",
      progress: { delivered: 214, target: 939 },
      lanes: [{ origin: "Dallas, TX", originRegion: "South Central", dest: "Houston, TX", destRegion: "South Central", facilityId: "DFW-77", committedVol: 27, volFrequency: "BY-WEEK", committedRate: 925.00, fuelSurcharge: 0.42, delivered: 214, target: 939 }],
    },
    {
      customerId: "KIMKTN", contractId: "KIMKTN_10",
      startDate: "03/23/25", endDate: "09/30/26",
      totalLanes: 1, totalCommittedVolume: 1, volFrequency: "BY-WEEK",
      canBroker: false, canReschedule: false,
      contractType: "CONTRACT", internalSource: null, canReallocate: false,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 80,
      source: "seed", createdAt: "2025-03-23T00:00:00Z", lastReviewedAt: "2026-04-01T00:00:00Z",
      progress: { delivered: 0, target: 0 },
      lanes: [{ origin: "Seattle, WA", originRegion: "Pacific", dest: "Portland, OR", destRegion: "Pacific", facilityId: "SEA-15", committedVol: 1, volFrequency: "BY-WEEK", committedRate: 715.00, fuelSurcharge: 0.51, delivered: 0, target: 1 }],
    },
    {
      customerId: "KIMKTN", contractId: "KIMKTN_11",
      startDate: "03/23/25", endDate: "09/30/26",
      totalLanes: 1, totalCommittedVolume: 1, volFrequency: "BY-WEEK",
      canBroker: false, canReschedule: false,
      contractType: "CONTRACT", internalSource: "ASSET", canReallocate: null,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 80,
      source: "seed", createdAt: "2025-03-23T00:00:00Z", lastReviewedAt: "2026-04-05T00:00:00Z",
      progress: { delivered: 0, target: 0 },
      lanes: [{ origin: "Salt Lake City, UT", originRegion: "Mountain", dest: "Denver, CO", destRegion: "Mountain", facilityId: "SLC-08", committedVol: 1, volFrequency: "BY-WEEK", committedRate: 880.00, fuelSurcharge: null, delivered: 0, target: 1 }],
    },
    {
      customerId: "KIMKTN", contractId: "KIMKTN_12",
      startDate: "03/23/25", endDate: "09/30/26",
      totalLanes: 1, totalCommittedVolume: 1, volFrequency: "BY-WEEK",
      canBroker: false, canReschedule: false,
      contractType: "CONTRACT", internalSource: "ASSET", canReallocate: null,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 80,
      source: "seed", createdAt: "2025-03-23T00:00:00Z", lastReviewedAt: "2026-03-30T00:00:00Z",
      progress: { delivered: 0, target: 0 },
      lanes: [{ origin: "Phoenix, AZ", originRegion: "Mountain", dest: "Tucson, AZ", destRegion: "Mountain", facilityId: "PHX-19", committedVol: 1, volFrequency: "BY-WEEK", committedRate: 295.00, fuelSurcharge: 0.32, delivered: 0, target: 1 }],
    },
    {
      customerId: "KIMKTN", contractId: "KIMKTN_13",
      startDate: "03/23/25", endDate: "09/30/26",
      totalLanes: 1, totalCommittedVolume: 1, volFrequency: "BY-WEEK",
      canBroker: false, canReschedule: false,
      contractType: "CONTRACT", internalSource: null, canReallocate: null,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 80,
      source: "seed", createdAt: "2025-03-23T00:00:00Z", lastReviewedAt: "2026-04-12T00:00:00Z",
      progress: { delivered: 3, target: 30 },
      lanes: [{ origin: "Boston, MA", originRegion: "Northeast", dest: "Albany, NY", destRegion: "Northeast", facilityId: "BOS-22", committedVol: 1, volFrequency: "BY-WEEK", committedRate: 540.00, fuelSurcharge: 0.46, delivered: 3, target: 30 }],
    },

    // ── KIMKTN_14: AT-RISK (stale — lastReviewedAt > 180 days ago) ──
    // Required fields present but the record hasn't been reviewed in ~9 months.
    {
      customerId: "KIMKTN", contractId: "KIMKTN_14",
      startDate: "03/23/25", endDate: "09/30/26",
      totalLanes: 1, totalCommittedVolume: 1, volFrequency: "BY-WEEK",
      canBroker: false, canReschedule: false,
      contractType: "CONTRACT", internalSource: "ASSET", canReallocate: false,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 80,
      source: "seed", createdAt: "2025-03-23T00:00:00Z", lastReviewedAt: "2025-08-01T00:00:00Z",
      progress: { delivered: 0, target: 0 },
      lanes: [{ origin: "Cleveland, OH", originRegion: "Great Lakes", dest: "Pittsburgh, PA", destRegion: "Mid-Atlantic", facilityId: "CLE-17", committedVol: 1, volFrequency: "BY-WEEK", committedRate: 470.00, fuelSurcharge: null, delivered: 0, target: 1 }],
    },

    // ── KIMKTN_15–16: UNDERPERFORMING (delivery < required acceptance %) ──
    {
      customerId: "KIMKTN", contractId: "KIMKTN_15",
      startDate: "03/23/25", endDate: "09/30/26",
      totalLanes: 1, totalCommittedVolume: 1, volFrequency: "BY-WEEK",
      canBroker: false, canReschedule: false,
      contractType: "CONTRACT", internalSource: "ASSET", canReallocate: false,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 80,
      source: "seed", createdAt: "2025-03-23T00:00:00Z", lastReviewedAt: "2026-04-18T00:00:00Z",
      progress: { delivered: 2, target: 50 },
      lanes: [{ origin: "Las Vegas, NV", originRegion: "Pacific", dest: "Los Angeles, CA", destRegion: "Pacific", facilityId: "LAS-03", committedVol: 1, volFrequency: "BY-WEEK", committedRate: 615.00, fuelSurcharge: 0.49, delivered: 2, target: 50 }],
    },
    {
      customerId: "KIMKTN", contractId: "KIMKTN_16",
      startDate: "03/23/25", endDate: "09/30/26",
      totalLanes: 1, totalCommittedVolume: 2, volFrequency: "BY-WEEK",
      canBroker: false, canReschedule: false,
      contractType: "CONTRACT", internalSource: "ASSET", canReallocate: false,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 75,
      source: "seed", createdAt: "2025-03-23T00:00:00Z", lastReviewedAt: "2026-04-25T00:00:00Z",
      progress: { delivered: 3, target: 60 },
      lanes: [{ origin: "Minneapolis, MN", originRegion: "Central Plains", dest: "Milwaukee, WI", destRegion: "Great Lakes", facilityId: "MSP-11", committedVol: 2, volFrequency: "BY-WEEK", committedRate: 522.00, fuelSurcharge: null, delivered: 0, target: 2 }],
    },

    // ── WALMART — strategic multi-lane brokerage ──
    {
      customerId: "WALMART", contractId: "WALMART_0001",
      startDate: "01/06/26", endDate: "12/31/26",
      totalLanes: 4, totalCommittedVolume: 120, volFrequency: "WEEKLY",
      canBroker: true, canReschedule: true,
      contractType: "AWARD", internalSource: "BROKERAGE", canReallocate: true,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 85,
      source: "seed", createdAt: "2026-01-06T00:00:00Z", lastReviewedAt: "2026-05-02T00:00:00Z",
      progress: { delivered: 894, target: 1240 },
      lanes: [
        { origin: "Bentonville, AR", originRegion: "South Central", dest: "Chicago, IL", destRegion: "Great Lakes", facilityId: "WMT-DC1", committedVol: 35, volFrequency: "WEEKLY", committedRate: 2800.00, fuelSurcharge: 0.45, delivered: 312, target: 380 },
        { origin: "Bentonville, AR", originRegion: "South Central", dest: "Pennsylvania Central", destRegion: "Mid-Atlantic", facilityId: "WMT-DC1", committedVol: 28, volFrequency: "WEEKLY", committedRate: 3015.00, fuelSurcharge: 0.45, delivered: 228, target: 305 },
        { origin: "Houston, TX", originRegion: "South Central", dest: "Atlanta, GA", destRegion: "Southeast", facilityId: "WMT-DC4", committedVol: 32, volFrequency: "WEEKLY", committedRate: 1980.00, fuelSurcharge: 0.41, delivered: 240, target: 348 },
        { origin: "Los Angeles, CA", originRegion: "Pacific", dest: "Phoenix, AZ", destRegion: "Mountain", facilityId: "WMT-DC7", committedVol: 25, volFrequency: "WEEKLY", committedRate: 1450.00, fuelSurcharge: 0.40, delivered: 114, target: 207 },
      ],
    },
    {
      customerId: "WALMART", contractId: "WALMART_0002",
      startDate: "02/01/26", endDate: "01/31/27",
      totalLanes: 2, totalCommittedVolume: 48, volFrequency: "WEEKLY",
      canBroker: true, canReschedule: false,
      contractType: "AWARD", internalSource: "BROKERAGE", canReallocate: true,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 70,
      source: "seed", createdAt: "2026-02-01T00:00:00Z", lastReviewedAt: "2026-05-10T00:00:00Z",
      progress: { delivered: 142, target: 192 },
      lanes: [
        { origin: "Phoenix, AZ", originRegion: "Mountain", dest: "Tucson, AZ", destRegion: "Mountain", facilityId: "WMT-DC9", committedVol: 24, volFrequency: "WEEKLY", committedRate: 380.00, fuelSurcharge: 0.32, delivered: 86, target: 96 },
        { origin: "Memphis, TN", originRegion: "Southeast", dest: "Nashville, TN", destRegion: "Southeast", facilityId: "WMT-DC11", committedVol: 24, volFrequency: "WEEKLY", committedRate: 410.00, fuelSurcharge: 0.34, delivered: 56, target: 96 },
      ],
    },

    // ── TARGET — committed, asset-served ──
    {
      customerId: "TARGET", contractId: "TARGET_0003",
      startDate: "01/01/26", endDate: "12/31/26",
      totalLanes: 3, totalCommittedVolume: 65, volFrequency: "WEEKLY",
      canBroker: false, canReschedule: true,
      contractType: "AWARD", internalSource: "ASSET", canReallocate: false,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 45,
      source: "seed", createdAt: "2026-01-01T00:00:00Z", lastReviewedAt: "2026-04-28T00:00:00Z",
      progress: { delivered: 421, target: 845 },
      lanes: [
        { origin: "Minneapolis, MN", originRegion: "Central Plains", dest: "Chicago, IL", destRegion: "Great Lakes", facilityId: "TGT-DC1", committedVol: 22, volFrequency: "WEEKLY", committedRate: 1320.00, fuelSurcharge: 0.42, delivered: 168, target: 286 },
        { origin: "Pueblo, CO", originRegion: "Mountain", dest: "Salt Lake City, UT", destRegion: "Mountain", facilityId: "TGT-DC3", committedVol: 18, volFrequency: "WEEKLY", committedRate: 1210.00, fuelSurcharge: 0.44, delivered: 110, target: 234 },
        { origin: "Newark, NJ", originRegion: "Northeast", dest: "Boston, MA", destRegion: "Northeast", facilityId: "TGT-DC5", committedVol: 25, volFrequency: "WEEKLY", committedRate: 880.00, fuelSurcharge: 0.46, delivered: 143, target: 325 },
      ],
    },

    // ── KRAFTHE — refrigerated commitments ──
    {
      customerId: "KRAFTHE", contractId: "KRAFTHE_0020",
      startDate: "01/01/26", endDate: "12/31/26",
      totalLanes: 2, totalCommittedVolume: 40, volFrequency: "WEEKLY",
      canBroker: true, canReschedule: false,
      contractType: "CONTRACT", internalSource: "BROKERAGE", canReallocate: true,
      equipmentType: "REEFER", percentAcceptanceRequired: 35,
      source: "seed", createdAt: "2026-01-01T00:00:00Z", lastReviewedAt: "2026-05-05T00:00:00Z",
      progress: { delivered: 198, target: 520 },
      lanes: [
        { origin: "South Jersey", originRegion: "Mid-Atlantic", dest: "California South", destRegion: "Pacific", facilityId: "KH-EAST", committedVol: 20, volFrequency: "WEEKLY", committedRate: 4220.00, fuelSurcharge: 0.55, delivered: 96, target: 260 },
        { origin: "Florida", originRegion: "Southeast", dest: "Ohio", destRegion: "Great Lakes", facilityId: "KH-FL1", committedVol: 20, volFrequency: "WEEKLY", committedRate: 2870.00, fuelSurcharge: 0.49, delivered: 102, target: 260 },
      ],
    },

    // ── New starts — within next 30 days (today 2026-05-16) ──
    // These demo the "Coming · next 30 days" bucket in the Command Center.
    {
      customerId: "KIMKTN", contractId: "KIMKTN_17",
      startDate: "05/28/26", endDate: "05/27/27",
      totalLanes: 1, totalCommittedVolume: 6, volFrequency: "BY-WEEK",
      canBroker: false, canReschedule: true,
      contractType: "AWARD", internalSource: "ASSET", canReallocate: true,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 80,
      source: "seed", createdAt: "2026-05-10T00:00:00Z", lastReviewedAt: "2026-05-10T00:00:00Z",
      progress: { delivered: 0, target: 0 },
      lanes: [{ origin: "Knoxville, TN", originRegion: "Southeast", dest: "Atlanta, GA", destRegion: "Southeast", facilityId: "KNX-08", committedVol: 6, volFrequency: "BY-WEEK", committedRate: 1450.00, fuelSurcharge: 0.42, delivered: 0, target: 0 }],
    },
    {
      customerId: "TARGET", contractId: "TARGET_0004",
      startDate: "06/05/26", endDate: "06/04/27",
      totalLanes: 2, totalCommittedVolume: 32, volFrequency: "WEEKLY",
      canBroker: true, canReschedule: true,
      contractType: "AWARD", internalSource: "BROKERAGE", canReallocate: true,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 75,
      source: "seed", createdAt: "2026-05-08T00:00:00Z", lastReviewedAt: "2026-05-08T00:00:00Z",
      progress: { delivered: 0, target: 0 },
      lanes: [
        { origin: "Minneapolis, MN", originRegion: "Central Plains", dest: "Milwaukee, WI", destRegion: "Great Lakes", facilityId: "TGT-DC2", committedVol: 16, volFrequency: "WEEKLY", committedRate: 990.00, fuelSurcharge: 0.40, delivered: 0, target: 0 },
        { origin: "Pueblo, CO", originRegion: "Mountain", dest: "Phoenix, AZ", destRegion: "Mountain", facilityId: "TGT-DC4", committedVol: 16, volFrequency: "WEEKLY", committedRate: 1340.00, fuelSurcharge: 0.43, delivered: 0, target: 0 },
      ],
    },

    // ── COSTCO — committed strategic ──
    {
      customerId: "COSTCO", contractId: "COSTCO_0009",
      startDate: "12/15/25", endDate: "12/14/26",
      totalLanes: 2, totalCommittedVolume: 35, volFrequency: "WEEKLY",
      canBroker: false, canReschedule: false,
      contractType: "CONTRACT", internalSource: "ASSET", canReallocate: false,
      equipmentType: "DRY VAN", percentAcceptanceRequired: 50,
      source: "seed", createdAt: "2025-12-15T00:00:00Z", lastReviewedAt: "2026-05-04T00:00:00Z",
      progress: { delivered: 245, target: 455 },
      lanes: [
        { origin: "Texas North", originRegion: "South Central", dest: "Ohio", destRegion: "Great Lakes", facilityId: "CSCO-TX", committedVol: 18, volFrequency: "WEEKLY", committedRate: 2289.00, fuelSurcharge: 0.45, delivered: 132, target: 234 },
        { origin: "West", originRegion: "Pacific", dest: "Chicago, IL", destRegion: "Great Lakes", facilityId: "CSCO-WST", committedVol: 17, volFrequency: "WEEKLY", committedRate: 3128.00, fuelSurcharge: 0.52, delivered: 113, target: 221 },
      ],
    },
  ],
};
