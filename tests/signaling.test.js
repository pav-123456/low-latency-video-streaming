import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { createAppServer } from "../backend/server.js";
import { analyzeDelayReadings } from "../backend/delayStats.js";
import { analyzeStabilityCsv } from "../backend/logger.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.resolve(__dirname, "../frontend");
const LOGS_DIR = path.resolve(__dirname, "../logs");

function startTestServer() {
  return new Promise((resolve) => {
    const { server, signaling } = createAppServer({
      port: 0,
      heartbeatIntervalMs: 60_000
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        wsUrl: `ws://127.0.0.1:${port}/signal`,
        close: () =>
          new Promise((done) => {
            signaling.close();
            server.close(() => done());
          })
      });
    });
  });
}

function connectWs(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const queue = [];
    const waiters = [];

    ws.on("message", (raw) => {
      const parsed = JSON.parse(raw.toString());
      if (waiters.length > 0) {
        const next = waiters.shift();
        next.resolve(parsed);
      } else {
        queue.push(parsed);
      }
    });

    ws.nextMessage = (predicate = () => true, timeoutMs = 3000) =>
      new Promise((res, rej) => {
        const idx = queue.findIndex(predicate);
        if (idx !== -1) {
          const [matched] = queue.splice(idx, 1);
          res(matched);
          return;
        }
        const timer = setTimeout(() => {
          rej(new Error("Timed out waiting for WebSocket message"));
        }, timeoutMs);

        const poll = () => {
          waiters.push({
            resolve: (msg) => {
              if (predicate(msg)) {
                clearTimeout(timer);
                res(msg);
              } else {
                queue.push(msg);
                poll();
              }
            }
          });
        };
        poll();
      });

    ws.on("open", async () => {
      await ws.nextMessage((m) => m.type === "connected");
      resolve(ws);
    });
    ws.on("error", reject);
  });
}

test("Offline check: frontend contains zero external internet URLs or STUN servers", () => {
  const files = fs.readdirSync(FRONTEND_DIR).filter((f) => /\.(html|js|css)$/.test(f));
  assert.ok(files.length >= 5);

  for (const file of files) {
    const content = fs.readFileSync(path.join(FRONTEND_DIR, file), "utf8");
    assert.equal(/https?:\/\/(?!localhost|127\.0\.0\.1)/i.test(content), false, `External URL found in ${file}`);
    assert.equal(/\b(stun|turn):/i.test(content), false, `External STUN/TURN URL found in ${file}`);
  }
});

test("Delay analysis computes 30-sample median (15th & 16th avg) and 95th percentile (29th)", () => {
  const readings = Array.from({ length: 30 }, (_, i) => 100 + i * 10);
  // Sorted: 100..390 -> 15th (idx 14) = 240, 16th (idx 15) = 250 => median = 245
  // 29th (idx 28) = 380, max = 390
  const report = analyzeDelayReadings(readings);
  assert.equal(report.sampleCount, 30);
  assert.equal(report.isFull30Samples, true);
  assert.equal(report.medianMs, 245);
  assert.equal(report.p95Ms, 380);
  assert.equal(report.maxMs, 390);
  assert.equal(report.targets.overallPassed, true);

  const pairReport = analyzeDelayReadings(
    Array.from({ length: 30 }, () => ({ liveSec: 42.65, delayedSec: 42.41 }))
  );
  assert.equal(pairReport.medianMs, 240);
  assert.equal(pairReport.p95Ms, 240);
  assert.equal(pairReport.targets.overallPassed, true);

  const failReadings = Array.from({ length: 30 }, (_, i) => 200 + i * 20);
  // 15th = 480, 16th = 500 -> median 490 (>300 fail), 29th = 760 (>500 fail)
  const failReport = analyzeDelayReadings(failReadings);
  assert.equal(failReport.targets.medianPassed, false);
  assert.equal(failReport.targets.p95Passed, false);
  assert.equal(failReport.targets.overallPassed, false);
});

test("HTTP endpoints serve health, network-info, sender, viewer, and delay-report", async () => {
  const srv = await startTestServer();
  try {
    const healthRes = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.success, true);
    assert.equal(health.offlineReady, true);

    const netRes = await fetch(`${srv.baseUrl}/api/network-info`);
    assert.equal(netRes.status, 200);
    const netData = await netRes.json();
    assert.ok(Array.isArray(netData.addresses));

    const senderHtml = await fetch(`${srv.baseUrl}/sender`);
    assert.equal(senderHtml.status, 200);

    const viewerHtml = await fetch(`${srv.baseUrl}/viewer`);
    assert.equal(viewerHtml.status, 200);

    const delayRes = await fetch(`${srv.baseUrl}/api/delay-report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        readings: Array.from({ length: 30 }, (_, i) => 150 + i * 5)
      })
    });
    assert.equal(delayRes.status, 200);
    const delayJson = await delayRes.json();
    assert.equal(delayJson.targets.overallPassed, true);
  } finally {
    await srv.close();
  }
});

test("Signaling enforces pairing code, single viewer, recovery via Retry, telemetry CSV, and clean stop", async () => {
  const srv = await startTestServer();
  let createdLogFile = null;

  try {
    // 1. Viewer before sender starts -> rejected
    const earlyViewer = await connectWs(srv.wsUrl);
    earlyViewer.send(JSON.stringify({ type: "join_viewer", code: "123456", viewerId: "v-1" }));
    const noSenderMsg = await earlyViewer.nextMessage((m) => m.type === "join_rejected");
    assert.equal(noSenderMsg.reason, "NO_ACTIVE_SENDER");
    earlyViewer.close();

    // 2. Register laptop sender
    const sender = await connectWs(srv.wsUrl);
    sender.send(JSON.stringify({ type: "register_sender", resolution: "640x480", fps: 30 }));
    const reg = await sender.nextMessage((m) => m.type === "sender_registered");
    assert.match(reg.pairingCode, /^\d{6}$/);
    createdLogFile = reg.logFileName;

    // 3. Viewer with incorrect pairing code -> rejected + security alert
    const badViewer = await connectWs(srv.wsUrl);
    badViewer.send(JSON.stringify({ type: "join_viewer", code: "000000", viewerId: "v-bad" }));
    const badReply = await badViewer.nextMessage((m) => m.type === "join_rejected");
    assert.equal(badReply.reason, "INVALID_CODE");
    const alert1 = await sender.nextMessage((m) => m.type === "security_alert");
    assert.equal(alert1.event, "invalid_code");
    badViewer.close();

    // 4. Viewer 1 joins with valid pairing code
    const viewer1 = await connectWs(srv.wsUrl);
    viewer1.send(JSON.stringify({ type: "join_viewer", code: reg.pairingCode, viewerId: "phone-1" }));
    const joined1 = await viewer1.nextMessage((m) => m.type === "joined");
    assert.equal(joined1.isRecovery, false);
    const senderJoined1 = await sender.nextMessage((m) => m.type === "viewer_joined");
    assert.equal(senderJoined1.viewerId, "phone-1");

    // 5. Second simultaneous viewer -> strictly rejected
    const viewer2 = await connectWs(srv.wsUrl);
    viewer2.send(JSON.stringify({ type: "join_viewer", code: reg.pairingCode, viewerId: "phone-2" }));
    const rejected2 = await viewer2.nextMessage((m) => m.type === "join_rejected");
    assert.equal(rejected2.reason, "VIEWER_ALREADY_CONNECTED");
    const alert2 = await sender.nextMessage((m) => m.type === "security_alert");
    assert.equal(alert2.event, "second_viewer_rejected");

    // Unauthorized viewer2 cannot inject answer
    viewer2.send(JSON.stringify({ type: "answer", sdp: { type: "answer", sdp: "fake" } }));
    const unauthErr = await viewer2.nextMessage((m) => m.type === "error");
    assert.match(unauthErr.message, /Unauthorized/i);
    viewer2.close();

    // 6. Offer / Answer / ICE relay between sender and viewer1
    sender.send(JSON.stringify({ type: "offer", sdp: { type: "offer", sdp: "v=0..." } }));
    const offerMsg = await viewer1.nextMessage((m) => m.type === "offer");
    assert.equal(offerMsg.sdp.sdp, "v=0...");

    viewer1.send(JSON.stringify({ type: "answer", sdp: { type: "answer", sdp: "v=0-ans" } }));
    const ansMsg = await sender.nextMessage((m) => m.type === "answer");
    assert.equal(ansMsg.sdp.sdp, "v=0-ans");

    // 7. 1-second telemetry logging writes CSV and forwards to sender
    viewer1.send(JSON.stringify({
      type: "viewer_telemetry",
      sample: {
        timestamp: new Date().toISOString(),
        elapsedSec: 1,
        connectionState: "connected",
        width: 640,
        height: 480,
        fps: 29.8,
        bitrateKbps: 920,
        frameGapMs: 34,
        maxFrameGapMs: 34,
        framesDecoded: 30,
        packetsLost: 0
      }
    }));
    const telemetryMirror = await sender.nextMessage((m) => m.type === "viewer_telemetry");
    assert.equal(telemetryMirror.summary.samples, 1);
    assert.equal(telemetryMirror.summary.lastResolution, "640x480");

    // 8. Same viewer recovers via Retry (with same viewerId) without restarting sender
    const viewer1Recovered = await connectWs(srv.wsUrl);
    viewer1Recovered.send(JSON.stringify({
      type: "join_viewer",
      code: reg.pairingCode,
      viewerId: "phone-1"
    }));
    const rejoined = await viewer1Recovered.nextMessage((m) => m.type === "joined");
    assert.equal(rejoined.isRecovery, true);
    const senderRejoined = await sender.nextMessage((m) => m.type === "viewer_joined");
    assert.equal(senderRejoined.isRecovery, true);

    // 9. Stopping sender notifies active viewer
    sender.send(JSON.stringify({ type: "sender_stopped" }));
    const ended = await viewer1Recovered.nextMessage((m) => m.type === "stream_ended");
    assert.match(ended.reason, /stopped/i);

    // Verify CSV log exists and has header + 1 sample row
    const csvPath = path.join(LOGS_DIR, createdLogFile);
    assert.equal(fs.existsSync(csvPath), true);
    const lines = fs.readFileSync(csvPath, "utf8").trim().split(/\r?\n/);
    assert.equal(lines.length, 2);
    assert.match(lines[1], /640,480,29\.8/);

    const summary = analyzeStabilityCsv(csvPath);
    assert.equal(summary.avgFps, 29.8);
    assert.equal(summary.longestFrameGapMs, 34);
    assert.equal(summary.targets.fpsPassed, true);

    const summaryRes = await fetch(`${srv.baseUrl}/api/logs/${encodeURIComponent(createdLogFile)}/summary`);
    assert.equal(summaryRes.status, 200);
    const summaryJson = await summaryRes.json();
    assert.equal(summaryJson.lastResolution, "640x480");

    viewer1.close();
    viewer1Recovered.close();
    sender.close();
  } finally {
    await srv.close();
    if (createdLogFile) {
      const p = path.join(LOGS_DIR, createdLogFile);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
  }
});
