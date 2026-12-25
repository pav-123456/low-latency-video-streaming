import express from "express";
import http from "http";
import os from "os";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { setupSignaling } from "./signaling.js";
import { listLogFiles, resolveLogFile, analyzeStabilityCsv } from "./logger.js";
import { analyzeDelayReadings } from "./delayStats.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.resolve(__dirname, "../frontend");
const LOGS_DIR = path.resolve(__dirname, "../logs");

/**
 * Returns non-internal IPv4 addresses sorted with likely Wi-Fi / Hotspot interfaces first.
 */
export function getLocalNetworkAddresses(port = 5055) {
  const interfaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== "IPv4" || info.internal) continue;
      // Ignore link-local APIPA 169.254.x.x unless nothing else exists
      const isApipa = info.address.startsWith("169.254.");
      const isVirtual = /vEthernet|WSL|Hyper-V|VMware|VirtualBox|Docker|Loopback/i.test(name);
      const isHotspot = info.address === "192.168.137.1" || /Local Area Connection\*|Wi-Fi Direct|Hotspot/i.test(name);
      const isWifi = /Wi-Fi|WLAN|Wireless/i.test(name);

      let priority = 3;
      if (isHotspot) priority = 1;
      else if (isWifi) priority = 2;
      else if (isVirtual || isApipa) priority = 5;

      candidates.push({
        interfaceName: name,
        address: info.address,
        isVirtual,
        isApipa,
        priority,
        viewerUrl: `http://${info.address}:${port}/viewer`,
        senderUrl: `http://${info.address}:${port}/sender`
      });
    }
  }

  return candidates.sort((a, b) => a.priority - b.priority || a.address.localeCompare(b.address));
}

export function createAppServer(options = {}) {
  const port = Number(options.port ?? process.env.PORT ?? 5055);
  const app = express();

  app.use(express.json({ limit: "1mb" }));
  app.use(express.static(FRONTEND_DIR));

  // Clean routes for direct mobile/desktop navigation
  app.get("/sender", (req, res) => {
    res.sendFile(path.join(FRONTEND_DIR, "sender.html"));
  });

  app.get("/viewer", (req, res) => {
    res.sendFile(path.join(FRONTEND_DIR, "viewer.html"));
  });

  const server = http.createServer(app);
  const signaling = setupSignaling(server, options);

  app.get("/api/health", (req, res) => {
    res.json({
      success: true,
      message: "Video streaming backend is running",
      websocket: true,
      offlineReady: true,
      status: signaling.getStatusSnapshot()
    });
  });

  app.get("/api/network-info", (req, res) => {
    const actualPort = server.address()?.port || port;
    res.json({
      port: actualPort,
      hostname: os.hostname(),
      addresses: getLocalNetworkAddresses(actualPort)
    });
  });

  app.get("/api/logs", (req, res) => {
    res.json({
      logs: listLogFiles()
    });
  });

  app.get("/api/logs/:filename", (req, res) => {
    const resolved = resolveLogFile(req.params.filename);
    if (!resolved) {
      res.status(404).json({ error: "Log file not found" });
      return;
    }
    res.download(resolved);
  });

  app.get("/api/logs/:filename/summary", (req, res) => {
    const resolved = resolveLogFile(req.params.filename);
    if (!resolved || !resolved.endsWith(".csv")) {
      res.status(404).json({ error: "CSV log file not found" });
      return;
    }
    try {
      res.json(analyzeStabilityCsv(resolved));
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  // HTTP fallback to flush buffered 1-second telemetry samples after Wi-Fi recovery
  app.post("/api/telemetry", (req, res) => {
    const samples = Array.isArray(req.body?.samples) ? req.body.samples : [];
    let lastSummary = null;
    for (const sample of samples) {
      const updated = signaling.appendTelemetrySample(sample);
      if (updated) lastSummary = updated;
    }
    res.json({
      accepted: samples.length,
      summary: lastSummary
    });
  });

  // Analyze 30 paired timer readings and optionally save a JSON/CSV report
  app.post("/api/delay-report", (req, res) => {
    try {
      const entries = req.body?.readings;
      const report = analyzeDelayReadings(entries);

      if (req.body?.save === true) {
        if (!fs.existsSync(LOGS_DIR)) {
          fs.mkdirSync(LOGS_DIR, { recursive: true });
        }
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const reportName = `delay_report_${stamp}.json`;
        fs.writeFileSync(
          path.join(LOGS_DIR, reportName),
          JSON.stringify({ generatedAt: new Date().toISOString(), ...report }, null, 2),
          "utf8"
        );
        report.savedFileName = reportName;
      }

      res.json(report);
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  return { app, server, signaling };
}

// Start directly when executed as main module
const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isMainModule) {
  const PORT = Number(process.env.PORT ?? 5055);
  const { server, signaling } = createAppServer({ port: PORT });

  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(`Port ${PORT} is already in use by another application.`);
      console.error(`Set a free port and retry, e.g. in PowerShell: $env:PORT=5056; npm start`);
      process.exit(1);
    }
    throw err;
  });

  // Bind dual-stack (all IPv4 + IPv6 interfaces) so localhost (::1/127.0.0.1) and Wi-Fi IPs never split across processes
  server.listen(PORT, () => {
    const addresses = getLocalNetworkAddresses(PORT);
    console.log("--------------------------------------------------");
    console.log("LOW-LATENCY VIDEO STREAMING SERVER STARTED");
    console.log(`Laptop Sender : http://localhost:${PORT}/sender`);
    console.log(`Hub Page      : http://localhost:${PORT}/`);
    console.log("Phone Viewer URLs (open on Android over Wi-Fi):");
    if (addresses.length === 0) {
      console.log(`  http://<YOUR-LAPTOP-IP>:${PORT}/viewer`);
    } else {
      for (const addr of addresses) {
        const tag = addr.isVirtual ? " (virtual)" : "";
        console.log(`  [${addr.interfaceName}${tag}] ${addr.viewerUrl}`);
      }
    }
    console.log(`WebSocket     : ws://localhost:${PORT}/signal`);
    console.log("--------------------------------------------------");
  });

  process.on("SIGINT", () => {
    console.log("\nShutting down server...");
    signaling.close();
    server.close(() => process.exit(0));
  });
}
