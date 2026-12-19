/**
 * AOD Network Tracker // Pure Diagnostic, Quality, Alert, Report & Data Model Engines
 * Zero DOM writes. All calculations grounded strictly in measured values.
 */
(function (global) {
  'use strict';

  const SOURCES = {
    LIVE: 'LIVE',
    SIMULATED: 'SIMULATED',
    CACHED: 'CACHED',
    UNAVAILABLE: 'UNAVAILABLE',
  };

  function uuid() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  /* -------------------------------------------------------------------------
     1. Default Seed Records (built-in allowlisted targets, profiles, alerts)
     ------------------------------------------------------------------------- */
  const BUILTIN_TARGETS = [
    { id: '8.8.8.8', name: 'Google DNS (8.8.8.8)', url: 'https://dns.google/', type: 'server', timeoutMs: 3000, intervalMs: 2000, expectedMin: 200, expectedMax: 399, enabled: true, builtin: true },
    { id: '1.1.1.1', name: 'Cloudflare (1.1.1.1)', url: 'https://one.one.one.one/', type: 'server', timeoutMs: 3000, intervalMs: 2000, expectedMin: 200, expectedMax: 399, enabled: true, builtin: true },
    { id: 'quad9', name: 'Quad9 (9.9.9.9)', url: 'https://quad9.net/', type: 'server', timeoutMs: 3000, intervalMs: 2000, expectedMin: 200, expectedMax: 399, enabled: true, builtin: true },
    { id: 'gstatic', name: 'gstatic.com (204)', url: 'https://www.gstatic.com/generate_204', type: 'server', timeoutMs: 3000, intervalMs: 2000, expectedMin: 200, expectedMax: 399, enabled: true, builtin: true },
    { id: 'example.com', name: 'example.com', url: 'https://example.com/', type: 'server', timeoutMs: 3000, intervalMs: 2000, expectedMin: 200, expectedMax: 399, enabled: false, builtin: true },
    { id: 'echo', name: 'This Server (Echo)', url: '', type: 'echo', timeoutMs: 3000, intervalMs: 2000, expectedMin: 200, expectedMax: 299, enabled: true, builtin: true },
  ];

  const DEFAULT_PROFILES = [
    { id: 'home-wifi', name: 'Home Wi-Fi', notes: 'Primary residential broadband', defaultTarget: '1.1.1.1', intervalMs: 2000, timeoutMs: 3000, speedSize: '1mb', expectedLatencyMs: 35, expectedDownMbps: 50, expectedUpMbps: 15, createdAt: 1700000000000, updatedAt: 1700000000000 },
    { id: 'school-wifi', name: 'School / Office Wi-Fi', notes: 'Shared institutional network', defaultTarget: '8.8.8.8', intervalMs: 3000, timeoutMs: 4000, speedSize: '1mb', expectedLatencyMs: 50, expectedDownMbps: 25, expectedUpMbps: 10, createdAt: 1700000000000, updatedAt: 1700000000000 },
    { id: 'mobile-data', name: 'Mobile Data (4G/5G)', notes: 'Cellular link — use small payloads', defaultTarget: 'gstatic', intervalMs: 5000, timeoutMs: 5000, speedSize: '512kb', expectedLatencyMs: 75, expectedDownMbps: 15, expectedUpMbps: 5, createdAt: 1700000000000, updatedAt: 1700000000000 },
    { id: 'travel', name: 'Travel / Hotspot', notes: 'Hotel, cafe, or public Wi-Fi', defaultTarget: '1.1.1.1', intervalMs: 4000, timeoutMs: 5000, speedSize: '512kb', expectedLatencyMs: 90, expectedDownMbps: 10, expectedUpMbps: 3, createdAt: 1700000000000, updatedAt: 1700000000000 },
  ];

  const DEFAULT_ALERT_RULES = [
    { id: 'conn-lost', name: 'Connection lost', metric: 'offline', operator: '==', threshold: 1, enabled: true, cooldownMs: 60_000 },
    { id: 'conn-restored', name: 'Connection restored', metric: 'online', operator: '==', threshold: 1, enabled: true, cooldownMs: 60_000 },
    { id: 'high-latency', name: 'Latency above threshold (ms)', metric: 'latency', operator: '>', threshold: 250, enabled: true, cooldownMs: 180_000 },
    { id: 'high-jitter', name: 'Jitter above threshold (ms)', metric: 'jitter', operator: '>', threshold: 30, enabled: true, cooldownMs: 180_000 },
    { id: 'high-loss', name: 'Packet loss above threshold (%)', metric: 'loss', operator: '>', threshold: 5, enabled: true, cooldownMs: 180_000 },
    { id: 'low-down', name: 'Download below threshold (Mbps)', metric: 'download', operator: '<', threshold: 10, enabled: false, cooldownMs: 300_000 },
    { id: 'low-up', name: 'Upload below threshold (Mbps)', metric: 'upload', operator: '<', threshold: 3, enabled: false, cooldownMs: 300_000 },
    { id: 'target-down', name: 'Target unavailable', metric: 'target_error', operator: '==', threshold: 1, enabled: true, cooldownMs: 180_000 },
    { id: 'monitor-fail', name: 'Website monitor failure', metric: 'monitor_error', operator: '==', threshold: 1, enabled: true, cooldownMs: 180_000 },
    { id: 'data-quota', name: 'Test data quota reached (MB)', metric: 'quota_mb', operator: '>=', threshold: 50, enabled: true, cooldownMs: 600_000 },
  ];

  const DEFAULT_MONITORS = [
    { id: 'mon-example', name: 'Example.com Homepage', url: 'https://example.com/', intervalMs: 300_000, timeoutMs: 5000, expectedStatus: 200, expectedText: '', enabled: false, createdAt: 1700000000000, updatedAt: 1700000000000 },
  ];

  const BROWSER_LIMITATIONS = [
    { feature: 'HTTP/HTTPS response timing', status: 'Available in browser', badge: 'LIVE', note: 'Measured via same-origin server probes or browser fetch.' },
    { feature: 'Download & upload throughput', status: 'Available in browser', badge: 'LIVE', note: 'Measured against the active API endpoint; reflects server path.' },
    { feature: 'Offline caching & IndexedDB history', status: 'Available in browser', badge: 'LIVE', note: 'Works offline via Service Worker & local IndexedDB v2.' },
    { feature: 'DoH DNS endpoint latency', status: 'Available via HTTPS', badge: 'LIVE', note: 'Measures DoH resolver HTTPS endpoints — not OS system DNS.' },
    { feature: 'Public IP & approximate region', status: 'Opt-in API lookup', badge: 'LIVE', note: 'Only queried when you toggle Privacy Lookup on; approx only.' },
    { feature: 'True ICMP ping to arbitrary IPs', status: 'Not available in this browser', badge: 'UNAVAILABLE', note: 'Browsers restrict raw ICMP sockets for security.' },
    { feature: 'Traditional traceroute (hop-by-hop)', status: 'Requires local agent', badge: 'UNAVAILABLE', note: 'Route Topology panel visualizes estimated hops only.' },
    { feature: 'OS DNS configuration & search domains', status: 'Not available in this browser', badge: 'UNAVAILABLE', note: 'Web APIs cannot inspect OS resolver settings.' },
    { feature: 'Wi-Fi SSID & signal strength (iPadOS)', status: 'Not available in this browser', badge: 'UNAVAILABLE', note: 'Safari/WebKit does not expose wireless radio metadata.' },
    { feature: 'MAC address & LAN device discovery', status: 'Requires router integration', badge: 'UNAVAILABLE', note: 'Browsers sandbox ARP/mDNS discovery.' },
    { feature: 'Router config & per-device traffic', status: 'Requires router integration', badge: 'UNAVAILABLE', note: 'Needs router API credentials or a local companion agent.' },
    { feature: 'Traffic from other apps on device', status: 'Requires local agent', badge: 'UNAVAILABLE', note: 'Web apps only observe their own network requests.' },
    { feature: '24/7 background monitoring after close', status: 'Requires backend', badge: 'UNAVAILABLE', note: 'iPadOS suspends PWAs when closed; uptime monitors run while open.' },
    { feature: 'Reliable push alerts while closed', status: 'Requires backend', badge: 'UNAVAILABLE', note: 'Requires a Web Push server and VAPID credentials.' },
  ];

  /* -------------------------------------------------------------------------
     2. Network Quality Interpretation Engine (7 use cases)
     ------------------------------------------------------------------------- */
  const QualityEngine = {
    evaluate(metrics) {
      const rtt = typeof metrics.avgRtt === 'number' ? metrics.avgRtt : null;
      const jit = typeof metrics.jitter === 'number' && metrics.sent > 0 ? metrics.jitter : null;
      const loss = typeof metrics.lossPct === 'number' && metrics.sent > 0 ? metrics.lossPct : null;
      const down = typeof metrics.lastDownMbps === 'number' ? metrics.lastDownMbps : null;
      const up = typeof metrics.lastUpMbps === 'number' ? metrics.lastUpMbps : null;
      const online = metrics.online !== false;

      const cases = [
        { key: 'browsing', label: 'General Browsing', maxRtt: [80, 180, 320], maxJit: [25, 50, 100], maxLoss: [0.5, 2, 5], minDown: [25, 8, 2], minUp: [5, 1, 0.5] },
        { key: 'calls', label: 'Video Calls', maxRtt: [60, 120, 200], maxJit: [10, 25, 45], maxLoss: [0.3, 1.5, 4], minDown: [15, 6, 2], minUp: [10, 4, 1.5] },
        { key: 'streaming', label: 'HD / 4K Streaming', maxRtt: [100, 220, 400], maxJit: [30, 60, 120], maxLoss: [0.5, 2, 5], minDown: [40, 15, 5], minUp: [2, 1, 0.3] },
        { key: 'gaming', label: 'Online Gaming', maxRtt: [35, 70, 120], maxJit: [5, 15, 30], maxLoss: [0.1, 1, 3], minDown: [15, 5, 2], minUp: [5, 2, 1] },
        { key: 'cloud-gaming', label: 'Cloud Gaming', maxRtt: [25, 50, 90], maxJit: [4, 10, 22], maxLoss: [0.1, 0.5, 2], minDown: [45, 25, 12], minUp: [10, 5, 2] },
        { key: 'downloads', label: 'Large Downloads', maxRtt: [120, 250, 450], maxJit: [40, 80, 150], maxLoss: [1, 3, 7], minDown: [100, 40, 10], minUp: [5, 2, 0.5] },
        { key: 'remote-desktop', label: 'Remote Desktop', maxRtt: [45, 95, 160], maxJit: [8, 20, 40], maxLoss: [0.2, 1, 3], minDown: [20, 8, 3], minUp: [10, 4, 1.5] },
      ];

      return cases.map((c) => {
        if (!online) {
          return { key: c.key, label: c.label, rating: 'Poor', tone: 'err', reason: 'Device reports offline.', values: 'Offline' };
        }
        if (rtt === null && down === null && up === null) {
          return { key: c.key, label: c.label, rating: 'Pending', tone: 'muted', reason: 'Run probes and speed tests to evaluate.', values: 'No data yet' };
        }
        let score = 4; // 4=Excellent, 3=Good, 2=Fair, 1=Poor
        const blockers = [];
        const tierOf = (val, tiers, lowerIsBetter) => {
          if (val === null) return 4;
          if (lowerIsBetter) {
            if (val <= tiers[0]) return 4;
            if (val <= tiers[1]) return 3;
            if (val <= tiers[2]) return 2;
            return 1;
          }
          if (val >= tiers[0]) return 4;
          if (val >= tiers[1]) return 3;
          if (val >= tiers[2]) return 2;
          return 1;
        };

        const rT = tierOf(rtt, c.maxRtt, true);
        if (rT < 4) blockers.push(`latency (${rtt}ms)`);
        const jT = tierOf(jit, c.maxJit, true);
        if (jT < 4) blockers.push(`jitter (${jit}ms)`);
        const lT = tierOf(loss, c.maxLoss, true);
        if (lT < 4) blockers.push(`packet loss (${loss.toFixed(1)}%)`);
        const dT = tierOf(down, c.minDown, false);
        if (dT < 4 && down !== null) blockers.push(`download (${down.toFixed(1)} Mbps)`);
        const uT = tierOf(up, c.minUp, false);
        if (uT < 4 && up !== null) blockers.push(`upload (${up.toFixed(1)} Mbps)`);

        score = Math.min(rT, jT, lT, dT, uT);
        const map = {
          4: { rating: 'Excellent', tone: 'ok' },
          3: { rating: 'Good', tone: 'ok' },
          2: { rating: 'Fair', tone: 'warn' },
          1: { rating: 'Poor', tone: 'err' },
        };
        const chosen = map[score];
        const reason = blockers.length
          ? `Limited by ${blockers.slice(0, 2).join(' and ')}.`
          : `Stable enough for ${c.label.toLowerCase()}.`;
        const parts = [];
        if (rtt !== null) parts.push(`RTT ${rtt}ms`);
        if (jit !== null) parts.push(`Jit ${jit}ms`);
        if (loss !== null) parts.push(`Loss ${loss.toFixed(1)}%`);
        if (down !== null) parts.push(`↓${down.toFixed(1)}`);
        if (up !== null) parts.push(`↑${up.toFixed(1)}`);
        return { key: c.key, label: c.label, rating: chosen.rating, tone: chosen.tone, reason, values: parts.join(' · ') };
      });
    },
  };

  /* -------------------------------------------------------------------------
     3. Rule-Based Network Problem Diagnosis Engine (13 rules, documented thresholds)
     ------------------------------------------------------------------------- */
  const DIAG_THRESHOLDS = {
    highLatencyMs: 150,
    criticalLatencyMs: 280,
    highJitterMs: 30,
    packetLossWarnPct: 1,
    packetLossCritPct: 5,
    slowDownMbps: 10,
    slowUpMbps: 3,
    slowDnsMs: 150,
    speedCvThreshold: 0.45,
    bufferbloatWarnMs: 60,
  };

  const DiagnosticsEngine = {
    thresholds: DIAG_THRESHOLDS,

    analyze(ctx) {
      const findings = [];
      const add = (severity, title, observed, causes, action, related) => {
        findings.push({ severity, title, observed, causes, action, related });
      };

      if (!ctx.online) {
        add('critical', 'Offline state', 'navigator.onLine = false', 'Device Wi-Fi/cellular disconnected or airplane mode active.', 'Check local network toggle, router power, and cellular signal.', ['status']);
        return findings;
      }

      if (ctx.multiTarget && Array.isArray(ctx.multiTarget) && ctx.multiTarget.length >= 2) {
        const failed = ctx.multiTarget.filter((t) => !t.ok);
        const passed = ctx.multiTarget.filter((t) => t.ok);
        if (failed.length === ctx.multiTarget.length) {
          add('critical', 'All-target failure', `${failed.length}/${ctx.multiTarget.length} targets failed`, 'Possible local ISP outage, firewall block, or captive portal.', 'Verify router WAN link or try another network profile.', ['targets', 'loss']);
        } else if (failed.length > 0 && passed.length > 0) {
          add('warning', 'Target-specific failure', `${failed.map((f) => f.name).join(', ')} failed while ${passed.length} succeeded`, 'Upstream server outage, routing issue, or firewall filtering for that host.', 'Check status of the failing service; your general Internet link appears reachable.', ['targets']);
        }
      }

      if (ctx.sent >= 3 && ctx.lossPct >= DIAG_THRESHOLDS.packetLossCritPct) {
        add('critical', 'High packet loss', `${ctx.lossPct.toFixed(1)}% (${ctx.lost}/${ctx.sent} failed)`, 'Weak Wi-Fi signal, ISP congestion, faulty cable, or target rate limiting.', 'Move closer to access point, switch to 5 GHz Wi-Fi, or increase probe interval.', ['loss', 'stability']);
      } else if (ctx.sent >= 3 && ctx.lossPct >= DIAG_THRESHOLDS.packetLossWarnPct) {
        add('warning', 'Intermittent packet loss', `${ctx.lossPct.toFixed(1)}% (${ctx.lost}/${ctx.sent} failed)`, 'Brief interference or transient network load.', 'Continue monitoring across multiple targets to confirm pattern.', ['loss']);
      }

      if (typeof ctx.avgRtt === 'number' && ctx.avgRtt >= DIAG_THRESHOLDS.highLatencyMs) {
        const sev = ctx.avgRtt >= DIAG_THRESHOLDS.criticalLatencyMs ? 'critical' : 'warning';
        add(sev, 'High latency', `Avg RTT ${ctx.avgRtt} ms (max ${ctx.maxRtt ?? '--'} ms)`, 'Distant server region, VPN routing, cellular handoff, or link saturation.', 'Compare against a closer target or pause heavy background downloads.', ['latency']);
      }

      if (ctx.sent >= 3 && typeof ctx.jitter === 'number' && ctx.jitter >= DIAG_THRESHOLDS.highJitterMs) {
        add('warning', 'High jitter', `Jitter ${ctx.jitter} ms`, 'Wireless interference, queued traffic, or unstable cellular signal.', 'Prefer wired Ethernet or reduce concurrent uploads/streams during calls.', ['jitter', 'calls']);
      }

      if (ctx.drops >= 2) {
        add('warning', 'Repeated connection drops', `${ctx.drops} offline transitions recorded`, 'Router lease renewals, weak Wi-Fi roaming, or ISP flakiness.', 'Check router uptime logs or test on a different profile.', ['status', 'timeline']);
      }

      if (typeof ctx.lastDownMbps === 'number' && ctx.lastDownMbps < DIAG_THRESHOLDS.slowDownMbps) {
        add('warning', 'Slow download throughput', `${ctx.lastDownMbps.toFixed(2)} Mbps`, 'Bandwidth plan limit, congestion, or server-path throttling.', 'Retry with a larger payload or compare another server/profile.', ['download']);
      }

      if (typeof ctx.lastUpMbps === 'number' && ctx.lastUpMbps < DIAG_THRESHOLDS.slowUpMbps) {
        add('warning', 'Slow upload throughput', `${ctx.lastUpMbps.toFixed(2)} Mbps`, 'Asymmetric ISP plan, cellular signal, or active cloud backup.', 'Pause cloud photo/drive syncs and retest upload.', ['upload']);
      }

      if (Array.isArray(ctx.speedValues) && ctx.speedValues.length >= 4) {
        const avg = ctx.speedValues.reduce((a, b) => a + b, 0) / ctx.speedValues.length;
        const variance = ctx.speedValues.reduce((a, b) => a + (b - avg) ** 2, 0) / ctx.speedValues.length;
        const cv = avg > 0 ? Math.sqrt(variance) / avg : 0;
        if (cv > DIAG_THRESHOLDS.speedCvThreshold) {
          add('info', 'Unstable speed', `Variation CV ${(cv * 100).toFixed(0)}% across recent tests`, 'Shared network contention, bursty cellular signal, or Wi-Fi rate shifting.', 'Run 2–3 consecutive tests during quiet network usage.', ['download', 'upload']);
        }
      }

      if (typeof ctx.dnsAvgMs === 'number' && ctx.dnsAvgMs >= DIAG_THRESHOLDS.slowDnsMs) {
        add('warning', 'Slow DNS-over-HTTPS response', `Avg DoH lookup ${Math.round(ctx.dnsAvgMs)} ms`, 'Busy resolver endpoint or elevated RTT to HTTPS DoH server.', 'Compare Cloudflare, Google, and Quad9 DoH endpoints below.', ['dns']);
      }

      if (ctx.bufferbloat && typeof ctx.bufferbloat.increaseMs === 'number' && ctx.bufferbloat.increaseMs >= DIAG_THRESHOLDS.bufferbloatWarnMs) {
        add('warning', 'Possible bufferbloat', `Latency rose +${ctx.bufferbloat.increaseMs} ms under load (Grade ${ctx.bufferbloat.grade})`, 'Excessive packet buffering in router or modem queue during transfers.', 'Enable SQM / Smart Queue Management on your router if supported.', ['bufferbloat', 'latency']);
      }

      if (typeof ctx.avgRtt === 'number' && ctx.avgRtt > 100 && typeof ctx.jitter === 'number' && ctx.jitter > 20 && ctx.lossPct >= 1) {
        add('warning', 'Possible congestion', `RTT ${ctx.avgRtt}ms · Jitter ${ctx.jitter}ms · Loss ${ctx.lossPct.toFixed(1)}%`, 'Multiple clients may be saturating the link simultaneously.', 'Check other active downloads, streaming devices, or router QoS.', ['latency', 'jitter', 'loss']);
      }

      if (!findings.length) {
        if (ctx.sent === 0) {
          add('info', 'Waiting for measurements', '0 probes recorded in current session', 'Start monitoring or run a multi-target check to collect evidence.', 'Press START or PING PROBE in the HUD section.', ['status']);
        } else {
          add('ok', 'No active issues detected', `Avg RTT ${ctx.avgRtt ?? '--'}ms · Jitter ${ctx.jitter}ms · Loss ${ctx.lossPct.toFixed(1)}%`, 'Measured parameters are within normal thresholds.', 'Keep logging or compare additional targets for deeper confidence.', ['stability']);
        }
      }

      return findings;
    },
  };

  /* -------------------------------------------------------------------------
     4. Bufferbloat Grading Engine
     ------------------------------------------------------------------------- */
  const BufferbloatEngine = {
    grade(idleMs, downLoadedMs, upLoadedMs) {
      const candidates = [downLoadedMs, upLoadedMs].filter((v) => typeof v === 'number');
      const worstLoaded = candidates.length ? Math.max(...candidates) : idleMs;
      const inc = Math.max(0, Math.round(worstLoaded - idleMs));
      let grade = 'A+';
      let summary = 'Minimal latency spike under load.';
      if (inc >= 200) { grade = 'F'; summary = 'Severe queue delay under load; calls/games will lag heavily.'; }
      else if (inc >= 120) { grade = 'D'; summary = 'High latency spike under load; consider router QoS/SQM.'; }
      else if (inc >= 60) { grade = 'C'; summary = 'Noticeable bufferbloat during heavy transfers.'; }
      else if (inc >= 30) { grade = 'B'; summary = 'Moderate increase under load; generally fine for browsing/video.'; }
      else if (inc >= 10) { grade = 'A'; summary = 'Low latency increase under load; very responsive.'; }
      return {
        idleMs: Math.round(idleMs),
        downLoadedMs: downLoadedMs !== null ? Math.round(downLoadedMs) : null,
        upLoadedMs: upLoadedMs !== null ? Math.round(upLoadedMs) : null,
        increaseMs: inc,
        grade,
        summary,
        timestamp: Date.now(),
      };
    },
  };

  /* -------------------------------------------------------------------------
     5. Alert Evaluation Engine (10 rule types + cooldown tracking)
     ------------------------------------------------------------------------- */
  const AlertEngine = {
    lastFired: new Map(),

    evaluate(rules, state, now = Date.now()) {
      const triggered = [];
      for (const rule of rules) {
        if (!rule.enabled) continue;
        const prev = this.lastFired.get(rule.id) || 0;
        const cooldown = Number(rule.cooldownMs) || 60_000;
        if (now - prev < cooldown) continue;

        let value = null;
        let hit = false;
        let message = '';

        switch (rule.metric) {
          case 'offline':
            hit = Boolean(state.justWentOffline);
            message = 'Network connection lost (browser offline event).';
            break;
          case 'online':
            hit = Boolean(state.justWentOnline);
            message = 'Network connection restored.';
            break;
          case 'latency':
            value = state.lastRtt;
            if (typeof value === 'number' && value > rule.threshold) {
              hit = true;
              message = `Latency ${value} ms exceeded ${rule.threshold} ms threshold.`;
            }
            break;
          case 'jitter':
            value = state.jitter;
            if (typeof value === 'number' && state.sent > 1 && value > rule.threshold) {
              hit = true;
              message = `Jitter ${value} ms exceeded ${rule.threshold} ms threshold.`;
            }
            break;
          case 'loss':
            value = state.lossPct;
            if (typeof value === 'number' && state.sent >= 3 && value > rule.threshold) {
              hit = true;
              message = `Packet loss ${value.toFixed(1)}% exceeded ${rule.threshold}% threshold.`;
            }
            break;
          case 'download':
            value = state.lastDownMbps;
            if (typeof value === 'number' && state.freshDownload && value < rule.threshold) {
              hit = true;
              message = `Download speed ${value.toFixed(2)} Mbps dropped below ${rule.threshold} Mbps.`;
            }
            break;
          case 'upload':
            value = state.lastUpMbps;
            if (typeof value === 'number' && state.freshUpload && value < rule.threshold) {
              hit = true;
              message = `Upload speed ${value.toFixed(2)} Mbps dropped below ${rule.threshold} Mbps.`;
            }
            break;
          case 'target_error':
            if (state.targetError) {
              hit = true;
              message = `Target unavailable: ${state.targetError}`;
            }
            break;
          case 'monitor_error':
            if (state.monitorError) {
              hit = true;
              message = `Monitor failed: ${state.monitorError}`;
            }
            break;
          case 'quota_mb':
            value = state.testDataMB;
            if (typeof value === 'number' && value >= rule.threshold) {
              hit = true;
              message = `Speed-test data usage (${value.toFixed(1)} MB) reached ${rule.threshold} MB quota.`;
            }
            break;
          default:
            break;
        }

        if (hit) {
          this.lastFired.set(rule.id, now);
          triggered.push({ id: uuid(), ruleId: rule.id, name: rule.name, message, timestamp: now });
        }
      }
      return triggered;
    },
  };

  /* -------------------------------------------------------------------------
     6. Report Aggregation & Multi-Format Export Engine (CSV / JSON / TXT / MD)
     ------------------------------------------------------------------------- */
  function csvCell(v) {
    const s = String(v ?? '');
    const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
    return '"' + safe.replace(/"/g, '""') + '"';
  }

  const ReportEngine = {
    filterByRange(records, filters = {}) {
      const now = Date.now();
      const startOfToday = new Date();
      startOfToday.setHours(0, 0, 0, 0);
      const todayMs = startOfToday.getTime();

      let fromMs = 0;
      let toMs = Infinity;
      const range = filters.range || '7d';
      if (range === 'today') fromMs = todayMs;
      else if (range === 'yesterday') { fromMs = todayMs - 86_400_000; toMs = todayMs - 1; }
      else if (range === '7d') fromMs = now - 7 * 86_400_000;
      else if (range === '30d') fromMs = now - 30 * 86_400_000;
      else if (range === 'custom') {
        if (filters.fromDate) fromMs = new Date(filters.fromDate + 'T00:00:00').getTime();
        if (filters.toDate) toMs = new Date(filters.toDate + 'T23:59:59.999').getTime();
      }

      return records.filter((r) => {
        const ts = r.timestamp || r.ts || 0;
        if (ts < fromMs || ts > toMs) return false;
        if (filters.target && filters.target !== 'ALL' && r.targetId !== filters.target && r.target !== filters.target) return false;
        if (filters.profile && filters.profile !== 'ALL' && r.networkProfileId !== filters.profile) return false;
        if (filters.failuresOnly && r.ok !== false) return false;
        return true;
      });
    },

    summarize(probes, speeds, filters = {}, notes = []) {
      const fProbes = this.filterByRange(probes, filters);
      const fSpeeds = this.filterByRange(speeds, { ...filters, failuresOnly: false });

      const okProbes = fProbes.filter((p) => p.ok && typeof p.rttMs === 'number');
      const rtts = okProbes.map((p) => p.rttMs);
      const avgRtt = rtts.length ? Math.round(rtts.reduce((a, b) => a + b, 0) / rtts.length) : null;
      const minRtt = rtts.length ? Math.min(...rtts) : null;
      const maxRtt = rtts.length ? Math.max(...rtts) : null;

      let jitterSum = 0;
      let jitterCount = 0;
      for (let i = 1; i < okProbes.length; i++) {
        jitterSum += Math.abs(okProbes[i].rttMs - okProbes[i - 1].rttMs);
        jitterCount += 1;
      }
      const jitter = jitterCount ? Math.round(jitterSum / jitterCount) : 0;

      const failCount = fProbes.filter((p) => !p.ok).length;
      const availability = fProbes.length ? Number((((fProbes.length - failCount) / fProbes.length) * 100).toFixed(2)) : null;
      const lossPct = fProbes.length ? Number(((failCount / fProbes.length) * 100).toFixed(2)) : 0;

      const dl = fSpeeds.filter((s) => s.type === 'download' && s.source !== SOURCES.SIMULATED);
      const ul = fSpeeds.filter((s) => s.type === 'upload' && s.source !== SOURCES.SIMULATED);
      const avgDown = dl.length ? Number((dl.reduce((a, b) => a + b.mbps, 0) / dl.length).toFixed(2)) : null;
      const avgUp = ul.length ? Number((ul.reduce((a, b) => a + b.mbps, 0) / ul.length).toFixed(2)) : null;

      // Longest consecutive failure streak
      const sorted = [...fProbes].sort((a, b) => a.timestamp - b.timestamp);
      let longestOutageMs = 0;
      let streakStart = null;
      for (const p of sorted) {
        if (!p.ok) {
          if (streakStart === null) streakStart = p.timestamp;
          longestOutageMs = Math.max(longestOutageMs, p.timestamp - streakStart);
        } else {
          streakStart = null;
        }
      }

      // Most reliable target
      const byTarget = new Map();
      for (const p of fProbes) {
        const key = p.targetLabel || p.targetId || 'Unknown';
        const cur = byTarget.get(key) || { total: 0, ok: 0, rttSum: 0, rttCount: 0 };
        cur.total += 1;
        if (p.ok) {
          cur.ok += 1;
          if (typeof p.rttMs === 'number') { cur.rttSum += p.rttMs; cur.rttCount += 1; }
        }
        byTarget.set(key, cur);
      }
      let bestTarget = 'N/A';
      let bestScore = -1;
      for (const [label, st] of byTarget) {
        const avail = st.ok / st.total;
        if (avail > bestScore) { bestScore = avail; bestTarget = `${label} (${(avail * 100).toFixed(1)}%)`; }
      }

      return {
        generatedAt: new Date().toISOString(),
        range: filters.range || '7d',
        probeCount: fProbes.length,
        speedTestCount: fSpeeds.length,
        failureCount: failCount,
        availabilityPct: availability,
        avgRtt,
        minRtt,
        maxRtt,
        jitter,
        lossPct,
        avgDownMbps: avgDown,
        avgUpMbps: avgUp,
        longestOutageSec: Math.round(longestOutageMs / 1000),
        mostReliableTarget: bestTarget,
        notes,
        probes: fProbes,
        speeds: fSpeeds,
      };
    },

    buildBuckets(probes, mode = 'daily') {
      const map = new Map();
      for (const p of probes) {
        const d = new Date(p.timestamp || Date.now());
        let key;
        if (mode === 'weekly') {
          const day = d.getDay();
          const monday = new Date(d);
          monday.setDate(d.getDate() - ((day + 6) % 7));
          key = 'Wk ' + monday.toISOString().slice(0, 10);
        } else {
          key = d.toISOString().slice(0, 10);
        }
        const cur = map.get(key) || { key, total: 0, ok: 0, rtts: [] };
        cur.total += 1;
        if (p.ok) {
          cur.ok += 1;
          if (typeof p.rttMs === 'number') cur.rtts.push(p.rttMs);
        }
        map.set(key, cur);
      }
      return Array.from(map.values())
        .sort((a, b) => b.key.localeCompare(a.key))
        .slice(0, 14)
        .map((b) => ({
          period: b.key,
          probes: b.total,
          availPct: ((b.ok / b.total) * 100).toFixed(1),
          avgRtt: b.rtts.length ? Math.round(b.rtts.reduce((x, y) => x + y, 0) / b.rtts.length) : null,
          minRtt: b.rtts.length ? Math.min(...b.rtts) : null,
          maxRtt: b.rtts.length ? Math.max(...b.rtts) : null,
        }));
    },

    toCSV(summary) {
      const lines = ['timestamp,record_type,source,target_or_size,profile,status,value,unit_or_error'];
      summary.probes.forEach((p) => {
        lines.push([
          new Date(p.timestamp).toISOString(),
          'probe',
          p.source || 'LIVE',
          p.targetLabel || p.targetId || '',
          p.networkProfileId || '',
          p.ok ? 'ok' : 'failed',
          p.ok ? p.rttMs : '',
          p.ok ? 'ms' : (p.error || 'failed'),
        ].map(csvCell).join(','));
      });
      summary.speeds.forEach((s) => {
        lines.push([
          new Date(s.timestamp).toISOString(),
          s.type,
          s.source || 'LIVE',
          s.sizeLabel || s.sizeBytes || '',
          s.networkProfileId || '',
          'ok',
          s.mbps,
          `Mbps (${s.durationMs || 0}ms)`,
        ].map(csvCell).join(','));
      });
      return lines.join('\n');
    },

    toJSON(summary) {
      return JSON.stringify(summary, null, 2);
    },

    toMarkdown(summary) {
      const rows = [
        '# AOD Network Tracker — Diagnostic Report',
        '',
        `- **Generated**: ${summary.generatedAt}`,
        `- **Period filter**: ${summary.range}`,
        `- **Total probes**: ${summary.probeCount} (${summary.failureCount} failed)`,
        `- **Availability**: ${summary.availabilityPct !== null ? summary.availabilityPct + '%' : 'N/A'}`,
        `- **Latency (Avg / Min / Max)**: ${summary.avgRtt ?? '--'} / ${summary.minRtt ?? '--'} / ${summary.maxRtt ?? '--'} ms`,
        `- **Jitter**: ${summary.jitter} ms`,
        `- **Packet Loss**: ${summary.lossPct}%`,
        `- **Avg Download**: ${summary.avgDownMbps !== null ? summary.avgDownMbps + ' Mbps' : 'N/A'}`,
        `- **Avg Upload**: ${summary.avgUpMbps !== null ? summary.avgUpMbps + ' Mbps' : 'N/A'}`,
        `- **Speed Tests**: ${summary.speedTestCount}`,
        `- **Longest Outage Streak**: ${summary.longestOutageSec} s`,
        `- **Most Reliable Target**: ${summary.mostReliableTarget}`,
        '',
        '## Diagnostic Notes',
      ];
      if (summary.notes && summary.notes.length) {
        summary.notes.forEach((n) => rows.push(`- **[${n.severity.toUpperCase()}] ${n.title}**: ${n.observed} — ${n.action}`));
      } else {
        rows.push('- No active diagnostic warnings.');
      }
      rows.push('', '> Note: Browser measurements reflect HTTP/HTTPS endpoint timing and are not raw ICMP or router telemetry.');
      return rows.join('\n');
    },

    toTXT(summary) {
      return [
        'AOD NETWORK TRACKER - DIAGNOSTIC REPORT',
        '=======================================',
        `Generated:            ${summary.generatedAt}`,
        `Period:               ${summary.range}`,
        `Probes (Total/Fail):  ${summary.probeCount} / ${summary.failureCount}`,
        `Availability:         ${summary.availabilityPct !== null ? summary.availabilityPct + '%' : 'N/A'}`,
        `Latency Avg/Min/Max:  ${summary.avgRtt ?? '--'} / ${summary.minRtt ?? '--'} / ${summary.maxRtt ?? '--'} ms`,
        `Jitter:               ${summary.jitter} ms`,
        `Packet Loss:          ${summary.lossPct}%`,
        `Avg Download:         ${summary.avgDownMbps !== null ? summary.avgDownMbps + ' Mbps' : 'N/A'}`,
        `Avg Upload:           ${summary.avgUpMbps !== null ? summary.avgUpMbps + ' Mbps' : 'N/A'}`,
        `Longest Outage:       ${summary.longestOutageSec} s`,
        `Most Reliable Target: ${summary.mostReliableTarget}`,
        '',
        'Browser Limitation: HTTP/HTTPS endpoint probes only; no raw ICMP, traceroute, or router telemetry.',
      ].join('\n');
    },

    downloadText(filename, content, mime = 'text/plain;charset=utf-8') {
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    },
  };

  /* -------------------------------------------------------------------------
     7. Opt-in Privacy Inspector (never persists IP or fingerprint by default)
     ------------------------------------------------------------------------- */
  const PrivacyEngine = {
    getLocalSignals() {
      let cookieEnabled = false;
      let lsAvailable = false;
      try { cookieEnabled = Boolean(navigator.cookieEnabled); } catch { /* ignore */ }
      try {
        const k = '__aod_test__';
        localStorage.setItem(k, '1');
        localStorage.removeItem(k);
        lsAvailable = true;
      } catch { /* ignore */ }
      return {
        userAgent: navigator.userAgent || 'Unknown',
        language: navigator.language || 'Unknown',
        timezone: (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Unknown'; } catch { return 'Unknown'; } })(),
        screen: `${window.screen?.width || 0}×${window.screen?.height || 0} (${window.devicePixelRatio || 1}x)`,
        secureContext: Boolean(window.isSecureContext),
        cookies: cookieEnabled ? 'Enabled' : 'Disabled',
        localStorage: lsAvailable ? 'Available' : 'Blocked',
        dnt: navigator.doNotTrack === '1' ? 'Enabled (1)' : 'Not set',
        gpc: navigator.globalPrivacyControl === true ? 'Enabled' : 'Not set',
      };
    },

    async checkWebRtcExposure() {
      if (typeof RTCPeerConnection === 'undefined') {
        return { supported: false, summary: 'WebRTC unavailable in this browser.' };
      }
      return new Promise((resolve) => {
        const found = new Set();
        let pc;
        const finish = (note) => {
          try { if (pc) pc.close(); } catch { /* ignore */ }
          resolve({
            supported: true,
            candidates: Array.from(found),
            summary: found.size ? `${found.size} ICE candidate(s) exposed (${Array.from(found).join(', ')})` : (note || 'No non-mDNS IP exposed (good privacy protection).'),
          });
        };
        const timer = setTimeout(() => finish(), 1800);
        try {
          pc = new RTCPeerConnection({ iceServers: [] });
          pc.createDataChannel('aod-check');
          pc.onicecandidate = (ev) => {
            if (!ev.candidate || !ev.candidate.candidate) {
              clearTimeout(timer);
              finish();
              return;
            }
            const c = ev.candidate.candidate;
            const ipMatch = c.match(/(?:\d{1,3}\.){3}\d{1,3}|[a-f0-9:]{2,}:[a-f0-9:]+/i);
            if (ipMatch) found.add(ipMatch[0]);
            else if (c.includes('.local')) found.add('mDNS-masked');
          };
          pc.createOffer().then((offer) => pc.setLocalDescription(offer)).catch(() => {
            clearTimeout(timer);
            finish('WebRTC check blocked by browser policy.');
          });
        } catch {
          clearTimeout(timer);
          finish('WebRTC check unavailable.');
        }
      });
    },
  };

  global.AodEngines = {
    SOURCES,
    uuid,
    BUILTIN_TARGETS,
    DEFAULT_PROFILES,
    DEFAULT_ALERT_RULES,
    DEFAULT_MONITORS,
    BROWSER_LIMITATIONS,
    DIAG_THRESHOLDS,
    QualityEngine,
    DiagnosticsEngine,
    BufferbloatEngine,
    AlertEngine,
    ReportEngine,
    PrivacyEngine,
  };
})(window);
