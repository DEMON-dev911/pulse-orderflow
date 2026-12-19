import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bucketPrice,
  buildFootprintLevels,
  classifyOiBuildup,
  computeNseSessionEndTime,
  computeSessionVolumeProfile,
  computeVwap,
  filterTapePrints,
  formatBarTimeIst,
  formatCompactNumber,
  roundToTick,
} from './orderflowMath';
import type { TapePrint } from '../types/market';

test('roundToTick snaps cleanly to 0.05 NSE tick size', () => {
  assert.equal(roundToTick(24501.03, 0.05), 24501.05);
  assert.equal(roundToTick(24501.02, 0.05), 24501.0);
  assert.equal(roundToTick(24500.075, 0.05), 24500.1);
});

test('bucketPrice groups prices cleanly by 1pt, 2pt, and 5pt steps', () => {
  assert.equal(bucketPrice(24503.85, 1), 24503);
  assert.equal(bucketPrice(24503.85, 2), 24502);
  assert.equal(bucketPrice(24504.95, 5), 24500);
  assert.equal(bucketPrice(24505.0, 5), 24505);
});

test('buildFootprintLevels detects POC and 300% diagonal imbalances', () => {
  const rawLevels = {
    '24502': { bidVol: 100, askVol: 900 }, // ask 900 vs lower bid (24501) 200 => 4.5x >= 3.0x => askImbalance = true
    '24501': { bidVol: 200, askVol: 300 }, // total 500
    '24500': { bidVol: 1200, askVol: 150 }, // total 1350 (POC), bid 1200 vs upper ask (24501) 300 => 4.0x >= 3.0x => bidImbalance = true
  };

  const { levels, pocPrice, maxLevelVol } = buildFootprintLevels(rawLevels, 1, 300);

  assert.equal(pocPrice, 24500);
  assert.equal(maxLevelVol, 1350);
  assert.equal(levels.length, 3);

  const lvl24502 = levels.find((l) => l.price === 24502)!;
  const lvl24501 = levels.find((l) => l.price === 24501)!;
  const lvl24500 = levels.find((l) => l.price === 24500)!;

  assert.equal(lvl24502.askImbalance, true);
  assert.equal(lvl24502.bidImbalance, false);
  assert.equal(lvl24501.isPoc, false);
  assert.equal(lvl24500.isPoc, true);
  assert.equal(lvl24500.bidImbalance, true);
  assert.equal(lvl24500.delta, -1050);
});

test('computeSessionVolumeProfile identifies POC, VAH, and VAL accurately', () => {
  const raw = new Map<number, { buyVol: number; sellVol: number }>([
    [24500, { buyVol: 100, sellVol: 100 }], // 200
    [24501, { buyVol: 300, sellVol: 200 }], // 500
    [24502, { buyVol: 800, sellVol: 700 }], // 1500 (POC)
    [24503, { buyVol: 450, sellVol: 350 }], // 800
    [24504, { buyVol: 150, sellVol: 50 }],  // 200
  ]);
  // Total = 3200, 70% = 2240. POC (1500) + 24503 (800) = 2300 >= 2240.
  const profile = computeSessionVolumeProfile(raw, 1, 0.7);
  assert.equal(profile.poc, 24502);
  assert.equal(profile.totalVol, 3200);
  assert.ok(profile.vah >= profile.poc);
  assert.ok(profile.val <= profile.poc);
  assert.equal(profile.buckets.filter((b) => b.isPoc).length, 1);
});

test('classifyOiBuildup maps all four NSE F&O buildup regimes', () => {
  assert.equal(classifyOiBuildup(12.5, 45000), 'Long Buildup');
  assert.equal(classifyOiBuildup(8.0, -20000), 'Short Covering');
  assert.equal(classifyOiBuildup(-15.0, 62000), 'Short Buildup');
  assert.equal(classifyOiBuildup(-9.5, -31000), 'Long Unwinding');
});

test('computeVwap handles normal volume and zero-volume fallback', () => {
  assert.equal(computeVwap(24500 * 100 + 24510 * 100, 200, 24500), 24505);
  assert.equal(computeVwap(0, 0, 24512.35), 24512.35);
});

test('filterTapePrints isolates institutional sweep thresholds accurately', () => {
  const sample: TapePrint[] = [
    { id: 1, price: 24500, qty: 75, side: 'BUY', timestamp: 1, isSweep: false },
    { id: 2, price: 24501, qty: 300, side: 'SELL', timestamp: 2, isSweep: false },
    { id: 3, price: 24502, qty: 600, side: 'BUY', timestamp: 3, isSweep: true },
    { id: 4, price: 24503, qty: 1200, side: 'SELL', timestamp: 4, isSweep: true },
  ];

  assert.equal(filterTapePrints(sample, 0).length, 4);
  assert.equal(filterTapePrints(sample, 250).length, 3);
  assert.equal(filterTapePrints(sample, 500).length, 2);
  assert.equal(filterTapePrints(sample, 1000).length, 1);
  assert.equal(filterTapePrints(sample, 1000)[0].qty, 1200);
});

test('formatCompactNumber formats K and M cleanly with optional sign', () => {
  assert.equal(formatCompactNumber(14500, true), '+14.5K');
  assert.equal(formatCompactNumber(-2_480_000, true), '-2.48M');
  assert.equal(formatCompactNumber(750), '750');
});

test('computeNseSessionEndTime guarantees all bars start at or after 09:15 IST', () => {
  // Simulate an early-morning IST timestamp (08:30 IST) and late-night IST timestamp (22:00 IST)
  const earlyMorningUtc = Date.UTC(2026, 11, 13, 3, 0, 0); // 08:30 IST
  const lateNightUtc = Date.UTC(2026, 11, 13, 16, 30, 0); // 22:00 IST
  const barMs = 300_000; // 5m
  const barCount = 36;

  for (const refNow of [earlyMorningUtc, lateNightUtc]) {
    const endMs = computeNseSessionEndTime(refNow, barMs, barCount);
    const firstBarMs = Math.floor(endMs / barMs) * barMs - (barCount - 1) * barMs;
    const firstLabel = formatBarTimeIst(firstBarMs);
    const lastLabel = formatBarTimeIst(endMs);
    assert.ok(firstLabel >= '09:15', `Expected first bar >= 09:15 IST, got ${firstLabel}`);
    assert.ok(lastLabel <= '15:30', `Expected last bar <= 15:30 IST, got ${lastLabel}`);
  }
});
