// Phone WebRTC video viewer (portrait/landscape safe, <3s stale detection, <10s recovery, 1s CSV telemetry).

const timerStrip = document.getElementById("timerStrip");
const timerValue = document.getElementById("timerValue");
const bigTimerBtn = document.getElementById("bigTimerBtn");
const resetTimerBtn = document.getElementById("resetTimerBtn");
const toggleTimerBtn = document.getElementById("toggleTimerBtn");
const downloadCsvBtn = document.getElementById("downloadCsvBtn");

const remoteVideo = document.getElementById("remoteVideo");
const viewerPlaceholder = document.getElementById("viewerPlaceholder");
const placeholderTitle = document.getElementById("placeholderTitle");
const placeholderSubtitle = document.getElementById("placeholderSubtitle");

const connStateBadge = document.getElementById("connStateBadge");
const stabilityProgress = document.getElementById("stabilityProgress");
const viewerAlert = document.getElementById("viewerAlert");
const codeInput = document.getElementById("codeInput");
const connectBtn = document.getElementById("connectBtn");
const disconnectBtn = document.getElementById("disconnectBtn");
const retryBtn = document.getElementById("retryBtn");

const mState = document.getElementById("mState");
const mRes = document.getElementById("mRes");
const mFps = document.getElementById("mFps");
const mBitrate = document.getElementById("mBitrate");
const mMaxGap = document.getElementById("mMaxGap");
const mFirstFrame = document.getElementById("mFirstFrame");

const STALE_THRESHOLD_MS = 2000; // Strictly under 3-second warning requirement
const STATS_POLL_MS = 1000;
const STALE_CHECK_MS = 250;

function getOrCreateViewerId() {
  const key = "llvs_viewer_session_id";
  let existing = sessionStorage.getItem(key);
  if (!existing) {
    existing = (window.crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : `v-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
    sessionStorage.setItem(key, existing);
  }
  return existing;
}

const viewerId = getOrCreateViewerId();

let socket = null;
let peerConnection = null;
let pendingIceCandidates = [];
let wakeLockSentinel = null;

let sessionActive = false;
let manualDisconnect = false;
let currentState = "disconnected"; // disconnected | connecting | connected | stale | rejected
let connectTappedAt = 0;
let firstFrameMeasured = false;
let hasReceivedFirstFrame = false;

let timerOrigin = performance.now();
let sessionStartWallMs = 0;

let lastFrameAt = 0;
let longestFrameGapMs = 0;
let renderedFramesSinceLastTick = 0;
let lastStatsTime = 0;
let lastBytesReceived = 0;
let lastFramesDecoded = 0;
let lastPacketsLost = 0;
let latestFps = 0;
let latestBitrateKbps = 0;
let latestWidth = 0;
let latestHeight = 0;

let statsTimer = null;
let staleTimer = null;
let pingTimer = null;
let vfcHandle = null;

const recordedSamples = [];
let unsentSamples = [];

// Running millisecond timer strip above video (for 2-device visible delay test)
function updateTimerLoop() {
  const elapsedSec = (performance.now() - timerOrigin) / 1000;
  const formatted = elapsedSec.toFixed(3).padStart(7, "0");
  timerValue.textContent = `${formatted} s`;
  requestAnimationFrame(updateTimerLoop);
}
requestAnimationFrame(updateTimerLoop);

bigTimerBtn.addEventListener("click", () => {
  const isBig = timerStrip.classList.toggle("big");
  bigTimerBtn.textContent = isBig ? "Normal" : "Big";
});

resetTimerBtn.addEventListener("click", () => {
  timerOrigin = performance.now();
});

toggleTimerBtn.addEventListener("click", () => {
  const hidden = timerStrip.classList.toggle("hidden");
  toggleTimerBtn.textContent = hidden ? "Show Timer" : "Hide Timer";
});

function showAlert(text, variant = "warn") {
  viewerAlert.textContent = text;
  viewerAlert.className = `alert-banner alert-${variant}`;
}

function clearAlert() {
  viewerAlert.className = "alert-banner hidden";
  viewerAlert.textContent = "";
}

function setUiState(stateKey, label, badgeVariant) {
  currentState = stateKey;
  connStateBadge.textContent = label;
  connStateBadge.className = `badge badge-${badgeVariant}`;
  mState.textContent = label;
}

function setPlaceholder(visible, title = "", subtitle = "") {
  if (visible) {
    placeholderTitle.textContent = title;
    placeholderSubtitle.textContent = subtitle;
    viewerPlaceholder.classList.remove("hidden");
  } else {
    viewerPlaceholder.classList.add("hidden");
  }
}

async function requestWakeLock() {
  if (!("wakeLock" in navigator) || wakeLockSentinel) return;
  try {
    wakeLockSentinel = await navigator.wakeLock.request("screen");
    wakeLockSentinel.addEventListener("release", () => {
      wakeLockSentinel = null;
    });
  } catch {
    // WakeLock requires HTTPS on some browsers; active <video> still keeps screen awake on Android
  }
}

function releaseWakeLock() {
  if (wakeLockSentinel) {
    wakeLockSentinel.release().catch(() => {});
    wakeLockSentinel = null;
  }
}

function scheduleVideoFrameCallback() {
  if (typeof remoteVideo.requestVideoFrameCallback !== "function") return;
  if (vfcHandle !== null) {
    try {
      remoteVideo.cancelVideoFrameCallback(vfcHandle);
    } catch {
      // ignore
    }
  }
  const onFrame = () => {
    const now = performance.now();
    if (hasReceivedFirstFrame && lastFrameAt > 0) {
      const gap = now - lastFrameAt;
      if (gap > longestFrameGapMs) {
        longestFrameGapMs = gap;
      }
    }
    if (!firstFrameMeasured && connectTappedAt > 0) {
      firstFrameMeasured = true;
      const elapsedMs = Math.round(now - connectTappedAt);
      mFirstFrame.textContent = `${elapsedMs} ms`;
    }
    hasReceivedFirstFrame = true;
    lastFrameAt = now;
    renderedFramesSinceLastTick += 1;
    setPlaceholder(false);

    if (currentState === "stale" || currentState === "connecting") {
      setUiState("connected", "Connected", "ok");
      clearAlert();
    }

    if (sessionActive) {
      vfcHandle = remoteVideo.requestVideoFrameCallback(onFrame);
    }
  };
  vfcHandle = remoteVideo.requestVideoFrameCallback(onFrame);
}

function cleanupPeerConnection() {
  pendingIceCandidates = [];
  if (vfcHandle !== null && typeof remoteVideo.cancelVideoFrameCallback === "function") {
    try {
      remoteVideo.cancelVideoFrameCallback(vfcHandle);
    } catch {
      // ignore
    }
    vfcHandle = null;
  }
  if (peerConnection) {
    try {
      peerConnection.ontrack = null;
      peerConnection.onicecandidate = null;
      peerConnection.oniceconnectionstatechange = null;
      peerConnection.close();
    } catch {
      // ignore
    }
    peerConnection = null;
  }
  remoteVideo.srcObject = null;
}

function cleanupTimers() {
  clearInterval(statsTimer);
  clearInterval(staleTimer);
  clearInterval(pingTimer);
  statsTimer = null;
  staleTimer = null;
  pingTimer = null;
}

function cleanupSocket() {
  if (socket) {
    try {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      socket.close(1000, "Viewer cleanup");
    } catch {
      // ignore
    }
    socket = null;
  }
}

async function flushBufferedTelemetry() {
  if (unsentSamples.length === 0) return;
  const batch = unsentSamples.slice();
  try {
    const res = await fetch("/api/telemetry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ samples: batch })
    });
    if (res.ok) {
      unsentSamples = unsentSamples.slice(batch.length);
    }
  } catch {
    // Keep buffered until connectivity returns
  }
}

function recordAndEmitTelemetry(frameGapMs) {
  const nowIso = new Date().toISOString();
  const elapsedSec = sessionStartWallMs > 0
    ? Math.round((Date.now() - sessionStartWallMs) / 1000)
    : 0;

  const sample = {
    timestamp: nowIso,
    elapsedSec,
    connectionState: currentState,
    width: latestWidth,
    height: latestHeight,
    fps: Number(latestFps.toFixed(1)),
    bitrateKbps: Number(latestBitrateKbps.toFixed(1)),
    frameGapMs: Math.round(frameGapMs),
    maxFrameGapMs: Math.round(longestFrameGapMs),
    framesDecoded: lastFramesDecoded,
    packetsLost: lastPacketsLost
  };

  recordedSamples.push(sample);
  downloadCsvBtn.disabled = false;
  downloadCsvBtn.textContent = `CSV (${recordedSamples.length})`;

  const mm = String(Math.floor(elapsedSec / 60)).padStart(2, "0");
  const ss = String(elapsedSec % 60).padStart(2, "0");
  stabilityProgress.textContent = `${mm}:${ss} / 30:00`;
  stabilityProgress.className = elapsedSec >= 1800 ? "badge badge-ok" : "badge badge-idle";

  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: "viewer_telemetry", sample }));
    if (unsentSamples.length > 0) {
      flushBufferedTelemetry();
    }
  } else {
    unsentSamples.push(sample);
    if (unsentSamples.length > 3600) {
      unsentSamples.shift();
    }
  }
}

function startTelemetryAndStaleMonitors() {
  cleanupTimers();
  lastStatsTime = performance.now();
  lastBytesReceived = 0;
  lastFramesDecoded = 0;
  lastPacketsLost = 0;
  renderedFramesSinceLastTick = 0;

  // Fast 250ms monitor: detects stale/frozen video within 2.0s (<3s target)
  staleTimer = setInterval(() => {
    if (!sessionActive) return;
    if (!hasReceivedFirstFrame || lastFrameAt === 0) return;

    const gapMs = performance.now() - lastFrameAt;
    if (gapMs > longestFrameGapMs) {
      longestFrameGapMs = gapMs;
      mMaxGap.textContent = `${Math.round(longestFrameGapMs)} ms`;
    }

    if (gapMs >= STALE_THRESHOLD_MS && currentState !== "stale" && currentState !== "disconnected") {
      setUiState("stale", "Stale (>2s)", "warn");
      showAlert(`Picture stale: no new frames for ${(gapMs / 1000).toFixed(1)}s. Check Wi-Fi and tap Retry.`, "warn");
      retryBtn.disabled = false;
    }
  }, STALE_CHECK_MS);

  // 1-second WebRTC stats & CSV performance logging loop
  statsTimer = setInterval(async () => {
    if (!sessionActive) return;

    const now = performance.now();
    const dtSec = Math.max(0.1, (now - lastStatsTime) / 1000);
    lastStatsTime = now;

    let inboundFramesDelta = 0;
    let bytesDelta = 0;

    if (peerConnection && peerConnection.connectionState !== "closed") {
      try {
        const stats = await peerConnection.getStats();
        stats.forEach((report) => {
          if (report.type === "inbound-rtp" && report.kind === "video") {
            const bytes = Number(report.bytesReceived || 0);
            const decoded = Number(report.framesDecoded || 0);
            const lost = Number(report.packetsLost || 0);

            if (lastBytesReceived > 0 && bytes >= lastBytesReceived) {
              bytesDelta = bytes - lastBytesReceived;
            }
            if (lastFramesDecoded > 0 && decoded >= lastFramesDecoded) {
              inboundFramesDelta = decoded - lastFramesDecoded;
            }

            // Backup frame arrival detection if requestVideoFrameCallback is unavailable
            if (inboundFramesDelta > 0 && typeof remoteVideo.requestVideoFrameCallback !== "function") {
              if (!firstFrameMeasured && connectTappedAt > 0) {
                firstFrameMeasured = true;
                mFirstFrame.textContent = `${Math.round(now - connectTappedAt)} ms`;
              }
              hasReceivedFirstFrame = true;
              lastFrameAt = now;
              setPlaceholder(false);
              if (currentState === "stale" || currentState === "connecting") {
                setUiState("connected", "Connected", "ok");
                clearAlert();
              }
            }

            lastBytesReceived = bytes;
            lastFramesDecoded = decoded;
            lastPacketsLost = lost;

            if (report.frameWidth && report.frameHeight) {
              latestWidth = report.frameWidth;
              latestHeight = report.frameHeight;
            }
            if (typeof report.framesPerSecond === "number" && report.framesPerSecond > 0) {
              latestFps = report.framesPerSecond;
            }
          }
        });
      } catch {
        // Ignore transient getStats errors during reconnect
      }
    }

    if (remoteVideo.videoWidth > 0 && remoteVideo.videoHeight > 0) {
      latestWidth = remoteVideo.videoWidth;
      latestHeight = remoteVideo.videoHeight;
    }

    if (renderedFramesSinceLastTick > 0) {
      latestFps = renderedFramesSinceLastTick / dtSec;
      renderedFramesSinceLastTick = 0;
    } else if (inboundFramesDelta > 0) {
      latestFps = inboundFramesDelta / dtSec;
    } else if (currentState === "stale" || currentState === "disconnected") {
      latestFps = 0;
    }

    latestBitrateKbps = (bytesDelta * 8) / (dtSec * 1000);
    const currentGapMs = (hasReceivedFirstFrame && lastFrameAt > 0) ? (now - lastFrameAt) : 0;

    mRes.textContent = (latestWidth > 0 && latestHeight > 0) ? `${latestWidth} × ${latestHeight}` : "0 × 0";
    mFps.textContent = `${latestFps.toFixed(1)} fps`;
    mBitrate.textContent = `${Math.round(latestBitrateKbps)} kbps`;
    mMaxGap.textContent = `${Math.round(longestFrameGapMs)} ms`;

    recordAndEmitTelemetry(currentGapMs);
  }, STATS_POLL_MS);
}

function sendSignal(payload) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

async function handleOffer(sdp) {
  cleanupPeerConnection();

  // Zero STUN/TURN servers: pure local Wi-Fi connection
  const pc = new RTCPeerConnection({ iceServers: [] });
  peerConnection = pc;

  pc.ontrack = (event) => {
    // Reduce receiver jitter buffer for minimum end-to-end delay
    if (event.receiver) {
      if ("playoutDelayHint" in event.receiver) {
        event.receiver.playoutDelayHint = 0;
      }
      if ("jitterBufferTarget" in event.receiver) {
        event.receiver.jitterBufferTarget = 0;
      }
    }

    const stream = event.streams && event.streams[0]
      ? event.streams[0]
      : new MediaStream([event.track]);

    remoteVideo.srcObject = stream;
    remoteVideo.play().catch(() => {});
    scheduleVideoFrameCallback();
  };

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      sendSignal({ type: "ice_candidate", candidate: event.candidate });
    }
  };

  pc.oniceconnectionstatechange = () => {
    const iceState = pc.iceConnectionState;
    if (!sessionActive) return;

    if (iceState === "connected" || iceState === "completed") {
      setUiState("connected", "Connected", "ok");
      clearAlert();
    } else if (iceState === "disconnected") {
      setUiState("stale", "Stale / Link Drop", "warn");
      showAlert("Wi-Fi link interrupted. Waiting for frames — tap Retry once network returns.", "warn");
      retryBtn.disabled = false;
    } else if (iceState === "failed") {
      setUiState("disconnected", "Disconnected", "err");
      showAlert("Connection lost. Restore Wi-Fi and tap Retry to reconnect.", "err");
      retryBtn.disabled = false;
    }
  };

  await pc.setRemoteDescription(new RTCSessionDescription(sdp));
  for (const cand of pendingIceCandidates) {
    await pc.addIceCandidate(new RTCIceCandidate(cand));
  }
  pendingIceCandidates = [];

  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  sendSignal({ type: "answer", sdp: pc.localDescription });
}

function connectStream(isRetry = false) {
  const code = codeInput.value.trim();
  if (!code) {
    showAlert("Enter the 6-digit temporary pairing code shown on the laptop.", "err");
    codeInput.focus();
    return;
  }

  clearAlert();
  manualDisconnect = false;
  sessionActive = true;
  hasReceivedFirstFrame = false;
  firstFrameMeasured = false;
  lastFrameAt = 0;
  connectTappedAt = performance.now();

  if (!isRetry || sessionStartWallMs === 0) {
    sessionStartWallMs = Date.now();
  }

  cleanupPeerConnection();
  cleanupSocket();
  startTelemetryAndStaleMonitors();
  requestWakeLock();

  setUiState("connecting", isRetry ? "Retrying..." : "Connecting...", "warn");
  setPlaceholder(true, isRetry ? "Reconnecting..." : "Connecting...", "Pairing with laptop sender over local Wi-Fi...");
  mFirstFrame.textContent = "--";

  connectBtn.disabled = true;
  disconnectBtn.disabled = false;
  retryBtn.disabled = false;
  codeInput.disabled = true;

  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${protocol}//${location.host}/signal`);
  socket = ws;

  ws.onopen = () => {
    ws.send(JSON.stringify({
      type: "join_viewer",
      code,
      viewerId
    }));

    clearInterval(pingTimer);
    pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
      }
    }, 2000);
  };

  ws.onmessage = async (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === "joined") {
      setUiState("connecting", "Negotiating...", "warn");
      flushBufferedTelemetry();
      return;
    }

    if (msg.type === "join_rejected") {
      sessionActive = false;
      cleanupTimers();
      cleanupPeerConnection();
      cleanupSocket();
      releaseWakeLock();

      setUiState("rejected", "Rejected", "err");
      setPlaceholder(true, "Connection Rejected", msg.message || "Unable to pair with sender.");
      showAlert(msg.message || "Pairing rejected.", "err");

      connectBtn.disabled = false;
      disconnectBtn.disabled = true;
      retryBtn.disabled = true;
      codeInput.disabled = false;
      return;
    }

    if (msg.type === "offer") {
      try {
        await handleOffer(msg.sdp);
      } catch (err) {
        showAlert(`WebRTC negotiation error: ${err.message}`, "err");
      }
      return;
    }

    if (msg.type === "ice_candidate") {
      if (!msg.candidate) return;
      if (peerConnection && peerConnection.remoteDescription) {
        try {
          await peerConnection.addIceCandidate(new RTCIceCandidate(msg.candidate));
        } catch {
          // ignore
        }
      } else {
        pendingIceCandidates.push(msg.candidate);
      }
      return;
    }

    if (msg.type === "stream_ended") {
      sessionActive = false;
      cleanupTimers();
      cleanupPeerConnection();
      cleanupSocket();
      releaseWakeLock();

      setUiState("disconnected", "Stream Stopped", "idle");
      setPlaceholder(true, "Stream Ended", msg.reason || "Laptop sender stopped the stream.");
      showAlert(msg.reason || "Sender stopped the stream.", "warn");

      connectBtn.disabled = false;
      disconnectBtn.disabled = true;
      retryBtn.disabled = false;
      codeInput.disabled = false;
    }
  };

  ws.onerror = () => {
    if (sessionActive && !manualDisconnect) {
      setUiState("disconnected", "Disconnected", "err");
      showAlert("Signaling unreachable. Ensure Wi-Fi is connected and tap Retry.", "err");
    }
  };

  ws.onclose = () => {
    clearInterval(pingTimer);
    if (sessionActive && !manualDisconnect) {
      setUiState("disconnected", "Disconnected", "err");
      showAlert("Connection lost. Restore Wi-Fi and tap Retry without restarting the app.", "err");
      retryBtn.disabled = false;
    }
  };
}

function disconnectStream() {
  manualDisconnect = true;
  sessionActive = false;
  clearAlert();

  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: "leave_viewer", viewerId }));
  }

  cleanupTimers();
  cleanupPeerConnection();
  cleanupSocket();
  releaseWakeLock();

  setUiState("disconnected", "Disconnected", "idle");
  setPlaceholder(true, "Disconnected", "Tap Retry or enter a pairing code to reconnect.");
  mFps.textContent = "0.0 fps";
  mBitrate.textContent = "0 kbps";

  connectBtn.disabled = false;
  disconnectBtn.disabled = true;
  retryBtn.disabled = false;
  codeInput.disabled = false;
}

function downloadCsvLog() {
  if (recordedSamples.length === 0) return;
  const header = [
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
  ].join(",");

  const lines = recordedSamples.map((s) => [
    s.timestamp,
    s.elapsedSec,
    s.connectionState,
    s.width,
    s.height,
    s.fps,
    s.bitrateKbps,
    s.frameGapMs,
    s.maxFrameGapMs,
    s.framesDecoded,
    s.packetsLost
  ].join(","));

  const csv = [header, ...lines].join("\n") + "\n";
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `viewer_stability_${new Date().toISOString().replace(/[:.]/g, "-")}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

connectBtn.addEventListener("click", () => connectStream(false));
disconnectBtn.addEventListener("click", disconnectStream);
retryBtn.addEventListener("click", () => connectStream(true));
downloadCsvBtn.addEventListener("click", downloadCsvLog);

codeInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !connectBtn.disabled) {
    connectStream(false);
  }
});
