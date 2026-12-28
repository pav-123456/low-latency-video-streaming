// Laptop WebRTC video sender (local Wi-Fi only, no microphone, no recording).

const startBtn = document.getElementById("startBtn");
const stopBtn = document.getElementById("stopBtn");
const regenCodeBtn = document.getElementById("regenCodeBtn");
const resolutionSelect = document.getElementById("resolutionSelect");
const fpsSelect = document.getElementById("fpsSelect");
const localVideo = document.getElementById("localVideo");
const cameraPlaceholder = document.getElementById("cameraPlaceholder");
const senderStateBadge = document.getElementById("senderStateBadge");
const pairingCodeDisplay = document.getElementById("pairingCodeDisplay");
const viewerUrlList = document.getElementById("viewerUrlList");
const senderAlert = document.getElementById("senderAlert");
const senderLogFeed = document.getElementById("senderLogFeed");

const viewerStatusVal = document.getElementById("viewerStatusVal");
const viewerResVal = document.getElementById("viewerResVal");
const viewerFpsVal = document.getElementById("viewerFpsVal");
const viewerBitrateVal = document.getElementById("viewerBitrateVal");
const viewerGapVal = document.getElementById("viewerGapVal");
const rejectedVal = document.getElementById("rejectedVal");
const logFileVal = document.getElementById("logFileVal");
const senderStabilityElapsed = document.getElementById("senderStabilityElapsed");

let localStream = null;
let socket = null;
let peerConnection = null;
let pendingIceCandidates = [];
let pingTimer = null;
let rejectedTotal = 0;
let isStreaming = false;
let stabilityTargetNotified = false;

function appendLog(message) {
  const row = document.createElement("div");
  const time = new Date().toLocaleTimeString();
  row.textContent = `[${time}] ${message}`;
  senderLogFeed.prepend(row);
  while (senderLogFeed.children.length > 60) {
    senderLogFeed.removeChild(senderLogFeed.lastChild);
  }
}

function showAlert(message, type = "warn") {
  senderAlert.textContent = message;
  senderAlert.className = `alert-banner alert-${type}`;
}

function clearAlert() {
  senderAlert.className = "alert-banner hidden";
  senderAlert.textContent = "";
}

function setBadge(text, variant = "idle") {
  senderStateBadge.textContent = text;
  senderStateBadge.className = `badge badge-${variant}`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function loadNetworkUrls() {
  if (location.protocol === "https:") {
    const publicUrl = `${location.origin}/viewer`;
    viewerUrlList.innerHTML = `
      <li class="url-item">
        <span><strong>HTTPS Viewer</strong>: ${escapeHtml(publicUrl)}</span>
        <button type="button" class="btn-secondary" style="padding: 4px 10px; font-size: 0.78rem;" data-copy="${escapeHtml(publicUrl)}">Copy</button>
      </li>
    `;
    viewerUrlList.querySelectorAll("button[data-copy]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const url = btn.getAttribute("data-copy");
        if (navigator.clipboard && url) {
          navigator.clipboard.writeText(url).then(() => {
            btn.textContent = "Copied";
            setTimeout(() => { btn.textContent = "Copy"; }, 1200);
          }).catch(() => {});
        }
      });
    });
    return;
  }
  try {
    const res = await fetch("/api/network-info");
    const data = await res.json();
    if (!data.addresses || data.addresses.length === 0) {
      viewerUrlList.innerHTML = `<li class="url-item">No Wi-Fi/Hotspot IPv4 detected. Connect hotspot and refresh.</li>`;
      return;
    }
    viewerUrlList.innerHTML = data.addresses.map((addr) => `
      <li class="url-item">
        <span><strong>${escapeHtml(addr.interfaceName)}</strong>: ${escapeHtml(addr.viewerUrl)}</span>
        <button type="button" class="btn-secondary" style="padding: 4px 10px; font-size: 0.78rem;" data-copy="${escapeHtml(addr.viewerUrl)}">Copy</button>
      </li>
    `).join("");

    viewerUrlList.querySelectorAll("button[data-copy]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const url = btn.getAttribute("data-copy");
        if (navigator.clipboard && url) {
          navigator.clipboard.writeText(url).then(() => {
            btn.textContent = "Copied";
            setTimeout(() => { btn.textContent = "Copy"; }, 1200);
          }).catch(() => {});
        }
      });
    });
  } catch {
    viewerUrlList.innerHTML = `<li class="url-item">Unable to detect local IP addresses.</li>`;
  }
}

function parseResolution() {
  const [w, h] = resolutionSelect.value.split("x").map(Number);
  return { width: w || 640, height: h || 480 };
}

function sendSignal(payload) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function closePeerConnection() {
  pendingIceCandidates = [];
  if (peerConnection) {
    try {
      peerConnection.onicecandidate = null;
      peerConnection.oniceconnectionstatechange = null;
      peerConnection.onconnectionstatechange = null;
      peerConnection.close();
    } catch {
      // ignore
    }
    peerConnection = null;
  }
}

function preferLowLatencyCodecs(transceiver) {
  if (!transceiver || typeof transceiver.setCodecPreferences !== "function") return;
  if (typeof RTCRtpSender.getCapabilities !== "function") return;
  const caps = RTCRtpSender.getCapabilities("video");
  if (!caps || !caps.codecs) return;

  // Prefer VP8 and H264 over software-heavy AV1/VP9 for low encoding latency
  const preferredOrder = ["video/VP8", "video/H264", "video/VP9"];
  const sorted = [...caps.codecs].sort((a, b) => {
    const idxA = preferredOrder.indexOf(a.mimeType);
    const idxB = preferredOrder.indexOf(b.mimeType);
    const scoreA = idxA === -1 ? 99 : idxA;
    const scoreB = idxB === -1 ? 99 : idxB;
    return scoreA - scoreB;
  });

  try {
    transceiver.setCodecPreferences(sorted);
  } catch {
    // Fallback to browser defaults if codec set is rejected
  }
}

async function tuneSenderEncoding(rtpSender) {
  if (!rtpSender || typeof rtpSender.getParameters !== "function") return;
  try {
    const params = rtpSender.getParameters();
    params.degradationPreference = "maintain-framerate";
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    const { width } = parseResolution();
    const targetFps = Number(fpsSelect.value) || 30;
    params.encodings[0].maxBitrate = width >= 1280 ? 2_500_000 : 1_200_000;
    params.encodings[0].maxFramerate = targetFps;
    await rtpSender.setParameters(params);
  } catch {
    // Some browsers disallow partial parameter updates
  }
}

async function createAndSendOffer() {
  if (!localStream) return;
  closePeerConnection();

  // Zero STUN/TURN servers: pure local Wi-Fi host candidates for offline speed
  const pc = new RTCPeerConnection({ iceServers: [] });
  peerConnection = pc;

  const videoTrack = localStream.getVideoTracks()[0];
  if (!videoTrack) return;

  const rtpSender = pc.addTrack(videoTrack, localStream);
  const transceiver = pc.getTransceivers().find((t) => t.sender === rtpSender);
  preferLowLatencyCodecs(transceiver);
  await tuneSenderEncoding(rtpSender);

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      sendSignal({ type: "ice_candidate", candidate: event.candidate });
    }
  };

  pc.oniceconnectionstatechange = () => {
    const iceState = pc.iceConnectionState;
    appendLog(`WebRTC ICE state: ${iceState}`);
    if (iceState === "connected" || iceState === "completed") {
      setBadge("Streaming Live", "ok");
      viewerStatusVal.textContent = "Connected";
    } else if (iceState === "disconnected") {
      setBadge("Viewer Connection Interrupted", "warn");
      viewerStatusVal.textContent = "Interrupted";
    } else if (iceState === "failed") {
      setBadge("Waiting for Viewer Retry", "warn");
      viewerStatusVal.textContent = "Lost (Retry Ready)";
    }
  };

  const offer = await pc.createOffer({
    offerToReceiveAudio: false,
    offerToReceiveVideo: false
  });
  await pc.setLocalDescription(offer);
  sendSignal({ type: "offer", sdp: pc.localDescription });
  appendLog("Sent WebRTC SDP offer to authorized viewer.");
}

function connectSignaling() {
  return new Promise((resolve, reject) => {
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${location.host}/signal`);
    socket = ws;

    let settled = false;

    ws.onopen = () => {
      const { width, height } = parseResolution();
      const fps = Number(fpsSelect.value) || 30;
      ws.send(JSON.stringify({
        type: "register_sender",
        resolution: `${width}x${height}`,
        fps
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

      if (msg.type === "sender_registered") {
        pairingCodeDisplay.textContent = msg.pairingCode;
        logFileVal.textContent = msg.logFileName;
        regenCodeBtn.disabled = false;
        setBadge("Waiting for Viewer", "warn");
        viewerStatusVal.textContent = "Waiting";
        appendLog(`Session started (${msg.sessionId}). Pairing code: ${msg.pairingCode}`);
        if (!settled) {
          settled = true;
          resolve();
        }
        return;
      }

      if (msg.type === "code_regenerated") {
        pairingCodeDisplay.textContent = msg.pairingCode;
        appendLog(`Pairing code rotated to ${msg.pairingCode}`);
        return;
      }

      if (msg.type === "viewer_joined") {
        clearAlert();
        regenCodeBtn.disabled = true;
        viewerStatusVal.textContent = msg.isRecovery ? "Reconnecting..." : "Pairing...";
        appendLog(msg.isRecovery ? "Viewer reconnected via Retry — renegotiating WebRTC." : "Viewer authenticated — starting WebRTC offer.");
        try {
          await createAndSendOffer();
        } catch (err) {
          appendLog(`Offer error: ${err.message}`);
        }
        return;
      }

      if (msg.type === "answer") {
        if (!peerConnection || !msg.sdp) return;
        try {
          await peerConnection.setRemoteDescription(new RTCSessionDescription(msg.sdp));
          for (const cand of pendingIceCandidates) {
            await peerConnection.addIceCandidate(new RTCIceCandidate(cand));
          }
          pendingIceCandidates = [];
          appendLog("Applied WebRTC SDP answer from viewer.");
        } catch (err) {
          appendLog(`Failed to apply answer: ${err.message}`);
        }
        return;
      }

      if (msg.type === "ice_candidate") {
        if (!msg.candidate) return;
        if (peerConnection && peerConnection.remoteDescription) {
          try {
            await peerConnection.addIceCandidate(new RTCIceCandidate(msg.candidate));
          } catch {
            // ignore stale candidates
          }
        } else {
          pendingIceCandidates.push(msg.candidate);
        }
        return;
      }

      if (msg.type === "viewer_left") {
        closePeerConnection();
        regenCodeBtn.disabled = false;
        setBadge("Waiting for Viewer", "warn");
        viewerStatusVal.textContent = "Disconnected";
        appendLog(`Viewer disconnected (${msg.reason || "closed"}). Camera remains ready for reconnect.`);
        return;
      }

      if (msg.type === "viewer_telemetry" && msg.sample) {
        const s = msg.sample;
        const summary = msg.summary;
        viewerResVal.textContent = s.width && s.height ? `${s.width}×${s.height}` : "--";
        viewerFpsVal.textContent = `${Number(s.fps ?? 0).toFixed(1)} fps`;
        viewerBitrateVal.textContent = `${Math.round(Number(s.bitrateKbps ?? 0))} kbps`;
        const peakGap = summary ? summary.longestFrameGapMs : s.maxFrameGapMs;
        viewerGapVal.textContent = `${Math.round(Number(peakGap ?? 0))} ms`;
        const elapsed = Number(s.elapsedSec ?? 0);
        const mm = String(Math.floor(elapsed / 60)).padStart(2, "0");
        const ss = String(elapsed % 60).padStart(2, "0");
        senderStabilityElapsed.textContent = `${mm}:${ss} / 30:00`;
        senderStabilityElapsed.style.color = elapsed >= 1800 ? "var(--green)" : "inherit";
        if (elapsed >= 1800 && !stabilityTargetNotified) {
          stabilityTargetNotified = true;
          showAlert("30-minute stability target reached! You can stop the stream and analyze the CSV log.", "ok");
          appendLog("30-minute stability target (1800s) reached.");
        }
        if (s.connectionState === "stale") {
          setBadge("Viewer Picture Stale", "warn");
        } else if (s.connectionState === "connected") {
          setBadge("Streaming Live", "ok");
        }
        return;
      }

      if (msg.type === "security_alert") {
        rejectedTotal += 1;
        rejectedVal.textContent = String(rejectedTotal);
        if (msg.event === "invalid_code") {
          showAlert("Security alert: Rejected a viewer attempt with an incorrect pairing code.", "warn");
          appendLog(`Rejected wrong pairing code attempt (#${msg.attempts}).`);
        } else if (msg.event === "second_viewer_rejected") {
          showAlert("Security alert: Rejected a second simultaneous viewer attempt.", "warn");
          appendLog(`Rejected second simultaneous viewer (#${msg.attempts}).`);
        }
      }
    };

    ws.onerror = () => {
      if (!settled) {
        settled = true;
        reject(new Error("WebSocket signaling connection failed"));
      }
    };

    ws.onclose = () => {
      clearInterval(pingTimer);
      if (isStreaming) {
        setBadge("Signaling Disconnected", "err");
        appendLog("Signaling WebSocket closed unexpectedly.");
      }
    };
  });
}

async function startStream() {
  clearAlert();
  startBtn.disabled = true;
  resolutionSelect.disabled = true;
  fpsSelect.disabled = true;

  const { width, height } = parseResolution();
  const fps = Number(fpsSelect.value) || 30;

  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error(`Camera API unavailable. Open sender on http://localhost:${location.port || 5055}/sender on the laptop.`);
    }

    // Explicitly disable microphone capture (`audio: false`)
    localStream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: width },
        height: { ideal: height },
        frameRate: { ideal: fps, max: 30 }
      },
      audio: false
    });

    localVideo.srcObject = localStream;
    cameraPlaceholder.classList.add("hidden");

    const track = localStream.getVideoTracks()[0];
    const settings = track.getSettings ? track.getSettings() : {};
    appendLog(`Webcam opened: ${settings.width || width}x${settings.height || height} @ ${Math.round(settings.frameRate || fps)} fps (mic disabled).`);

    isStreaming = true;
    await connectSignaling();
    stopBtn.disabled = false;
  } catch (err) {
    showAlert(`Failed to start stream: ${err.message}`, "err");
    appendLog(`Start error: ${err.message}`);
    await stopStream();
  }
}

async function stopStream() {
  isStreaming = false;
  clearInterval(pingTimer);
  closePeerConnection();

  if (socket) {
    try {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "sender_stopped" }));
      }
      socket.close(1000, "Sender stopped");
    } catch {
      // ignore
    }
    socket = null;
  }

  // Fully release webcam hardware so camera LED turns off immediately
  if (localStream) {
    for (const track of localStream.getTracks()) {
      track.stop();
    }
    localStream = null;
  }

  localVideo.srcObject = null;
  cameraPlaceholder.classList.remove("hidden");
  pairingCodeDisplay.textContent = "------";
  setBadge("Camera Stopped", "idle");
  viewerStatusVal.textContent = "None";
  viewerResVal.textContent = "--";
  viewerFpsVal.textContent = "--";
  viewerBitrateVal.textContent = "--";
  senderStabilityElapsed.textContent = "00:00 / 30:00";
  senderStabilityElapsed.style.color = "inherit";
  stabilityTargetNotified = false;

  startBtn.disabled = false;
  stopBtn.disabled = true;
  regenCodeBtn.disabled = true;
  resolutionSelect.disabled = false;
  fpsSelect.disabled = false;

  appendLog("Stream stopped and webcam released.");
}

startBtn.addEventListener("click", startStream);
stopBtn.addEventListener("click", stopStream);
regenCodeBtn.addEventListener("click", () => {
  sendSignal({ type: "regenerate_code" });
});

window.addEventListener("beforeunload", () => {
  if (localStream) {
    for (const track of localStream.getTracks()) {
      track.stop();
    }
  }
});

loadNetworkUrls();
