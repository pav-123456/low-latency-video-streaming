/**
 * Computes visible delay statistics according to the assignment specification:
 * - Sort 30 delay samples ascending.
 * - Median = average of 15th and 16th readings (indices 14 and 15).
 * - 95th percentile = 29th reading (index 28).
 * - Targets: Median <= 300 ms, 95th percentile <= 500 ms.
 */

export function parseDelayEntry(entry) {
  if (typeof entry === "number" && Number.isFinite(entry)) {
    return entry;
  }
  if (entry && typeof entry === "object") {
    if (typeof entry.delayMs === "number" && Number.isFinite(entry.delayMs)) {
      return entry.delayMs;
    }
    if (typeof entry.liveMs === "number" && typeof entry.delayedMs === "number") {
      return Number((entry.liveMs - entry.delayedMs).toFixed(2));
    }
    if (typeof entry.liveSec === "number" && typeof entry.delayedSec === "number") {
      return Number(((entry.liveSec - entry.delayedSec) * 1000).toFixed(2));
    }
  }
  throw new Error(`Invalid delay reading: ${JSON.stringify(entry)}`);
}

export function analyzeDelayReadings(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error("At least one delay reading is required.");
  }

  const delays = entries.map(parseDelayEntry);
  for (const val of delays) {
    if (val < 0) {
      throw new Error(`Negative delay reading encountered (${val} ms). Check live vs delayed timer order.`);
    }
  }

  const sorted = [...delays].sort((a, b) => a - b);
  const count = sorted.length;

  let medianMs;
  if (count === 30) {
    medianMs = Number(((sorted[14] + sorted[15]) / 2).toFixed(2));
  } else if (count % 2 === 0) {
    const mid = count / 2;
    medianMs = Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2));
  } else {
    medianMs = Number(sorted[Math.floor(count / 2)].toFixed(2));
  }

  // Assignment specifies 29th reading (index 28) for 30 samples.
  const p95Index = count === 30 ? 28 : Math.min(count - 1, Math.max(0, Math.ceil(0.95 * count) - 1));
  const p95Ms = Number(sorted[p95Index].toFixed(2));
  const minMs = Number(sorted[0].toFixed(2));
  const maxMs = Number(sorted[count - 1].toFixed(2));

  return {
    sampleCount: count,
    isFull30Samples: count === 30,
    sortedDelaysMs: sorted,
    minMs,
    medianMs,
    p95Ms,
    maxMs,
    targets: {
      medianTargetMs: 300,
      p95TargetMs: 500,
      medianPassed: medianMs <= 300,
      p95Passed: p95Ms <= 500,
      overallPassed: count === 30 && medianMs <= 300 && p95Ms <= 500
    }
  };
}
