import path from "path";
import { analyzeStabilityCsv } from "../backend/logger.js";

const targetArg = process.argv[2];
if (!targetArg) {
  console.log("Usage: node scripts/analyze-stability.js <path-to-stability.csv>");
  process.exit(0);
}

const resolved = path.resolve(process.cwd(), targetArg);
const s = analyzeStabilityCsv(resolved);

console.log("=== 30-Minute Stability Log Summary ===");
console.log(`File              : ${s.fileName}`);
console.log(`Duration          : ${s.durationFormatted} (${s.durationSec} s, ${s.samples} samples) [Target >= 30:00 -> ${s.targets.durationPassed ? "PASS" : "INCOMPLETE"}]`);
console.log(`Resolution        : ${s.lastResolution}`);
console.log(`Average FPS       : ${s.avgFps} fps [Target >= 15 fps -> ${s.targets.fpsPassed ? "PASS" : "FAIL"}]`);
console.log(`Average Bitrate   : ${s.avgBitrateKbps} kbps`);
console.log(`Longest Frame Gap : ${s.longestFrameGapMs} ms [Target < 2000 ms -> ${s.longestFrameGapMs < 2000 ? "PASS" : "FAIL"}]`);
console.log(`Stalls >= 2000 ms : ${s.stallsOver2s}`);
console.log(`Disconnect/Stale  : ${s.staleOrDisconnectCount}`);
console.log(`Overall Stability : ${s.targets.stabilityPassed ? "PASS" : "FAIL / INCOMPLETE"}`);
