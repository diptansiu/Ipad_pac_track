# AOD Network Tracker: implementation report and build brief

## 1. Purpose

Expand the existing `diptansiu/Ipad_pac_track` repository into a reliable, offline-first Internet diagnostics and network-management dashboard for iPad, mobile, and desktop browsers. Preserve the current dark iPadOS glass interface and lightweight PWA behavior. Implement the work incrementally instead of replacing the project with a new application.

Repository: <https://github.com/diptansiu/Ipad_pac_track>

The finished product should help a user measure connection quality, understand problems, compare networks, inspect privacy-related information, store local history, and export reports. It must clearly distinguish measurements that are possible in a browser from measurements that require a backend, router integration, or a local agent.

## 2. Current repository state

The repository is an offline-first PWA called **AOD Network Tracker**. It currently contains:

- A single-page iPadOS-style dashboard.
- Live latency and packet-loss monitoring.
- Jitter, minimum RTT, maximum RTT, average RTT, and stability scoring.
- Download and upload speed tests.
- Multiple probe targets, including Google DNS, Cloudflare, gstatic, example.com, a server echo target, and a custom HTTPS URL.
- A route-topology visualization panel.
- A live event and packet-style log stream.
- Connection information and browser Network Information API data where available.
- Battery information where supported.
- IndexedDB storage for probe and speed-test history.
- CSV export.
- A service worker and offline cache.
- Rust/Wasm support through `aether_core.wasm`.
- Local Express endpoints in `server.js`.
- Netlify static deployment configuration.

Important source areas:

- `index.html`: current UI, styles, application state, telemetry logic, charts, logs, and controls.
- `server.js`: local Express API for connection information, server-side probes, download tests, and upload tests.
- `sw.js` and `service-worker.js`: offline caching and service-worker operations.
- `js/aether-runtime.js`: browser runtime and IndexedDB/Wasm integration.
- `src/`: Rust/Wasm source.
- `netlify.toml`: current static Netlify configuration.
- `package.json`: local Node/Express scripts.

## 3. Critical architecture issue

The current Netlify configuration publishes the repository as static files. Netlify does not automatically run the long-lived Express process in `server.js`. The existing `/api/connection`, `/api/ping`, `/api/speedtest/download`, and `/api/speedtest/upload` routes therefore need an explicit deployment strategy.

Implement one of these approaches:

1. Preferred: convert the existing API behavior into Netlify Functions under `netlify/functions/` and update the frontend route calls.
2. Alternative: keep `server.js` for local development and deploy the API to Render, Railway, Fly.io, or another Node host. Configure the frontend API base URL through an environment setting.
3. Optional: use Supabase Edge Functions for selected server-side tests and Supabase for cloud synchronization.
4. Client-only fallback: use browser-compatible tests and show unavailable features as unavailable instead of simulating real results.

Do not silently display simulated data as real data. Keep live, simulated, cached, and unavailable states visibly different.

## 4. Product principles

- Keep the existing visual identity: dark glassmorphism, cyan/emerald/amber/crimson status colors, compact technical labels, and iPad-friendly controls.
- Keep the application usable offline.
- Store local data in IndexedDB, not only in memory.
- Avoid collecting personal data unless a feature needs it and the user has opted in.
- Never expose unrestricted server-side URL fetching. Use an allowlist, strict URL validation, timeouts, response-size limits, rate limits, and SSRF protection.
- Never claim that a browser performed ICMP ping, traceroute, router inspection, or full-device traffic monitoring when it did not.
- Explain browser limitations inside the UI.
- Add features in small, testable phases.
- Preserve existing controls and avoid breaking current monitoring behavior.
- Support touch targets of at least 44 CSS pixels on mobile and iPad layouts.
- Keep performance acceptable on Safari for iPadOS.

## 5. Feature scope

### 5.1 Dashboard and connection overview

Add or improve dashboard cards for:

- Online/offline status.
- Current connection type and effective type.
- Current target and probe mode.
- Current, minimum, maximum, and average latency.
- Jitter.
- Packet loss.
- Download speed.
- Upload speed.
- Stability score.
- Session uptime.
- Number of probes, successful probes, and failed probes.
- Data transferred by tests.
- Last connection change.
- Current public IP when the user explicitly enables IP lookup.

Each metric needs a value, unit, timestamp or freshness indicator, and a short explanation on tap or hover.

### 5.2 Advanced charts

Add a dedicated History/Charts view with:

- Latency over time.
- Jitter over time.
- Packet loss over time.
- Download and upload speed over time.
- Stability score over time.
- Online/offline timeline.
- Daily and weekly summaries.
- Minimum, average, and maximum bands.
- Target comparison chart.
- Network-profile comparison chart.

Chart controls should include time range, target, metric, and reset zoom. Use accessible text summaries for users who cannot read the chart visually.

### 5.3 Probe target manager

Allow users to save, edit, enable, disable, and delete probe targets. A target record should include:

- ID.
- Display name.
- HTTPS URL or approved server target key.
- Target type: server probe, browser HEAD/GET probe, or echo.
- Timeout.
- Probe interval.
- Expected HTTP status range.
- Enabled state.
- Created and updated timestamps.

Keep default targets in a safe built-in list. Custom browser probes must use HTTPS where possible. Server-side probes must use an allowlist or a strict validation policy.

### 5.4 Multi-target comparison

Add a comparison mode that probes several targets in sequence or in a bounded parallel batch. Display:

- Current latency.
- Average latency.
- Packet loss.
- Availability.
- Last success.
- Last failure.
- Target status.

Add a short diagnostic interpretation. For example, if one target fails while others work, identify a target-specific problem rather than declaring the whole connection offline.

### 5.5 Speed-test improvements

Keep the current download and upload tests, then add:

- Multiple payload sizes.
- Cancel button.
- Progress and current speed.
- Average speed.
- Peak speed.
- Test duration.
- Bytes transferred.
- Test result history.
- Test target/server label.
- Data-use warning before large tests.
- Retry with a clear reason.
- A quality rating based on user-selected use case.

Never call simulated throughput a real speed result. Label it as simulated or remove it from real metrics.

### 5.6 Network-quality interpretation

Add a quality panel for:

- General browsing.
- Video calls.
- Streaming.
- Online gaming.
- Cloud gaming.
- Large downloads.
- Remote desktop.

Use latency, jitter, packet loss, and throughput to generate a simple explanation. Avoid pretending that one score is universally accurate. Show the underlying values next to the rating.

Example:

```text
Video-call quality: Good
Latency: 42 ms
Jitter: 6 ms
Packet loss: 0.2%
Reason: The connection is stable enough for normal video calls.
```

### 5.7 Network problem diagnosis

Add rule-based diagnostics for:

- High latency.
- High jitter.
- Packet loss.
- Connection drops.
- Slow download.
- Slow upload.
- Slow DNS.
- Target-specific failure.
- All-target failure.
- Unstable speed.
- Possible congestion.
- Possible bufferbloat.
- Offline state.

Each diagnosis should include the observed values, likely causes, and practical next steps. Do not present a guess as a confirmed cause.

### 5.8 Bufferbloat test

Add an optional test that compares:

- Idle latency.
- Latency during download.
- Latency during upload.
- Latency increase under load.

Show a grade such as A through F and display the measurements used to calculate it. Make the test opt-in because it consumes bandwidth.

### 5.9 DNS diagnostics

Add a DNS section where technically possible:

- DNS lookup latency.
- DNS availability.
- DNS response status.
- IPv4 and IPv6 result comparison.
- Comparison of selected DNS-over-HTTPS endpoints.
- DNS failure history.
- DNS server label.

Clearly label browser DoH measurements as HTTPS endpoint measurements, not as proof of the device’s system DNS configuration.

### 5.10 Website and API diagnostics

Add a URL diagnostic tool for URLs that permit browser access or are checked through the backend. Display:

- HTTP status.
- Final URL.
- Redirect count when available.
- Response time.
- Time to first byte when available.
- Response size.
- HTTPS status.
- CORS result.
- Cache status where available.
- Error reason.

Do not promise DNS, TCP, TLS, or traceroute timing from a normal cross-origin browser request unless the backend provides those measurements.

### 5.11 Website uptime monitors

Add a monitor manager with:

- Name.
- HTTPS URL.
- Check interval.
- Timeout.
- Expected status code.
- Optional expected text or JSON field.
- Enabled state.
- Current status.
- Response time.
- Uptime percentage.
- Failure history.

Browser-only monitoring works while the app is open. Permanent monitoring requires a server-side scheduled job. Show this distinction in the UI.

### 5.12 History, reports, and exports

Add a history page with filters for:

- Today.
- Yesterday.
- Last 7 days.
- Last 30 days.
- Custom date range.
- Target.
- Network profile.
- Metric type.
- Failures only.

Add reports containing:

- Monitoring period.
- Availability.
- Average, minimum, and maximum latency.
- Jitter.
- Packet loss.
- Average download and upload speed.
- Number of tests.
- Number of failures.
- Longest outage.
- Most reliable target.
- Diagnostic notes.

Support CSV, JSON, TXT, and Markdown export first. Add PDF only if it can be generated reliably on the client or through a controlled backend.

### 5.13 Alerts

Add local alert rules for:

- Connection lost.
- Connection restored.
- Latency above a threshold.
- Jitter above a threshold.
- Packet loss above a threshold.
- Download below a threshold.
- Upload below a threshold.
- Target unavailable.
- Website monitor failure.
- Data-test quota reached.

Support in-app alerts first. Add browser notifications only after permission is requested. Do not claim reliable background alerts on iPadOS without a push-capable backend.

### 5.14 Saved network profiles

Allow profiles such as Home Wi-Fi, School Wi-Fi, Mobile Data, and Travel. Each profile can store:

- Name.
- Notes.
- Default targets.
- Probe interval.
- Timeout.
- Alert thresholds.
- Test-size preference.
- Expected performance values.
- Creation and update timestamps.

Use profiles to compare performance across locations and networks.

### 5.15 Privacy and IP information

Add an opt-in Privacy panel showing only information that the browser or approved API can provide:

- Public IP.
- Approximate IP region.
- ISP or organization if returned by the selected lookup service.
- ASN if available.
- Browser and OS information.
- Timezone.
- Language.
- Screen size.
- Secure-context state.
- Cookie and local-storage availability.
- Do Not Track state.
- Global Privacy Control state.
- WebRTC exposure result where technically valid.
- IPv4/IPv6 visibility.

Explain that IP geolocation is approximate. Do not store public IP or fingerprint data by default.

### 5.16 Logs

Improve the current log stream with:

- Search.
- Date filter.
- Target filter.
- Severity filter.
- Category filter.
- Pause.
- Clear.
- Copy.
- Export.
- Maximum retention setting.
- Pinned events.
- Human-readable error explanations.

Use categories such as `PROBE`, `SPEED`, `DNS`, `HTTP`, `SYSTEM`, `NETWORK`, `SECURITY`, `WARN`, and `ERROR`.

### 5.17 Offline and PWA behavior

Preserve and extend offline behavior:

- Open the dashboard offline.
- View previous history offline.
- View cached charts offline.
- Store settings offline.
- Store logs offline.
- Show the last successful sync time.
- Show service-worker version.
- Show cache size and asset count.
- Refresh cache.
- Clear cache.
- Export local data.
- Import a local backup.
- Queue local records for optional sync when online.

Bump the service-worker cache version whenever cached application files change.

## 6. Browser limitations that must be represented in the product

The implementation must not claim capabilities the browser does not have.

### Usually possible in a browser

- HTTP/HTTPS response timing.
- Browser-based download and upload tests.
- Online/offline events.
- Browser Network Information API where supported.
- IndexedDB storage.
- Service-worker caching.
- Local charts and reports.
- Public IP lookup through an explicit API request.
- Browser-visible user-agent and display information.
- Local in-app alerts.

### Usually unavailable or unreliable in a browser-only PWA

- True ICMP ping to arbitrary IP addresses.
- Traditional traceroute.
- Complete DNS configuration of the operating system.
- Wi-Fi SSID and signal strength on iPadOS.
- MAC address.
- Complete list of devices on the local network.
- Router configuration and connected-device traffic.
- Traffic from other applications.
- Reliable background monitoring after the PWA is closed.
- Permanent scheduled website monitoring.
- Exact physical location from an IP address.
- Exact ISP speed independent of the selected server.

For unavailable capabilities, show a clear label such as `Requires backend`, `Requires router integration`, `Requires local agent`, or `Not available in this browser`.

## 7. Backend implementation requirements

If Netlify is the target deployment, create Netlify Functions for the minimum API surface:

```text
netlify/functions/connection.js
netlify/functions/ping.js
netlify/functions/speed-download.js
netlify/functions/speed-upload.js
```

Use a shared utility module for:

- Target allowlisting.
- Timeout handling.
- Rate limiting where possible.
- Request validation.
- Error normalization.
- CORS policy.
- Response headers.
- SSRF protection.

Update the frontend to use a configurable API base URL. Local development should continue to use the existing Express server or a compatible local route.

For server-side endpoints:

- Accept only known target keys or validated HTTPS URLs.
- Reject private, loopback, link-local, and internal IP destinations.
- Disable redirects or validate every redirect destination.
- Apply short timeouts.
- Limit response size.
- Limit request frequency.
- Avoid logging sensitive request data.
- Return structured JSON errors.
- Never return arbitrary internal network content to the browser.

## 8. Suggested data models

### Probe result

```json
{
  "id": "uuid",
  "timestamp": 0,
  "targetId": "cloudflare",
  "targetLabel": "Cloudflare",
  "mode": "server",
  "ok": true,
  "status": 200,
  "rttMs": 42,
  "error": null,
  "networkProfileId": "home-wifi"
}
```

### Speed result

```json
{
  "id": "uuid",
  "timestamp": 0,
  "type": "download",
  "sizeBytes": 5242880,
  "durationMs": 520,
  "mbps": 80.65,
  "targetId": "primary-api",
  "networkProfileId": "home-wifi"
}
```

### Saved target

```json
{
  "id": "cloudflare",
  "name": "Cloudflare",
  "url": "https://one.one.one.one/",
  "type": "server",
  "timeoutMs": 3000,
  "intervalMs": 2000,
  "enabled": true
}
```

### Alert rule

```json
{
  "id": "high-latency",
  "metric": "latency",
  "operator": ">",
  "threshold": 250,
  "enabled": true,
  "cooldownMs": 300000
}
```

### Monitor

```json
{
  "id": "homepage",
  "name": "Main website",
  "url": "https://example.com/health",
  "intervalMs": 300000,
  "timeoutMs": 5000,
  "expectedStatus": 200,
  "enabled": true
}
```

## 9. UI structure

Keep the current primary navigation and add these sections:

1. **HUD**: live KPIs and start/stop controls.
2. **SPEED**: download, upload, bufferbloat, and speed history.
3. **TARGETS**: target manager and multi-target comparison.
4. **CHARTS**: history and trends.
5. **DIAGNOSTICS**: DNS, HTTP, quality analysis, and privacy checks.
6. **MONITORS**: saved website/API uptime monitors.
7. **LOGS**: searchable event history.
8. **REPORTS**: reports and exports.
9. **SETTINGS**: profiles, alerts, privacy, cache, and data controls.

On smaller screens, use the existing mobile tab behavior and avoid showing every panel at once.

## 10. Implementation phases

### Phase 0: Stabilize the current project

- Confirm local startup with `npm install` and `npm run dev`.
- Confirm the current monitoring, speed tests, IndexedDB history, CSV export, service worker, and Wasm runtime.
- Fix any stale service-worker cache issues.
- Add a visible live/simulated/cached/unavailable state.
- Add automated JavaScript syntax checks.
- Document how the local server differs from Netlify deployment.

### Phase 1: Core dashboard and history

- Add a real History/Charts view.
- Add filters and summaries.
- Add JSON and Markdown export.
- Add saved network profiles.
- Add configurable alert thresholds.
- Improve error messages.

### Phase 2: Netlify-compatible backend

- Convert the required API routes to Netlify Functions or clearly configure an external API.
- Update frontend API configuration.
- Add rate limiting, timeouts, target allowlisting, and SSRF protections.
- Test live deployment and local development separately.

### Phase 3: Diagnostics

- Add multi-target comparison.
- Add DNS-over-HTTPS comparison.
- Add HTTP diagnostics.
- Add bufferbloat testing.
- Add quality explanations for gaming, calls, streaming, and browsing.
- Add privacy/IP information as an opt-in panel.

### Phase 4: Website monitoring and reports

- Add saved uptime monitors.
- Add monitor history.
- Add report builder.
- Add PDF only after CSV, JSON, TXT, and Markdown exports are stable.
- Add browser notifications with explicit permission.

### Phase 5: Optional management integrations

Only implement these if an appropriate backend or local agent is available:

- Router statistics.
- Connected-device inventory.
- DNS filtering management.
- Per-device quotas.
- Schedules.
- Website blocklists.
- Cloud sync.
- Background monitoring.
- Email, Telegram, Discord, or webhook alerts.

## 11. Acceptance criteria

The implementation is complete for the core release when:

- The existing dashboard still works on iPad, mobile, and desktop.
- The app works offline for cached UI, previous history, settings, and local reports.
- Live results are never confused with simulated or cached values.
- Probe results, speed results, logs, settings, profiles, and alerts persist in IndexedDB.
- Users can filter and export history.
- Users can compare at least three probe targets.
- Users can see latency, jitter, packet loss, download speed, upload speed, availability, and stability.
- Users can run at least one DNS or HTTP diagnostic that is valid for the browser environment.
- The app explains when a feature needs a backend or router integration.
- Netlify deployment does not silently fail because of missing Express API routes.
- Server-side endpoints reject unsafe destinations and enforce timeouts and limits.
- Large speed tests warn the user about data usage.
- The UI remains responsive during tests.
- Controls are keyboard accessible and touch friendly.
- Reduced-motion and readable contrast options remain available.
- Service-worker cache versioning is updated after app changes.
- The README documents local development, Netlify deployment, API configuration, privacy behavior, and browser limitations.

## 12. Testing checklist

### Functional tests

- Start monitoring.
- Stop monitoring.
- Reset a session.
- Change target.
- Add a custom target.
- Run a download test.
- Run an upload test.
- Cancel a test.
- Go offline and return online.
- Reload while offline.
- Export CSV.
- Export JSON.
- Export Markdown.
- Save and reload a network profile.
- Trigger each alert type.
- Clear logs.
- Restore local settings.
- Clear application cache.

### Browser tests

Test on:

- iPad Safari.
- iPhone Safari.
- Android Chrome.
- Desktop Chrome.
- Desktop Firefox.
- Desktop Safari where available.

Check browsers that do not support `navigator.connection`, `navigator.getBattery`, service-worker features, or notification APIs. The application must degrade gracefully.

### Security tests

- Attempt an invalid target URL.
- Attempt an HTTP target where HTTPS is required.
- Attempt a private IP target through a server endpoint.
- Attempt a loopback target.
- Attempt an excessive speed-test size.
- Exceed endpoint rate limits.
- Send malformed query parameters.
- Confirm sensitive headers are not exposed.
- Confirm the application does not store public IP or fingerprint data unless the user enables the relevant feature.

## 13. Instructions for Google AI Studio

Use this document as the implementation specification. Work directly in the existing repository. Do not create a separate replacement project.

Start by auditing the current files and running the current application. Then implement the work phase by phase. After each phase:

1. Run syntax checks.
2. Run the local application.
3. Test the changed feature manually.
4. Check offline behavior.
5. Check iPad/mobile responsive behavior.
6. Update the README.
7. Report changed files and known limitations.

Preserve the current AOD visual style unless a change improves clarity or accessibility. Keep existing working features. Prefer small modules over adding all new logic to one large HTML file. If a migration is needed, move code gradually and keep a working application after each step.

Never invent measurements. Label all result sources as one of:

- `LIVE`
- `SIMULATED`
- `CACHED`
- `UNAVAILABLE`

If a feature requires a backend, implement the frontend state and a clear integration boundary first. Do not use insecure unrestricted proxies. Do not add tracking or analytics that sends user data without explicit consent.

## 14. Final deliverable expected from the implementation agent

The implementation agent should return:

- Updated source code.
- Updated Netlify deployment configuration.
- Netlify Functions or documented external API configuration, if used.
- Updated README.
- Any database schema or environment-variable documentation.
- A feature-by-feature completion list.
- A list of browser limitations.
- A manual test report.
- A security review summary.
- Local development and deployment commands.

The project should remain deployable as a PWA and should continue to provide useful offline functionality even when the live API is unavailable.

## 15. Reference

- Repository: <https://github.com/diptansiu/Ipad_pac_track>
- README: <https://github.com/diptansiu/Ipad_pac_track/blob/main/README.md>
- Netlify configuration: <https://github.com/diptansiu/Ipad_pac_track/blob/main/netlify.toml>
- Package configuration: <https://github.com/diptansiu/Ipad_pac_track/blob/main/package.json>
