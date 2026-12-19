    (() => {
      'use strict';

      const PREFS_KEY = 'aod_hud_prefs_v2';
      const TARGET_LABELS = {
        '8.8.8.8': '8.8.8.8 (Google DNS)',
        '1.1.1.1': '1.1.1.1 (Cloudflare)',
        'quad9': '9.9.9.9 (Quad9)',
        'gstatic': 'gstatic.com (204)',
        'example.com': 'example.com',
        'echo': 'This Server (Client RTT)',
      };
      const SIZE_BYTES = {
        '512kb': 512 * 1024,
        '1mb': 1 * 1024 * 1024,
        '5mb': 5 * 1024 * 1024,
        '10mb': 10 * 1024 * 1024,
      };
      const apiUrl = (p) => (window.AetherRuntime ? AetherRuntime.ApiConfig.url(p) : p);
      let pendingLargeTest = null;
      const confirmDataUsage = (sizeKey, label, onConfirm) => {
        if ((SIZE_BYTES[sizeKey] || 0) < 5 * 1024 * 1024) {
          onConfirm();
          return;
        }
        const modal = $('data-warn-modal');
        $('data-warn-text').textContent = `This ${label} test transfers ${sizeKey.toUpperCase()} of real data. On metered/cellular plans this may count against your allowance. Continue?`;
        pendingLargeTest = onConfirm;
        modal.hidden = false;
      };
      const $ = (id) => document.getElementById(id);

      function formatDuration(ms) {
        if (ms < 1000 || ms % 1000 !== 0) return ms + 'ms';
        if (ms % 60000 === 0 && ms >= 60000) return (ms / 60000) + 'm';
        return (ms / 1000) + 's';
      }

      function parseDurationMs(input, minMs, maxMs) {
        const str = String(input || '').trim().toLowerCase();
        const m = str.match(/^(\d+(?:\.\d+)?)\s*(ms|s|m)?$/);
        if (!m) return null;
        const val = parseFloat(m[1]);
        if (!Number.isFinite(val) || val <= 0) return null;
        const unit = m[2] || 's';
        const ms = Math.round(unit === 'ms' ? val : unit === 'm' ? val * 60000 : val * 1000);
        if (ms < minMs || ms > maxMs) return null;
        return ms;
      }

      function validateCustomUrl(raw) {
        const trimmed = String(raw || '').trim();
        if (!trimmed) return { ok: false, error: 'Enter a valid http:// or https:// URL.' };
        const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : 'https://' + trimmed;
        let parsed;
        try {
          parsed = new URL(candidate);
        } catch {
          return { ok: false, error: 'Invalid URL format.' };
        }
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          return { ok: false, error: 'Only http:// and https:// URLs are supported.' };
        }
        return { ok: true, url: parsed.toString() };
      }

      function showCtrlError(msg) {
        const el = $('ctrl-error');
        if (!msg) {
          el.textContent = '';
          el.hidden = true;
        } else {
          el.textContent = msg;
          el.hidden = false;
        }
      }

      /* ========================================================================
         1. ENVIRONMENT & RESIZE DETECTION ENGINE
         ======================================================================== */
      const EnvironmentEngine = {
        detectBrowser() {
          const ua = navigator.userAgent || '';
          const uad = navigator.userAgentData;
          let name = 'chrome', label = 'Chrome', engine = 'Blink';

          if (navigator.brave && typeof navigator.brave.isBrave === 'function') {
            name = 'brave'; label = 'Brave';
          } else if (uad && Array.isArray(uad.brands)) {
            const brands = uad.brands.map((b) => b.brand.toLowerCase()).join(' ');
            if (brands.includes('edg')) { name = 'edge'; label = 'Edge'; }
            else if (brands.includes('opera') || brands.includes('opr')) { name = 'opera'; label = 'Opera'; }
          }
          if (/Firefox\//i.test(ua)) { name = 'firefox'; label = 'Firefox'; engine = 'Gecko'; }
          else if (/Edg\//i.test(ua)) { name = 'edge'; label = 'Edge'; engine = 'Blink'; }
          else if (/OPR\//i.test(ua) || /Opera/i.test(ua)) { name = 'opera'; label = 'Opera'; engine = 'Blink'; }
          else if (/Safari\//i.test(ua) && !/Chrome|Chromium|Edg|OPR/i.test(ua)) { name = 'safari'; label = 'Safari'; engine = 'WebKit'; }

          return { name, label, engine };
        },
        detectOS() {
          const ua = navigator.userAgent || '';
          const plat = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
          if (/Win/i.test(plat) || /Windows/i.test(ua)) return 'Windows';
          if (/Mac/i.test(plat) || /Macintosh/i.test(ua)) return /iPhone|iPad|iPod/i.test(ua) ? 'iOS' : 'macOS';
          if (/Android/i.test(ua)) return 'Android';
          if (/Linux/i.test(plat) || /Linux/i.test(ua)) return 'Linux';
          return 'Unknown OS';
        },
        detectDevice(width) {
          const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
          const pointer = coarse ? 'COARSE' : 'FINE';
          let deviceClass = 'desktop';
          if (width < 640 || (coarse && width < 768)) deviceClass = 'mobile';
          else if (width < 1024 || (coarse && width >= 768)) deviceClass = 'tablet';
          return { deviceClass, pointer, dpr: window.devicePixelRatio || 1 };
        },
        getTierFromWidth(width) {
          if (width >= 1500) return 'ultra-wide';
          if (width >= 1024) return 'desktop';
          if (width >= 640) return 'tablet';
          if (width >= 380) return 'compact';
          return 'micro';
        },
        getCapabilities() {
          const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
          return {
            networkInfo: Boolean(conn),
            perfObserver: typeof PerformanceObserver !== 'undefined',
            userAgentData: Boolean(navigator.userAgentData),
            battery: typeof navigator.getBattery === 'function',
            reducedMotion: Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches),
            cores: typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : null,
            memoryGB: typeof navigator.deviceMemory === 'number' ? navigator.deviceMemory : null,
          };
        },
      };

      /* ========================================================================
         2. LIVE TELEMETRY & SPEED TEST ENGINE
         ======================================================================== */
      const Telemetry = {
        mode: 'live', // 'live' | 'sim'
        running: false,
        online: navigator.onLine,
        intervalMs: 2000,
        timeoutMs: 3000,
        targetKey: '8.8.8.8',
        customUrl: '',
        clientIp: 'Checking...',
        timer: null,
        uptimeTimer: null,
        simTimer: null,
        startedAt: null,
        inFlightPing: false,
        sessionId: 0,

        sent: 0,
        recv: 0,
        lost: 0,
        lastRtt: null,
        jitter: 0,
        probeHistory: [],   // { ts, target, ok, rtt, error }
        rttSeries: [],      // last 60 numeric RTT (or null for drop)
        downSeries: [],     // recorded/simulated Mbps points
        upSeries: [],
        lastDownMbps: null,
        lastUpMbps: null,
        speedHistory: [],   // { ts, type, size, mbps, durationSec }

        totalTransferKB: 0,
        resourceCount: 0,
        batteryInfo: 'N/A',

        logs: [],
        logsPaused: false,
        logFilter: 'ALL',
        logVersion: 0,

        _persistTimer: null,
        _historyDirty: false,

        dlAbort: null,
        ulXhr: null,

        async loadPrefs() {
          try {
            const p = await (window.AetherRuntime ? AetherRuntime.IDBStore.get('settings', 'prefs') : null);
            if (p && typeof p === 'object') {
              if (typeof p.intervalMs === 'number' && p.intervalMs >= 500 && p.intervalMs <= 60000) this.intervalMs = p.intervalMs;
              if (typeof p.timeoutMs === 'number' && p.timeoutMs >= 500 && p.timeoutMs <= 30000) this.timeoutMs = p.timeoutMs;
              if (typeof p.targetKey === 'string' && (TARGET_LABELS[p.targetKey] || p.targetKey === 'custom')) this.targetKey = p.targetKey;
              if (typeof p.customUrl === 'string') this.customUrl = p.customUrl;
              if (p.speedSize && SIZE_BYTES[p.speedSize]) $('speed-size').value = p.speedSize;
            }
            const hist = await (window.AetherRuntime ? AetherRuntime.IDBStore.get('history', 'session') : null);
            if (hist && typeof hist === 'object') {
              if (Array.isArray(hist.probeHistory)) this.probeHistory = hist.probeHistory.slice(-250);
              if (Array.isArray(hist.speedHistory)) this.speedHistory = hist.speedHistory.slice(-50);
              if (Array.isArray(hist.rttSeries)) this.rttSeries = hist.rttSeries.slice(-60);
              if (typeof hist.sent === 'number') this.sent = hist.sent;
              if (typeof hist.recv === 'number') this.recv = hist.recv;
              if (typeof hist.lost === 'number') this.lost = hist.lost;
              if (typeof hist.lastRtt === 'number') this.lastRtt = hist.lastRtt;
              if (typeof hist.jitter === 'number') this.jitter = hist.jitter;
              if (typeof hist.lastDownMbps === 'number') this.lastDownMbps = hist.lastDownMbps;
              if (typeof hist.lastUpMbps === 'number') this.lastUpMbps = hist.lastUpMbps;
            }
          } catch {
            // ignore corrupted storage
          }
          $('input-interval').value = formatDuration(this.intervalMs);
          $('input-timeout').value = formatDuration(this.timeoutMs);
          $('select-target').value = this.targetKey;
          $('input-endpoint').value = this.customUrl;
          $('input-endpoint').hidden = this.targetKey !== 'custom';
          this.emit();
        },

        savePrefs() {
          const data = {
            intervalMs: this.intervalMs,
            timeoutMs: this.timeoutMs,
            targetKey: this.targetKey,
            customUrl: this.customUrl,
            speedSize: $('speed-size').value,
          };
          if (window.AetherRuntime) {
            AetherRuntime.IDBStore.set('settings', 'prefs', data).catch(() => {});
          }
        },

        persistHistory() {
          if (!window.AetherRuntime) return;
          this._historyDirty = true;
          if (this._persistTimer) return;
          this._persistTimer = setTimeout(() => this.flushHistory(), 1500);
        },

        flushHistory() {
          if (this._persistTimer) {
            clearTimeout(this._persistTimer);
            this._persistTimer = null;
          }
          if (!this._historyDirty || !window.AetherRuntime) return;
          this._historyDirty = false;
          AetherRuntime.IDBStore.set('history', 'session', {
            probeHistory: this.probeHistory.slice(-250),
            speedHistory: this.speedHistory.slice(-50),
            rttSeries: this.rttSeries.slice(-60),
            sent: this.sent,
            recv: this.recv,
            lost: this.lost,
            lastRtt: this.lastRtt,
            jitter: this.jitter,
            lastDownMbps: this.lastDownMbps,
            lastUpMbps: this.lastUpMbps,
          }).catch(() => {});
        },

        getTargetDisplay() {
          if (this.targetKey === 'custom') return this.customUrl || 'Custom URL';
          return TARGET_LABELS[this.targetKey] || this.targetKey;
        },

        getProbeModeLabel() {
          if (this.mode === 'sim') return 'Simulated';
          if (this.targetKey === 'custom') return 'Browser Direct';
          return this.targetKey === 'echo' ? 'Server Echo' : 'Server Probe';
        },

        pushLog(proto, message, size = '') {
          if (this.logsPaused) return;
          const time = new Date().toLocaleTimeString('en-US', { hour12: false });
          this.logs.unshift({ time, proto, message, size });
          if (this.logs.length > 100) this.logs.pop();
          this.logVersion += 1;
        },

        async fetchConnectionInfo() {
          try {
            const res = await fetch(apiUrl('/api/connection'), { cache: 'no-store' });
            if (res.ok) {
              const data = await res.json();
              if (data.ip && !data.isPrivate) {
                this.clientIp = data.ip;
              } else if (data.ip && data.isPrivate) {
                this.clientIp = data.ip + ' (local)';
              } else {
                this.clientIp = 'Enable Privacy opt-in';
              }
            }
          } catch {
            this.clientIp = 'Unavailable (offline)';
          }
          this.emit();
        },

        initPerformanceObserver() {
          const ingest = (entries) => {
            let bytes = 0;
            entries.forEach((entry) => {
              const size = entry.transferSize || entry.encodedBodySize || 0;
              bytes += size;
              this.resourceCount += 1;
              if (entry.name && !entry.name.includes('/api/')) {
                const name = entry.name.split('/').pop().slice(0, 28) || 'resource';
                this.pushLog('SYS', `GET ${name} (${Math.round(entry.duration)}ms)`, `${(size / 1024).toFixed(1)} KB`);
              }
            });
            this.totalTransferKB += bytes / 1024;
          };
          try {
            const existing = performance.getEntriesByType('resource');
            if (existing && existing.length) ingest(existing);
            if (typeof PerformanceObserver !== 'undefined') {
              const obs = new PerformanceObserver((list) => {
                ingest(list.getEntries());
                this.emit();
              });
              obs.observe({ entryTypes: ['resource'] });
            }
          } catch {
            // ignore restricted observer contexts
          }
        },

        init(onUpdate) {
          this.onUpdate = onUpdate;
          this.loadPrefs();

          $('input-interval').value = formatDuration(this.intervalMs);
          $('input-timeout').value = formatDuration(this.timeoutMs);
          $('select-target').value = this.targetKey;
          $('input-endpoint').value = this.customUrl;
          $('input-endpoint').hidden = this.targetKey !== 'custom';

          window.addEventListener('online', () => {
            this.online = true;
            this.pushLog('SYS', 'Browser network connection restored', 'ONLINE');
            Viz.syncLoop();
            this.emit();
          });
          window.addEventListener('offline', () => {
            this.online = false;
            this.pushLog('ERR', 'Browser went offline (navigator.onLine = false)', 'DROP');
            Viz.syncLoop();
            this.emit();
          });
          document.addEventListener('visibilitychange', () => {
            if (document.hidden) this.flushHistory();
            Viz.syncLoop();
          });
          window.addEventListener('pagehide', () => {
            this.flushHistory();
            Viz.stopLoop();
          });

          const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
          if (conn && typeof conn.addEventListener === 'function') {
            conn.addEventListener('change', () => {
              this.pushLog('SYS', `Link changed: ${(conn.effectiveType || 'net').toUpperCase()} · ${conn.downlink || '?'} Mbps`, 'API');
              this.emit();
            });
          }

          if (typeof navigator.getBattery === 'function') {
            navigator.getBattery().then((b) => {
              const sync = () => {
                this.batteryInfo = `${Math.round(b.level * 100)}%${b.charging ? ' CHG' : ''}`;
                this.emit();
              };
              sync();
              b.addEventListener('levelchange', sync);
              b.addEventListener('chargingchange', sync);
            }).catch(() => {});
          }

          this.initPerformanceObserver();
          this.fetchConnectionInfo();
          this.pushLog('SYS', 'AETHER HUD initialized. Press Start or Ping Probe.', 'READY');
          this.emit();
        },

        applyControls() {
          showCtrlError('');
          $('input-interval').classList.remove('invalid');
          $('input-timeout').classList.remove('invalid');
          $('input-endpoint').classList.remove('invalid');

          const iv = parseDurationMs($('input-interval').value, 500, 60000);
          if (!iv) {
            $('input-interval').classList.add('invalid');
            showCtrlError('Interval must be between 500ms and 60s (e.g. 500ms, 2s, 1m).');
            return false;
          }
          const to = parseDurationMs($('input-timeout').value, 500, 30000);
          if (!to) {
            $('input-timeout').classList.add('invalid');
            showCtrlError('Timeout must be between 500ms and 30s.');
            return false;
          }
          if (this.targetKey === 'custom' && this.mode === 'live') {
            const check = validateCustomUrl($('input-endpoint').value);
            if (!check.ok) {
              $('input-endpoint').classList.add('invalid');
              showCtrlError(check.error);
              return false;
            }
            this.customUrl = check.url;
            $('input-endpoint').value = check.url;
          }

          this.intervalMs = iv;
          this.timeoutMs = to;
          $('input-interval').value = formatDuration(iv);
          $('input-timeout').value = formatDuration(to);
          this.savePrefs();
          this.emit();
          return true;
        },

        start() {
          if (this.running) return;
          if (!this.applyControls()) return;
          this.running = true;
          if (!this.startedAt) this.startedAt = Date.now();
          $('btn-start').disabled = true;
          $('btn-stop').disabled = false;
          $('btn-micro-start').textContent = 'STOP';
          $('btn-micro-start').classList.remove('hud-btn--start');
          $('btn-micro-start').classList.add('hud-btn--stop');

          if (this.uptimeTimer) clearInterval(this.uptimeTimer);
          this.uptimeTimer = setInterval(() => this.updateUptimeBadge(), 1000);
          this.updateUptimeBadge();

          this.pushLog('SYS', `Monitoring started (${formatDuration(this.intervalMs)} int, ${formatDuration(this.timeoutMs)} to)`, this.mode.toUpperCase());
          this.probeOnce();
          this.timer = setInterval(() => this.probeOnce(), this.intervalMs);
          if (this.mode === 'sim') this.startSimStream();
          Viz.syncLoop();
          this.emit();
        },

        stop() {
          if (!this.running) return;
          this.running = false;
          $('btn-start').disabled = false;
          $('btn-stop').disabled = true;
          $('btn-micro-start').textContent = 'START';
          $('btn-micro-start').classList.remove('hud-btn--stop');
          $('btn-micro-start').classList.add('hud-btn--start');

          if (this.timer) { clearInterval(this.timer); this.timer = null; }
          if (this.uptimeTimer) { clearInterval(this.uptimeTimer); this.uptimeTimer = null; }
          this.stopSimStream();
          this.pushLog('WARN', 'Monitoring paused by operator.', 'STOP');
          this.flushHistory();
          Viz.syncLoop();
          this.emit();
        },

        reset() {
          if (this.running) this.stop();
          if (this._persistTimer) {
            clearTimeout(this._persistTimer);
            this._persistTimer = null;
          }
          this._historyDirty = false;
          this.sessionId += 1;
          this.sent = 0;
          this.recv = 0;
          this.lost = 0;
          this.lastRtt = null;
          this.jitter = 0;
          this.startedAt = null;
          this.probeHistory = [];
          this.rttSeries = [];
          this.downSeries = [];
          this.upSeries = [];
          this.lastDownMbps = null;
          this.lastUpMbps = null;
          this.speedHistory = [];
          this.updateUptimeBadge();
          $('speed-fill').style.width = '0%';
          $('speed-pct-text').textContent = '0%';
          $('speed-status-text').textContent = 'IDLE · Ready for throughput test';
          if (window.AetherRuntime) AetherRuntime.IDBStore.clearAll().catch(() => {});
          this.pushLog('SYS', 'Session telemetry reset.', 'CLEAR');
          Viz.syncLoop();
          this.emit();
        },

        startSimStream() {
          this.stopSimStream();
          this.simTimer = setInterval(() => {
            if (!this.running || this.mode !== 'sim') return;
            const protos = ['TCP', 'UDP', 'DNS'];
            const p = protos[Math.floor(Math.random() * protos.length)];
            const msgs = {
              TCP: ['ACK 104.26.10.228:443 [TLS 1.3]', 'SYN-ACK 172.64.155.12:443', 'PSH-ACK telemetry frame'],
              UDP: ['QUIC/HTTP3 datagram 1.1.1.1:443', 'WebRTC ICE keepalive stun:3478'],
              DNS: ['PTR query resolved in 9ms', 'AAAA lookup edge-telemetry.net'],
            };
            const list = msgs[p];
            this.pushLog(p, list[Math.floor(Math.random() * list.length)], `${Math.round(64 + Math.random() * 1200)} B`);
            const d = Math.max(8, 65 + (Math.random() - 0.5) * 28);
            const u = Math.max(3, 24 + (Math.random() - 0.5) * 12);
            this.downSeries.push(Number(d.toFixed(1)));
            this.upSeries.push(Number(u.toFixed(1)));
            if (this.downSeries.length > 60) this.downSeries.shift();
            if (this.upSeries.length > 60) this.upSeries.shift();
            this.lastDownMbps = Number(d.toFixed(2));
            this.lastUpMbps = Number(u.toFixed(2));
            this.emit();
          }, 1200);
        },

        stopSimStream() {
          if (this.simTimer) { clearInterval(this.simTimer); this.simTimer = null; }
        },

        updateUptimeBadge() {
          if (!this.startedAt) {
            $('session-uptime-badge').textContent = 'UP: 00:00';
            return;
          }
          const secs = Math.floor((Date.now() - this.startedAt) / 1000);
          const h = Math.floor(secs / 3600);
          const m = Math.floor((secs % 3600) / 60);
          const s = secs % 60;
          const pad = (n) => String(n).padStart(2, '0');
          $('session-uptime-badge').textContent = 'UP: ' + (h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`);
        },

        async probeOnce() {
          if (this.inFlightPing) return;
          if (this.mode === 'live' && this.targetKey === 'custom') {
            const check = validateCustomUrl(this.customUrl);
            if (!check.ok) {
              showCtrlError(check.error);
              return;
            }
          }

          this.inFlightPing = true;
          const mySessionId = this.sessionId;
          const targetKey = this.targetKey;
          const targetLabel = this.getTargetDisplay();
          let ok = false;
          let rttMs = null;
          let errLabel = null;

          try {
            if (this.mode === 'sim') {
              await new Promise((r) => setTimeout(r, 40));
              const drop = Math.random() < 0.05;
              if (drop) {
                ok = false;
                errLabel = 'Simulated drop';
              } else {
                ok = true;
                rttMs = Math.round(18 + Math.random() * 24 + (Math.random() < 0.1 ? 85 : 0));
              }
            } else if (targetKey === 'custom') {
              const check = validateCustomUrl(this.customUrl);
              const ctrl = new AbortController();
              const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
              const t0 = performance.now();
              try {
                await fetch(check.url, { method: 'HEAD', mode: 'no-cors', cache: 'no-store', signal: ctrl.signal });
                rttMs = Math.max(1, Math.round(performance.now() - t0));
                ok = true;
              } catch (err) {
                rttMs = Math.max(1, Math.round(performance.now() - t0));
                ok = false;
                errLabel = err && err.name === 'AbortError' ? 'Timeout' : 'Unreachable';
              } finally {
                clearTimeout(timer);
              }
            } else {
              const ctrl = new AbortController();
              const guard = setTimeout(() => ctrl.abort(), this.timeoutMs + 2500);
              const t0 = performance.now();
              try {
                const res = await fetch(apiUrl(`/api/ping?target=${encodeURIComponent(targetKey)}&timeout=${this.timeoutMs}`), {
                  cache: 'no-store',
                  signal: ctrl.signal,
                });
                const elapsed = Math.max(1, Math.round(performance.now() - t0));
                if (!res.ok) {
                  ok = false;
                  errLabel = res.status === 429 ? 'Rate limited' : `HTTP ${res.status}`;
                } else {
                  const data = await res.json();
                  ok = Boolean(data.ok);
                  rttMs = targetKey === 'echo' ? elapsed : (Number.isFinite(data.rttMs) ? data.rttMs : elapsed);
                  errLabel = data.error || null;
                }
              } catch (err) {
                ok = false;
                rttMs = Math.max(1, Math.round(performance.now() - t0));
                errLabel = err && err.name === 'AbortError' ? 'Timeout' : 'Network error';
              } finally {
                clearTimeout(guard);
              }
            }

            if (mySessionId !== this.sessionId) return;

            this.sent += 1;
            if (ok) {
              if (this.lastRtt !== null) {
                this.jitter = window.AetherRuntime
                  ? AetherRuntime.WasmCore.computeJitter(this.jitter, rttMs, this.lastRtt)
                  : Math.round(this.jitter * 0.6 + Math.abs(rttMs - this.lastRtt) * 0.4);
              }
              this.recv += 1;
              this.lastRtt = rttMs;
              this.rttSeries.push(rttMs);
              this.probeHistory.push({ ts: Date.now(), target: targetLabel, ok: true, rtt: rttMs, error: null });
              this.pushLog(rttMs > 250 ? 'WARN' : 'PROBE', `${targetLabel} responded`, `${rttMs} ms`);
            } else {
              this.lost += 1;
              this.rttSeries.push(null);
              this.probeHistory.push({ ts: Date.now(), target: targetLabel, ok: false, rtt: null, error: errLabel || 'Failed' });
              this.pushLog('ERR', `${targetLabel} · ${errLabel || 'Packet lost'}`, 'DROP');
            }
            if (this.rttSeries.length > 60) this.rttSeries.shift();
            if (this.probeHistory.length > 250) this.probeHistory.shift();
            this.persistHistory();
            if (window.AodViews) {
              AodViews.recordProbe({
                timestamp: Date.now(),
                targetId: targetKey,
                targetLabel,
                mode: this.mode === 'sim' ? 'sim' : (targetKey === 'custom' ? 'browser' : (targetKey === 'echo' ? 'echo' : 'server')),
                source: this.mode === 'sim' ? 'SIMULATED' : 'LIVE',
                ok,
                rttMs: ok ? rttMs : null,
                error: ok ? null : errLabel,
                jitter: this.jitter,
                lossPct: this.sent > 0 ? (this.lost / this.sent) * 100 : 0,
                sent: this.sent,
              });
            }
            this.emit();
          } finally {
            this.inFlightPing = false;
          }
        },

        async runDownloadTest() {
          if (this.dlAbort) {
            this.dlAbort.abort();
            return;
          }
          const sizeKey = $('speed-size').value;
          const expected = SIZE_BYTES[sizeKey] || SIZE_BYTES['1mb'];
          const ctrl = new AbortController();
          this.dlAbort = ctrl;
          const dlBtn = $('btn-run-dl');
          const ulBtn = $('btn-run-ul');
          const sizeSel = $('speed-size');

          dlBtn.textContent = '✕ CANCEL';
          dlBtn.classList.remove('hud-btn--cyan');
          dlBtn.classList.add('hud-btn--stop');
          ulBtn.disabled = true;
          sizeSel.disabled = true;
          $('speed-status-text').textContent = `DOWNLOADING ${sizeKey.toUpperCase()}...`;
          $('speed-pct-text').textContent = '0%';
          $('speed-fill').style.width = '0%';

          // Switch waveform to Download so user sees live throughput curve
          setWaveMode('download');

          const t0 = performance.now();
          let received = 0;

          try {
            const res = await fetch(apiUrl(`/api/speedtest/download?size=${encodeURIComponent(sizeKey)}&_=${Date.now()}`), {
              cache: 'no-store',
              signal: ctrl.signal,
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const total = Number(res.headers.get('content-length')) || expected;

            if (res.body && res.body.getReader) {
              const reader = res.body.getReader();
              let lastSample = 0;
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                received += value.byteLength;
                const now = performance.now();
                const elapsed = Math.max((now - t0) / 1000, 0.03);
                const pct = Math.min(100, Math.round((received / total) * 100));
                const liveMbps = (received * 8) / elapsed / 1_000_000;
                $('speed-fill').style.width = pct + '%';
                $('speed-pct-text').textContent = pct + '%';
                if (now - lastSample > 90) {
                  lastSample = now;
                  this.lastDownMbps = Number(liveMbps.toFixed(2));
                  this.downSeries.push(this.lastDownMbps);
                  if (this.downSeries.length > 60) this.downSeries.shift();
                  this.emit();
                }
              }
            } else {
              const buf = await res.arrayBuffer();
              received = buf.byteLength;
              $('speed-fill').style.width = '100%';
            }

            const dur = Math.max((performance.now() - t0) / 1000, 0.001);
            const rawMbps = window.AetherRuntime
              ? AetherRuntime.WasmCore.computeMbps(received, dur * 1000)
              : (received * 8) / dur / 1_000_000;
            const mbps = Number(rawMbps.toFixed(2));
            this.lastDownMbps = mbps;
            this.persistHistory();
            this.downSeries.push(mbps);
            if (this.downSeries.length > 60) this.downSeries.shift();
            this.speedHistory.push({ ts: Date.now(), type: 'download', size: sizeKey, mbps, durationSec: Number(dur.toFixed(2)) });
            if (window.AodViews) {
              AodViews.recordSpeed({ type: 'download', sizeLabel: sizeKey.toUpperCase(), sizeBytes: received, durationMs: Math.round(dur * 1000), mbps, peakMbps: Math.max(mbps, ...this.downSeries.slice(-10)), source: 'LIVE' });
            }

            $('speed-fill').style.width = '100%';
            $('speed-pct-text').textContent = '100%';
            $('speed-status-text').textContent = `DOWN ${sizeKey.toUpperCase()}: ${mbps.toFixed(2)} Mbps (${dur.toFixed(2)}s)`;
            this.pushLog('SPEED', `Download ${sizeKey.toUpperCase()} completed in ${dur.toFixed(2)}s`, `${mbps.toFixed(2)} Mbps`);
          } catch (err) {
            if (err && err.name === 'AbortError') {
              $('speed-status-text').textContent = 'DOWNLOAD CANCELLED';
              this.pushLog('WARN', 'Download speed test cancelled', 'ABORT');
            } else {
              $('speed-status-text').textContent = 'DOWNLOAD FAILED';
              this.pushLog('ERR', `Download failed: ${err && err.message ? err.message : 'Network error'}`, 'ERR');
            }
            $('speed-fill').style.width = '0%';
            $('speed-pct-text').textContent = '0%';
          } finally {
            this.dlAbort = null;
            dlBtn.textContent = '↓ RUN DOWN';
            dlBtn.classList.remove('hud-btn--stop');
            dlBtn.classList.add('hud-btn--cyan');
            ulBtn.disabled = false;
            sizeSel.disabled = false;
            this.emit();
          }
        },

        buildPayload(totalBytes) {
          const buf = new Uint8Array(totalBytes);
          const step = 65536;
          for (let off = 0; off < totalBytes; off += step) {
            const slice = buf.subarray(off, Math.min(off + step, totalBytes));
            if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(slice);
          }
          return buf;
        },

        runUploadTest() {
          if (this.ulXhr) {
            this.ulXhr.abort();
            return;
          }
          const sizeKey = $('speed-size').value;
          const total = SIZE_BYTES[sizeKey] || SIZE_BYTES['1mb'];
          const dlBtn = $('btn-run-dl');
          const ulBtn = $('btn-run-ul');
          const sizeSel = $('speed-size');

          ulBtn.textContent = '✕ CANCEL';
          ulBtn.classList.remove('hud-btn--start');
          ulBtn.classList.add('hud-btn--stop');
          dlBtn.disabled = true;
          sizeSel.disabled = true;
          $('speed-status-text').textContent = `PREPARING ${sizeKey.toUpperCase()} UPLOAD...`;
          $('speed-pct-text').textContent = '0%';
          $('speed-fill').style.width = '0%';

          setWaveMode('upload');

          const payload = this.buildPayload(total);
          const xhr = new XMLHttpRequest();
          this.ulXhr = xhr;
          const t0 = performance.now();
          let uploadDoneAt = null;
          let lastSample = 0;

          xhr.open('POST', apiUrl(`/api/speedtest/upload?_=${Date.now()}`), true);
          xhr.setRequestHeader('Content-Type', 'application/octet-stream');

          xhr.upload.onload = () => {
            uploadDoneAt = performance.now();
          };

          xhr.upload.onprogress = (ev) => {
            if (!ev.lengthComputable) return;
            const now = performance.now();
            const pct = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
            const elapsed = Math.max((now - t0) / 1000, 0.03);
            const liveMbps = (ev.loaded * 8) / elapsed / 1_000_000;
            $('speed-status-text').textContent = `UPLOADING ${sizeKey.toUpperCase()}...`;
            $('speed-fill').style.width = pct + '%';
            $('speed-pct-text').textContent = pct + '%';
            if (now - lastSample > 90) {
              lastSample = now;
              this.lastUpMbps = Number(liveMbps.toFixed(2));
              this.upSeries.push(this.lastUpMbps);
              if (this.upSeries.length > 60) this.upSeries.shift();
              this.emit();
            }
          };

          const finish = () => {
            this.ulXhr = null;
            ulBtn.textContent = '↑ RUN UP';
            ulBtn.classList.remove('hud-btn--stop');
            ulBtn.classList.add('hud-btn--start');
            dlBtn.disabled = false;
            sizeSel.disabled = false;
            this.emit();
          };

          xhr.onload = () => {
            const responseAt = performance.now();
            const totalDurMs = Math.max(1, responseAt - t0);
            const uploadDurMs = uploadDoneAt !== null ? Math.max(1, uploadDoneAt - t0) : totalDurMs;
            const serverLatencyMs = uploadDoneAt !== null ? Math.max(0, Math.round(responseAt - uploadDoneAt)) : null;
            const durSec = uploadDurMs / 1000;
            if (xhr.status >= 200 && xhr.status < 300) {
              let data = null;
              try { data = JSON.parse(xhr.responseText); } catch { /* ignore */ }
              const verifiedBytes = (data && Number.isFinite(data.bytes) && data.bytes > 0) ? data.bytes : total;
              const rawMbps = window.AetherRuntime
                ? AetherRuntime.WasmCore.computeMbps(verifiedBytes, uploadDurMs)
                : (verifiedBytes * 8) / durSec / 1_000_000;
              const mbps = Number((Number.isFinite(rawMbps) ? rawMbps : 0).toFixed(2));
              this.lastUpMbps = mbps;
              this.persistHistory();
              this.upSeries.push(mbps);
              if (this.upSeries.length > 60) this.upSeries.shift();
              this.speedHistory.push({
                ts: Date.now(),
                type: 'upload',
                size: sizeKey,
                bytes: verifiedBytes,
                mbps,
                durationSec: Number(durSec.toFixed(2)),
                uploadDurationMs: Math.round(uploadDurMs),
                totalDurationMs: Math.round(totalDurMs),
                serverLatencyMs,
              });
              if (window.AodViews) {
                AodViews.recordSpeed({
                  type: 'upload',
                  sizeLabel: sizeKey.toUpperCase(),
                  sizeBytes: verifiedBytes,
                  durationMs: Math.round(uploadDurMs),
                  totalDurationMs: Math.round(totalDurMs),
                  serverLatencyMs,
                  mbps,
                  peakMbps: Math.max(mbps, ...this.upSeries.slice(-10)),
                  source: 'LIVE',
                });
              }

              $('speed-fill').style.width = '100%';
              $('speed-pct-text').textContent = '100%';
              const latText = serverLatencyMs !== null ? `, srv ${serverLatencyMs}ms` : '';
              $('speed-status-text').textContent = `UP ${sizeKey.toUpperCase()}: ${mbps.toFixed(2)} Mbps (${durSec.toFixed(2)}s${latText})`;
              this.pushLog('SPEED', `Upload ${sizeKey.toUpperCase()} (${verifiedBytes} B) tx ${durSec.toFixed(2)}s${latText}`, `${mbps.toFixed(2)} Mbps`);
            } else {
              $('speed-status-text').textContent = `UPLOAD FAILED (HTTP ${xhr.status})`;
              $('speed-fill').style.width = '0%';
              $('speed-pct-text').textContent = '0%';
              this.pushLog('ERR', `Upload test failed (HTTP ${xhr.status})`, 'ERR');
            }
            finish();
          };

          xhr.onerror = () => {
            $('speed-status-text').textContent = 'UPLOAD FAILED (NETWORK ERROR)';
            $('speed-fill').style.width = '0%';
            $('speed-pct-text').textContent = '0%';
            this.pushLog('ERR', 'Upload speed test failed (network error)', 'ERR');
            finish();
          };

          xhr.onabort = () => {
            $('speed-status-text').textContent = 'UPLOAD CANCELLED';
            $('speed-fill').style.width = '0%';
            $('speed-pct-text').textContent = '0%';
            this.pushLog('WARN', 'Upload speed test cancelled', 'ABORT');
            finish();
          };

          xhr.send(payload);
        },

        exportCsv() {
          if (this.probeHistory.length === 0 && this.speedHistory.length === 0) {
            this.pushLog('WARN', 'No metrics to export yet. Run a probe or speed test first.', 'EMPTY');
            this.emit();
            return;
          }
          const esc = (v) => {
            const s = String(v ?? '');
            const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
            return '"' + safe.replace(/"/g, '""') + '"';
          };
          const lines = ['timestamp,type,target_or_size,result,value,unit_or_error'];
          this.probeHistory.forEach((h) => {
            lines.push([
              new Date(h.ts).toISOString(),
              'ping',
              h.target,
              h.ok ? 'ok' : 'lost',
              h.ok ? h.rtt : '',
              h.ok ? 'ms' : (h.error || 'failed'),
            ].map(esc).join(','));
          });
          this.speedHistory.forEach((s) => {
            lines.push([
              new Date(s.ts).toISOString(),
              s.type,
              s.size,
              'ok',
              s.mbps,
              `Mbps (${s.durationSec}s)`,
            ].map(esc).join(','));
          });
          const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `aether-network-report-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
          this.pushLog('SYS', 'Exported telemetry session report to CSV.', 'CSV');
          this.emit();
        },

        getSnapshot() {
          const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
          const okVals = this.rttSeries.filter((v) => typeof v === 'number');
          const minRtt = okVals.length ? Math.min(...okVals) : null;
          const maxRtt = okVals.length ? Math.max(...okVals) : null;
          const avgRtt = okVals.length ? Math.round(okVals.reduce((a, b) => a + b, 0) / okVals.length) : null;
          const lossPct = window.AetherRuntime
            ? AetherRuntime.WasmCore.computeLossPct(this.sent, this.lost)
            : (this.sent > 0 ? (this.lost / this.sent) * 100 : 0);

          let stability = null;
          if (!this.online) {
            stability = 0;
          } else if (this.sent > 0) {
            const refRtt = avgRtt ?? 0;
            stability = window.AetherRuntime
              ? Math.round(AetherRuntime.WasmCore.computeStability(refRtt, this.jitter, lossPct))
              : Math.max(0, Math.min(100, Math.round(100 - refRtt * 0.14 - this.jitter * 0.35 - lossPct * 3)));
          }

          return {
            mode: this.mode,
            running: this.running,
            online: this.online,
            sent: this.sent,
            recv: this.recv,
            lost: this.lost,
            lossPct,
            lastRtt: this.lastRtt,
            minRtt,
            maxRtt,
            avgRtt,
            jitter: this.jitter,
            stability,
            effectiveType: conn ? (conn.effectiveType || 'net').toUpperCase() : 'UNKNOWN',
            apiDownlink: conn && typeof conn.downlink === 'number' ? conn.downlink : null,
            saveData: conn ? Boolean(conn.saveData) : false,
            lastDownMbps: this.lastDownMbps,
            lastUpMbps: this.lastUpMbps,
            totalTransferKB: this.totalTransferKB.toFixed(1),
            resourceCount: this.resourceCount,
            batteryInfo: this.batteryInfo,
            clientIp: this.clientIp,
            targetDisplay: this.getTargetDisplay(),
            probeModeLabel: this.getProbeModeLabel(),
            rttSeries: this.rttSeries,
            downSeries: this.downSeries,
            upSeries: this.upSeries,
          };
        },

        emit() {
          if (typeof this.onUpdate === 'function') this.onUpdate(this.getSnapshot());
        },
      };

      /* ========================================================================
         3. ADAPTIVE 3-LAYER LAYOUT CONTROLLER
         ======================================================================== */
      const LayoutController = {
        sim: { browser: 'auto', device: 'auto', tier: 'auto' },
        lastSig: '',
        rafPending: false,

        init() {
          this.root = $('hud-root');
          this.pill = $('layout-mode-pill');
          this.pillText = $('mode-indicator-text');

          if (typeof ResizeObserver !== 'undefined') {
            const ro = new ResizeObserver(() => {
              if (this.rafPending) return;
              this.rafPending = true;
              requestAnimationFrame(() => {
                this.rafPending = false;
                this.apply();
              });
            });
            ro.observe(this.root);
          }
          window.addEventListener('resize', () => this.apply(), { passive: true });
          this.apply();
        },

        setSim(group, val) {
          this.sim[group] = val;
          if (group === 'tier') this.root.setAttribute('data-sim-width', val);
          this.apply();
        },

        resetSim() {
          this.sim = { browser: 'auto', device: 'auto', tier: 'auto' };
          this.root.setAttribute('data-sim-width', 'auto');
          document.querySelectorAll('.sim-options .hud-btn').forEach((b) => {
            b.classList.toggle('is-active', b.dataset.val === 'auto');
          });
          this.apply();
        },

        apply() {
          const rect = this.root.getBoundingClientRect();
          const width = Math.round(rect.width || window.innerWidth);
          const height = Math.round(window.innerHeight);

          const browser = EnvironmentEngine.detectBrowser();
          const device = EnvironmentEngine.detectDevice(width);
          const tier = EnvironmentEngine.getTierFromWidth(width);

          const activeBrowser = this.sim.browser === 'auto' ? browser.name : this.sim.browser;
          const activeDevice = this.sim.device === 'auto' ? device.deviceClass : this.sim.device;
          const activeTier = this.sim.tier === 'auto' ? tier : this.sim.tier;

          const html = document.documentElement;
          html.setAttribute('data-browser', activeBrowser);
          html.setAttribute('data-device', activeDevice);
          html.setAttribute('data-tier', activeTier);

          const sig = `${activeTier.toUpperCase()} · ${activeBrowser.toUpperCase()} · ${activeDevice.toUpperCase()}`;
          if (sig !== this.lastSig) {
            this.lastSig = sig;
            this.pillText.textContent = sig;
            this.pill.classList.remove('is-shifting');
            void this.pill.offsetWidth;
            this.pill.classList.add('is-shifting');
          }

          $('env-browser-val').textContent = `${browser.label} (${browser.engine})`;
          $('env-os-val').textContent = EnvironmentEngine.detectOS();
          $('env-device-val').textContent = `${activeDevice.toUpperCase()} · ${device.pointer}`;
          $('env-viewport-val').textContent = `${width}×${height} @ ${device.dpr.toFixed(1)}x`;
          Viz.drawWave(Telemetry.getSnapshot());
        },
      };

      /* ========================================================================
         4. CANVAS VISUALIZATIONS (WAVEFORM + TOPOLOGY + MICRO SPARK)
         ======================================================================== */
      const Viz = {
        waveMode: 'latency',
        hoverX: null,
        packets: [],
        sizeCache: new WeakMap(),
        rafId: null,
        hoverRaf: null,
        topoVisible: true,
        _resizeObserver: null,
        _intersectionObserver: null,

        init() {
          this.waveCanvas = $('wave-canvas');
          this.topoCanvas = $('topology-canvas');
          this.microCanvas = $('micro-spark-canvas');

          if (typeof ResizeObserver !== 'undefined') {
            this._resizeObserver = new ResizeObserver((entries) => {
              for (const entry of entries) {
                const { width, height } = entry.contentRect;
                if (width > 0 && height > 0) {
                  this.sizeCache.set(entry.target, { w: width, h: height });
                } else {
                  this.sizeCache.delete(entry.target);
                }
              }
              this.drawWave(Telemetry.getSnapshot());
              this.drawTopology();
            });
            [this.waveCanvas, this.topoCanvas, this.microCanvas].forEach((c) => {
              if (c) this._resizeObserver.observe(c);
            });
          }

          if (typeof IntersectionObserver !== 'undefined' && this.topoCanvas) {
            this._intersectionObserver = new IntersectionObserver((entries) => {
              const entry = entries[0];
              if (entry) {
                this.topoVisible = entry.isIntersecting;
                this.syncLoop();
              }
            }, { threshold: 0.05 });
            this._intersectionObserver.observe(this.topoCanvas);
          }

          const scheduleWaveHover = () => {
            if (this.hoverRaf !== null) return;
            this.hoverRaf = requestAnimationFrame(() => {
              this.hoverRaf = null;
              this.drawWave(Telemetry.getSnapshot());
            });
          };

          this.waveCanvas.addEventListener('pointermove', (e) => {
            const cached = this.sizeCache.get(this.waveCanvas);
            const r = this.waveCanvas.getBoundingClientRect();
            const width = cached ? cached.w : r.width;
            this.hoverX = width > 0 ? Math.min(1, Math.max(0, (e.clientX - r.left) / width)) : null;
            scheduleWaveHover();
          }, { passive: true });
          this.waveCanvas.addEventListener('pointerleave', () => {
            this.hoverX = null;
            scheduleWaveHover();
          }, { passive: true });

          for (let i = 0; i < 10; i++) {
            this.packets.push({ progress: Math.random(), speed: 0.0038 + Math.random() * 0.0038, lane: i % 2 });
          }

          this.syncLoop();
        },

        shouldAnimate() {
          const caps = EnvironmentEngine.getCapabilities();
          return (
            Telemetry.online &&
            (Telemetry.running || Telemetry.mode === 'sim') &&
            this.topoVisible &&
            !document.hidden &&
            !caps.reducedMotion
          );
        },

        stopLoop() {
          if (this.rafId !== null) {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
          }
        },

        syncLoop() {
          if (this.shouldAnimate()) {
            if (this.rafId === null) {
              const tick = () => {
                if (!this.shouldAnimate()) {
                  this.rafId = null;
                  this.drawTopology();
                  return;
                }
                this.drawTopology();
                this.rafId = requestAnimationFrame(tick);
              };
              this.rafId = requestAnimationFrame(tick);
            }
          } else {
            this.stopLoop();
            if (!document.hidden && this.topoVisible) this.drawTopology();
          }
        },

        sync(canvas) {
          if (!canvas) return null;
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          let size = this.sizeCache.get(canvas);
          if (!size) {
            const rect = canvas.getBoundingClientRect();
            if (!rect.width || !rect.height) return null;
            size = { w: rect.width, h: rect.height };
            this.sizeCache.set(canvas, size);
          }
          const w = Math.round(size.w * dpr);
          const h = Math.round(size.h * dpr);
          if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
          }
          const ctx = canvas.getContext('2d');
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          return { ctx, w: size.w, h: size.h };
        },

        drawWave(snap) {
          const target = this.sync(this.waveCanvas);
          if (!target) return;
          const { ctx, w, h } = target;
          ctx.clearRect(0, 0, w, h);

          // Horizontal tactical grid
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.09)';
          ctx.lineWidth = 1;
          for (let i = 1; i < 4; i++) {
            const y = (h / 4) * i;
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();
          }

          const raw = this.waveMode === 'download'
            ? snap.downSeries
            : this.waveMode === 'upload'
              ? snap.upSeries
              : snap.rttSeries;

          const color = this.waveMode === 'download'
            ? '#00F0FF'
            : this.waveMode === 'upload'
              ? '#00E676'
              : '#FFB300';
          const unit = this.waveMode === 'latency' ? 'ms' : 'Mbps';
          const valid = raw.filter((v) => typeof v === 'number');

          if (valid.length === 0) {
            const msg = this.waveMode === 'latency'
              ? 'Press START or PING PROBE to chart RTT latency'
              : `Click RUN ${this.waveMode === 'download' ? 'DOWN' : 'UP'} to chart real throughput`;
            ctx.fillStyle = '#8294AB';
            ctx.font = '500 11px "JetBrains Mono", monospace';
            ctx.textAlign = 'center';
            ctx.fillText(msg, w / 2, h / 2 + 4);
            $('wave-hover-readout').textContent = 'AVG: -- | PEAK: --';
            this.drawMicroSpark([], color, 100);
            return;
          }

          const maxVal = Math.max(this.waveMode === 'latency' ? 40 : 10, ...valid) * 1.18;
          const avg = valid.reduce((a, b) => a + b, 0) / valid.length;
          const peak = Math.max(...valid);
          const padX = 14;
          const usableW = Math.max(1, w - padX * 2);
          const stepX = raw.length > 1 ? usableW / (raw.length - 1) : 0;

          // Build line segments skipping dropped (null) samples
          let seg = [];
          const flush = () => {
            if (seg.length > 1) {
              const grad = ctx.createLinearGradient(0, 0, 0, h);
              grad.addColorStop(0, color + '3D');
              grad.addColorStop(1, color + '00');
              ctx.beginPath();
              seg.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
              ctx.strokeStyle = color;
              ctx.lineWidth = 2;
              ctx.lineJoin = 'round';
              ctx.lineCap = 'round';
              ctx.stroke();

              ctx.lineTo(seg[seg.length - 1].x, h);
              ctx.lineTo(seg[0].x, h);
              ctx.closePath();
              ctx.fillStyle = grad;
              ctx.fill();
            }
            seg = [];
          };

          raw.forEach((v, i) => {
            const x = raw.length === 1 ? w / 2 : padX + i * stepX;
            if (typeof v === 'number') {
              const y = h - (v / maxVal) * (h - 28) - 12;
              seg.push({ x, y });
            } else {
              flush();
            }
          });
          flush();

          // Sample nodes (red dot for dropped packet)
          raw.forEach((v, i) => {
            const x = raw.length === 1 ? w / 2 : padX + i * stepX;
            if (typeof v === 'number') {
              const y = h - (v / maxVal) * (h - 28) - 12;
              ctx.fillStyle = color;
              ctx.beginPath();
              ctx.arc(x, y, raw.length <= 25 ? 3 : 2.1, 0, Math.PI * 2);
              ctx.fill();
            } else {
              ctx.fillStyle = '#FF3B5C';
              ctx.beginPath();
              ctx.arc(x, h - 10, 3.5, 0, Math.PI * 2);
              ctx.fill();
            }
          });

          let readout = `AVG: ${avg.toFixed(1)} ${unit} | PEAK: ${peak.toFixed(1)} ${unit}`;
          if (this.hoverX !== null && raw.length > 0) {
            const norm = Math.min(1, Math.max(0, (this.hoverX * w - padX) / usableW));
            const idx = Math.round(norm * (raw.length - 1));
            const hx = raw.length === 1 ? w / 2 : padX + idx * stepX;
            const hv = raw[idx];
            ctx.strokeStyle = 'rgba(241, 245, 249, 0.35)';
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(hx, 0);
            ctx.lineTo(hx, h);
            ctx.stroke();
            ctx.setLineDash([]);
            readout = typeof hv === 'number'
              ? `PT #${idx + 1}: ${hv.toFixed(1)} ${unit} | AVG: ${avg.toFixed(1)}`
              : `PT #${idx + 1}: DROPPED | AVG: ${avg.toFixed(1)}`;
          }
          $('wave-hover-readout').textContent = readout;

          this.drawMicroSpark(raw, color, maxVal);
        },

        drawMicroSpark(raw, color, maxVal) {
          const target = this.sync(this.microCanvas);
          if (!target) return;
          const { ctx, w, h } = target;
          ctx.clearRect(0, 0, w, h);
          if (!raw.length) return;
          const stepX = raw.length > 1 ? w / (raw.length - 1) : 0;
          ctx.beginPath();
          let started = false;
          raw.forEach((v, i) => {
            if (typeof v !== 'number') { started = false; return; }
            const x = raw.length === 1 ? w / 2 : i * stepX;
            const y = h - (v / maxVal) * (h - 10) - 5;
            if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
          });
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.8;
          ctx.stroke();
        },

        drawTopology() {
          const target = this.sync(this.topoCanvas);
          if (!target) return;
          const { ctx, w, h } = target;
          ctx.clearRect(0, 0, w, h);

          const lastRtt = Telemetry.lastRtt;
          const shortTarget = Telemetry.targetKey === 'custom'
            ? 'CUSTOM'
            : Telemetry.targetKey.toUpperCase().slice(0, 11);

          const est = (frac) => (lastRtt ? `${Math.max(1, Math.round(lastRtt * frac))}ms` : '--');
          const nodes = [
            { label: 'CLIENT',   rtt: '0ms',                     x: w * 0.10, y: h * 0.50 },
            { label: 'GATEWAY',  rtt: est(0.14),                 x: w * 0.30, y: h * 0.34 },
            { label: 'ISP CORE', rtt: est(0.42),                 x: w * 0.50, y: h * 0.64 },
            { label: 'EDGE POP', rtt: est(0.75),                 x: w * 0.71, y: h * 0.36 },
            { label: shortTarget, rtt: lastRtt ? `${lastRtt}ms` : '--', x: w * 0.90, y: h * 0.50 },
          ];

          const isOnline = Telemetry.online;
          ctx.strokeStyle = isOnline ? 'rgba(0, 240, 255, 0.30)' : 'rgba(255, 59, 92, 0.38)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          nodes.forEach((n, i) => (i === 0 ? ctx.moveTo(n.x, n.y) : ctx.lineTo(n.x, n.y)));
          ctx.stroke();

          const caps = EnvironmentEngine.getCapabilities();
          const isMobile = document.documentElement.getAttribute('data-device') === 'mobile';
          const flowActive = isOnline && (Telemetry.running || Telemetry.mode === 'sim');
          const count = !flowActive || caps.reducedMotion ? 0 : isMobile ? 4 : this.packets.length;

          for (let i = 0; i < count; i++) {
            const p = this.packets[i];
            p.progress = (p.progress + p.speed) % 1;
            const sf = p.progress * (nodes.length - 1);
            const idx = Math.min(nodes.length - 2, Math.floor(sf));
            const t = sf - idx;
            const px = nodes[idx].x + (nodes[idx + 1].x - nodes[idx].x) * t;
            const py = nodes[idx].y + (nodes[idx + 1].y - nodes[idx].y) * t;
            ctx.fillStyle = p.lane === 0 ? '#00F0FF' : '#00E676';
            ctx.beginPath();
            ctx.arc(px, py, 3, 0, Math.PI * 2);
            ctx.fill();
          }

          nodes.forEach((n, idx) => {
            ctx.fillStyle = '#0A0E17';
            ctx.strokeStyle = isOnline ? (idx === nodes.length - 1 ? '#00E676' : '#00F0FF') : '#FF3B5C';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(n.x, n.y, 13, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = '#F1F5F9';
            ctx.font = '600 10px "JetBrains Mono", monospace';
            ctx.textAlign = 'center';
            ctx.fillText(n.label, n.x, n.y + 28);

            ctx.fillStyle = '#94A3B8';
            ctx.font = '500 10px "JetBrains Mono", monospace';
            ctx.fillText(isOnline ? n.rtt : 'ERR', n.x, n.y - 20);
          });
        },
      };

      /* ========================================================================
         5. SAFE DOM RENDERING
         ======================================================================== */
      function setWaveMode(mode) {
        Viz.waveMode = mode;
        document.querySelectorAll('[data-wave-mode]').forEach((b) => {
          b.classList.toggle('is-active', b.dataset.waveMode === mode);
        });
        Viz.drawWave(Telemetry.getSnapshot());
      }

      let lastRenderedLogVersion = -1;

      function renderLogs() {
        if (Telemetry.logVersion === lastRenderedLogVersion) return;
        lastRenderedLogVersion = Telemetry.logVersion;
        const container = $('log-stream');
        const q = ($('log-search-input') ? $('log-search-input').value : '').trim().toLowerCase();
        const pinnedOnly = Boolean($('log-pinned-only') && $('log-pinned-only').checked);

        const filtered = Telemetry.logs.filter((item) => {
          if (pinnedOnly && !item.pinned) return false;
          if (q && !(item.message.toLowerCase().includes(q) || item.proto.toLowerCase().includes(q) || String(item.size).toLowerCase().includes(q))) return false;
          const f = Telemetry.logFilter;
          if (f === 'ALL') return true;
          if (f === 'WARN') return item.proto === 'WARN' || item.proto === 'ERR';
          if (f === 'SYS') return item.proto === 'SYS' || item.proto === 'TCP' || item.proto === 'UDP' || item.proto === 'DNS';
          return item.proto === f;
        });

        const frag = document.createDocumentFragment();
        filtered.slice(0, 80).forEach((item) => {
          const row = document.createElement('div');
          row.className = 'log-row' + (item.pinned ? ' is-pinned' : '');
          row.dataset.proto = item.proto;

          const t = document.createElement('span');
          t.className = 'log-time';
          t.textContent = item.time;

          const p = document.createElement('span');
          p.className = 'log-proto';
          p.textContent = item.proto;

          const m = document.createElement('span');
          m.className = 'log-msg';
          m.textContent = item.message;

          const s = document.createElement('span');
          s.className = 'log-size';
          const pinBtn = document.createElement('button');
          pinBtn.type = 'button';
          pinBtn.className = 'log-row-btn';
          pinBtn.title = item.pinned ? 'Unpin event' : 'Pin event';
          pinBtn.textContent = item.pinned ? '★' : '☆';
          pinBtn.addEventListener('click', () => {
            item.pinned = !item.pinned;
            Telemetry.logVersion += 1;
            renderLogs();
          });
          s.textContent = item.size + ' ';
          s.appendChild(pinBtn);

          row.appendChild(t);
          row.appendChild(p);
          row.appendChild(m);
          row.appendChild(s);
          frag.appendChild(row);
        });
        if (typeof container.replaceChildren === 'function') {
          container.replaceChildren(frag);
        } else {
          while (container.firstChild) container.removeChild(container.firstChild);
          container.appendChild(frag);
        }
      }

      function renderApiMatrix() {
        const caps = EnvironmentEngine.getCapabilities();
        const items = [
          { label: 'NetworkInfo API', ok: caps.networkInfo },
          { label: 'PerformanceObserver', ok: caps.perfObserver },
          { label: 'UserAgentData', ok: caps.userAgentData },
          { label: 'Battery API', ok: caps.battery },
          { label: 'Motion', ok: !caps.reducedMotion, custom: caps.reducedMotion ? 'REDUCED' : '60FPS' },
        ];
        if (caps.cores !== null) items.push({ label: 'CPU', ok: true, custom: `${caps.cores} CORES` });
        if (caps.memoryGB !== null) items.push({ label: 'MEM', ok: true, custom: `~${caps.memoryGB} GB` });
        const wrap = $('api-matrix');
        const frag = document.createDocumentFragment();
        items.forEach((it) => {
          const chip = document.createElement('span');
          chip.className = 'api-chip ' + (it.ok ? 'is-ok' : 'is-no');
          chip.textContent = `${it.ok ? '●' : '▲'} ${it.label}: ${it.custom || (it.ok ? 'SUPPORTED' : 'FALLBACK')}`;
          frag.appendChild(chip);
        });
        if (typeof wrap.replaceChildren === 'function') {
          wrap.replaceChildren(frag);
        } else {
          while (wrap.firstChild) wrap.removeChild(wrap.firstChild);
          wrap.appendChild(frag);
        }
      }

      function renderUI(snap) {
        const beacon = $('status-beacon');
        const statusEl = $('kpi-status-val');
        const statusSub = $('kpi-status-sub');
        const microStatus = $('micro-status');
        const healthTag = $('health-state-tag');

        if (!snap.online) {
          beacon.dataset.state = 'offline';
          statusEl.textContent = 'OFFLINE';
          statusEl.className = 'kpi-value is-crimson';
          statusSub.textContent = 'No network link';
          microStatus.textContent = 'OFFLINE';
          microStatus.style.color = 'var(--accent-crimson)';
          healthTag.dataset.source = 'err';
          healthTag.textContent = 'OFFLINE';
        } else if (snap.lossPct >= 10 || (snap.lastRtt !== null && snap.lastRtt >= 250)) {
          beacon.dataset.state = 'warn';
          statusEl.textContent = 'DEGRADED';
          statusEl.className = 'kpi-value is-amber';
          statusSub.textContent = snap.lossPct > 0 ? `${snap.lossPct.toFixed(1)}% packet loss` : 'High latency';
          microStatus.textContent = 'DEGRADED';
          microStatus.style.color = 'var(--accent-amber)';
          healthTag.dataset.source = 'sim';
          healthTag.textContent = 'DEGRADED';
        } else if (snap.running) {
          beacon.dataset.state = 'online';
          statusEl.textContent = 'LIVE';
          statusEl.className = 'kpi-value is-emerald';
          statusSub.textContent = `Polling ${formatDuration(Telemetry.intervalMs)}`;
          microStatus.textContent = 'LIVE';
          microStatus.style.color = 'var(--accent-emerald)';
          healthTag.dataset.source = 'live';
          healthTag.textContent = 'NOMINAL';
        } else {
          beacon.dataset.state = 'ready';
          statusEl.textContent = snap.sent > 0 ? 'PAUSED' : 'READY';
          statusEl.className = 'kpi-value is-cyan';
          statusSub.textContent = 'Press Start or Space';
          microStatus.textContent = 'READY';
          microStatus.style.color = 'var(--accent-cyan)';
          healthTag.dataset.source = snap.mode === 'sim' ? 'sim' : 'live';
          healthTag.textContent = snap.sent > 0 ? 'PAUSED' : 'STANDBY';
        }

        // Probe RTT
        const rttEl = $('kpi-rtt-val');
        if (!snap.online) {
          rttEl.textContent = '--';
          rttEl.className = 'kpi-value is-crimson';
        } else if (snap.lastRtt !== null) {
          rttEl.textContent = `${snap.lastRtt} ms`;
          rttEl.className = 'kpi-value ' + (snap.lastRtt < 120 ? 'is-cyan' : snap.lastRtt < 250 ? 'is-amber' : 'is-crimson');
        } else {
          rttEl.textContent = '--';
          rttEl.className = 'kpi-value is-cyan';
        }
        $('kpi-rtt-sub').textContent = `Min ${snap.minRtt ?? '--'} · Max ${snap.maxRtt ?? '--'} · Jit ${snap.sent > 0 ? snap.jitter : '--'}`;
        $('micro-ping').textContent = snap.online ? (snap.lastRtt !== null ? `${snap.lastRtt} ms` : '-- ms') : 'OFFLINE';

        // Downlink / Uplink
        const dlEl = $('kpi-downlink-val');
        if (snap.lastDownMbps !== null) {
          dlEl.textContent = snap.lastDownMbps.toFixed(2);
          dlEl.className = 'kpi-value is-emerald';
          $('kpi-downlink-sub').textContent = snap.mode === 'sim' ? 'Simulated throughput' : 'Measured transfer';
        } else if (snap.apiDownlink !== null) {
          dlEl.textContent = `~${snap.apiDownlink.toFixed(1)}`;
          dlEl.className = 'kpi-value';
          $('kpi-downlink-sub').textContent = `Browser est. (${snap.effectiveType})`;
        } else {
          dlEl.textContent = '--';
          dlEl.className = 'kpi-value';
          $('kpi-downlink-sub').textContent = 'Run Download test';
        }

        const ulEl = $('kpi-uplink-val');
        if (snap.lastUpMbps !== null) {
          ulEl.textContent = snap.lastUpMbps.toFixed(2);
          ulEl.className = 'kpi-value is-emerald';
          $('kpi-uplink-sub').textContent = snap.mode === 'sim' ? 'Simulated throughput' : 'Measured transfer';
        } else {
          ulEl.textContent = '--';
          ulEl.className = 'kpi-value';
          $('kpi-uplink-sub').textContent = 'Run Upload test';
        }

        // Health Ring Gauge
        const arc = $('health-gauge-arc');
        const scoreEl = $('health-score-val');
        const circumference = 408.4;
        if (snap.stability === null) {
          arc.style.strokeDashoffset = String(circumference);
          arc.style.stroke = 'var(--accent-cyan)';
          scoreEl.textContent = '--';
          scoreEl.style.color = 'var(--accent-cyan)';
        } else {
          arc.style.strokeDashoffset = String(circumference - (circumference * snap.stability) / 100);
          const color = snap.stability >= 80 ? 'var(--accent-emerald)' : snap.stability >= 50 ? 'var(--accent-amber)' : 'var(--accent-crimson)';
          arc.style.stroke = color;
          scoreEl.textContent = String(snap.stability);
          scoreEl.style.color = color;
        }

        $('health-sent-val').textContent = String(snap.sent);
        $('health-recv-val').textContent = String(snap.recv);
        $('health-lost-val').textContent = String(snap.lost);
        $('health-lost-val').style.color = snap.lost > 0 ? 'var(--accent-crimson)' : 'var(--text-primary)';
        $('health-lat-val').textContent = snap.avgRtt !== null ? `${snap.avgRtt} ms` : '-- ms';
        $('health-jit-val').textContent = snap.sent > 0 ? `${snap.jitter} ms` : '-- ms';
        $('health-loss-val').textContent = snap.sent > 0 ? `${snap.lossPct.toFixed(1)}%` : '--%';
        $('topology-hop-summary').textContent = `5 HOPS · ${snap.sent > 0 ? snap.lossPct.toFixed(1) : '0.0'}% LOSS`;

        // Badges & Environment panel
        $('link-effective-badge').textContent = `LINK: ${snap.effectiveType}`;
        $('env-ip-val').textContent = snap.clientIp;
        $('env-target-val').textContent = `${snap.targetDisplay} (${snap.probeModeLabel})`;
        $('env-transfer-val').textContent = `${snap.totalTransferKB} KB (${snap.resourceCount} res)`;
        $('env-power-val').textContent = `SaveData: ${snap.saveData ? 'ON' : 'OFF'} · Bat: ${snap.batteryInfo}`;

        renderLogs();
        Viz.drawWave(snap);
        if (Viz.rafId === null) Viz.drawTopology();
        if (window.AodViews) AodViews.renderHudExtras();
      }

      /* ========================================================================
         6. BOOT & EVENT WIRING
         ======================================================================== */
      document.addEventListener('DOMContentLoaded', () => {
        Viz.init();
        LayoutController.init();
        renderApiMatrix();
        Telemetry.init(renderUI);

        $('btn-start').addEventListener('click', () => Telemetry.start());
        $('btn-stop').addEventListener('click', () => Telemetry.stop());
        $('btn-reset').addEventListener('click', () => Telemetry.reset());
        $('btn-export-csv').addEventListener('click', () => Telemetry.exportCsv());
        $('btn-probe-now').addEventListener('click', () => {
          if (!Telemetry.applyControls()) return;
          Telemetry.probeOnce();
        });
        $('btn-run-dl').addEventListener('click', () => Telemetry.runDownloadTest());
        $('btn-run-ul').addEventListener('click', () => Telemetry.runUploadTest());
        $('speed-size').addEventListener('change', () => Telemetry.savePrefs());

        $('btn-micro-start').addEventListener('click', () => {
          if (Telemetry.running) Telemetry.stop(); else Telemetry.start();
        });

        const toggleMode = () => {
          Telemetry.mode = Telemetry.mode === 'live' ? 'sim' : 'live';
          const isSim = Telemetry.mode === 'sim';
          const btn = $('btn-telemetry-mode');
          btn.setAttribute('aria-pressed', String(isSim));
          $('telemetry-mode-label').textContent = isSim ? 'SIMULATED' : 'LIVE API';
          $('btn-micro-toggle').textContent = isSim ? 'SIMULATED' : 'LIVE API';

          const kpiTag = $('kpi-source-tag');
          kpiTag.dataset.source = isSim ? 'sim' : 'live';
          kpiTag.textContent = isSim ? 'DEEP-PACKET SIM' : 'REAL API + PROBE';

          const waveTag = $('wave-source-tag');
          waveTag.dataset.source = isSim ? 'sim' : 'live';
          waveTag.textContent = isSim ? 'SIMULATED STREAM' : 'REAL STREAM';

          if (isSim && Telemetry.running) Telemetry.startSimStream();
          else Telemetry.stopSimStream();

          Telemetry.pushLog('SYS', `Switched telemetry engine to ${isSim ? 'SIMULATED' : 'LIVE API'} mode.`, 'MODE');
          Viz.syncLoop();
          Telemetry.emit();
        };
        $('btn-telemetry-mode').addEventListener('click', toggleMode);
        $('btn-micro-toggle').addEventListener('click', toggleMode);

        $('input-interval').addEventListener('change', () => {
          if (!Telemetry.applyControls()) return;
          if (Telemetry.running) {
            clearInterval(Telemetry.timer);
            Telemetry.timer = setInterval(() => Telemetry.probeOnce(), Telemetry.intervalMs);
          }
          Telemetry.pushLog('SYS', `Probe interval set to ${formatDuration(Telemetry.intervalMs)}.`, 'CFG');
          Telemetry.emit();
        });

        $('input-timeout').addEventListener('change', () => {
          if (!Telemetry.applyControls()) return;
          Telemetry.pushLog('SYS', `Probe timeout set to ${formatDuration(Telemetry.timeoutMs)}.`, 'CFG');
          Telemetry.emit();
        });

        $('select-target').addEventListener('change', (e) => {
          Telemetry.targetKey = e.target.value;
          $('input-endpoint').hidden = Telemetry.targetKey !== 'custom';
          showCtrlError('');
          if (Telemetry.targetKey === 'custom') {
            $('input-endpoint').focus();
            Telemetry.emit();
            return;
          }
          Telemetry.savePrefs();
          Telemetry.pushLog('SYS', `Target switched to ${Telemetry.getTargetDisplay()}.`, 'TARGET');
          Telemetry.emit();
          if (Telemetry.running) Telemetry.probeOnce();
        });

        $('input-endpoint').addEventListener('change', () => {
          if (!Telemetry.applyControls()) return;
          Telemetry.pushLog('SYS', `Custom target set: ${Telemetry.customUrl}`, 'TARGET');
          Telemetry.emit();
          if (Telemetry.running) Telemetry.probeOnce();
        });

        document.querySelectorAll('[data-wave-mode]').forEach((btn) => {
          btn.addEventListener('click', () => setWaveMode(btn.dataset.waveMode));
        });

        document.querySelectorAll('[data-log-filter]').forEach((btn) => {
          btn.addEventListener('click', () => {
            document.querySelectorAll('[data-log-filter]').forEach((b) => b.classList.remove('is-active'));
            btn.classList.add('is-active');
            Telemetry.logFilter = btn.dataset.logFilter;
            Telemetry.logVersion += 1;
            renderLogs();
          });
        });

        $('btn-log-pause').addEventListener('click', (e) => {
          Telemetry.logsPaused = !Telemetry.logsPaused;
          e.currentTarget.setAttribute('aria-pressed', String(Telemetry.logsPaused));
          e.currentTarget.textContent = Telemetry.logsPaused ? 'RESUME' : 'PAUSE';
        });

        $('btn-log-copy').addEventListener('click', async () => {
          const text = Telemetry.logs.map((l) => `[${l.time}] [${l.proto}] ${l.message} ${l.size}`).join('\n');
          if (!text) return;
          try {
            await navigator.clipboard.writeText(text);
            Telemetry.pushLog('SYS', 'Event log copied to clipboard.', 'COPY');
            renderLogs();
          } catch {
            Telemetry.pushLog('WARN', 'Clipboard unavailable.', 'ERR');
            renderLogs();
          }
        });

        $('btn-log-clear').addEventListener('click', () => {
          Telemetry.logs = [];
          Telemetry.logVersion += 1;
          renderLogs();
        });
        if ($('btn-log-export')) {
          $('btn-log-export').addEventListener('click', () => {
            const text = Telemetry.logs.map((l) => `[${l.time}] [${l.proto}] ${l.message} ${l.size}`).join('\n');
            if (window.AodEngines) AodEngines.ReportEngine.downloadText('aod-logs.txt', text || 'No logs', 'text/plain;charset=utf-8');
          });
        }
        if ($('log-search-input')) {
          $('log-search-input').addEventListener('input', () => { Telemetry.logVersion += 1; renderLogs(); });
        }
        if ($('log-pinned-only')) {
          $('log-pinned-only').addEventListener('change', () => { Telemetry.logVersion += 1; renderLogs(); });
        }
        $('btn-data-warn-cancel').addEventListener('click', () => {
          pendingLargeTest = null;
          $('data-warn-modal').hidden = true;
        });
        $('btn-data-warn-proceed').addEventListener('click', () => {
          $('data-warn-modal').hidden = true;
          const fn = pendingLargeTest;
          pendingLargeTest = null;
          if (fn) fn();
        });
        const dlOrig = $('btn-run-dl');
        const ulOrig = $('btn-run-ul');
        if (dlOrig) {
          dlOrig.addEventListener('click', (e) => {
            if (!Telemetry.dlAbort && (SIZE_BYTES[$('speed-size').value] || 0) >= 5 * 1024 * 1024) {
              e.stopImmediatePropagation();
              confirmDataUsage($('speed-size').value, 'download', () => Telemetry.runDownloadTest());
            }
          }, true);
        }
        if (ulOrig) {
          ulOrig.addEventListener('click', (e) => {
            if (!Telemetry.ulXhr && (SIZE_BYTES[$('speed-size').value] || 0) >= 5 * 1024 * 1024) {
              e.stopImmediatePropagation();
              confirmDataUsage($('speed-size').value, 'upload', () => Telemetry.runUploadTest());
            }
          }, true);
        }

        $('btn-toggle-env').addEventListener('click', (e) => {
          const body = $('env-collapsible-body');
          const expanded = e.currentTarget.getAttribute('aria-expanded') === 'true';
          e.currentTarget.setAttribute('aria-expanded', String(!expanded));
          e.currentTarget.textContent = expanded ? 'EXPAND' : 'COLLAPSE';
          body.hidden = expanded;
        });

        const drawer = $('sim-drawer');
        $('btn-sim-drawer').addEventListener('click', (e) => {
          const open = !drawer.hidden;
          drawer.hidden = open;
          e.currentTarget.setAttribute('aria-expanded', String(!open));
        });

        document.querySelectorAll('.sim-options .hud-btn').forEach((btn) => {
          btn.addEventListener('click', () => {
            const group = btn.closest('.sim-options').dataset.simGroup;
            btn.closest('.sim-options').querySelectorAll('.hud-btn').forEach((b) => b.classList.remove('is-active'));
            btn.classList.add('is-active');
            LayoutController.setSim(group, btn.dataset.val);
          });
        });

        $('btn-sim-reset').addEventListener('click', () => LayoutController.resetSim());

        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape') {
            if (!drawer.hidden) {
              drawer.hidden = true;
              $('btn-sim-drawer').setAttribute('aria-expanded', 'false');
            }
            if (!iosModal.hidden) {
              iosModal.hidden = true;
            }
            const warnModal = $('data-warn-modal');
            if (warnModal && !warnModal.hidden) {
              warnModal.hidden = true;
              pendingLargeTest = null;
            }
            return;
          }
          const tag = e.target && e.target.tagName;
          if (e.code === 'Space' && tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'BUTTON' && tag !== 'TEXTAREA') {
            e.preventDefault();
            if (Telemetry.running) Telemetry.stop(); else Telemetry.start();
          }
        });

        /* Offline banner sync */
        const syncOfflineToast = () => {
          $('offline-toast').hidden = navigator.onLine;
        };
        syncOfflineToast();
        window.addEventListener('online', syncOfflineToast);
        window.addEventListener('offline', syncOfflineToast);

        /* Mandatory In-App PWA Install Prompt (Chromium + iPadOS Safari guide) */
        const installBtn = $('btn-install-pwa');
        const iosModal = $('ios-install-modal');
        const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
        const uaLower = (navigator.userAgent || '').toLowerCase();
        const isIOS = /iphone|ipad|ipod/.test(uaLower) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
        let deferredInstallPrompt = null;

        if (!isStandalone && isIOS) {
          installBtn.hidden = false;
          installBtn.textContent = 'INSTALL ON IPAD';
        }

        window.addEventListener('beforeinstallprompt', (e) => {
          e.preventDefault();
          deferredInstallPrompt = e;
          if (!isStandalone) {
            installBtn.hidden = false;
            installBtn.textContent = 'INSTALL APP';
          }
        });

        window.addEventListener('appinstalled', () => {
          deferredInstallPrompt = null;
          installBtn.hidden = true;
          Telemetry.pushLog('SYS', 'App installed for standalone offline use.', 'PWA');
          renderLogs();
        });

        installBtn.addEventListener('click', async () => {
          if (deferredInstallPrompt) {
            deferredInstallPrompt.prompt();
            await deferredInstallPrompt.userChoice.catch(() => {});
            deferredInstallPrompt = null;
            return;
          }
          if (isIOS) {
            iosModal.hidden = false;
          }
        });

        $('btn-ios-modal-close').addEventListener('click', () => { iosModal.hidden = true; });
        iosModal.addEventListener('click', (e) => {
          if (e.target === iosModal) iosModal.hidden = true;
        });

        /* Offline Cache Status, Wasm Core & Cache Control UI */
        const formatBytes = (b) => {
          if (!Number.isFinite(b) || b <= 0) return '0 KB';
          if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
          return (b / (1024 * 1024)).toFixed(2) + ' MB';
        };

        const refreshCacheUI = async () => {
          if (!window.AetherRuntime) return;
          const stats = await AetherRuntime.OfflineCache.getStats();
          const badge = $('offline-cache-badge');
          if (!stats.supported) {
            badge.dataset.source = 'err';
            badge.textContent = 'NO SW SUPPORT';
          } else if (stats.active && stats.assetCount > 0) {
            badge.dataset.source = 'live';
            badge.textContent = stats.wasmCached ? 'CACHED FOR OFFLINE USE' : 'PARTIAL CACHE';
          } else {
            badge.dataset.source = 'sim';
            badge.textContent = 'CACHE EMPTY';
          }
          const usageStr = stats.cacheBytes > 0 ? formatBytes(stats.cacheBytes) : formatBytes(stats.usageBytes || 0);
          $('cache-storage-text').textContent = `Cache: ${usageStr} (${stats.assetCount} files)`;
          $('cache-persist-text').textContent = `Persist: ${stats.persisted ? 'GRANTED' : 'BEST-EFFORT'}`;
        };

        const bootRuntime = async () => {
          if (!window.AetherRuntime) return;
          const wasmInfo = await AetherRuntime.WasmCore.init();
          const wb = $('wasm-engine-badge');
          if (wasmInfo.ready) {
            wb.dataset.source = 'live';
            wb.textContent = `WASM: READY (${wasmInfo.bytes} B)`;
            Telemetry.pushLog('SYS', `WebAssembly core loaded (${wasmInfo.bytes} bytes)`, 'WASM');
          } else {
            wb.dataset.source = 'sim';
            wb.textContent = 'WASM: JS FALLBACK';
          }
          Telemetry.emit();

          window.addEventListener('aether-sw-updated', (ev) => {
            const ver = ev && ev.detail && ev.detail.cacheVersion ? ev.detail.cacheVersion : 'updated';
            Telemetry.pushLog('SYS', `Offline cache updated (${ver}).`, 'CACHE');
            refreshCacheUI();
            renderLogs();
          });

          await AetherRuntime.OfflineCache.register();
          await refreshCacheUI();
        };

        let clearConfirmTimer = null;
        $('btn-cache-refresh').addEventListener('click', async () => {
          if (!window.AetherRuntime) return;
          const badge = $('offline-cache-badge');
          badge.dataset.source = 'sim';
          badge.textContent = 'REFRESHING...';
          await AetherRuntime.OfflineCache.refresh();
          await refreshCacheUI();
          Telemetry.pushLog('SYS', 'Offline cache refreshed (HTML, Wasm, fonts, icons).', 'CACHE');
          renderLogs();
        });

        $('btn-cache-clear').addEventListener('click', async (e) => {
          if (!window.AetherRuntime) return;
          const btn = e.currentTarget;
          if (btn.dataset.confirm !== 'true') {
            btn.dataset.confirm = 'true';
            btn.textContent = 'CONFIRM CLEAR';
            clearTimeout(clearConfirmTimer);
            clearConfirmTimer = setTimeout(() => {
              btn.dataset.confirm = 'false';
              btn.textContent = 'CLEAR CACHE';
            }, 3500);
            return;
          }
          clearTimeout(clearConfirmTimer);
          btn.dataset.confirm = 'false';
          btn.textContent = 'CLEAR CACHE';
          await AetherRuntime.OfflineCache.clear();
          await AetherRuntime.IDBStore.clearAll();
          await refreshCacheUI();
          Telemetry.pushLog('WARN', 'Offline cache and stored history cleared.', 'CACHE');
          renderLogs();
        });

        if (window.AodViews) {
          AodViews.init({
            getSnapshot: () => Telemetry.getSnapshot(),
            pushLog: (p, m, s) => { Telemetry.pushLog(p, m, s); renderLogs(); },
            onReturnHud: () => { Viz.drawWave(Telemetry.getSnapshot()); Viz.syncLoop(); },
          });
          window.addEventListener('online', () => AodViews.recordConnectionChange(true));
          window.addEventListener('offline', () => AodViews.recordConnectionChange(false));
        }

        bootRuntime();
      });
    })();
