import fs from "fs";
import path from "path";
import { analyzeDelayReadings } from "../backend/delayStats.js";

function parseFile(filePath) {
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (filePath.endsWith(".json")) {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : parsed.readings;
  }

  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const readings = [];

  for (const line of lines) {
    if (/^[a-zA-Z]/.test(line)) continue; // skip CSV header
    const parts = line.split(/[,\t;]+/).map((p) => p.trim());
    if (parts.length >= 2) {
      const live = Number(parts[0]);
      const delayed = Number(parts[1]);
      if (Number.isFinite(live) && Number.isFinite(delayed)) {
        // Heuristic: < 3600 implies seconds (e.g. 42.650, 42.410)
        readings.push(live < 3600 && delayed < 3600 ? { liveSec: live, delayedSec: delayed } : { liveMs: live, delayedMs: delayed });
        continue;
      }
    }
    const single = Number(parts[0]);
    if (Number.isFinite(single)) {
      readings.push(single);
    }
  }
  return readings;
}

const targetArg = process.argv[2];
if (!targetArg) {
  console.log("Usage: node scripts/analyze-delay.js <path-to-readings.csv|json>");
  console.log("CSV format: live_sec,delayed_sec  (or single delay_ms column)");
  process.exit(0);
}

const resolved = path.resolve(process.cwd(), targetArg);
const readings = parseFile(resolved);
const report = analyzeDelayReadings(readings);

console.log("=== Visible Delay Report ===");
console.log(`Samples        : ${report.sampleCount} (30 required: ${report.isFull30Samples ? "YES" : "NO"})`);
console.log(`Min            : ${report.minMs} ms`);
console.log(`Median (15&16) : ${report.medianMs} ms  [Target <= 300 ms -> ${report.targets.medianPassed ? "PASS" : "FAIL"}]`);
console.log(`95th Pct (29th): ${report.p95Ms} ms  [Target <= 500 ms -> ${report.targets.p95Passed ? "PASS" : "FAIL"}]`);
console.log(`Max            : ${report.maxMs} ms`);
console.log(`Overall        : ${report.targets.overallPassed ? "PASS" : "FAIL"}`);
console.log("Sorted (ms)    :", report.sortedDelaysMs.join(", "));
