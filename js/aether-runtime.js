/**
 * AETHER // Wasm Core, IndexedDB v2 Persistence, API Config & Offline Cache Glue
 * Zero external dependencies. Single-threaded, Safari/iPadOS safe.
 */
(function (global) {
  'use strict';

  const WASM_URL = '/wasm/aether_core.wasm';
  const IDB_NAME = 'aether_net_db';
  const IDB_VERSION = 2;
  const PREFS_FALLBACK_KEY = 'aod_hud_prefs_v2';
  const API_BASE_KEY = 'aod_api_base_url_v1';

  const ALL_STORES = [
    'settings',
    'history',
    'probes',
    'speeds',
    'targets',
    'profiles',
    'alerts',
    'monitors',
    'monitorResults',
    'dnsHistory',
    'logs',
    'syncQueue',
  ];

  const DATA_STORES = [
    'history',
    'probes',
    'speeds',
    'targets',
    'profiles',
    'alerts',
    'monitors',
    'monitorResults',
    'dnsHistory',
    'logs',
    'syncQueue',
  ];

  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  function safeNum(val, fallback = 0) {
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  }

  function safeNonNeg(val) {
    const n = safeNum(val, 0);
    return n < 0 ? 0 : n;
  }

  function hasForbiddenKey(obj) {
    if (!obj || typeof obj !== 'object') return false;
    return Object.keys(obj).some((k) => FORBIDDEN_KEYS.has(k));
  }

  /* -------------------------------------------------------------------------
     1. WebAssembly Core Loader (with strict finite-input guards + JS fallback)
     ------------------------------------------------------------------------- */
  const jsFallback = {
    compute_stability(avgRtt, jitter, lossPct) {
      const raw = Math.round(100 - avgRtt * 0.14 - jitter * 0.35 - lossPct * 3);
      return Math.max(0, Math.min(100, raw));
    },
    compute_jitter(prevJitter, rtt, prevRtt) {
      return Math.round(prevJitter * 0.6 + Math.abs(rtt - prevRtt) * 0.4);
    },
    compute_mbps(bytes, durationMs) {
      if (durationMs <= 0 || bytes <= 0) return 0;
      return (bytes * 8) / Math.max(durationMs, 1) / 1000;
    },
    compute_loss_pct(sent, lost) {
      if (sent <= 0) return 0;
      return Math.max(0, Math.min(100, (lost / sent) * 100));
    },
  };

  const WasmCore = {
    ready: false,
    source: 'js-fallback',
    bytes: 0,
    exports: jsFallback,

    async init() {
      if (typeof WebAssembly === 'undefined') {
        return { ready: false, source: 'js-fallback', bytes: 0 };
      }

      try {
        let instance;
        if (typeof WebAssembly.instantiateStreaming === 'function') {
          const resp = await fetch(WASM_URL, { cache: 'default' });
          if (!resp.ok) throw new Error('Wasm fetch HTTP ' + resp.status);
          const contentLength = Number(resp.headers.get('content-length')) || 0;
          try {
            const streamed = await WebAssembly.instantiateStreaming(resp.clone(), {});
            instance = streamed.instance;
            this.bytes = contentLength || (await resp.arrayBuffer()).byteLength;
          } catch {
            const buf = await resp.arrayBuffer();
            this.bytes = buf.byteLength;
            const loaded = await WebAssembly.instantiate(buf, {});
            instance = loaded.instance;
          }
        } else {
          const resp = await fetch(WASM_URL);
          if (!resp.ok) throw new Error('Wasm fetch HTTP ' + resp.status);
          const buf = await resp.arrayBuffer();
          this.bytes = buf.byteLength;
          const loaded = await WebAssembly.instantiate(buf, {});
          instance = loaded.instance;
        }

        const exp = instance.exports;
        if (
          typeof exp.compute_stability === 'function' &&
          typeof exp.compute_jitter === 'function' &&
          typeof exp.compute_mbps === 'function' &&
          typeof exp.compute_loss_pct === 'function'
        ) {
          this.exports = exp;
          this.ready = true;
          this.source = 'wasm';
        }
      } catch {
        this.exports = jsFallback;
        this.ready = false;
        this.source = 'js-fallback';
      }

      return { ready: this.ready, source: this.source, bytes: this.bytes };
    },

    computeStability(avgRtt, jitter, lossPct) {
      const r = this.exports.compute_stability(safeNonNeg(avgRtt), safeNonNeg(jitter), safeNonNeg(lossPct));
      return Number.isFinite(r) ? Math.max(0, Math.min(100, r)) : 0;
    },
    computeJitter(prevJitter, rtt, prevRtt) {
      const r = this.exports.compute_jitter(safeNonNeg(prevJitter), safeNonNeg(rtt), safeNonNeg(prevRtt));
      return Number.isFinite(r) ? Math.max(0, r) : 0;
    },
    computeMbps(bytes, durationMs) {
      const b = safeNonNeg(bytes);
      const d = safeNonNeg(durationMs);
      if (b <= 0 || d <= 0) return 0;
      const r = this.exports.compute_mbps(b, d);
      return Number.isFinite(r) ? Math.max(0, r) : 0;
    },
    computeLossPct(sent, lost) {
      const s = safeNonNeg(sent);
      const l = safeNonNeg(lost);
      if (s <= 0) return 0;
      const r = this.exports.compute_loss_pct(s, l);
      return Number.isFinite(r) ? Math.max(0, Math.min(100, r)) : 0;
    },
  };

  /* -------------------------------------------------------------------------
     2. Configurable API Base URL (Express local / Netlify Functions / Node host)
     ------------------------------------------------------------------------- */
  const ApiConfig = {
    getBaseUrl() {
      if (typeof global.AOD_API_BASE === 'string' && global.AOD_API_BASE.trim()) {
        return global.AOD_API_BASE.trim().replace(/\/+$/, '');
      }
      try {
        const saved = localStorage.getItem(API_BASE_KEY);
        if (saved && /^https:\/\//i.test(saved.trim())) {
          return saved.trim().replace(/\/+$/, '');
        }
      } catch {
        // ignore storage restrictions
      }
      return '';
    },
    setBaseUrl(raw) {
      const clean = String(raw || '').trim().replace(/\/+$/, '');
      if (!clean) {
        try { localStorage.removeItem(API_BASE_KEY); } catch { /* ignore */ }
        return { ok: true, value: '' };
      }
      let parsed;
      try {
        parsed = new URL(clean);
      } catch {
        return { ok: false, error: 'Enter a valid https:// API origin or leave blank for same-origin.' };
      }
      if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
        return { ok: false, error: 'External API Base URL must use HTTPS.' };
      }
      const originOnly = parsed.origin;
      try { localStorage.setItem(API_BASE_KEY, originOnly); } catch { /* ignore */ }
      return { ok: true, value: originOnly };
    },
    url(path) {
      const base = this.getBaseUrl();
      return base ? base + path : path;
    },
  };

  /* -------------------------------------------------------------------------
     3. IndexedDB v2 Persistence (non-destructive migration, abort/quota safety)
     ------------------------------------------------------------------------- */
  const IDBStore = {
    db: null,
    available: false,
    version: IDB_VERSION,
    lastError: null,

    open() {
      if (this.db) return Promise.resolve(this.db);
      if (typeof indexedDB === 'undefined') return Promise.resolve(null);

      return new Promise((resolve) => {
        try {
          const req = indexedDB.open(IDB_NAME, IDB_VERSION);
          req.onupgradeneeded = () => {
            const db = req.result;
            ALL_STORES.forEach((name) => {
              if (!db.objectStoreNames.contains(name)) {
                if (name === 'settings' || name === 'history') {
                  db.createObjectStore(name);
                } else {
                  const store = db.createObjectStore(name, { keyPath: 'id' });
                  if (name === 'probes' || name === 'speeds' || name === 'monitorResults' || name === 'dnsHistory' || name === 'logs' || name === 'syncQueue') {
                    store.createIndex('timestamp', 'timestamp', { unique: false });
                  }
                }
              }
            });
          };
          req.onsuccess = () => {
            const db = req.result;
            db.onversionchange = () => {
              db.close();
              if (this.db === db) this.db = null;
            };
            db.onclose = () => {
              if (this.db === db) this.db = null;
            };
            this.db = db;
            this.available = true;
            this.lastError = null;
            resolve(db);
          };
          req.onerror = () => {
            this.lastError = req.error ? req.error.name : 'IDBOpenError';
            resolve(null);
          };
          req.onblocked = () => {
            this.lastError = 'IDBBlocked';
            resolve(null);
          };
        } catch (err) {
          this.lastError = err && err.name ? err.name : 'IDBOpenException';
          resolve(null);
        }
      });
    },

    async get(storeName, key) {
      if (!ALL_STORES.includes(storeName)) return null;
      const db = await this.open();
      if (db && db.objectStoreNames.contains(storeName)) {
        return new Promise((resolve) => {
          try {
            const tx = db.transaction(storeName, 'readonly');
            const req = tx.objectStore(storeName).get(key);
            req.onsuccess = () => resolve(req.result ?? null);
            req.onerror = () => resolve(null);
            tx.onabort = () => resolve(null);
          } catch {
            resolve(null);
          }
        });
      }
      if (storeName === 'settings' && key === 'prefs') {
        try {
          const raw = localStorage.getItem(PREFS_FALLBACK_KEY);
          return raw ? JSON.parse(raw) : null;
        } catch {
          return null;
        }
      }
      return null;
    },

    async set(storeName, key, value) {
      if (!ALL_STORES.includes(storeName)) return false;
      const db = await this.open();
      if (db && db.objectStoreNames.contains(storeName)) {
        return new Promise((resolve) => {
          try {
            const tx = db.transaction(storeName, 'readwrite');
            tx.objectStore(storeName).put(value, key);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => {
              this.lastError = tx.error ? tx.error.name : 'IDBWriteError';
              resolve(false);
            };
            tx.onabort = () => {
              this.lastError = tx.error ? tx.error.name : 'IDBWriteAbort';
              resolve(false);
            };
          } catch (err) {
            this.lastError = err && err.name ? err.name : 'IDBWriteException';
            resolve(false);
          }
        });
      }
      if (storeName === 'settings' && key === 'prefs') {
        try {
          localStorage.setItem(PREFS_FALLBACK_KEY, JSON.stringify(value));
          return true;
        } catch {
          return false;
        }
      }
      return false;
    },

    async putRecord(storeName, record) {
      if (!ALL_STORES.includes(storeName)) return false;
      if (!record || typeof record !== 'object' || !record.id || hasForbiddenKey(record)) return false;
      const db = await this.open();
      if (!db || !db.objectStoreNames.contains(storeName)) return false;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(storeName, 'readwrite');
          tx.objectStore(storeName).put(record);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => {
            this.lastError = tx.error ? tx.error.name : 'IDBPutError';
            resolve(false);
          };
          tx.onabort = () => {
            this.lastError = tx.error ? tx.error.name : 'IDBPutAbort';
            resolve(false);
          };
        } catch (err) {
          this.lastError = err && err.name ? err.name : 'IDBPutException';
          resolve(false);
        }
      });
    },

    async getAll(storeName) {
      if (!ALL_STORES.includes(storeName)) return [];
      const db = await this.open();
      if (!db || !db.objectStoreNames.contains(storeName)) return [];
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(storeName, 'readonly');
          const req = tx.objectStore(storeName).getAll();
          req.onsuccess = () => {
            const rows = Array.isArray(req.result) ? req.result : [];
            // Filter out corrupted records lacking valid object shape / id on keyPath stores
            if (storeName !== 'settings' && storeName !== 'history') {
              resolve(rows.filter((r) => r && typeof r === 'object' && typeof r.id === 'string' && r.id.length > 0));
            } else {
              resolve(rows);
            }
          };
          req.onerror = () => resolve([]);
          tx.onabort = () => resolve([]);
        } catch {
          resolve([]);
        }
      });
    },

    async deleteRecord(storeName, id) {
      if (!ALL_STORES.includes(storeName) || !id) return false;
      const db = await this.open();
      if (!db || !db.objectStoreNames.contains(storeName)) return false;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(storeName, 'readwrite');
          tx.objectStore(storeName).delete(id);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        } catch {
          resolve(false);
        }
      });
    },

    async clearStore(storeName) {
      if (!ALL_STORES.includes(storeName)) return false;
      const db = await this.open();
      if (!db || !db.objectStoreNames.contains(storeName)) return false;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(storeName, 'readwrite');
          tx.objectStore(storeName).clear();
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        } catch {
          resolve(false);
        }
      });
    },

    async clearAll() {
      await Promise.all(['history', 'probes', 'speeds', 'monitorResults', 'dnsHistory', 'logs', 'syncQueue'].map((s) => this.clearStore(s)));
    },

    async enforceRetention(storeName, maxDays = 30, maxRecords = 2500) {
      const records = await this.getAll(storeName);
      if (!records.length) return 0;
      const cutoff = Date.now() - Math.max(1, safeNum(maxDays, 30)) * 86_400_000;
      const cap = Math.max(10, Math.round(safeNum(maxRecords, 2500)));
      records.sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
      let deleted = 0;
      const toDelete = [];
      records.forEach((rec, idx) => {
        if (idx >= cap || (rec.timestamp && rec.timestamp < cutoff)) {
          toDelete.push(rec.id);
        }
      });
      if (!toDelete.length) return 0;
      const db = await this.open();
      if (!db) return 0;
      await new Promise((resolve) => {
        try {
          const tx = db.transaction(storeName, 'readwrite');
          const store = tx.objectStore(storeName);
          toDelete.forEach((id) => {
            store.delete(id);
            deleted += 1;
          });
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        } catch {
          resolve(false);
        }
      });
      return deleted;
    },

    async exportBackup() {
      const backup = {
        app: 'AOD Network Tracker',
        schemaVersion: IDB_VERSION,
        exportedAt: new Date().toISOString(),
        stores: {},
      };
      const prefs = await this.get('settings', 'prefs');
      if (prefs) backup.stores.settings = { prefs };
      const kvHistory = await this.get('history', 'session');
      if (kvHistory) backup.stores.history = { session: kvHistory };
      for (const s of DATA_STORES) {
        if (s === 'history') continue;
        backup.stores[s] = await this.getAll(s);
      }
      return backup;
    },

    async importBackup(parsed) {
      if (!parsed || typeof parsed !== 'object' || hasForbiddenKey(parsed)) {
        return { ok: false, error: 'Invalid backup file format.' };
      }
      if (!parsed.stores || typeof parsed.stores !== 'object' || hasForbiddenKey(parsed.stores)) {
        return { ok: false, error: 'Invalid backup file format.' };
      }
      if (parsed.schemaVersion !== undefined && (!Number.isInteger(parsed.schemaVersion) || parsed.schemaVersion < 1 || parsed.schemaVersion > IDB_VERSION)) {
        return { ok: false, error: `Unsupported backup schema version (${parsed.schemaVersion}).` };
      }
      let imported = 0;
      let skipped = 0;
      if (parsed.stores.settings && parsed.stores.settings.prefs && typeof parsed.stores.settings.prefs === 'object' && !hasForbiddenKey(parsed.stores.settings.prefs)) {
        if (await this.set('settings', 'prefs', parsed.stores.settings.prefs)) imported += 1;
      }
      if (parsed.stores.history && parsed.stores.history.session && typeof parsed.stores.history.session === 'object' && !hasForbiddenKey(parsed.stores.history.session)) {
        if (await this.set('history', 'session', parsed.stores.history.session)) imported += 1;
      }
      for (const s of DATA_STORES) {
        if (s === 'history') continue;
        const rows = parsed.stores[s];
        if (!Array.isArray(rows)) continue;
        for (const rec of rows.slice(0, 5000)) {
          if (rec && typeof rec === 'object' && !Array.isArray(rec) && typeof rec.id === 'string' && rec.id.length > 0 && rec.id.length <= 128 && !hasForbiddenKey(rec)) {
            if (await this.putRecord(s, rec)) imported += 1;
            else skipped += 1;
          } else {
            skipped += 1;
          }
        }
      }
      return { ok: true, imported, skipped };
    },
  };

  /* -------------------------------------------------------------------------
     4. Service Worker & Offline Cache Controller
     ------------------------------------------------------------------------- */
  const OfflineCache = {
    registration: null,
    persisted: false,
    supported: typeof navigator !== 'undefined' && 'serviceWorker' in navigator,

    async register() {
      if (!this.supported) return { supported: false };

      try {
        this.registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        this.registration.update().catch(() => {});
        navigator.serviceWorker.addEventListener('message', (ev) => {
          if (ev.data && ev.data.type === 'SW_UPDATED' && typeof global.dispatchEvent === 'function') {
            global.dispatchEvent(new CustomEvent('aether-sw-updated', { detail: ev.data }));
          }
        });
        await navigator.serviceWorker.ready;
      } catch {
        return { supported: true, registered: false };
      }

      if (navigator.storage && typeof navigator.storage.persist === 'function') {
        try {
          const already = navigator.storage.persisted ? await navigator.storage.persisted() : false;
          this.persisted = already || (await navigator.storage.persist());
        } catch {
          this.persisted = false;
        }
      }

      return { supported: true, registered: true, persisted: this.persisted };
    },

    sendMessage(type, timeoutMs = 8000) {
      if (!this.supported) return Promise.resolve(null);
      return navigator.serviceWorker.ready
        .then((reg) => {
          const target = reg.active || navigator.serviceWorker.controller;
          if (!target) return null;
          return new Promise((resolve) => {
            const channel = new MessageChannel();
            const timer = setTimeout(() => resolve(null), timeoutMs);
            channel.port1.onmessage = (ev) => {
              clearTimeout(timer);
              resolve(ev.data || null);
            };
            target.postMessage({ type }, [channel.port2]);
          });
        })
        .catch(() => null);
    },

    async getStats() {
      const swStats = await this.sendMessage('GET_CACHE_STATS', 4000);
      let quotaBytes = null;
      let usageBytes = null;

      if (navigator.storage && typeof navigator.storage.estimate === 'function') {
        try {
          const est = await navigator.storage.estimate();
          usageBytes = typeof est.usage === 'number' ? est.usage : null;
          quotaBytes = typeof est.quota === 'number' ? est.quota : null;
        } catch {
          // ignore
        }
      }

      if (navigator.storage && typeof navigator.storage.persisted === 'function') {
        try {
          this.persisted = await navigator.storage.persisted();
        } catch {
          // ignore
        }
      }

      return {
        supported: this.supported,
        active: Boolean(this.registration && this.registration.active),
        cacheName: swStats ? swStats.cacheName : null,
        assetCount: swStats ? swStats.assetCount : 0,
        cacheBytes: swStats ? swStats.cacheBytes : 0,
        wasmCached: swStats ? Boolean(swStats.wasmCached) : false,
        usageBytes,
        quotaBytes,
        persisted: this.persisted,
      };
    },

    async refresh() {
      const res = await this.sendMessage('REFRESH_CACHE', 15000);
      return res || { ok: false };
    },

    async clear() {
      const res = await this.sendMessage('CLEAR_CACHE', 6000);
      return res || { ok: false };
    },
  };

  global.AetherRuntime = { WasmCore, ApiConfig, IDBStore, OfflineCache };
})(window);
