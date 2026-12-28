import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LOGS_DIR = path.resolve(__dirname, "../logs");
const EVIDENCE_DIR = path.resolve(__dirname, "../docs/evidence");

const CSV_HEADER = [
  "timestamp",
  "elapsed_sec",
  "connection_state",
  "width",
  "height",
  "fps",
  "bitrate_kbps",
  "frame_gap_ms",
  "max_frame_gap_ms",
  "frames_decoded",
  "packets_lost"
].join(",") + "\n";

function ensureLogsDir() {
  if (!fs.existsSync(LOGS_DIR)) {
    fs.mkdirSync(LOGS_DIR, { recursive: true });
  }
}

function sanitizeId(value) {
  return String(value || "session").replace(/[^a-zA-Z0-9_-]/g, "_");
}

function escapeCsv(value) {
  const str = String(value ?? "");
  if (str.includes(",") || str.includes('"') || str.includes("\n")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Manages 1-second performance telemetry CSV logging and session summaries.
 */
export class SessionLogger {
  constructor(sessionId) {
    ensureLogsDir();
    this.sessionId = sanitizeId(sessionId);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    this.fileName = `stability_${stamp}_${this.sessionId}.csv`;
    this.filePath = path.join(LOGS_DIR, this.fileName);
    this.initialized = false;
    this.summary = {
      sessionId: this.sessionId,
      fileName: this.fileName,
      startedAt: new Date().toISOString(),
      samples: 0,
      fpsSum: 0,
      fpsSamples: 0,
      bitrateSum: 0,
      bitrateSamples: 0,
      longestFrameGapMs: 0,
      stallsOver2s: 0,
      lastResolution: "0x0",
      lastState: "idle"
    };
  }

  initFile() {
    if (this.initialized) return;
    ensureLogsDir();
    fs.writeFileSync(this.filePath, CSV_HEADER, "utf8");
    this.initialized = true;
  }

  /**
   * Appends a single 1-second telemetry sample to the session CSV log.
   */
  appendSample(sample) {
    this.initFile();

    const timestamp = sample.timestamp || new Date().toISOString();
    const elapsedSec = Number(sample.elapsedSec ?? 0);
    const connectionState = String(sample.connectionState || "unknown");
    const width = Number(sample.width ?? 0);
    const height = Number(sample.height ?? 0);
    const fps = Number(sample.fps ?? 0);
    const bitrateKbps = Number(sample.bitrateKbps ?? 0);
    const frameGapMs = Math.round(Number(sample.frameGapMs ?? 0));
    const maxFrameGapMs = Math.round(Number(sample.maxFrameGapMs ?? 0));
    const framesDecoded = Number(sample.framesDecoded ?? 0);
    const packetsLost = Number(sample.packetsLost ?? 0);

    const row = [
      escapeCsv(timestamp),
      elapsedSec,
      escapeCsv(connectionState),
      width,
      height,
      fps.toFixed(1),
      bitrateKbps.toFixed(1),
      frameGapMs,
      maxFrameGapMs,
      framesDecoded,
      packetsLost
    ].join(",") + "\n";

    fs.appendFileSync(this.filePath, row, "utf8");

    this.summary.samples += 1;
    if (width > 0 && height > 0) {
      this.summary.lastResolution = `${width}x${height}`;
    }
    this.summary.lastState = connectionState;

    if (connectionState === "connected" && fps >= 0) {
      this.summary.fpsSum += fps;
      this.summary.fpsSamples += 1;
      this.summary.bitrateSum += bitrateKbps;
      this.summary.bitrateSamples += 1;
    }

    const peakGap = Math.max(frameGapMs, maxFrameGapMs);
    if (peakGap > this.summary.longestFrameGapMs) {
      this.summary.longestFrameGapMs = peakGap;
    }
    if (frameGapMs >= 2000) {
      this.summary.stallsOver2s += 1;
    }

    return this.getSummary();
  }

  getSummary() {
    const avgFps = this.summary.fpsSamples > 0
      ? Number((this.summary.fpsSum / this.summary.fpsSamples).toFixed(2))
      : 0;
    const avgBitrateKbps = this.summary.bitrateSamples > 0
      ? Number((this.summary.bitrateSum / this.summary.bitrateSamples).toFixed(1))
      : 0;

    return {
      sessionId: this.summary.sessionId,
      fileName: this.summary.fileName,
      startedAt: this.summary.startedAt,
      samples: this.summary.samples,
      avgFps,
      avgBitrateKbps,
      longestFrameGapMs: this.summary.longestFrameGapMs,
      stallsOver2s: this.summary.stallsOver2s,
      lastResolution: this.summary.lastResolution,
      lastState: this.summary.lastState
    };
  }
}

function readLogsFromDir(dirPath, source) {
  if (!fs.existsSync(dirPath)) return [];
  return fs.readdirSync(dirPath)
    .filter((name) => name.endsWith(".csv") || name.endsWith(".json"))
    .map((name) => {
      const fullPath = path.join(dirPath, name);
      const stat = fs.statSync(fullPath);
      return {
        name,
        source,
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString()
      };
    });
}

export function listLogFiles() {
  ensureLogsDir();
  const seen = new Set();
  const combined = [];
  for (const item of [...readLogsFromDir(LOGS_DIR, "logs"), ...readLogsFromDir(EVIDENCE_DIR, "evidence")]) {
    if (seen.has(item.name)) continue;
    seen.add(item.name);
    combined.push(item);
  }
  return combined.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

export function resolveLogFile(fileName) {
  ensureLogsDir();
  const safeName = path.basename(fileName);
  for (const dirPath of [LOGS_DIR, EVIDENCE_DIR]) {
    const fullPath = path.join(dirPath, safeName);
    if (fullPath.startsWith(dirPath) && fs.existsSync(fullPath)) {
      return fullPath;
    }
  }
  return null;
}

/**
 * Summarizes a 1-second stability CSV log against the PDF targets:
 * - Duration >= 1800 s (30 minutes)
 * - Average received FPS >= 15 fps (at 640x480)
 * - No unexpected disconnect or frozen picture >= 2000 ms
 */
export function analyzeStabilityCsv(filePath) {
  const raw = fs.readFileSync(filePath, "utf8").trim();
  const lines = raw.split(/\r?\n/).filter(Boolean);
  if (lines.length <= 1) {
    throw new Error("CSV log contains no telemetry rows.");
  }

  let samples = 0;
  let connectedSamples = 0;
  let fpsSum = 0;
  let bitrateSum = 0;
  let maxElapsedSec = 0;
  let longestFrameGapMs = 0;
  let stallsOver2s = 0;
  let staleOrDisconnectCount = 0;
  let lastResolution = "0x0";
  let lastState = "unknown";

  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split(",");
    if (cols.length < 9) continue;

    const elapsedSec = Number(cols[1]) || 0;
    const state = String(cols[2] || "").replace(/^"|"$/g, "");
    const width = Number(cols[3]) || 0;
    const height = Number(cols[4]) || 0;
    const fps = Number(cols[5]) || 0;
    const bitrateKbps = Number(cols[6]) || 0;
    const frameGapMs = Number(cols[7]) || 0;
    const maxFrameGapMs = Number(cols[8]) || 0;

    samples += 1;
    if (elapsedSec > maxElapsedSec) maxElapsedSec = elapsedSec;
    if (width > 0 && height > 0) lastResolution = `${width}x${height}`;
    lastState = state;

    const rowPeakGap = Math.max(frameGapMs, maxFrameGapMs);
    if (rowPeakGap > longestFrameGapMs) longestFrameGapMs = rowPeakGap;
    if (frameGapMs >= 2000) stallsOver2s += 1;

    if (state === "connected") {
      connectedSamples += 1;
      fpsSum += fps;
      bitrateSum += bitrateKbps;
    } else if (state === "stale" || state === "disconnected") {
      staleOrDisconnectCount += 1;
    }
  }

  const durationSec = Math.max(maxElapsedSec, samples);
  const avgFps = connectedSamples > 0 ? Number((fpsSum / connectedSamples).toFixed(2)) : 0;
  const avgBitrateKbps = connectedSamples > 0 ? Number((bitrateSum / connectedSamples).toFixed(1)) : 0;

  return {
    fileName: path.basename(filePath),
    samples,
    connectedSamples,
    durationSec,
    durationFormatted: `${String(Math.floor(durationSec / 60)).padStart(2, "0")}:${String(durationSec % 60).padStart(2, "0")}`,
    lastResolution,
    lastState,
    avgFps,
    avgBitrateKbps,
    longestFrameGapMs,
    stallsOver2s,
    staleOrDisconnectCount,
    targets: {
      durationPassed: durationSec >= 1800,
      fpsPassed: avgFps >= 15,
      stabilityPassed: durationSec >= 1800 && longestFrameGapMs < 2000 && staleOrDisconnectCount === 0
    }
  };
}
