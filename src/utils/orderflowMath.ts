import type {
  FootprintLevel,
  ImbalanceRatio,
  OiBuildupTag,
  PriceStep,
  SessionVolumeProfile,
  TapeFilter,
  TapePrint,
  VolumeProfileBucket,
} from '../types/market';

/**
 * Snaps a raw price to the nearest NSE tick (0.05) cleanly without floating point drift.
 */
export function roundToTick(price: number, tickSize = 0.05): number {
  const inv = Math.round(1 / tickSize);
  return Math.round(price * inv) / inv;
}

/**
 * Quantizes any price to the downward-aligned bucket for a given price step (1pt, 2pt, 5pt).
 */
export function bucketPrice(price: number, step: PriceStep): number {
  return Math.floor(price / step) * step;
}

/**
 * Aggregates raw price-level volume into sorted FootprintLevels (high to low),
 * computes each bar's Point of Control (POC), and flags diagonal bid/ask imbalances.
 *
 * Diagonal imbalance definition (institutional standard):
 * - Ask Imbalance at level i (aggressive buying): askVol[i] >= ratio * bidVol[i - 1]
 *   where level (i - 1) is one price step LOWER than level i.
 * - Bid Imbalance at level i (aggressive selling): bidVol[i] >= ratio * askVol[i + 1]
 *   where level (i + 1) is one price step HIGHER than level i.
 */
export function buildFootprintLevels(
  rawLevels: Record<string, { bidVol: number; askVol: number }>,
  step: PriceStep,
  imbalanceRatioPct: ImbalanceRatio,
  minVolForImbalance = 25,
): { levels: FootprintLevel[]; pocPrice: number; maxLevelVol: number } {
  const aggregated = new Map<number, { bidVol: number; askVol: number }>();

  for (const [priceKey, vol] of Object.entries(rawLevels)) {
    const rawP = Number(priceKey);
    if (!Number.isFinite(rawP)) continue;
    const bp = bucketPrice(rawP, step);
    const existing = aggregated.get(bp);
    if (existing) {
      existing.bidVol += vol.bidVol;
      existing.askVol += vol.askVol;
    } else {
      aggregated.set(bp, { bidVol: vol.bidVol, askVol: vol.askVol });
    }
  }

  const sortedPrices = Array.from(aggregated.keys()).sort((a, b) => b - a);
  if (sortedPrices.length === 0) {
    return { levels: [], pocPrice: 0, maxLevelVol: 0 };
  }

  const ratio = imbalanceRatioPct / 100;
  let pocPrice = sortedPrices[0];
  let maxLevelVol = -1;

  const levels: FootprintLevel[] = sortedPrices.map((price) => {
    const curr = aggregated.get(price)!;
    const totalVol = curr.bidVol + curr.askVol;
    if (totalVol > maxLevelVol) {
      maxLevelVol = totalVol;
      pocPrice = price;
    }

    const lowerNeighbor = aggregated.get(price - step);
    const upperNeighbor = aggregated.get(price + step);

    const lowerBid = lowerNeighbor ? lowerNeighbor.bidVol : 0;
    const upperAsk = upperNeighbor ? upperNeighbor.askVol : 0;

    const askImbalance =
      lowerNeighbor !== undefined &&
      curr.askVol >= minVolForImbalance &&
      (lowerBid === 0 ? curr.askVol >= minVolForImbalance * 2 : curr.askVol >= lowerBid * ratio);

    const bidImbalance =
      upperNeighbor !== undefined &&
      curr.bidVol >= minVolForImbalance &&
      (upperAsk === 0 ? curr.bidVol >= minVolForImbalance * 2 : curr.bidVol >= upperAsk * ratio);

    return {
      price,
      bidVol: curr.bidVol,
      askVol: curr.askVol,
      totalVol,
      delta: curr.askVol - curr.bidVol,
      bidImbalance,
      askImbalance,
      isPoc: false,
    };
  });

  for (const lvl of levels) {
    if (lvl.price === pocPrice && maxLevelVol > 0) {
      lvl.isPoc = true;
    }
  }

  return { levels, pocPrice, maxLevelVol: Math.max(0, maxLevelVol) };
}

/**
 * Computes Session Volume Profile with POC, VAH (Value Area High), and VAL (Value Area Low)
 * using the standard 70% Value Area expansion algorithm outward from POC.
 */
export function computeSessionVolumeProfile(
  rawProfile: Map<number, { buyVol: number; sellVol: number }>,
  step: PriceStep,
  valueAreaPct = 0.7,
): SessionVolumeProfile {
  const bucketed = new Map<number, { buyVol: number; sellVol: number }>();

  for (const [price, vol] of rawProfile.entries()) {
    const bp = bucketPrice(price, step);
    const curr = bucketed.get(bp);
    if (curr) {
      curr.buyVol += vol.buyVol;
      curr.sellVol += vol.sellVol;
    } else {
      bucketed.set(bp, { buyVol: vol.buyVol, sellVol: vol.sellVol });
    }
  }

  // Sort ascending by price for value-area index math
  const ascPrices = Array.from(bucketed.keys()).sort((a, b) => a - b);
  if (ascPrices.length === 0) {
    return { buckets: [], poc: 0, vah: 0, val: 0, maxVol: 0, totalVol: 0 };
  }

  let totalVol = 0;
  let maxVol = -1;
  let pocIdx = 0;

  const ascBuckets: VolumeProfileBucket[] = ascPrices.map((price, idx) => {
    const v = bucketed.get(price)!;
    const tv = v.buyVol + v.sellVol;
    totalVol += tv;
    if (tv > maxVol) {
      maxVol = tv;
      pocIdx = idx;
    }
    return {
      price,
      buyVol: v.buyVol,
      sellVol: v.sellVol,
      totalVol: tv,
      isPoc: false,
      inValueArea: false,
    };
  });

  ascBuckets[pocIdx].isPoc = true;
  ascBuckets[pocIdx].inValueArea = true;

  const targetVol = totalVol * valueAreaPct;
  let accVol = ascBuckets[pocIdx].totalVol;
  let lowIdx = pocIdx;
  let highIdx = pocIdx;

  // Dual-step expansion from POC following institutional Market Profile rules
  while (accVol < targetVol && (lowIdx > 0 || highIdx < ascBuckets.length - 1)) {
    const upVol =
      (highIdx + 1 < ascBuckets.length ? ascBuckets[highIdx + 1].totalVol : 0) +
      (highIdx + 2 < ascBuckets.length ? ascBuckets[highIdx + 2].totalVol : 0);
    const downVol =
      (lowIdx - 1 >= 0 ? ascBuckets[lowIdx - 1].totalVol : 0) +
      (lowIdx - 2 >= 0 ? ascBuckets[lowIdx - 2].totalVol : 0);

    if (upVol >= downVol && highIdx < ascBuckets.length - 1) {
      const steps = Math.min(2, ascBuckets.length - 1 - highIdx);
      for (let s = 0; s < steps && accVol < targetVol; s++) {
        highIdx++;
        ascBuckets[highIdx].inValueArea = true;
        accVol += ascBuckets[highIdx].totalVol;
      }
    } else if (lowIdx > 0) {
      const steps = Math.min(2, lowIdx);
      for (let s = 0; s < steps && accVol < targetVol; s++) {
        lowIdx--;
        ascBuckets[lowIdx].inValueArea = true;
        accVol += ascBuckets[lowIdx].totalVol;
      }
    } else {
      break;
    }
  }

  return {
    buckets: ascBuckets,
    poc: ascBuckets[pocIdx].price,
    vah: ascBuckets[highIdx].price,
    val: ascBuckets[lowIdx].price,
    maxVol: Math.max(1, maxVol),
    totalVol,
  };
}

/**
 * Classifies NSE Futures OI buildup from session price change and OI change.
 */
export function classifyOiBuildup(priceChange: number, oiChange: number): OiBuildupTag {
  if (priceChange >= 0 && oiChange >= 0) return 'Long Buildup';
  if (priceChange >= 0 && oiChange < 0) return 'Short Covering';
  if (priceChange < 0 && oiChange >= 0) return 'Short Buildup';
  return 'Long Unwinding';
}

/**
 * Computes VWAP given cumulative price*volume and cumulative volume.
 */
export function computeVwap(cumPV: number, cumVol: number, fallbackPrice: number): number {
  if (cumVol <= 0) return fallbackPrice;
  return roundToTick(cumPV / cumVol, 0.05);
}

/**
 * Filters tape prints according to minimum quantity threshold.
 */
export function filterTapePrints(
  prints: TapePrint[],
  minQty: TapeFilter,
  limit = 80,
): TapePrint[] {
  if (minQty <= 0) {
    return prints.slice(0, limit);
  }
  const out: TapePrint[] = [];
  for (let i = 0; i < prints.length && out.length < limit; i++) {
    if (prints[i].qty >= minQty) {
      out.push(prints[i]);
    }
  }
  return out;
}

/**
 * Compact institutional formatting for volume / OI / delta numbers.
 */
export function formatCompactNumber(value: number, showSign = false): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : showSign && value > 0 ? '+' : '';
  if (abs >= 1_000_000) {
    return `${sign}${(abs / 1_000_000).toFixed(2)}M`;
  }
  if (abs >= 10_000) {
    return `${sign}${(abs / 1_000).toFixed(1)}K`;
  }
  if (abs >= 1_000) {
    return `${sign}${(abs / 1_000).toFixed(2)}K`;
  }
  return `${sign}${Math.round(abs).toLocaleString('en-IN')}`;
}

/**
 * Formats NIFTY futures price cleanly with 2 decimal places and comma separators.
 */
export function formatPrice(price: number): string {
  return price.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/**
 * Formats an epoch timestamp in IST (UTC+5:30).
 */
export function formatIstTime(timestamp: number, includeMs = false): string {
  const d = new Date(timestamp + 5.5 * 60 * 60 * 1000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  if (!includeMs) {
    return `${hh}:${mm}:${ss}`;
  }
  const ms = String(d.getUTCMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

export function formatBarTimeIst(timestamp: number): string {
  const d = new Date(timestamp + 5.5 * 60 * 60 * 1000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Computes a realistic NSE F&O session timestamp (in UTC epoch ms) such that
 * `barCount` bars of duration `barMs` all fall strictly inside NSE market hours
 * (09:15 IST to 15:30 IST). Never produces pre-market timestamps like 08:40 IST.
 */
export function computeNseSessionEndTime(
  referenceNowMs: number,
  barMs: number,
  barCount: number,
): number {
  const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
  const istNow = new Date(referenceNowMs + IST_OFFSET_MS);
  const year = istNow.getUTCFullYear();
  const month = istNow.getUTCMonth();
  const day = istNow.getUTCDate();

  const marketOpenUtc = Date.UTC(year, month, day, 9, 15, 0, 0) - IST_OFFSET_MS;
  const marketCloseUtc = Date.UTC(year, month, day, 15, 30, 0, 0) - IST_OFFSET_MS;

  const spanNeeded = (barCount - 1) * barMs;
  const earliestValidEnd = marketOpenUtc + spanNeeded + Math.min(barMs - 1000, 35_000);

  // If current IST clock already allows all bars >= 09:15 IST and <= 15:30 IST, use it;
  // otherwise anchor cleanly inside active mid-day NSE session (e.g. ~13:45 IST or earliestValidEnd).
  if (referenceNowMs >= earliestValidEnd && referenceNowMs <= marketCloseUtc - 60_000) {
    return referenceNowMs;
  }

  const middayAnchorUtc = Date.UTC(year, month, day, 13, 45, 18, 0) - IST_OFFSET_MS;
  return Math.min(
    marketCloseUtc - 120_000,
    Math.max(earliestValidEnd, middayAnchorUtc),
  );
}

