import crypto from "crypto";
import { WebSocketServer, WebSocket } from "ws";
import { SessionLogger } from "./logger.js";

const HEARTBEAT_INTERVAL_MS = 2000;

function generatePairingCode() {
  return String(crypto.randomInt(100000, 1000000));
}

function safeSend(socket, payload) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
    return true;
  }
  return false;
}

/**
 * Sets up the WebRTC signaling server on /signal with:
 * - Single active laptop sender session
 * - Temporary 6-digit pairing code authentication
 * - Strict single-viewer enforcement (rejects second simultaneous viewer)
 * - Same-viewer recovery support (reconnect without restarting sender)
 * - WebSocket heartbeat to detect Wi-Fi drops quickly
 * - 1-second CSV performance telemetry logging
 */
export function setupSignaling(server, options = {}) {
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;

  const wss = new WebSocketServer({
    server,
    path: "/signal"
  });

  const state = {
    sender: null, // { socket, sessionId, code, resolution, fps, startedAt, logger }
    viewer: null, // { socket, viewerId, connectedAt }
    rejectedCodeAttempts: 0,
    rejectedSecondViewerAttempts: 0,
    lastLoggerSummary: null
  };

  function getStatusSnapshot() {
    return {
      senderActive: Boolean(state.sender && state.sender.socket.readyState === WebSocket.OPEN),
      viewerConnected: Boolean(state.viewer && state.viewer.socket.readyState === WebSocket.OPEN),
      sessionId: state.sender?.sessionId ?? null,
      resolution: state.sender?.resolution ?? null,
      startedAt: state.sender?.startedAt ?? null,
      rejectedCodeAttempts: state.rejectedCodeAttempts,
      rejectedSecondViewerAttempts: state.rejectedSecondViewerAttempts,
      telemetrySummary: state.sender?.logger?.getSummary() ?? state.lastLoggerSummary
    };
  }

  function clearViewer(reason = "Viewer disconnected") {
    if (!state.viewer) return;
    const oldViewer = state.viewer;
    state.viewer = null;
    if (state.sender) {
      safeSend(state.sender.socket, {
        type: "viewer_left",
        viewerId: oldViewer.viewerId,
        reason
      });
    }
  }

  function clearSender(reason = "Sender stopped the stream") {
    if (!state.sender) return;
    if (state.sender.logger) {
      state.lastLoggerSummary = state.sender.logger.getSummary();
    }
    const oldViewer = state.viewer;
    state.sender = null;
    state.viewer = null;

    if (oldViewer) {
      safeSend(oldViewer.socket, {
        type: "stream_ended",
        reason
      });
    }
  }

  function appendTelemetrySample(sample) {
    if (!sample || typeof sample !== "object") return null;
    const activeLogger = state.sender?.logger;
    if (!activeLogger) return null;

    const summary = activeLogger.appendSample(sample);
    state.lastLoggerSummary = summary;

    if (state.sender) {
      safeSend(state.sender.socket, {
        type: "viewer_telemetry",
        sample,
        summary
      });
    }
    return summary;
  }

  const heartbeatTimer = setInterval(() => {
    for (const client of wss.clients) {
      if (client.isAlive === false) {
        client.terminate();
        continue;
      }
      client.isAlive = false;
      try {
        client.ping();
      } catch {
        client.terminate();
      }
    }
  }, heartbeatIntervalMs);

  if (typeof heartbeatTimer.unref === "function") {
    heartbeatTimer.unref();
  }

  wss.on("close", () => {
    clearInterval(heartbeatTimer);
  });

  wss.on("connection", (socket) => {
    socket.isAlive = true;
    socket.role = null;

    socket.on("pong", () => {
      socket.isAlive = true;
    });

    safeSend(socket, {
      type: "connected",
      message: "Signaling server connected"
    });

    socket.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        safeSend(socket, {
          type: "error",
          message: "Invalid JSON signaling message"
        });
        return;
      }

      const { type } = msg || {};
      if (!type) return;

      // 1. Sender registers a new stream session and receives a temporary pairing code
      if (type === "register_sender") {
        // Replace any stale sender socket
        if (state.sender && state.sender.socket !== socket) {
          const previousSocket = state.sender.socket;
          clearSender("Replaced by a new sender session");
          try {
            previousSocket.close(1000, "Replaced by new sender");
          } catch {
            // ignore
          }
        }

        const sessionId = crypto.randomBytes(4).toString("hex");
        const code = generatePairingCode();
        const logger = new SessionLogger(sessionId);

        socket.role = "sender";
        state.sender = {
          socket,
          sessionId,
          code,
          resolution: msg.resolution || "640x480",
          fps: Number(msg.fps || 30),
          startedAt: new Date().toISOString(),
          logger
        };
        state.rejectedCodeAttempts = 0;
        state.rejectedSecondViewerAttempts = 0;

        safeSend(socket, {
          type: "sender_registered",
          sessionId,
          pairingCode: code,
          logFileName: logger.fileName
        });
        return;
      }

      // 2. Sender updates its pairing code (when idle)
      if (type === "regenerate_code") {
        if (!state.sender || state.sender.socket !== socket) {
          safeSend(socket, { type: "error", message: "Not registered as active sender" });
          return;
        }
        if (state.viewer && state.viewer.socket.readyState === WebSocket.OPEN) {
          safeSend(socket, {
            type: "error",
            message: "Cannot regenerate pairing code while a viewer is connected"
          });
          return;
        }
        state.sender.code = generatePairingCode();
        safeSend(socket, {
          type: "code_regenerated",
          pairingCode: state.sender.code
        });
        return;
      }

      // 3. Sender explicitly stops the stream and releases the webcam
      if (type === "sender_stopped") {
        if (state.sender && state.sender.socket === socket) {
          clearSender("Sender stopped the stream");
          safeSend(socket, { type: "sender_stopped_ack" });
        }
        return;
      }

      // 4. Phone viewer requests to join using temporary pairing code
      if (type === "join_viewer") {
        const viewerId = String(msg.viewerId || "").trim();
        const code = String(msg.code || "").trim();

        if (!state.sender || state.sender.socket.readyState !== WebSocket.OPEN) {
          safeSend(socket, {
            type: "join_rejected",
            reason: "NO_ACTIVE_SENDER",
            message: "No active laptop stream. Click Start Stream on the laptop first."
          });
          return;
        }

        if (!viewerId) {
          safeSend(socket, {
            type: "join_rejected",
            reason: "MISSING_VIEWER_ID",
            message: "Viewer session ID is missing."
          });
          return;
        }

        if (!code || code !== state.sender.code) {
          state.rejectedCodeAttempts += 1;
          safeSend(state.sender.socket, {
            type: "security_alert",
            event: "invalid_code",
            attempts: state.rejectedCodeAttempts,
            timestamp: new Date().toISOString()
          });
          safeSend(socket, {
            type: "join_rejected",
            reason: "INVALID_CODE",
            message: "Incorrect pairing code. Verify the 6-digit code shown on the laptop."
          });
          return;
        }

        // Enforce single simultaneous viewer (allow same viewerId to recover/reconnect)
        if (
          state.viewer &&
          state.viewer.socket.readyState === WebSocket.OPEN &&
          state.viewer.viewerId !== viewerId
        ) {
          state.rejectedSecondViewerAttempts += 1;
          safeSend(state.sender.socket, {
            type: "security_alert",
            event: "second_viewer_rejected",
            attempts: state.rejectedSecondViewerAttempts,
            timestamp: new Date().toISOString()
          });
          safeSend(socket, {
            type: "join_rejected",
            reason: "VIEWER_ALREADY_CONNECTED",
            message: "Connection rejected: another viewer is already connected."
          });
          return;
        }

        // If same viewer is reconnecting (e.g., after Wi-Fi drop), close the previous stale socket
        const isRecovery = Boolean(state.viewer && state.viewer.viewerId === viewerId);
        if (state.viewer && state.viewer.socket !== socket) {
          const staleSocket = state.viewer.socket;
          state.viewer = null;
          try {
            staleSocket.close(1000, "Viewer reconnected");
          } catch {
            // ignore
          }
        }

        socket.role = "viewer";
        socket.viewerId = viewerId;
        state.viewer = {
          socket,
          viewerId,
          connectedAt: new Date().toISOString()
        };

        safeSend(socket, {
          type: "joined",
          sessionId: state.sender.sessionId,
          viewerId,
          isRecovery,
          resolution: state.sender.resolution,
          logFileName: state.sender.logger.fileName
        });

        safeSend(state.sender.socket, {
          type: "viewer_joined",
          viewerId,
          isRecovery
        });
        return;
      }

      // 5. Phone viewer manually disconnects
      if (type === "leave_viewer") {
        if (state.viewer && state.viewer.socket === socket) {
          clearViewer("Viewer clicked Disconnect");
          safeSend(socket, { type: "left_ack" });
        }
        return;
      }

      // 6. WebRTC SDP Offer (sender -> authorized viewer)
      if (type === "offer") {
        if (!state.sender || state.sender.socket !== socket) {
          safeSend(socket, { type: "error", message: "Unauthorized offer" });
          return;
        }
        if (state.viewer) {
          safeSend(state.viewer.socket, {
            type: "offer",
            sdp: msg.sdp
          });
        }
        return;
      }

      // 7. WebRTC SDP Answer (authorized viewer -> sender)
      if (type === "answer") {
        if (!state.viewer || state.viewer.socket !== socket) {
          safeSend(socket, { type: "error", message: "Unauthorized answer" });
          return;
        }
        if (state.sender) {
          safeSend(state.sender.socket, {
            type: "answer",
            sdp: msg.sdp
          });
        }
        return;
      }

      // 8. Trickle ICE Candidates (between paired sender & viewer only)
      if (type === "ice_candidate") {
        if (state.sender && state.sender.socket === socket && state.viewer) {
          safeSend(state.viewer.socket, {
            type: "ice_candidate",
            candidate: msg.candidate
          });
        } else if (state.viewer && state.viewer.socket === socket && state.sender) {
          safeSend(state.sender.socket, {
            type: "ice_candidate",
            candidate: msg.candidate
          });
        }
        return;
      }

      // 9. 1-second telemetry from viewer -> log to CSV & mirror to sender UI
      if (type === "viewer_telemetry") {
        if (!state.viewer || state.viewer.socket !== socket) return;
        appendTelemetrySample(msg.sample);
        return;
      }

      // 10. Application-level ping/pong (useful over mobile browsers)
      if (type === "ping") {
        socket.isAlive = true;
        safeSend(socket, { type: "pong", ts: msg.ts ?? Date.now() });
      }
    });

    socket.on("close", () => {
      if (state.sender && state.sender.socket === socket) {
        clearSender("Laptop sender disconnected");
      } else if (state.viewer && state.viewer.socket === socket) {
        clearViewer("Viewer connection closed");
      }
    });

    socket.on("error", (error) => {
      console.error("WebSocket error:", error.message);
    });
  });

  return {
    wss,
    getStatusSnapshot,
    appendTelemetrySample,
    close: () => {
      clearInterval(heartbeatTimer);
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
      wss.close();
    }
  };
}
