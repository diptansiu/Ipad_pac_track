/**
 * AOD Network Tracker // Extended Modular Views Controller
 * Powers SPEED, TARGETS, CHARTS, DIAGNOSTICS, MONITORS, REPORTS, SETTINGS.
 * Strictly zero innerHTML: all DOM nodes constructed via createElement/textContent.
 */
(function (global) {
  'use strict';

  const $ = (id) => document.getElementById(id);

  function el(tag, attrs = {}, text = null) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined) continue;
      if (k === 'class') node.className = v;
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else if (k === 'text') node.textContent = v;
      else node.setAttribute(k, String(v));
    }
    if (text !== null) node.textContent = text;
    return node;
  }

  function replace(container, nodes) {
    if (!container) return;
    const frag = document.createDocumentFragment();
    nodes.forEach((n) => { if (n) frag.appendChild(n); });
    if (typeof container.replaceChildren === 'function') container.replaceChildren(frag);
    else {
      while (container.firstChild) container.removeChild(container.firstChild);
      container.appendChild(frag);
    }
  }

  function fmtTime(ts) {
    if (!ts) return '--';
    return new Date(ts).toLocaleTimeString('en-US', { hour12: false });
  }

  function fmtDateTime(ts) {
    if (!ts) return '--';
    const d = new Date(ts);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString('en-US', { hour12: false });
  }

  function fmtBytes(b) {
    if (!Number.isFinite(b) || b <= 0) return '0 B';
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function apiUrl(path) {
    return global.AetherRuntime ? global.AetherRuntime.ApiConfig.url(path) : path;
  }

  const AodViews = {
    activeView: 'hud',
    state: {
      targets: [],
      profiles: [],
      activeProfileId: 'home-wifi',
      alerts: [],
      alertLog: [],
      monitors: [],
      monitorResults: [],
      dnsHistory: [],
      probes: [],
      speeds: [],
      multiTargetResults: [],
      lastBufferbloat: null,
      lastHttpCheck: null,
      lastPrivacyLookup: null,
      privacyOptIn: false,
      retentionDays: 30,
      retentionMax: 2500,
      lastSyncAt: null,
      dropsCount: 0,
      testDataBytes: 0,
      lastConnectionChange: null,
      lastSpeedMeta: null,
      chartZoom: 1,
      chartOffset: 0,
      bucketMode: 'daily',
      editingTargetId: null,
      editingProfileId: null,
      editingMonitorId: null,
      toastTimer: null,
      monitorTimer: null,
    },
    hooks: null, // injected from index.html Telemetry controller

    async init(hooks) {
      this.hooks = hooks;
      const E = global.AodEngines;
      const DB = global.AetherRuntime && global.AetherRuntime.IDBStore;

      if (!DB || typeof DB.getAll !== 'function' || typeof DB.putRecord !== 'function') {
        if (hooks && typeof hooks.pushLog === 'function') {
          hooks.pushLog('WARN', 'Outdated cached runtime detected. Refreshing service worker…', 'CACHE');
        }
        if (typeof navigator !== 'undefined' && navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
          navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.update())).catch(() => {});
        }
        this.wireNavigation();
        this.renderLimitations();
        return;
      }

      // Seed defaults if empty (first launch after IDB v2 upgrade)
      let targets = await DB.getAll('targets');
      if (!targets.length) {
        targets = E.BUILTIN_TARGETS.map((t) => ({ ...t, createdAt: Date.now(), updatedAt: Date.now() }));
        for (const t of targets) await DB.putRecord('targets', t);
      }

      let profiles = await DB.getAll('profiles');
      if (!profiles.length) {
        profiles = E.DEFAULT_PROFILES.map((p) => ({ ...p }));
        for (const p of profiles) await DB.putRecord('profiles', p);
      }

      let alerts = await DB.getAll('alerts');
      if (!alerts.length) {
        alerts = E.DEFAULT_ALERT_RULES.map((a) => ({ ...a }));
        for (const a of alerts) await DB.putRecord('alerts', a);
      }

      let monitors = await DB.getAll('monitors');
      if (!monitors.length) {
        monitors = E.DEFAULT_MONITORS.map((m) => ({ ...m }));
        for (const m of monitors) await DB.putRecord('monitors', m);
      }

      const [probes, speeds, monitorResults, dnsHistory, savedMeta] = await Promise.all([
        DB.getAll('probes'),
        DB.getAll('speeds'),
        DB.getAll('monitorResults'),
        DB.getAll('dnsHistory'),
        DB.get('settings', 'aod_meta'),
      ]);

      this.state.targets = targets;
      this.state.profiles = profiles;
      this.state.alerts = alerts;
      this.state.monitors = monitors;
      this.state.probes = probes.sort((a, b) => a.timestamp - b.timestamp);
      this.state.speeds = speeds.sort((a, b) => a.timestamp - b.timestamp);
      this.state.monitorResults = monitorResults.sort((a, b) => b.timestamp - a.timestamp).slice(0, 200);
      this.state.dnsHistory = dnsHistory.sort((a, b) => b.timestamp - a.timestamp).slice(0, 60);

      if (savedMeta && typeof savedMeta === 'object') {
        if (savedMeta.activeProfileId) this.state.activeProfileId = savedMeta.activeProfileId;
        if (typeof savedMeta.retentionDays === 'number') this.state.retentionDays = savedMeta.retentionDays;
        if (typeof savedMeta.retentionMax === 'number') this.state.retentionMax = savedMeta.retentionMax;
        if (savedMeta.lastSyncAt) this.state.lastSyncAt = savedMeta.lastSyncAt;
        if (typeof savedMeta.testDataBytes === 'number') this.state.testDataBytes = savedMeta.testDataBytes;
      }

      // Compute drops count from historical records or start at 0
      this.state.dropsCount = 0;

      // Keep DB clean according to retention preferences
      DB.enforceRetention('probes', this.state.retentionDays, this.state.retentionMax).catch(() => {});
      DB.enforceRetention('speeds', this.state.retentionDays, 500).catch(() => {});

      this.wireNavigation();
      this.wireSpeedExtras();
      this.wireTargets();
      this.wireCharts();
      this.wireDiagnostics();
      this.wireMonitors();
      this.wireReports();
      this.wireSettings();

      this.renderLimitations();
      this.renderTargetSelectOptions();
      this.renderProfileSelectOptions();
      this.renderAll();

      // Start lightweight foreground monitor scheduler (runs ONLY while app is open)
      this.state.monitorTimer = setInterval(() => this.tickMonitors(), 30_000);
    },

    async saveMeta() {
      await global.AetherRuntime.IDBStore.set('settings', 'aod_meta', {
        activeProfileId: this.state.activeProfileId,
        retentionDays: this.state.retentionDays,
        retentionMax: this.state.retentionMax,
        lastSyncAt: this.state.lastSyncAt,
        testDataBytes: this.state.testDataBytes,
      });
    },

    setView(viewName) {
      this.activeView = viewName;
      const grid = $('hud-grid');
      if (grid) grid.dataset.activeView = viewName;
      document.querySelectorAll('[data-view]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.view === viewName);
      });
      if (viewName === 'charts') this.renderCharts();
      if (viewName === 'reports') this.renderReport();
      if (viewName === 'diagnostics') this.renderDiagnostics();
      if (viewName === 'targets') this.renderTargets();
      if (viewName === 'monitors') this.renderMonitors();
      if (viewName === 'settings') this.renderSettings();
      if (viewName === 'speed') this.renderSpeedExtras();
      if (viewName === 'hud' && this.hooks && this.hooks.onReturnHud) this.hooks.onReturnHud();
    },

    wireNavigation() {
      document.querySelectorAll('[data-view]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.setView(btn.dataset.view);
        });
      });
    },

    /* -----------------------------------------------------------------------
       Hooks called by main Telemetry engine on every probe/speed/connection event
       ----------------------------------------------------------------------- */
    async recordProbe(rec) {
      const full = {
        id: global.AodEngines.uuid(),
        timestamp: rec.timestamp || Date.now(),
        targetId: rec.targetId,
        targetLabel: rec.targetLabel,
        mode: rec.mode,
        source: rec.source || 'LIVE',
        ok: Boolean(rec.ok),
        status: rec.status ?? null,
        rttMs: rec.rttMs ?? null,
        error: rec.error ?? null,
        networkProfileId: this.state.activeProfileId,
      };
      this.state.probes.push(full);
      if (this.state.probes.length > this.state.retentionMax) {
        this.state.probes = this.state.probes.slice(-this.state.retentionMax);
      }
      await global.AetherRuntime.IDBStore.putRecord('probes', full);
      this.evaluateAlerts({
        lastRtt: full.ok ? full.rttMs : null,
        jitter: rec.jitter,
        lossPct: rec.lossPct,
        sent: rec.sent,
        targetError: full.ok ? null : `${full.targetLabel}: ${full.error || 'Failed'}`,
      });
      if (this.activeView === 'charts') this.renderCharts();
      if (this.activeView === 'diagnostics') this.renderDiagnostics();
      if (this.activeView === 'reports') this.renderReport();
    },

    async recordSpeed(rec) {
      const full = {
        id: global.AodEngines.uuid(),
        timestamp: rec.timestamp || Date.now(),
        type: rec.type,
        sizeLabel: rec.sizeLabel,
        sizeBytes: rec.sizeBytes,
        durationMs: rec.durationMs,
        mbps: rec.mbps,
        peakMbps: rec.peakMbps ?? rec.mbps,
        serverLabel: rec.serverLabel || (global.AetherRuntime.ApiConfig.getBaseUrl() || 'Same-Origin API'),
        source: rec.source || 'LIVE',
        targetId: rec.targetId || 'primary-api',
        networkProfileId: this.state.activeProfileId,
      };
      this.state.lastSpeedMeta = full;
      this.state.testDataBytes += Number(rec.sizeBytes) || 0;
      this.state.speeds.push(full);
      if (this.state.speeds.length > 500) this.state.speeds = this.state.speeds.slice(-500);
      await global.AetherRuntime.IDBStore.putRecord('speeds', full);
      await this.saveMeta();
      this.evaluateAlerts({
        lastDownMbps: full.type === 'download' ? full.mbps : undefined,
        lastUpMbps: full.type === 'upload' ? full.mbps : undefined,
        freshDownload: full.type === 'download',
        freshUpload: full.type === 'upload',
        testDataMB: this.state.testDataBytes / (1024 * 1024),
      });
      this.renderSpeedExtras();
      if (this.activeView === 'charts') this.renderCharts();
      if (this.activeView === 'diagnostics') this.renderDiagnostics();
    },

    recordConnectionChange(online) {
      this.state.lastConnectionChange = Date.now();
      if (!online) this.state.dropsCount += 1;
      this.evaluateAlerts({
        justWentOffline: !online,
        justWentOnline: online,
      });
      this.renderHudExtras();
    },

    evaluateAlerts(partialState) {
      const fired = global.AodEngines.AlertEngine.evaluate(this.state.alerts, {
        ...partialState,
        testDataMB: this.state.testDataBytes / (1024 * 1024),
      });
      if (!fired.length) return;
      fired.forEach((a) => {
        this.state.alertLog.unshift(a);
        if (this.state.alertLog.length > 40) this.state.alertLog.pop();
        this.showToast(a.name, a.message);
        if (this.hooks && this.hooks.pushLog) {
          this.hooks.pushLog('WARN', `[ALERT] ${a.name}: ${a.message}`, 'ALERT');
        }
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          try { new Notification('AOD Network Tracker', { body: `${a.name}: ${a.message}` }); } catch { /* ignore */ }
        }
      });
      if (this.activeView === 'settings') this.renderSettings();
    },

    showToast(title, message) {
      const toast = $('aod-alert-toast');
      if (!toast) return;
      const body = $('aod-alert-toast-text');
      if (body) body.textContent = `${title}: ${message}`;
      toast.hidden = false;
      clearTimeout(this.state.toastTimer);
      this.state.toastTimer = setTimeout(() => { toast.hidden = true; }, 6500);
    },

    renderHudExtras() {
      const snap = this.hooks ? this.hooks.getSnapshot() : null;
      if (!snap) return;
      const pEl = $('hud-extra-loss');
      if (pEl) pEl.textContent = snap.sent > 0 ? `${snap.lossPct.toFixed(1)}%` : '--%';
      const cEl = $('hud-extra-counts');
      if (cEl) cEl.textContent = `${snap.sent} / ${snap.recv} / ${snap.lost}`;
      const dEl = $('hud-extra-data');
      if (dEl) dEl.textContent = fmtBytes(this.state.testDataBytes);
      const lEl = $('hud-extra-change');
      if (lEl) lEl.textContent = this.state.lastConnectionChange ? fmtTime(this.state.lastConnectionChange) : 'Session start';
      const prEl = $('hud-extra-profile');
      if (prEl) {
        const prof = this.state.profiles.find((p) => p.id === this.state.activeProfileId);
        prEl.textContent = prof ? prof.name : 'Default';
      }
      const fEl = $('hud-extra-fresh');
      if (fEl) {
        const last = this.state.probes[this.state.probes.length - 1];
        fEl.textContent = last ? `${fmtTime(last.timestamp)} (${last.source})` : 'Waiting';
      }
      const srcBadge = $('hud-source-chip');
      if (srcBadge) {
        const src = !snap.online ? 'CACHED' : snap.mode === 'sim' ? 'SIMULATED' : 'LIVE';
        srcBadge.dataset.src = src;
        srcBadge.textContent = src;
      }
    },

    renderAll() {
      this.renderHudExtras();
      this.renderSpeedExtras();
      this.renderTargets();
      this.renderDiagnostics();
      this.renderMonitors();
      this.renderSettings();
    },

    /* -----------------------------------------------------------------------
       SPEED VIEW (Use-case rating, history, Bufferbloat test)
       ----------------------------------------------------------------------- */
    wireSpeedExtras() {
      const uc = $('speed-usecase-select');
      if (uc) uc.addEventListener('change', () => this.renderSpeedExtras());
      const bbBtn = $('btn-run-bufferbloat');
      if (bbBtn) bbBtn.addEventListener('click', () => this.runBufferbloatTest());
      const toastClose = $('btn-alert-toast-close');
      if (toastClose) toastClose.addEventListener('click', () => { $('aod-alert-toast').hidden = true; });
    },

    renderSpeedExtras() {
      const m = this.state.lastSpeedMeta;
      if ($('spd-avg-val')) $('spd-avg-val').textContent = m ? `${m.mbps.toFixed(2)} Mbps` : '--';
      if ($('spd-peak-val')) $('spd-peak-val').textContent = m ? `${(m.peakMbps || m.mbps).toFixed(2)} Mbps` : '--';
      if ($('spd-dur-val')) $('spd-dur-val').textContent = m ? `${(m.durationMs / 1000).toFixed(2)} s` : '--';
      if ($('spd-bytes-val')) $('spd-bytes-val').textContent = m ? fmtBytes(m.sizeBytes) : '--';
      if ($('spd-srv-val')) $('spd-srv-val').textContent = m ? m.serverLabel : (global.AetherRuntime.ApiConfig.getBaseUrl() || 'Same-Origin API');

      const useCaseKey = $('speed-usecase-select') ? $('speed-usecase-select').value : 'calls';
      if (this.hooks && $('spd-quality-note')) {
        const snap = this.hooks.getSnapshot();
        const evals = global.AodEngines.QualityEngine.evaluate(snap);
        const match = evals.find((e) => e.key === useCaseKey) || evals[0];
        $('spd-quality-note').textContent = `${match.label}: ${match.rating} — ${match.reason} (${match.values})`;
      }

      const tbody = $('speed-history-tbody');
      if (tbody) {
        const rows = this.state.speeds.slice().reverse().slice(0, 20).map((s) => {
          const tr = el('tr');
          tr.appendChild(el('td', {}, fmtDateTime(s.timestamp)));
          tr.appendChild(el('td', { class: s.type === 'download' ? 'aod-status-ok' : '' }, s.type.toUpperCase()));
          tr.appendChild(el('td', {}, `${s.mbps.toFixed(2)} Mbps`));
          tr.appendChild(el('td', {}, s.sizeLabel || fmtBytes(s.sizeBytes)));
          tr.appendChild(el('td', {}, `${((s.durationMs || 0) / 1000).toFixed(2)}s`));
          tr.appendChild(el('td', {}, s.source || 'LIVE'));
          return tr;
        });
        if (!rows.length) {
          const tr = el('tr');
          const td = el('td', { colspan: '6' }, 'No speed tests recorded yet.');
          tr.appendChild(td);
          rows.push(tr);
        }
        replace(tbody, rows);
      }

      const bb = this.state.lastBufferbloat;
      if (bb && $('bb-grade-badge')) {
        $('bb-grade-badge').dataset.grade = bb.grade;
        $('bb-grade-badge').textContent = bb.grade;
        $('bb-summary-text').textContent = `Idle: ${bb.idleMs} ms · Down Load: ${bb.downLoadedMs ?? '--'} ms · Up Load: ${bb.upLoadedMs ?? '--'} ms · Spike: +${bb.increaseMs} ms — ${bb.summary}`;
      }
    },

    async probeEchoRtt() {
      const t0 = performance.now();
      try {
        const res = await fetch(apiUrl('/api/ping?target=echo&timeout=2500'), { cache: 'no-store' });
        if (!res.ok) return null;
        return Math.max(1, Math.round(performance.now() - t0));
      } catch {
        return null;
      }
    },

    async runBufferbloatTest() {
      const btn = $('btn-run-bufferbloat');
      const statusEl = $('bb-summary-text');
      if (!navigator.onLine) {
        statusEl.textContent = 'UNAVAILABLE — Offline. Bufferbloat testing requires an active connection.';
        return;
      }
      btn.disabled = true;
      btn.textContent = 'TESTING...';
      try {
        statusEl.textContent = 'Step 1/3: Measuring idle latency (4 probes)...';
        const idleSamples = [];
        for (let i = 0; i < 4; i++) {
          const v = await this.probeEchoRtt();
          if (v !== null) idleSamples.push(v);
        }
        if (!idleSamples.length) throw new Error('Unable to reach local API for echo timing.');
        const idleAvg = idleSamples.reduce((a, b) => a + b, 0) / idleSamples.length;

        statusEl.textContent = 'Step 2/3: Measuring latency under 1MB download load...';
        const dlSamples = [];
        const dlPromise = fetch(apiUrl(`/api/speedtest/download?size=1mb&_=${Date.now()}`), { cache: 'no-store' })
          .then((r) => r.arrayBuffer())
          .catch(() => null);
        for (let i = 0; i < 3; i++) {
          const v = await this.probeEchoRtt();
          if (v !== null) dlSamples.push(v);
        }
        await dlPromise;

        statusEl.textContent = 'Step 3/3: Measuring latency under 512KB upload load...';
        const upSamples = [];
        const payload = new Uint8Array(512 * 1024);
        const upPromise = fetch(apiUrl(`/api/speedtest/upload?_=${Date.now()}`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: payload,
        }).catch(() => null);
        for (let i = 0; i < 3; i++) {
          const v = await this.probeEchoRtt();
          if (v !== null) upSamples.push(v);
        }
        await upPromise;

        this.state.testDataBytes += 1.5 * 1024 * 1024;
        await this.saveMeta();

        const downLoaded = dlSamples.length ? dlSamples.reduce((a, b) => a + b, 0) / dlSamples.length : null;
        const upLoaded = upSamples.length ? upSamples.reduce((a, b) => a + b, 0) / upSamples.length : null;
        this.state.lastBufferbloat = global.AodEngines.BufferbloatEngine.grade(idleAvg, downLoaded, upLoaded);
        if (this.hooks && this.hooks.pushLog) {
          this.hooks.pushLog('SPEED', `Bufferbloat grade ${this.state.lastBufferbloat.grade} (+${this.state.lastBufferbloat.increaseMs} ms under load)`, 'BLOAT');
        }
        this.renderSpeedExtras();
        if (this.activeView === 'diagnostics') this.renderDiagnostics();
      } catch (err) {
        statusEl.textContent = `Bufferbloat test failed: ${err && err.message ? err.message : 'Network error'}`;
      } finally {
        btn.disabled = false;
        btn.textContent = 'RUN BUFFERBLOAT (1.5 MB)';
      }
    },

    /* -----------------------------------------------------------------------
       TARGETS VIEW (Saved target CRUD + Multi-target comparison)
       ----------------------------------------------------------------------- */
    wireTargets() {
      const form = $('target-form');
      if (form) {
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const name = $('tgt-name').value.trim();
          const url = $('tgt-url').value.trim();
          const type = $('tgt-type').value;
          const timeoutMs = Math.max(500, Math.min(15000, Number($('tgt-timeout').value) || 3000));
          const intervalMs = Math.max(500, Math.min(60000, Number($('tgt-interval').value) || 2000));
          const errEl = $('tgt-form-error');
          errEl.hidden = true;

          if (!name) { errEl.textContent = 'Enter a display name.'; errEl.hidden = false; return; }
          if (type !== 'echo') {
            try {
              const p = new URL(url);
              if (p.protocol !== 'https:') throw new Error('HTTPS required');
            } catch {
              errEl.textContent = 'Custom targets must use a valid https:// URL.';
              errEl.hidden = false;
              return;
            }
          }

          const now = Date.now();
          const id = this.state.editingTargetId || ('custom-' + global.AodEngines.uuid().slice(0, 8));
          const existing = this.state.targets.find((t) => t.id === id);
          const rec = {
            id,
            name,
            url,
            type: existing && existing.builtin ? existing.type : type,
            timeoutMs,
            intervalMs,
            expectedMin: 200,
            expectedMax: 399,
            enabled: existing ? existing.enabled : true,
            builtin: Boolean(existing && existing.builtin),
            createdAt: existing ? existing.createdAt : now,
            updatedAt: now,
          };
          await global.AetherRuntime.IDBStore.putRecord('targets', rec);
          const idx = this.state.targets.findIndex((t) => t.id === id);
          if (idx >= 0) this.state.targets[idx] = rec;
          else this.state.targets.push(rec);

          this.state.editingTargetId = null;
          form.reset();
          $('tgt-timeout').value = '3000';
          $('tgt-interval').value = '2000';
          this.renderTargetSelectOptions();
          this.renderTargets();
        });
      }

      const cmpBtn = $('btn-run-compare');
      if (cmpBtn) cmpBtn.addEventListener('click', () => this.runMultiTargetComparison());
    },

    renderTargetSelectOptions() {
      const sel = $('select-target');
      if (!sel) return;
      const cur = sel.value;
      const opts = [
        ...this.state.targets.filter((t) => t.builtin).map((t) => el('option', { value: t.id }, t.name)),
        el('option', { value: 'custom' }, 'Custom HTTPS URL...'),
      ];
      replace(sel, opts);
      if (Array.from(sel.options).some((o) => o.value === cur)) sel.value = cur;
    },

    renderTargets() {
      const tbody = $('targets-tbody');
      if (tbody) {
        const rows = this.state.targets.map((t) => {
          const tr = el('tr');
          tr.appendChild(el('td', {}, t.name));
          tr.appendChild(el('td', {}, t.type.toUpperCase()));
          tr.appendChild(el('td', {}, t.builtin ? t.id : (t.url || '--')));
          tr.appendChild(el('td', {}, `${t.timeoutMs}ms / ${t.intervalMs}ms`));
          tr.appendChild(el('td', { class: t.enabled ? 'aod-status-ok' : 'aod-status-warn' }, t.enabled ? 'ENABLED' : 'DISABLED'));
          const actTd = el('td');
          const toggleBtn = el('button', { class: 'hud-btn', type: 'button', style: 'min-height:28px;margin-right:4px;' }, t.enabled ? 'DISABLE' : 'ENABLE');
          toggleBtn.addEventListener('click', async () => {
            t.enabled = !t.enabled;
            t.updatedAt = Date.now();
            await global.AetherRuntime.IDBStore.putRecord('targets', t);
            this.renderTargets();
          });
          actTd.appendChild(toggleBtn);
          if (!t.builtin) {
            const delBtn = el('button', { class: 'hud-btn hud-btn--stop', type: 'button', style: 'min-height:28px;' }, 'DELETE');
            delBtn.addEventListener('click', async () => {
              await global.AetherRuntime.IDBStore.deleteRecord('targets', t.id);
              this.state.targets = this.state.targets.filter((x) => x.id !== t.id);
              this.renderTargets();
            });
            actTd.appendChild(delBtn);
          }
          tr.appendChild(actTd);
          return tr;
        });
        replace(tbody, rows);
      }

      const cmpBody = $('compare-tbody');
      if (cmpBody) {
        const res = this.state.multiTargetResults;
        if (!res.length) {
          const tr = el('tr');
          tr.appendChild(el('td', { colspan: '7' }, 'Click "COMPARE ENABLED TARGETS" to probe all enabled endpoints in parallel.'));
          replace(cmpBody, [tr]);
        } else {
          const rows = res.map((r) => {
            const tr = el('tr');
            tr.appendChild(el('td', {}, r.name));
            tr.appendChild(el('td', {}, r.currentRtt !== null ? `${r.currentRtt} ms` : '--'));
            tr.appendChild(el('td', {}, r.avgRtt !== null ? `${r.avgRtt} ms` : '--'));
            tr.appendChild(el('td', {}, `${r.lossPct.toFixed(1)}%`));
            tr.appendChild(el('td', {}, `${r.availPct.toFixed(1)}%`));
            tr.appendChild(el('td', {}, r.lastOk ? fmtTime(r.lastOk) : '--'));
            tr.appendChild(el('td', { class: r.ok ? 'aod-status-ok' : 'aod-status-err' }, r.ok ? 'UP' : (r.error || 'DOWN')));
            return tr;
          });
          replace(cmpBody, rows);
        }
      }
    },

    async runMultiTargetComparison() {
      const btn = $('btn-run-compare');
      const note = $('compare-interpretation');
      if (!navigator.onLine) {
        note.textContent = 'UNAVAILABLE — Browser is offline. Multi-target comparison requires connectivity.';
        return;
      }
      const enabled = this.state.targets.filter((t) => t.enabled);
      if (!enabled.length) {
        note.textContent = 'Enable at least one target to run comparison.';
        return;
      }
      btn.disabled = true;
      btn.textContent = 'PROBING...';
      note.textContent = `Probing ${enabled.length} enabled targets (bounded batch)...`;

      const probeOne = async (t) => {
        const prev = this.state.multiTargetResults.find((x) => x.id === t.id) || { okCount: 0, total: 0, rtts: [], lastOk: null, lastFail: null };
        let ok = false;
        let rtt = null;
        let error = null;
        const t0 = performance.now();
        try {
          if (t.type === 'server' || t.type === 'echo') {
            const res = await fetch(apiUrl(`/api/ping?target=${encodeURIComponent(t.id)}&timeout=${t.timeoutMs}`), { cache: 'no-store' });
            const d = await res.json();
            ok = Boolean(d.ok);
            rtt = t.type === 'echo' ? Math.max(1, Math.round(performance.now() - t0)) : (Number.isFinite(d.rttMs) ? d.rttMs : Math.round(performance.now() - t0));
            error = d.error || null;
          } else {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), t.timeoutMs);
            await fetch(t.url, { method: 'HEAD', mode: 'no-cors', cache: 'no-store', signal: ctrl.signal });
            clearTimeout(timer);
            ok = true;
            rtt = Math.max(1, Math.round(performance.now() - t0));
          }
        } catch (err) {
          ok = false;
          error = err && err.name === 'AbortError' ? 'Timeout' : 'Unreachable';
        }
        const total = prev.total + 1;
        const okCount = prev.okCount + (ok ? 1 : 0);
        const rtts = ok && rtt !== null ? [...prev.rtts.slice(-19), rtt] : prev.rtts;
        const avgRtt = rtts.length ? Math.round(rtts.reduce((a, b) => a + b, 0) / rtts.length) : null;
        const rec = {
          id: t.id,
          name: t.name,
          ok,
          currentRtt: ok ? rtt : null,
          avgRtt,
          lossPct: ((total - okCount) / total) * 100,
          availPct: (okCount / total) * 100,
          lastOk: ok ? Date.now() : prev.lastOk,
          lastFail: !ok ? Date.now() : prev.lastFail,
          error,
          okCount,
          total,
          rtts,
        };
        await this.recordProbe({ targetId: t.id, targetLabel: t.name, mode: t.type, source: 'LIVE', ok, rttMs: rtt, error, jitter: 0, lossPct: rec.lossPct, sent: total });
        return rec;
      };

      // Bounded parallel batch of 4
      const results = [];
      for (let i = 0; i < enabled.length; i += 4) {
        const batch = await Promise.all(enabled.slice(i, i + 4).map(probeOne));
        results.push(...batch);
      }
      this.state.multiTargetResults = results;

      const failed = results.filter((r) => !r.ok);
      if (failed.length === 0) {
        const fastest = results.slice().sort((a, b) => (a.currentRtt ?? 9999) - (b.currentRtt ?? 9999))[0];
        note.textContent = `LIVE · All ${results.length} targets responded. Fastest: ${fastest.name} (${fastest.currentRtt} ms).`;
      } else if (failed.length === results.length) {
        note.textContent = `DIAGNOSIS: All ${results.length} targets failed — likely a local ISP outage, firewall block, or captive portal.`;
      } else {
        note.textContent = `DIAGNOSIS: Target-specific issue — ${failed.map((f) => f.name).join(', ')} failed while ${results.length - failed.length} other target(s) succeeded.`;
      }

      btn.disabled = false;
      btn.textContent = 'COMPARE ENABLED TARGETS';
      this.renderTargets();
    },

    /* -----------------------------------------------------------------------
       CHARTS & HISTORY VIEW
       ----------------------------------------------------------------------- */
    wireCharts() {
      ['chart-range', 'chart-metric', 'chart-target', 'chart-profile', 'chart-failures-only'].forEach((id) => {
        const node = $(id);
        if (node) node.addEventListener('change', () => this.renderCharts());
      });
      const resetBtn = $('btn-chart-reset-zoom');
      if (resetBtn) resetBtn.addEventListener('click', () => {
        this.state.chartZoom = 1;
        this.state.chartOffset = 0;
        this.renderCharts();
      });
      const zoomIn = $('btn-chart-zoom-in');
      if (zoomIn) zoomIn.addEventListener('click', () => {
        this.state.chartZoom = Math.min(8, this.state.chartZoom * 1.5);
        this.renderCharts();
      });
      const bToggle = $('chart-bucket-mode');
      if (bToggle) bToggle.addEventListener('change', () => {
        this.state.bucketMode = bToggle.value;
        this.renderCharts();
      });
    },

    renderCharts() {
      const targetSel = $('chart-target');
      if (targetSel && targetSel.options.length <= 1) {
        const seen = new Set(this.state.probes.map((p) => p.targetId).filter(Boolean));
        const opts = [el('option', { value: 'ALL' }, 'All Targets')];
        seen.forEach((id) => opts.push(el('option', { value: id }, id)));
        replace(targetSel, opts);
      }

      const filters = {
        range: $('chart-range') ? $('chart-range').value : '7d',
        target: $('chart-target') ? $('chart-target').value : 'ALL',
        profile: $('chart-profile') ? $('chart-profile').value : 'ALL',
        failuresOnly: $('chart-failures-only') ? $('chart-failures-only').checked : false,
      };
      const metric = $('chart-metric') ? $('chart-metric').value : 'latency';
      const E = global.AodEngines;
      const summary = E.ReportEngine.summarize(this.state.probes, this.state.speeds, filters);

      if ($('hist-kpi-probes')) $('hist-kpi-probes').textContent = String(summary.probeCount);
      if ($('hist-kpi-avail')) $('hist-kpi-avail').textContent = summary.availabilityPct !== null ? `${summary.availabilityPct}%` : '--%';
      if ($('hist-kpi-rtt')) $('hist-kpi-rtt').textContent = summary.avgRtt !== null ? `${summary.avgRtt} ms` : '-- ms';
      if ($('hist-kpi-band')) $('hist-kpi-band').textContent = `${summary.minRtt ?? '--'} / ${summary.maxRtt ?? '--'} ms`;

      this.drawHistoryChart(summary, metric);
      this.renderBuckets(summary.probes);
    },

    drawHistoryChart(summary, metric) {
      const canvas = $('history-chart-canvas');
      const a11y = $('history-chart-summary');
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(300, rect.width || 600);
      const h = Math.max(180, rect.height || 245);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      ctx.strokeStyle = 'rgba(148,163,184,0.12)';
      ctx.lineWidth = 1;
      for (let i = 1; i < 4; i++) {
        const y = (h / 4) * i;
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
      }

      const drawEmpty = (msg) => {
        ctx.fillStyle = '#8294AB';
        ctx.font = '500 12px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(msg, w / 2, h / 2 + 4);
        if (a11y) a11y.textContent = msg;
      };

      const padX = 28;
      const padY = 22;
      const uw = w - padX * 2;
      const uh = h - padY * 2;

      if (metric === 'target-compare' || metric === 'profile-compare') {
        const map = new Map();
        summary.probes.forEach((p) => {
          const key = metric === 'target-compare' ? (p.targetLabel || p.targetId || 'Unknown') : (p.networkProfileId || 'default');
          if (p.ok && typeof p.rttMs === 'number') {
            const arr = map.get(key) || [];
            arr.push(p.rttMs);
            map.set(key, arr);
          }
        });
        const entries = Array.from(map.entries()).map(([k, arr]) => ({
          label: k.slice(0, 14),
          avg: Math.round(arr.reduce((a, b) => a + b, 0) / arr.length),
        }));
        if (!entries.length) { drawEmpty('No probe data matching current filters.'); return; }
        const max = Math.max(40, ...entries.map((e) => e.avg)) * 1.15;
        const bw = Math.min(64, (uw / entries.length) * 0.6);
        entries.forEach((e, i) => {
          const x = padX + (uw / entries.length) * i + (uw / entries.length - bw) / 2;
          const bh = (e.avg / max) * uh;
          ctx.fillStyle = i % 2 === 0 ? '#00F0FF' : '#00E676';
          ctx.fillRect(x, h - padY - bh, bw, bh);
          ctx.fillStyle = '#F1F5F9';
          ctx.font = '600 10px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.fillText(`${e.avg}ms`, x + bw / 2, h - padY - bh - 6);
          ctx.fillStyle = '#94A3B8';
          ctx.fillText(e.label, x + bw / 2, h - 6);
        });
        if (a11y) a11y.textContent = `${metric}: ` + entries.map((e) => `${e.label} ${e.avg}ms`).join(', ');
        return;
      }

      if (metric === 'speed') {
        const sp = summary.speeds.slice(-Math.max(4, Math.floor(summary.speeds.length / this.state.chartZoom)));
        if (!sp.length) { drawEmpty('No speed test history for this filter.'); return; }
        const max = Math.max(10, ...sp.map((s) => s.mbps)) * 1.15;
        const step = sp.length > 1 ? uw / (sp.length - 1) : 0;
        sp.forEach((s, i) => {
          const x = sp.length === 1 ? w / 2 : padX + i * step;
          const y = h - padY - (s.mbps / max) * uh;
          ctx.fillStyle = s.type === 'download' ? '#00F0FF' : '#00E676';
          ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill();
        });
        if (a11y) a11y.textContent = `Speed history: ${sp.length} tests. Avg down ${summary.avgDownMbps ?? '--'} Mbps, avg up ${summary.avgUpMbps ?? '--'} Mbps.`;
        return;
      }

      const probes = summary.probes;
      if (!probes.length) { drawEmpty('No probe history matching current filters.'); return; }
      const take = Math.max(5, Math.ceil(probes.length / this.state.chartZoom));
      const slice = probes.slice(-take);

      if (metric === 'timeline') {
        const barW = Math.max(2, uw / slice.length);
        slice.forEach((p, i) => {
          ctx.fillStyle = p.ok ? '#00E676' : '#FF3B5C';
          ctx.fillRect(padX + i * barW, padY + 20, Math.max(1, barW - 1), uh - 40);
        });
        if (a11y) a11y.textContent = `Online/offline timeline: ${slice.filter((p) => p.ok).length} online, ${slice.filter((p) => !p.ok).length} failed.`;
        return;
      }

      const values = slice.map((p, i) => {
        if (metric === 'loss') return p.ok ? 0 : 100;
        if (metric === 'jitter') {
          if (i === 0 || !p.ok || !slice[i - 1].ok) return 0;
          return Math.abs((p.rttMs || 0) - (slice[i - 1].rttMs || 0));
        }
        if (metric === 'stability') {
          if (!p.ok) return 0;
          return Math.max(0, Math.min(100, Math.round(100 - (p.rttMs || 0) * 0.14)));
        }
        return p.ok && typeof p.rttMs === 'number' ? p.rttMs : null;
      });
      const nums = values.filter((v) => typeof v === 'number');
      if (!nums.length) { drawEmpty('No valid numeric samples.'); return; }

      const maxVal = metric === 'loss' || metric === 'stability' ? 100 : Math.max(40, ...nums) * 1.15;
      const color = metric === 'loss' ? '#FF3B5C' : metric === 'jitter' ? '#A78BFA' : metric === 'stability' ? '#00E676' : '#00F0FF';
      const stepX = slice.length > 1 ? uw / (slice.length - 1) : 0;

      // Min/Avg/Max band for latency
      if (metric === 'latency' && summary.minRtt !== null && summary.maxRtt !== null) {
        const yMax = h - padY - (summary.maxRtt / maxVal) * uh;
        const yMin = h - padY - (summary.minRtt / maxVal) * uh;
        ctx.fillStyle = 'rgba(0, 240, 255, 0.08)';
        ctx.fillRect(padX, yMax, uw, Math.max(2, yMin - yMax));
      }

      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      let started = false;
      values.forEach((v, i) => {
        if (typeof v !== 'number') { started = false; return; }
        const x = slice.length === 1 ? w / 2 : padX + i * stepX;
        const y = h - padY - (v / maxVal) * uh;
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      });
      ctx.stroke();

      if (a11y) {
        a11y.textContent = `${metric.toUpperCase()} chart (${slice.length} points). Min ${Math.min(...nums)}, max ${Math.max(...nums)}, avg ${Math.round(nums.reduce((a, b) => a + b, 0) / nums.length)}.`;
      }
    },

    renderBuckets(probes) {
      const tbody = $('history-buckets-tbody');
      if (!tbody) return;
      const buckets = global.AodEngines.ReportEngine.buildBuckets(probes, this.state.bucketMode);
      if (!buckets.length) {
        const tr = el('tr');
        tr.appendChild(el('td', { colspan: '5' }, 'No summary buckets yet.'));
        replace(tbody, [tr]);
        return;
      }
      const rows = buckets.map((b) => {
        const tr = el('tr');
        tr.appendChild(el('td', {}, b.period));
        tr.appendChild(el('td', {}, String(b.probes)));
        tr.appendChild(el('td', { class: Number(b.availPct) >= 98 ? 'aod-status-ok' : 'aod-status-warn' }, `${b.availPct}%`));
        tr.appendChild(el('td', {}, b.avgRtt !== null ? `${b.avgRtt} ms` : '--'));
        tr.appendChild(el('td', {}, `${b.minRtt ?? '--'} / ${b.maxRtt ?? '--'} ms`));
        return tr;
      });
      replace(tbody, rows);
    },

    /* -----------------------------------------------------------------------
       DIAGNOSTICS VIEW (Quality, Rules, DoH DNS, HTTP, Privacy, Limitations)
       ----------------------------------------------------------------------- */
    wireDiagnostics() {
      const dnsBtn = $('btn-run-dns');
      if (dnsBtn) dnsBtn.addEventListener('click', () => this.runDnsDiagnostics());
      const httpBtn = $('btn-run-http');
      if (httpBtn) httpBtn.addEventListener('click', () => this.runHttpDiagnostic());
      const privToggle = $('privacy-optin-toggle');
      if (privToggle) {
        privToggle.addEventListener('change', (e) => {
          this.state.privacyOptIn = e.target.checked;
          if (this.state.privacyOptIn) this.runPrivacyLookup();
          else {
            this.state.lastPrivacyLookup = null;
            this.renderPrivacy();
          }
        });
      }
      const webrtcBtn = $('btn-check-webrtc');
      if (webrtcBtn) webrtcBtn.addEventListener('click', async () => {
        const out = $('privacy-webrtc-val');
        out.textContent = 'Checking...';
        const res = await global.AodEngines.PrivacyEngine.checkWebRtcExposure();
        out.textContent = res.summary;
      });
    },

    renderDiagnostics() {
      if (!this.hooks) return;
      const snap = this.hooks.getSnapshot();
      const E = global.AodEngines;

      const qWrap = $('diag-quality-grid');
      if (qWrap) {
        const items = E.QualityEngine.evaluate(snap).map((q) => {
          const card = el('div', { class: 'aod-card', dataset: { tone: q.tone } });
          const title = el('div', { class: 'aod-card-title' });
          title.appendChild(el('span', {}, q.label));
          title.appendChild(el('span', { class: q.tone === 'ok' ? 'aod-status-ok' : q.tone === 'warn' ? 'aod-status-warn' : q.tone === 'err' ? 'aod-status-err' : '' }, q.rating));
          card.appendChild(title);
          card.appendChild(el('div', { class: 'aod-card-note' }, q.reason));
          card.appendChild(el('div', { class: 'env-key' }, q.values));
          return card;
        });
        replace(qWrap, items);
      }

      const dnsTimes = this.state.dnsHistory.filter((d) => d.ok).map((d) => d.latencyMs);
      const dnsAvgMs = dnsTimes.length ? dnsTimes.reduce((a, b) => a + b, 0) / dnsTimes.length : null;
      const findings = E.DiagnosticsEngine.analyze({
        online: snap.online,
        sent: snap.sent,
        lost: snap.lost,
        lossPct: snap.lossPct,
        avgRtt: snap.avgRtt,
        maxRtt: snap.maxRtt,
        jitter: snap.jitter,
        lastDownMbps: snap.lastDownMbps,
        lastUpMbps: snap.lastUpMbps,
        drops: this.state.dropsCount,
        speedValues: this.state.speeds.slice(-8).map((s) => s.mbps),
        multiTarget: this.state.multiTargetResults,
        dnsAvgMs,
        bufferbloat: this.state.lastBufferbloat,
      });

      const fWrap = $('diag-findings-grid');
      if (fWrap) {
        const cards = findings.map((f) => {
          const card = el('div', { class: 'aod-card', dataset: { tone: f.severity } });
          const t = el('div', { class: 'aod-card-title' });
          t.appendChild(el('span', {}, f.title));
          t.appendChild(el('span', { class: 'panel-tag' }, f.severity.toUpperCase()));
          card.appendChild(t);
          card.appendChild(el('div', { class: 'mono', style: 'font-size:11px;color:var(--accent-cyan);' }, `Observed: ${f.observed}`));
          card.appendChild(el('div', { class: 'aod-card-note' }, `Likely causes: ${f.causes}`));
          card.appendChild(el('div', { class: 'aod-card-note' }, `Next step: ${f.action}`));
          return card;
        });
        replace(fWrap, cards);
      }

      this.renderDnsHistory();
      this.renderPrivacy();
    },

    async runDnsDiagnostics() {
      const btn = $('btn-run-dns');
      const domain = ($('dns-domain-input').value || 'example.com').trim();
      if (!navigator.onLine) {
        $('dns-status-note').textContent = 'UNAVAILABLE — Offline. DoH queries require connectivity.';
        return;
      }
      btn.disabled = true;
      btn.textContent = 'QUERYING...';
      const providers = ['cloudflare', 'google', 'quad9'];
      const results = [];
      for (const p of providers) {
        for (const type of ['A', 'AAAA']) {
          try {
            const res = await fetch(apiUrl(`/api/dns-check?provider=${encodeURIComponent(p)}&name=${encodeURIComponent(domain)}&type=${type}`), { cache: 'no-store' });
            const d = await res.json();
            const rec = {
              id: global.AodEngines.uuid(),
              timestamp: Date.now(),
              provider: d.providerLabel || p,
              domain,
              type,
              ok: Boolean(d.ok),
              latencyMs: d.latencyMs ?? 0,
              answers: Array.isArray(d.answers) ? d.answers.map((a) => a.data).join(', ') : '',
              error: d.error || null,
            };
            results.push(rec);
            await global.AetherRuntime.IDBStore.putRecord('dnsHistory', rec);
          } catch {
            const rec = { id: global.AodEngines.uuid(), timestamp: Date.now(), provider: p, domain, type, ok: false, latencyMs: 0, answers: '', error: 'Request failed' };
            results.push(rec);
          }
        }
      }
      this.state.dnsHistory = [...results.reverse(), ...this.state.dnsHistory].slice(0, 60);
      $('dns-status-note').textContent = `LIVE · Completed ${results.length} DoH HTTPS endpoint checks for ${domain} (not OS system DNS).`;
      btn.disabled = false;
      btn.textContent = 'COMPARE DOH RESOLVERS';
      this.renderDnsHistory();
      this.renderDiagnostics();
    },

    renderDnsHistory() {
      const tbody = $('dns-tbody');
      if (!tbody) return;
      if (!this.state.dnsHistory.length) {
        const tr = el('tr');
        tr.appendChild(el('td', { colspan: '5' }, 'Run DoH comparison to inspect IPv4 (A) and IPv6 (AAAA) endpoint latency.'));
        replace(tbody, [tr]);
        return;
      }
      const rows = this.state.dnsHistory.slice(0, 18).map((r) => {
        const tr = el('tr');
        tr.appendChild(el('td', {}, r.provider));
        tr.appendChild(el('td', {}, `${r.domain} (${r.type})`));
        tr.appendChild(el('td', {}, r.ok ? `${r.latencyMs} ms` : '--'));
        tr.appendChild(el('td', { class: r.ok ? 'aod-status-ok' : 'aod-status-err' }, r.ok ? 'OK' : (r.error || 'FAIL')));
        tr.appendChild(el('td', {}, r.answers || (r.ok ? 'No records' : '--')));
        return tr;
      });
      replace(tbody, rows);
    },

    async runHttpDiagnostic() {
      const btn = $('btn-run-http');
      const url = ($('http-check-url').value || '').trim();
      const out = $('http-check-result');
      if (!navigator.onLine) {
        out.textContent = 'UNAVAILABLE — Offline.';
        return;
      }
      btn.disabled = true;
      btn.textContent = 'CHECKING...';
      try {
        const res = await fetch(apiUrl(`/api/http-check?url=${encodeURIComponent(url)}&timeout=6000`), { cache: 'no-store' });
        const d = await res.json();
        this.state.lastHttpCheck = d;
        const lines = [
          `Source:      ${d.source || 'LIVE'} (${d.ssrfMode || 'backend-validated'})`,
          `Result:      ${d.ok ? 'REACHABLE' : 'FAILED'}`,
          `HTTP Status: ${d.status ?? '--'}`,
          `Final URL:   ${d.finalUrl || url}`,
          `Redirects:   ${d.redirectCount ?? 0}`,
          `Total / TTFB:${d.totalMs ?? '--'} ms`,
          `Size:        ${d.sizeBytes !== null && d.sizeBytes !== undefined ? fmtBytes(d.sizeBytes) : 'Not reported'}`,
          `HTTPS:       ${d.https ? 'Yes' : 'No'}`,
          `Cache:       ${d.cacheStatus || 'Not reported'}`,
          `Content-Type:${d.contentType || 'Unknown'}`,
          `CORS:        Checked server-side (browser CORS does not apply)`,
          d.error ? `Error:       ${d.error}` : 'Error:       None',
        ];
        out.textContent = lines.join('\n');
        if (this.hooks && this.hooks.pushLog) {
          this.hooks.pushLog('HTTP', `Checked ${url}: ${d.ok ? d.status : d.error}`, `${d.totalMs ?? '--'}ms`);
        }
      } catch {
        out.textContent = 'HTTP diagnostic request failed or API unreachable.';
      } finally {
        btn.disabled = false;
        btn.textContent = 'INSPECT URL';
      }
    },

    async runPrivacyLookup() {
      if (!this.state.privacyOptIn) return;
      $('privacy-ip-val').textContent = 'Looking up (opt-in)...';
      try {
        const res = await fetch('https://ipapi.co/json/', { cache: 'no-store' });
        if (!res.ok) throw new Error('Lookup failed');
        const d = await res.json();
        this.state.lastPrivacyLookup = {
          ip: d.ip || 'Unavailable',
          region: [d.city, d.region, d.country_name].filter(Boolean).join(', ') || 'Unknown',
          org: d.org || d.asn || 'Unknown',
          asn: d.asn || 'Unknown',
        };
      } catch {
        this.state.lastPrivacyLookup = { ip: 'Unavailable', region: 'Lookup blocked or offline', org: '--', asn: '--' };
      }
      this.renderPrivacy();
    },

    renderPrivacy() {
      const sig = global.AodEngines.PrivacyEngine.getLocalSignals();
      const ipData = this.state.lastPrivacyLookup;
      if ($('privacy-ip-val')) $('privacy-ip-val').textContent = this.state.privacyOptIn ? (ipData ? ipData.ip : 'Pending...') : 'Opt-in disabled (not queried)';
      if ($('privacy-region-val')) $('privacy-region-val').textContent = ipData ? `${ipData.region} (approx.)` : 'Disabled';
      if ($('privacy-isp-val')) $('privacy-isp-val').textContent = ipData ? `${ipData.org} · ${ipData.asn}` : 'Disabled';
      if ($('privacy-tz-val')) $('privacy-tz-val').textContent = `${sig.timezone} · ${sig.language}`;
      if ($('privacy-screen-val')) $('privacy-screen-val').textContent = sig.screen;
      if ($('privacy-flags-val')) $('privacy-flags-val').textContent = `HTTPS:${sig.secureContext ? 'Y' : 'N'} · Cookies:${sig.cookies} · LS:${sig.localStorage} · DNT:${sig.dnt} · GPC:${sig.gpc}`;
    },

    renderLimitations() {
      const tbody = $('limitations-tbody');
      if (!tbody) return;
      const rows = global.AodEngines.BROWSER_LIMITATIONS.map((item) => {
        const tr = el('tr');
        tr.appendChild(el('td', {}, item.feature));
        const stTd = el('td');
        stTd.appendChild(el('span', { class: 'source-chip', dataset: { src: item.badge } }, item.status));
        tr.appendChild(stTd);
        tr.appendChild(el('td', {}, item.note));
        return tr;
      });
      replace(tbody, rows);
    },

    /* -----------------------------------------------------------------------
       MONITORS VIEW (Website/API uptime checks while app is open)
       ----------------------------------------------------------------------- */
    wireMonitors() {
      const form = $('monitor-form');
      if (form) {
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const name = $('mon-name').value.trim();
          const url = $('mon-url').value.trim();
          const expectedStatus = Number($('mon-status').value) || 200;
          const intervalSec = Math.max(30, Number($('mon-interval').value) || 120);
          const timeoutMs = Math.max(1000, Math.min(10000, Number($('mon-timeout').value) || 5000));
          const errEl = $('mon-error');
          errEl.hidden = true;
          try {
            const p = new URL(url);
            if (p.protocol !== 'https:') throw new Error('HTTPS required');
          } catch {
            errEl.textContent = 'Monitor URL must be a valid https:// endpoint.';
            errEl.hidden = false;
            return;
          }
          const rec = {
            id: global.AodEngines.uuid(),
            name: name || url,
            url,
            expectedStatus,
            intervalMs: intervalSec * 1000,
            timeoutMs,
            enabled: true,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          await global.AetherRuntime.IDBStore.putRecord('monitors', rec);
          this.state.monitors.push(rec);
          form.reset();
          $('mon-status').value = '200';
          $('mon-interval').value = '120';
          $('mon-timeout').value = '5000';
          this.renderMonitors();
        });
      }
      const runBtn = $('btn-run-monitors-now');
      if (runBtn) runBtn.addEventListener('click', () => this.runAllMonitors());
    },

    async tickMonitors() {
      if (!navigator.onLine || document.hidden) return;
      const now = Date.now();
      for (const m of this.state.monitors) {
        if (!m.enabled) continue;
        const last = this.state.monitorResults.find((r) => r.monitorId === m.id);
        if (!last || now - last.timestamp >= m.intervalMs) {
          await this.checkMonitor(m);
        }
      }
    },

    async runAllMonitors() {
      const enabled = this.state.monitors.filter((m) => m.enabled);
      if (!enabled.length) return;
      for (const m of enabled) await this.checkMonitor(m);
      this.renderMonitors();
    },

    async checkMonitor(m) {
      let ok = false;
      let status = null;
      let ms = null;
      let error = null;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), Math.min(Math.max(Number(m.timeoutMs) || 5000, 1000), 10_000) + 3000);
      try {
        const res = await fetch(apiUrl(`/api/http-check?url=${encodeURIComponent(m.url)}&timeout=${m.timeoutMs}`), {
          cache: 'no-store',
          signal: ctrl.signal,
        });
        const d = await res.json();
        status = d.status ?? null;
        ms = d.totalMs ?? null;
        ok = Boolean(d.status === m.expectedStatus || (m.expectedStatus === 200 && d.ok));
        error = ok ? null : (d.error || `Expected ${m.expectedStatus}, got ${d.status}`);
      } catch (err) {
        error = err && err.name === 'AbortError' ? 'Monitor request timed out' : 'Check request failed';
      } finally {
        clearTimeout(timer);
      }
      const rec = {
        id: global.AodEngines.uuid(),
        monitorId: m.id,
        monitorName: m.name,
        timestamp: Date.now(),
        ok,
        status,
        ms,
        error,
      };
      this.state.monitorResults.unshift(rec);
      this.state.monitorResults = this.state.monitorResults.slice(0, 200);
      await global.AetherRuntime.IDBStore.putRecord('monitorResults', rec);
      if (!ok) this.evaluateAlerts({ monitorError: `${m.name}: ${error}` });
      return rec;
    },

    renderMonitors() {
      const tbody = $('monitors-tbody');
      if (!tbody) return;
      if (!this.state.monitors.length) {
        const tr = el('tr');
        tr.appendChild(el('td', { colspan: '6' }, 'No website monitors configured.'));
        replace(tbody, [tr]);
        return;
      }
      const rows = this.state.monitors.map((m) => {
        const hist = this.state.monitorResults.filter((r) => r.monitorId === m.id);
        const last = hist[0];
        const upPct = hist.length ? ((hist.filter((r) => r.ok).length / hist.length) * 100).toFixed(1) + '%' : '--';
        const tr = el('tr');
        tr.appendChild(el('td', {}, m.name));
        tr.appendChild(el('td', {}, m.url));
        tr.appendChild(el('td', { class: last ? (last.ok ? 'aod-status-ok' : 'aod-status-err') : '' }, last ? (last.ok ? `UP (${last.status})` : `DOWN (${last.error})`) : (m.enabled ? 'PENDING' : 'PAUSED')));
        tr.appendChild(el('td', {}, last && last.ms ? `${last.ms} ms` : '--'));
        tr.appendChild(el('td', {}, upPct));
        const tdAct = el('td');
        const tog = el('button', { class: 'hud-btn', type: 'button', style: 'min-height:28px;margin-right:4px;' }, m.enabled ? 'PAUSE' : 'ENABLE');
        tog.addEventListener('click', async () => {
          m.enabled = !m.enabled;
          await global.AetherRuntime.IDBStore.putRecord('monitors', m);
          this.renderMonitors();
        });
        const del = el('button', { class: 'hud-btn hud-btn--stop', type: 'button', style: 'min-height:28px;' }, 'DEL');
        del.addEventListener('click', async () => {
          await global.AetherRuntime.IDBStore.deleteRecord('monitors', m.id);
          this.state.monitors = this.state.monitors.filter((x) => x.id !== m.id);
          this.renderMonitors();
        });
        tdAct.appendChild(tog);
        tdAct.appendChild(del);
        tr.appendChild(tdAct);
        return tr;
      });
      replace(tbody, rows);
    },

    /* -----------------------------------------------------------------------
       REPORTS VIEW (CSV, JSON, TXT, Markdown, Printable PDF)
       ----------------------------------------------------------------------- */
    wireReports() {
      ['rep-range', 'rep-profile', 'rep-failures-only'].forEach((id) => {
        const node = $(id);
        if (node) node.addEventListener('change', () => this.renderReport());
      });
      const bindExp = (id, fmt) => {
        const b = $(id);
        if (!b) return;
        b.addEventListener('click', () => {
          const sum = this.buildReportSummary();
          const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
          const E = global.AodEngines.ReportEngine;
          if (fmt === 'csv') E.downloadText(`aod-report-${stamp}.csv`, E.toCSV(sum), 'text/csv;charset=utf-8');
          if (fmt === 'json') E.downloadText(`aod-report-${stamp}.json`, E.toJSON(sum), 'application/json');
          if (fmt === 'md') E.downloadText(`aod-report-${stamp}.md`, E.toMarkdown(sum), 'text/markdown;charset=utf-8');
          if (fmt === 'txt') E.downloadText(`aod-report-${stamp}.txt`, E.toTXT(sum), 'text/plain;charset=utf-8');
          if (fmt === 'print') {
            const p = $('aod-report-print');
            if (p) p.textContent = E.toTXT(sum);
            window.print();
          }
        });
      };
      bindExp('btn-rep-csv', 'csv');
      bindExp('btn-rep-json', 'json');
      bindExp('btn-rep-md', 'md');
      bindExp('btn-rep-txt', 'txt');
      bindExp('btn-rep-print', 'print');
    },

    buildReportSummary() {
      const filters = {
        range: $('rep-range') ? $('rep-range').value : '7d',
        profile: $('rep-profile') ? $('rep-profile').value : 'ALL',
        failuresOnly: $('rep-failures-only') ? $('rep-failures-only').checked : false,
      };
      const snap = this.hooks ? this.hooks.getSnapshot() : { online: navigator.onLine, sent: 0, lost: 0, lossPct: 0, avgRtt: null, jitter: 0 };
      const notes = global.AodEngines.DiagnosticsEngine.analyze({
        ...snap,
        drops: this.state.dropsCount,
        multiTarget: this.state.multiTargetResults,
        bufferbloat: this.state.lastBufferbloat,
      });
      return global.AodEngines.ReportEngine.summarize(this.state.probes, this.state.speeds, filters, notes);
    },

    renderReport() {
      const pre = $('report-preview-pre');
      if (!pre) return;
      pre.textContent = global.AodEngines.ReportEngine.toMarkdown(this.buildReportSummary());
    },

    /* -----------------------------------------------------------------------
       SETTINGS VIEW (Profiles, Alerts, API URL, Backup/Import, Integrations)
       ----------------------------------------------------------------------- */
    wireSettings() {
      const pForm = $('profile-form');
      if (pForm) {
        pForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          const name = $('prof-name').value.trim();
          const notes = $('prof-notes').value.trim();
          const speedSize = $('prof-size').value;
          if (!name) return;
          const now = Date.now();
          const rec = {
            id: 'prof-' + global.AodEngines.uuid().slice(0, 8),
            name,
            notes,
            defaultTarget: '1.1.1.1',
            intervalMs: 2000,
            timeoutMs: 3000,
            speedSize,
            createdAt: now,
            updatedAt: now,
          };
          await global.AetherRuntime.IDBStore.putRecord('profiles', rec);
          this.state.profiles.push(rec);
          pForm.reset();
          this.renderProfileSelectOptions();
          this.renderSettings();
        });
      }

      const apiBtn = $('btn-save-api-base');
      if (apiBtn) {
        apiBtn.addEventListener('click', () => {
          const res = global.AetherRuntime.ApiConfig.setBaseUrl($('setting-api-base').value);
          $('setting-api-msg').textContent = res.ok
            ? `Saved API origin: ${res.value || 'Same-origin (/api/*)'}`
            : res.error;
        });
      }

      const retBtn = $('btn-save-retention');
      if (retBtn) {
        retBtn.addEventListener('click', async () => {
          this.state.retentionDays = Math.max(1, Math.min(365, Number($('setting-ret-days').value) || 30));
          this.state.retentionMax = Math.max(100, Math.min(20000, Number($('setting-ret-max').value) || 2500));
          await this.saveMeta();
          const del = await global.AetherRuntime.IDBStore.enforceRetention('probes', this.state.retentionDays, this.state.retentionMax);
          $('setting-api-msg').textContent = `Retention updated (${this.state.retentionDays}d / ${this.state.retentionMax} rows). Pruned ${del} old records.`;
        });
      }

      const notifBtn = $('btn-enable-notif');
      if (notifBtn) {
        notifBtn.addEventListener('click', async () => {
          if (typeof Notification === 'undefined') {
            $('notif-status-text').textContent = 'Notifications API not supported in this browser.';
            return;
          }
          const perm = await Notification.requestPermission();
          $('notif-status-text').textContent = `Permission: ${perm}. Note: iPadOS does not guarantee background alerts when closed.`;
        });
      }

      const expBtn = $('btn-backup-export');
      if (expBtn) {
        expBtn.addEventListener('click', async () => {
          const backup = await global.AetherRuntime.IDBStore.exportBackup();
          const stamp = new Date().toISOString().slice(0, 10);
          global.AodEngines.ReportEngine.downloadText(`aod-backup-${stamp}.json`, JSON.stringify(backup, null, 2), 'application/json');
          this.state.lastSyncAt = Date.now();
          await this.saveMeta();
          this.renderSettings();
        });
      }

      const impInput = $('input-backup-import');
      if (impInput) {
        impInput.addEventListener('change', async (e) => {
          const file = e.target.files && e.target.files[0];
          if (!file) return;
          try {
            const parsed = JSON.parse(await file.text());
            const res = await global.AetherRuntime.IDBStore.importBackup(parsed);
            $('setting-backup-msg').textContent = res.ok
              ? `Imported ${res.imported} records. Reloading state...`
              : res.error;
            if (res.ok) setTimeout(() => window.location.reload(), 900);
          } catch {
            $('setting-backup-msg').textContent = 'Failed to parse JSON backup file.';
          }
        });
      }
    },

    renderProfileSelectOptions() {
      ['chart-profile', 'rep-profile'].forEach((id) => {
        const sel = $(id);
        if (!sel) return;
        const opts = [
          el('option', { value: 'ALL' }, 'All Profiles'),
          ...this.state.profiles.map((p) => el('option', { value: p.id }, p.name)),
        ];
        replace(sel, opts);
      });
    },

    renderSettings() {
      if ($('setting-api-base')) $('setting-api-base').value = global.AetherRuntime.ApiConfig.getBaseUrl();
      if ($('setting-ret-days')) $('setting-ret-days').value = String(this.state.retentionDays);
      if ($('setting-ret-max')) $('setting-ret-max').value = String(this.state.retentionMax);
      if ($('setting-last-sync')) $('setting-last-sync').textContent = this.state.lastSyncAt ? fmtDateTime(this.state.lastSyncAt) : 'Never exported/synced';

      const pBody = $('profiles-tbody');
      if (pBody) {
        const rows = this.state.profiles.map((p) => {
          const isAct = p.id === this.state.activeProfileId;
          const tr = el('tr');
          tr.appendChild(el('td', {}, p.name));
          tr.appendChild(el('td', {}, p.notes || '--'));
          tr.appendChild(el('td', {}, `${p.speedSize || '1mb'}`));
          const td = el('td');
          const actBtn = el('button', { class: isAct ? 'hud-btn hud-btn--start' : 'hud-btn', type: 'button', style: 'min-height:28px;margin-right:4px;' }, isAct ? 'ACTIVE' : 'USE');
          actBtn.addEventListener('click', async () => {
            this.state.activeProfileId = p.id;
            await this.saveMeta();
            if ($('speed-size') && p.speedSize) $('speed-size').value = p.speedSize;
            this.renderHudExtras();
            this.renderSettings();
          });
          td.appendChild(actBtn);
          if (!isAct && this.state.profiles.length > 1) {
            const delBtn = el('button', { class: 'hud-btn hud-btn--stop', type: 'button', style: 'min-height:28px;' }, 'DEL');
            delBtn.addEventListener('click', async () => {
              await global.AetherRuntime.IDBStore.deleteRecord('profiles', p.id);
              this.state.profiles = this.state.profiles.filter((x) => x.id !== p.id);
              this.renderProfileSelectOptions();
              this.renderSettings();
            });
            td.appendChild(delBtn);
          }
          tr.appendChild(td);
          return tr;
        });
        replace(pBody, rows);
      }

      const aBody = $('alerts-tbody');
      if (aBody) {
        const rows = this.state.alerts.map((a) => {
          const tr = el('tr');
          tr.appendChild(el('td', {}, a.name));
          const thTd = el('td');
          const inp = el('input', { class: 'hud-input hud-input--sm', type: 'number', value: String(a.threshold), style: 'min-height:28px;width:72px;' });
          inp.addEventListener('change', async () => {
            a.threshold = Number(inp.value) || 0;
            await global.AetherRuntime.IDBStore.putRecord('alerts', a);
          });
          thTd.appendChild(inp);
          tr.appendChild(thTd);
          const enTd = el('td');
          const btn = el('button', { class: a.enabled ? 'hud-btn hud-btn--start' : 'hud-btn', type: 'button', style: 'min-height:28px;' }, a.enabled ? 'ON' : 'OFF');
          btn.addEventListener('click', async () => {
            a.enabled = !a.enabled;
            await global.AetherRuntime.IDBStore.putRecord('alerts', a);
            this.renderSettings();
          });
          enTd.appendChild(btn);
          tr.appendChild(enTd);
          return tr;
        });
        replace(aBody, rows);
      }

      const logWrap = $('alert-history-list');
      if (logWrap) {
        if (!this.state.alertLog.length) {
          replace(logWrap, [el('div', { class: 'aod-card-note' }, 'No alerts triggered in this session.')]);
        } else {
          replace(logWrap, this.state.alertLog.slice(0, 12).map((a) => {
            const c = el('div', { class: 'aod-card', dataset: { tone: 'warn' } });
            c.appendChild(el('div', { class: 'aod-card-title' }, `${a.name} · ${fmtTime(a.timestamp)}`));
            c.appendChild(el('div', { class: 'aod-card-note' }, a.message));
            return c;
          }));
        }
      }
    },
  };

  global.AodViews = AodViews;
})(window);
