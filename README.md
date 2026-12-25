# Low-Latency Live Video Streaming (Local Wi-Fi Prototype)

A 100% offline-capable prototype that streams a laptop webcam to an Android phone over local Wi-Fi using **WebRTC** (`iceServers: []`) and a lightweight **Node.js + Express + WebSocket (`ws`)** signaling server.

---

## 1. Technology Choice & Architecture

- **Transport (`RTCPeerConnection`, browser-native WebRTC)**:
  - Streams H.264 / VP8 video directly peer-to-peer over UDP/RTP between the laptop and phone on the local Wi-Fi subnet without going through the Node server.
  - Configured with `iceServers: []` (zero external STUN/TURN servers), `degradationPreference: "maintain-framerate"`, bounded bitrate (`1.2 Mbps` for 480p, `2.5 Mbps` for 720p), and `playoutDelayHint = 0` / `jitterBufferTarget = 0` to keep end-to-end latency well below 300 ms and connection time under 1–2 seconds.
- **Signaling & Telemetry (`Express` + `ws`)**:
  - Serves static frontend assets locally (zero external CDN requests, fonts, or scripts).
  - Enforces a temporary 6-digit pairing code, rejects wrong codes, rejects a second simultaneous viewer, supports same-viewer recovery via **Retry**, detects half-open Wi-Fi drops via 2-second WebSocket heartbeats, and records 1-second CSV performance logs to `logs/`.
- **Privacy & Safety**:
  - `audio: false` in `getUserMedia` (microphone capture disabled).
  - No `MediaRecorder` or disk video recording.
  - All webcam `MediaStreamTrack`s are stopped immediately when clicking **Stop Stream**.

### Third-Party Libraries & Roles
| Library | Version | Role |
|---|---|---|
| `express` | `^5.1.0` | Local HTTP static file server and REST API (`/api/health`, `/api/network-info`, `/api/logs`, `/api/telemetry`, `/api/delay-report`) |
| `ws` | `^8.18.0` | WebSocket signaling server (`/signal`) for pairing code validation, single-viewer enforcement, WebRTC SDP/ICE relay, heartbeat, and telemetry ingestion |
| `nodemon` *(dev only)* | `^3.1.10` | Optional auto-reload during local development (`npm run dev`) |

---

## 2. Exact Setup & Start Commands

> Dependencies (`node_modules/`) can be installed in advance. Once installed, **no internet connection is required**.

```powershell
# 1. Install dependencies (only needed once before going offline)
npm install

# 2. Run automated verification tests
npm test

# 3. Start the server (binds to 0.0.0.0:5055)
npm start
```

### Windows Firewall Note (First-Time Setup)
If the Android phone cannot open `http://<laptop-ip>:5055/viewer` over Wi-Fi, allow TCP port `5055` (or Node.js) on Private/Public Wi-Fi networks in Windows Defender Firewall:

```powershell
# Run in an elevated PowerShell if needed:
New-NetFirewallRule -DisplayName "Low-Latency-Video-Server-5055" -Direction Inbound -LocalPort 5055 -Protocol TCP -Action Allow
```

---

## 3. Offline Hotspot Connection Guide

1. **Switch off internet access**: Disable mobile data on the Android phone and disconnect any other internet links (Ethernet/secondary Wi-Fi) on the laptop.
2. **Create a password-protected Wi-Fi hotspot**:
   - **Option A (Windows Mobile Hotspot)**: Enable Mobile Hotspot with a WPA2/WPA3 password on the laptop, then connect the Android phone to that hotspot.
   - **Option B (Android Portable Hotspot)**: Enable a password-protected Wi-Fi hotspot on the Android phone (with mobile data OFF), then connect the laptop to that Wi-Fi network.
3. **Start the server** on the laptop:
   ```powershell
   npm start
   ```
   The terminal prints the exact `http://<laptop-ip>:5055/viewer` URLs detected on your local network interfaces.
4. **Open Laptop Sender**: Open `http://localhost:5055/sender` in Chrome or Edge on the laptop, choose resolution (`640 × 480` default, or `1280 × 720` optional), and click **Start Stream**.
5. **Open Phone Viewer**: Open Chrome on the Android phone and go to `http://<laptop-ip>:5055/viewer`.
6. **Pair & Stream**: Enter the 6-digit temporary pairing code displayed on the laptop sender and tap **Connect**.

---

## 4. Measuring Visible Delay (2-Device Method) & 30-Minute Stability

### Visible Delay (30 Samples)
1. On `/viewer`, the high-contrast **Live Delay Timer** (`SSS.mmm s`) appears directly above the video.
2. Aim the laptop webcam at the phone's timer strip so the delayed timer is visible inside the received video frame.
3. After 30 seconds of warm-up, take **30 readable screenshots** on the phone at least **5 seconds apart**.
4. For each screenshot, subtract the delayed timer inside the video from the live timer strip above it (e.g., `42.650 - 42.410 = 240 ms`).
5. Compute the official median (average of 15th and 16th sorted values) and 95th percentile (29th sorted value) using either:
   - The built-in calculator on `http://localhost:5055/` (`Hub` -> Section 4), **or**
   - The CLI tool:
     ```powershell
     npm run analyze-delay -- path/to/readings.csv
     ```

### 30-Minute Stability Log
- While the phone viewer is connected, it logs `{ timestamp, elapsed_sec, connection_state, width, height, fps, bitrate_kbps, frame_gap_ms, max_frame_gap_ms, frames_decoded, packets_lost }` every **1 second** automatically into `logs/stability_<timestamp>_<session>.csv`.
- You can download the CSV directly from the **CSV** button on the phone viewer or from `http://localhost:5055/` (`Hub` -> Section 3).

---

## 5. Live Demonstration Checklist

1. Verify mobile data and internet links are switched OFF.
2. Start server (`npm start`) and open `/sender` on laptop + `/viewer` on Android phone.
3. Click **Start Stream** on laptop -> confirm local preview opens and 6-digit code appears.
4. **Wrong code test**: Enter a wrong 6-digit code on phone -> confirm rejection message and security alert on laptop.
5. **Pair & Stream**: Enter the valid 6-digit code -> tap **Connect** -> verify first frame renders within 5 seconds.
6. **Second viewer test**: Open a second tab/phone with the same code -> confirm strict rejection (`another viewer is already connected`).
7. **Motion & Orientation**: Move an object in front of the webcam and rotate phone between portrait and landscape -> verify aspect ratio is preserved without stretching.
8. **10-Second Wi-Fi Drop & Recovery**: Toggle Wi-Fi off on the phone for 10 seconds -> confirm stale/disconnected warning appears within 3 seconds -> restore Wi-Fi -> tap **Retry** without restarting the app -> verify video resumes within 10 seconds.
9. **Stop & Release**: Click **Stop Stream & Release Camera** on the laptop -> verify webcam hardware LED turns off and preview clears.

---

## 6. Sample Screenshots

Captured live test screenshots are stored in `docs/screenshots/` and embedded in [docs/TEST_EVIDENCE_TEMPLATE.md](docs/TEST_EVIDENCE_TEMPLATE.md).
