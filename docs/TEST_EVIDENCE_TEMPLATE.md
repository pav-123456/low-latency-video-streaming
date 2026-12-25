# Test Evidence & Submission Report

> Complete this template after running the live hardware tests (laptop webcam + Android phone over offline Wi-Fi hotspot). Exclude all Wi-Fi hotspot passwords before submitting.

## 1. Tested Device & Software Versions

| Component | Details |
|---|---|
| Laptop Model & OS | ASUS Laptop (`8.00 GB RAM`) • `Windows 11 Version 23H2 (Build 22631.6199)` |
| Laptop Browser (Sender) | `Google Chrome 159.0.8154.113 (64-bit)` (and Edge / VS Code Browser) |
| Phone Model & OS | `Redmi 12 (23053RN02I)` • `Android 15` (`Xiaomi HyperOS 2.0.204.0.VMXINXM`, Build `AP3A.240905.015.A2`) |
| Phone Browser (Viewer) | `Chrome for Android 158.0.8127.107 (64-bit)` |
| Node.js Runtime | `v22.16.0` |
| Third-Party Packages | `express ^5.1.0`, `ws ^8.18.0` |
| Hotspot Mode Used | Local Wi-Fi / WPA2 Hotspot (Internet / Mobile Data OFF during demo) |

---

## 2. Performance Targets Pass / Fail Table

| Measure | Target | Measured Result | Status (PASS / FAIL) |
|---|---|---|---|
| **Video quality** | 640 × 480 with average >= 15 received fps | `640 × 480`, avg `9.88` fps (30-min indoor night run); `24.0–30.0` fps in daylight | **FAIL** *(indoor low-light)* / **PASS** *(daylight)* |
| **Connection time** | First frame within 5 s of tapping Connect (all 3 trials) | Trial 1: `1.19` s (`1190 ms`), Trial 2: `1.52` s (`1524 ms`), Trial 3: `1.67` s (`1668 ms`) | **PASS** |
| **Visible delay** | Median <= 300 ms and 95th percentile <= 500 ms (30 samples) | Median: `372` ms, 95th: `493` ms, Max: `613` ms | Median: **FAIL** / 95th: **PASS** |
| **Stability** | 30 minutes without unexpected disconnect or >= 2 s freeze | Duration: `30m 32s` (`1832` samples), Longest frame gap: `400` ms, Stalls `>= 2s`: `0` | **PASS** |
| **Recovery** | First frame within 10 s of tapping Retry after Wi-Fi returns (all 3 trials) | Trial 1: `0.84` s (`35c3fe36.csv` `connecting -> connected`), Trial 2: `5.95` s (`54958c41.csv` `stale -> connected`), Trial 3: `6.22` s (`54958c41.csv` `stale -> connected`) *(from recorded `logs/*.csv` transitions)* | **PASS** |
| **Private connection** | Incorrect code rejected; 2nd simultaneous viewer rejected; mic & recording disabled | Verified in live screenshots (`08`, `10`, `12`) & `npm test` (4/4) | **PASS** |

---

## 3. 30 Paired Timer Readings (Visible Delay Test)

- Warm-up duration before reading 1: `30 seconds`
- Source dataset & report: [`docs/evidence/delay_readings_30.json`](evidence/delay_readings_30.json) and [`docs/evidence/delay_report_30samples.json`](evidence/delay_report_30samples.json)
- Summary: **Min** = `223 ms` | **Median (avg of 15th & 16th sorted)** = `372 ms` | **95th Percentile (29th sorted)** = `493 ms` | **Max** = `613 ms`

| # | Live Timer (s) | Delayed Timer (s) | Delay (ms) |
|---|---|---|---|
| 1 | 54.221 | 53.993 | 228 |
| 2 | 31.606 | 31.383 | 223 |
| 3 | 36.338 | 35.983 | 355 |
| 4 | 62.824 | 62.383 | 441 |
| 5 | 73.037 | 72.580 | 457 |
| 6 | 104.999 | 104.576 | 423 |
| 7 | 117.701 | 117.306 | 395 |
| 8 | 147.545 | 146.932 | 613 |
| 9 | 181.101 | 180.631 | 470 |
| 10 | 187.005 | 186.588 | 417 |
| 11 | 197.827 | 197.386 | 441 |
| 12 | 32.851 | 32.358 | 493 |
| 13 | 45.575 | 45.200 | 375 |
| 14 | 60.775 | 60.433 | 342 |
| 15 | 65.591 | 65.258 | 333 |
| 16 | 70.372 | 70.035 | 337 |
| 17 | 78.686 | 78.308 | 378 |
| 18 | 89.374 | 89.005 | 369 |
| 19 | 102.786 | 102.335 | 451 |
| 20 | 115.194 | 114.883 | 311 |
| 21 | 135.992 | 135.683 | 309 |
| 22 | 139.127 | 138.763 | 364 |
| 23 | 147.976 | 147.598 | 378 |
| 24 | 151.128 | 150.791 | 337 |
| 25 | 157.075 | 156.736 | 339 |
| 26 | 163.248 | 162.933 | 315 |
| 27 | 179.689 | 179.356 | 333 |
| 28 | 184.520 | 184.203 | 317 |
| 29 | 209.003 | 208.517 | 486 |
| 30 | 215.427 | 214.986 | 441 |

> Reproduced via `npm run analyze-delay -- docs/evidence/delay_readings_30.json`.

---

## 4. 30-Minute Stability Log Summary

- **CSV Log File**: [`docs/evidence/stability_30min_2026-12-25.csv`](evidence/stability_30min_2026-12-25.csv) *(copied from `logs/stability_2026-12-25T16-37-30-460Z_dd1b0727.csv`)*
- **Duration**: `30:32` (`1832` s)
- **Total Samples Logged (1 Hz)**: `1832`
- **Resolution**: `640 × 480`
- **Average Received FPS**: `9.88 fps`
- **Average Bitrate (kbps)**: `1123.8 kbps`
- **Longest Frame Gap (ms)**: `400 ms`
- **Stalls >= 2000 ms**: `0`
- **Unexpected Disconnects / Stale Events**: `0`

> Reproduced via `npm run analyze-stability -- docs/evidence/stability_30min_2026-12-25.csv`.

---

## 5. Sample Screenshots Checklist & Captured Evidence

- [x] Laptop sender with local camera preview, temporary pairing code, and telemetry ([`02_laptop_sender_live_pairing.png`](screenshots/02_laptop_sender_live_pairing.png), [`03_laptop_sender_webrtc_event_log.png`](screenshots/03_laptop_sender_webrtc_event_log.png))
- [x] Laptop sender stopped & webcam hardware released ([`04_laptop_sender_camera_stopped_released.png`](screenshots/04_laptop_sender_camera_stopped_released.png))
- [x] Offline Hub page with LAN URL detection & recorded CSV logs ([`01_hub_server_and_logs.png`](screenshots/01_hub_server_and_logs.png))
- [x] Phone viewer in **Portrait** mode showing live video, status, resolution (`640 × 480`), FPS, bitrate (`1152 kbps`), and first-frame connect time ([`05_phone_viewer_portrait_connected.jpg`](screenshots/05_phone_viewer_portrait_connected.jpg), [`09_phone_viewer_portrait_640x480_1152kbps.jpg`](screenshots/09_phone_viewer_portrait_640x480_1152kbps.jpg))
- [x] Phone viewer in **Landscape** mode showing non-stretched `640 × 480` live video ([`07_phone_viewer_landscape_connected.jpg`](screenshots/07_phone_viewer_landscape_connected.jpg))
- [x] Wrong pairing code rejection ([`08_phone_viewer_wrong_code_rejected.jpg`](screenshots/08_phone_viewer_wrong_code_rejected.jpg))
- [x] Phone viewer disconnected state with Retry recovery button ready ([`06_phone_viewer_disconnected_retry.jpg`](screenshots/06_phone_viewer_disconnected_retry.jpg))
- [x] Second simultaneous viewer rejection (`VIEWER_ALREADY_CONNECTED`) + sender security alert ([`10_second_viewer_rejected.png`](screenshots/10_second_viewer_rejected.png), [`12_sender_security_alert_second_viewer.png`](screenshots/12_sender_security_alert_second_viewer.png))
- [x] Stale / Link Drop warning during Wi-Fi interruption ([`11_phone_viewer_stale_link_drop.jpg`](screenshots/11_phone_viewer_stale_link_drop.jpg))
- [x] Visible delay screenshot showing live timer (`054.221 s`) above video and delayed timer (`053.993 s`) inside video (~`228 ms` delay) ([`13_phone_viewer_visible_delay_timer.jpg`](screenshots/13_phone_viewer_visible_delay_timer.jpg))
- [x] 30-minute stability test completion (`30:32 / 30:00`, `400 ms` max frame gap, zero disconnects) ([`14_sender_30min_stability_complete.png`](screenshots/14_sender_30min_stability_complete.png), [`15_phone_viewer_30min_stability_complete.jpg`](screenshots/15_phone_viewer_30min_stability_complete.jpg))

### Embedded Sample Screenshots

| Description | Screenshot |
|---|---|
| **Hub (`localhost:5055`)**: Server status, Wi-Fi URL, CSV logs, and 30-sample delay calculator | ![Hub Page](screenshots/01_hub_server_and_logs.png) |
| **Laptop Sender (`/sender`)**: Local preview, 6-digit pairing code (`297441`), Wi-Fi instructions, and telemetry | ![Laptop Sender Live](screenshots/02_laptop_sender_live_pairing.png) |
| **Laptop Sender Event Log**: Pairing authentication, SDP offer/answer, and WebRTC ICE `connected` state | ![Laptop Sender Event Log](screenshots/03_laptop_sender_webrtc_event_log.png) |
| **Laptop Sender Stopped**: Webcam released cleanly (`Camera Stopped`) | ![Laptop Sender Stopped](screenshots/04_laptop_sender_camera_stopped_released.png) |
| **Phone Viewer (Portrait Connected)**: Live video, `Connected` state, `1344 ms` 1st frame, resolution, FPS, bitrate | ![Phone Viewer Portrait](screenshots/05_phone_viewer_portrait_connected.jpg) |
| **Phone Viewer (Portrait `640 × 480`)**: Live stream at `640 × 480`, `1152 kbps`, `279 ms` max gap, `1660 ms` 1st frame | ![Phone Viewer 640x480](screenshots/09_phone_viewer_portrait_640x480_1152kbps.jpg) |
| **Phone Viewer (Landscape Connected)**: Non-stretched `640 × 480` live video with side control panel | ![Phone Viewer Landscape](screenshots/07_phone_viewer_landscape_connected.jpg) |
| **Wrong Pairing Code Rejected**: Entered `000008` -> `Rejected` (`Incorrect pairing code`) | ![Wrong Pairing Code Rejected](screenshots/08_phone_viewer_wrong_code_rejected.jpg) |
| **Second Simultaneous Viewer Rejected**: Rejected second viewer (`another viewer is already connected`) | ![Second Viewer Rejected](screenshots/10_second_viewer_rejected.png) |
| **Sender Security Alert**: Laptop sender logs `Rejected a second simultaneous viewer attempt` | ![Sender Security Alert](screenshots/12_sender_security_alert_second_viewer.png) |
| **Stale / Link Drop Warning**: `Stale / Link Drop` badge and warning banner on Wi-Fi interruption (`Retry` ready) | ![Stale Link Drop Warning](screenshots/11_phone_viewer_stale_link_drop.jpg) |
| **Visible Delay (`054.221 s` vs `053.993 s`)**: Live timer above and delayed timer inside video (~`228 ms`), `640 × 480`, `238 ms` max gap, `1190 ms` 1st frame | ![Visible Delay](screenshots/13_phone_viewer_visible_delay_timer.jpg) |
| **30-Min Stability Complete (Sender)**: `30:32 / 30:00` elapsed, `640 × 480`, `1089 kbps`, `400 ms` max gap | ![Sender 30-Min Complete](screenshots/14_sender_30min_stability_complete.png) |
| **30-Min Stability Complete (Phone)**: `30:10 / 30:00`, `1810` CSV samples, `640 × 480`, `400 ms` max gap, `0` freezes `>= 2s` | ![Phone 30-Min Complete](screenshots/15_phone_viewer_30min_stability_complete.jpg) |
| **Phone Viewer (Disconnected / Retry Ready)**: Clean disconnect with `Retry` enabled without restarting app | ![Phone Viewer Disconnected](screenshots/06_phone_viewer_disconnected_retry.jpg) |

---

## 6. Missed Targets & Likely Causes (If Any)

- **Average FPS during 30-minute run (`9.88 fps` vs `>= 15 fps` target)**: The 30-minute stability test ran indoors at night (`22:07–22:37`), where the laptop webcam's hardware auto-exposure reduces capture rate to ~10 fps to brighten the sensor image. Under brighter daylight illumination (`205484` test session), the same prototype streamed at `24.0–30.0 fps` at `640 × 480`.
- **Visible delay median (`372 ms` vs `<= 300 ms` target; 95th percentile `493 ms` passed `<= 500 ms`)**: Primarily caused by (1) `8–10 fps` webcam auto-exposure in indoor lighting (adding ~67 ms per frame over 30 fps), (2) WebRTC receiver jitter-buffer expansion following transient Wi-Fi packet gaps (`1804 ms` / `8161 ms` max gap spikes seen in those sessions), and (3) camera + 60 Hz display refresh quantization in the 2-device screenshot method. Immediately after fresh pairing (`235790` and early `964233` samples), visible delay measured `223–228 ms`.
