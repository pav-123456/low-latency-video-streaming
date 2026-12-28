# Project Explanation, Architecture & Tech Stack

A complete guide to the **Low-Latency Local Wi-Fi Live Video Streaming** prototype — covering how the frontend, backend, WebRTC pipeline, security, recovery, and measurement tools work, plus how to explain them during a live demonstration or interview.

---

## 1. High-Level Overview

This prototype streams live webcam video from a **Windows laptop** to an **Android phone** over a **local password-protected Wi-Fi / hotspot** with **internet access switched off**.

### Why WebRTC (`RTCPeerConnection`) Was Chosen
- **Direct Peer-to-Peer Media**: Video packets flow directly between the laptop and phone over local Wi-Fi UDP/RTP rather than passing through the Node.js server.
- **No Segment Buffering**: Unlike HLS or DASH (which batch video into multi-second segments), WebRTC sends frames immediately after capture and encoding, keeping glass-to-glass latency low (~223–493 ms in our tests).
- **100% Offline Capable**: Configured with `iceServers: []` (no external STUN or TURN servers) and zero external CDNs, fonts, or scripts—everything needed to load and pair lives on the local Node server.
- **Browser-Native Mobile Viewer**: Works directly in Chrome for Android in both Portrait and Landscape orientations without installing an APK.

---

## 2. Tools, Technologies & Third-Party Libraries

### Runtime & Backend Stack (`backend/`)
| Tool / Library | Version | Role in Project |
|---|---|---|
| **Node.js** | `v22.16.0` | JavaScript runtime executing the signaling server, CSV logger, CLI analysis scripts, and automated test suite (`node --test`). |
| **Express** (`express`) | `^5.1.0` | Serves static frontend files (`/`, `/sender`, `/viewer`) locally and exposes REST APIs (`/api/health`, `/api/network-info`, `/api/logs`, `/api/logs/:filename/summary`, `/api/telemetry`, `/api/delay-report`). |
| **WebSocket** (`ws`) | `^8.18.0` | Powers the `/signal` WebSocket server for temporary pairing-code validation, single-viewer enforcement, WebRTC SDP/ICE message exchange, 2-second ping/pong heartbeats, and 1 Hz telemetry ingestion. |
| **Nodemon** (`nodemon`) *(dev only)* | `^3.1.10` | Optional auto-restart watcher during local development (`npm run dev`). |
| **Node Built-ins** (`http`, `os`, `fs`, `path`, `crypto`, `node:test`) | Built-in | HTTP server creation, Wi-Fi/Hotspot IPv4 detection (`os.networkInterfaces()`), 6-digit pairing codes (`crypto.randomInt`), CSV file persistence, and automated unit/integration tests. |

### Frontend Stack (`frontend/` — Zero External Dependencies)
| Technology / Browser API | Where Used | Role in Project |
|---|---|---|
| **HTML5 & CSS3** | `index.html`, `sender.html`, `viewer.html`, `style.css` | Responsive dark-mode UI; `object-fit: contain` prevents video stretching in Portrait and Landscape orientations; adaptive landscape side-panel layout (`@media (orientation: landscape)`). |
| **Vanilla JavaScript (ES6+)** | `sender.js`, `viewer.js`, `index.html` | Client-side WebRTC negotiation, UI state transitions, CSV export, and delay calculator parsing without any external framework or CDN. |
| **MediaDevices API** (`getUserMedia`) | `sender.js` | Captures laptop webcam (`640 × 480` default or `1280 × 720` optional) with `audio: false` (microphone disabled) and releases hardware tracks immediately via `track.stop()`. |
| **WebRTC API** (`RTCPeerConnection`) | `sender.js`, `viewer.js` | Local peer-to-peer video transport (`iceServers: []`), sender bitrate/framerate tuning (`maintain-framerate`, VP8/H.264 codec preference), and receiver low-latency playout (`playoutDelayHint = 0`, `jitterBufferTarget = 0`). |
| **WebRTC Stats & Frame Callbacks** (`getStats()`, `requestVideoFrameCallback`) | `viewer.js` | Measures live resolution, FPS, bitrate, decoded frame count, packet loss, first-frame latency, and longest frame gap; triggers `< 3s` stale warning (`STALE_THRESHOLD_MS = 2000`). |
| **WebSocket & SessionStorage** | `sender.js`, `viewer.js` | Connects to `/signal` for pairing and preserves a per-tab `viewerId` in `sessionStorage` so **Retry** reconnects cleanly after a Wi-Fi drop. |

### Testing, Analysis & Packaging Tools
| Tool / Script | Command | Purpose |
|---|---|---|
| **Automated Test Suite** (`tests/signaling.test.js`) | `npm test` | Verifies zero external internet/STUN references, 30-sample delay math, HTTP endpoints, wrong-code rejection, single-viewer lock, Retry recovery, CSV logging, and clean stop. |
| **Delay Analyzer** (`scripts/analyze-delay.js`) | `npm run analyze-delay -- <file>` | Computes sorted visible delays, median (average of 15th & 16th readings), 95th percentile (29th reading), max, and pass/fail targets. |
| **Stability CSV Analyzer** (`scripts/analyze-stability.js`) | `npm run analyze-stability -- <file>` | Summarizes 1-second stability CSV logs (duration, average FPS, average bitrate, longest frame gap, stalls `>= 2s`, disconnects). |
| **Git / GitHub & Render** | Private Repo + Cloud Preview | Source control, private submission hosting, and optional HTTPS preview (`https://low-latency-video-streaming.onrender.com`). |

---

## 3. Architecture & Data Flow

```text
+--------------------------+          WebSocket (/signal)           +--------------------------+
|   Laptop Sender Browser  | <====================================> |  Node.js Express + ws    |
|  (/sender, sender.js)    |   register_sender / pairing code /     |  (server.js,             |
|                          |   offer / answer / ice_candidate /     |   signaling.js,          |
|  - getUserMedia(video)   |   1 Hz viewer_telemetry                |   logger.js)             |
|  - audio: false (no mic) |                                        |                          |
+------------+-------------+                                        +------------+-------------+
             |                                                                   ^
             |  Direct Local Wi-Fi WebRTC (UDP/RTP, iceServers: [])              | WebSocket (/signal)
             |  VP8 / H.264 video stream (no server relay)                       | join_viewer / Retry /
             v                                                                   | 1 Hz stats -> logs/*.csv
+--------------------------+                                                     |
|   Phone Viewer Browser   | <---------------------------------------------------+
|  (/viewer, viewer.js)    |
|                          |
|  - Portrait / Landscape  |
|  - Stale check (2000 ms) |
|  - Delay timer strip     |
+--------------------------+
```

---

## 4. File-by-File Code Explanation

### Backend (`backend/`)
1. **`backend/server.js`** (`createAppServer`, `getLocalNetworkAddresses`):
   - Serves `frontend/` over HTTP on port `5055` (configurable via `PORT`, e.g., Render sets `PORT=10000`) and binds dual-stack (`server.listen(PORT)`) so `localhost` (`::1`/`127.0.0.1`) and Wi-Fi IPs always hit the same process.
   - Scans `os.networkInterfaces()` to prioritize Windows Mobile Hotspot (`192.168.137.1`) and Wi-Fi adapters while deprioritizing virtual interfaces (`vEthernet`, `WSL`, `Hyper-V`).
   - Provides REST endpoints:
     - `GET /api/health`: Server & active sender/viewer status.
     - `GET /api/network-info`: Detected local viewer URLs for the phone.
     - `GET /api/logs` & `GET /api/logs/:filename`: Lists and downloads recorded CSV/JSON logs.
     - `GET /api/logs/:filename/summary`: Runs `analyzeStabilityCsv()` on any `.csv` log.
     - `POST /api/telemetry`: HTTP fallback to flush buffered 1 Hz samples after a Wi-Fi drop.
     - `POST /api/delay-report`: Runs `analyzeDelayReadings()` on 30 paired timer readings.

2. **`backend/signaling.js`** (`setupSignaling`):
   - Maintains single active `sender` and single active `viewer` state over WebSocket (`/signal`).
   - Generates a random 6-digit temporary pairing code (`crypto.randomInt(100000, 1000000)`) when the sender starts.
   - Enforces security:
     - `NO_ACTIVE_SENDER`: Rejects viewer if laptop stream is not started.
     - `INVALID_CODE`: Rejects wrong pairing code and sends a `security_alert` to the laptop sender.
     - `VIEWER_ALREADY_CONNECTED`: Rejects a second simultaneous viewer with a different `viewerId`.
     - **Recovery**: Allows the **same** `viewerId` to reconnect cleanly when tapping **Retry** without restarting the laptop sender.
   - Runs a 2-second WebSocket `ping`/`pong` heartbeat (`HEARTBEAT_INTERVAL_MS = 2000`) to detect silent Wi-Fi drops quickly.

3. **`backend/logger.js`** (`SessionLogger`, `analyzeStabilityCsv`):
   - Writes 1-second CSV rows (`timestamp, elapsed_sec, connection_state, width, height, fps, bitrate_kbps, frame_gap_ms, max_frame_gap_ms, frames_decoded, packets_lost`) into `logs/`.
   - Evaluates any recorded CSV against the 30-minute (`>= 1800 s`), `>= 15 fps`, `< 2000 ms` max gap, and `0` disconnect targets.

4. **`backend/delayStats.js`** (`analyzeDelayReadings`):
   - Implements the PDF's exact formula: sorts 30 readings ascending, computes the **Median** as `(sorted[14] + sorted[15]) / 2` (average of 15th & 16th), and takes `sorted[28]` (29th reading) for the **95th percentile**, plus min/max and pass/fail flags (`<= 300 ms` median, `<= 500 ms` 95th).

### Frontend (`frontend/`)
1. **`frontend/index.html` (Hub)**:
   - Role selector (`/sender`, `/viewer`), live server health badge, copyable local Wi-Fi URLs, stability log table with one-click **Analyze** & **Download**, and the **30-Sample Visible Delay Calculator**.
2. **`frontend/sender.html` & `frontend/sender.js` (Laptop Sender)**:
   - Start/Stop controls, resolution (`640 × 480` / `1280 × 720`) & target FPS (`30` / `20` / `15`) selectors, local camera preview, temporary 6-digit code card, step-by-step phone instructions, live telemetry mirror, security alert banner, and `00:00 / 30:00` stability progress tracker.
   - Sets `audio: false` (no microphone) and stops all tracks on Stop (`track.stop()`) so the webcam hardware LED turns off immediately.
3. **`frontend/viewer.html`, `frontend/viewer.js`, `frontend/style.css` (Phone Viewer)**:
   - High-contrast millisecond **Live Delay Timer** (`SSS.mmm s`) with **Big** / **Normal** and **Zero** buttons for the 2-device screenshot delay test.
   - **Connect**, **Disconnect**, **Retry** controls, connection state badge, `00:00 / 30:00` stability counter, received resolution, FPS, bitrate, max frame gap, and `1ST FRAME` timer.
   - Monitors frame arrival every `250 ms` (`STALE_THRESHOLD_MS = 2000`) to warn within 2 seconds if frames freeze, buffers telemetry locally while offline, and supports in-browser **CSV** export.

---

## 5. Measured Results Summary (Hardware Tests)

Tested on **ASUS Laptop (Windows 11 23H2, Chrome 159)** + **Redmi 12 (Android 15, Chrome 158)**:

| Measure | PDF Target | Measured Result | Status |
|---|---|---|---|
| **Video Quality** | `640 × 480`, avg `>= 15 fps` | `640 × 480`, avg `9.88 fps` (indoor night run); `24.0–30.0 fps` in daylight | **FAIL** *(night low-light)* / **PASS** *(daylight)* |
| **Connection Time** | First frame `<= 5 s` (3 trials) | `1.19 s`, `1.52 s`, `1.67 s` | **PASS** |
| **Visible Delay** | Median `<= 300 ms`, 95th `<= 500 ms` (30 samples) | Min `223 ms`, Median `372 ms`, 95th `493 ms`, Max `613 ms` | Median: **FAIL** / 95th: **PASS** |
| **30-Min Stability** | `30 min`, no disconnect or `>= 2 s` freeze | `30m 32s` (`1832` samples), max gap `400 ms`, `0` freezes/drops | **PASS** |
| **Recovery** | First frame `<= 10 s` after connectivity returns (3 trials) | `0.84 s`, `5.95 s`, `6.22 s` | **PASS** |
| **Private Connection** | Reject wrong code & 2nd viewer; no mic/recording | Verified live (`08`, `10`, `12` screenshots) & `npm test` (`4/4`) | **PASS** |

Full evidence, 30 paired readings, stability CSV, and 15 sample screenshots are documented in [`docs/TEST_EVIDENCE_TEMPLATE.md`](TEST_EVIDENCE_TEMPLATE.md).
