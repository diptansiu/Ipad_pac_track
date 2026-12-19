/**
 * AETHER // Wasm Core, IndexedDB Persistence & Offline Cache Glue
 * Zero external dependencies. Single-threaded, Safari/iPadOS safe.
 */
(function (global) {
  'use strict';

  const WASM_URL = '/wasm/aether_core.wasm';
  const IDB_NAME = 'aether_net_db';
  const IDB_VERSION = 1;
  const PREFS_FALLBACK_KEY = 'aod_hud_prefs_v2';

  /* -------------------------------------------------------------------------
     1. WebAssembly Core Loader (with graceful JS fallback)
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
            // Fallback for hosts returning wrong MIME type (e.g., application/octet-stream)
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
      return this.exports.compute_stability(Number(avgRtt) || 0, Number(jitter) || 0, Number(lossPct) || 0);
    },
    computeJitter(prevJitter, rtt, prevRtt) {
      return this.exports.compute_jitter(Number(prevJitter) || 0, Number(rtt) || 0, Number(prevRtt) || 0);
    },
    computeMbps(bytes, durationMs) {
      return this.exports.compute_mbps(Number(bytes) || 0, Number(durationMs) || 0);
    },
    computeLossPct(sent, lost) {
      return this.exports.compute_loss_pct(Number(sent) || 0, Number(lost) || 0);
    },
  };

  /* -------------------------------------------------------------------------
     2. IndexedDB Persistence (with localStorage/memory fallback)
     ------------------------------------------------------------------------- */
  const IDBStore = {
    db: null,
    available: false,

    open() {
      if (this.db) return Promise.resolve(this.db);
      if (typeof indexedDB === 'undefined') return Promise.resolve(null);

      return new Promise((resolve) => {
        try {
          const req = indexedDB.open(IDB_NAME, IDB_VERSION);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('settings')) {
              db.createObjectStore('settings');
            }
            if (!db.objectStoreNames.contains('history')) {
              db.createObjectStore('history');
            }
          };
          req.onsuccess = () => {
            this.db = req.result;
            this.available = true;
            resolve(this.db);
          };
          req.onerror = () => resolve(null);
          req.onblocked = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    },

    async get(storeName, key) {
      const db = await this.open();
      if (db) {
        return new Promise((resolve) => {
          try {
            const tx = db.transaction(storeName, 'readonly');
            const req = tx.objectStore(storeName).get(key);
            req.onsuccess = () => resolve(req.result ?? null);
            req.onerror = () => resolve(null);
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
      const db = await this.open();
      if (db) {
        return new Promise((resolve) => {
          try {
            const tx = db.transaction(storeName, 'readwrite');
            tx.objectStore(storeName).put(value, key);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
          } catch {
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

    async clearAll() {
      const db = await this.open();
      if (db) {
        await new Promise((resolve) => {
          try {
            const tx = db.transaction(['history'], 'readwrite');
            tx.objectStore('history').clear();
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
          } catch {
            resolve(false);
          }
        });
      }
    },
  };

  /* -------------------------------------------------------------------------
     3. Service Worker & Offline Cache Controller
     ------------------------------------------------------------------------- */
  const OfflineCache = {
    registration: null,
    persisted: false,
    supported: typeof navigator !== 'undefined' && 'serviceWorker' in navigator,

    async register() {
      if (!this.supported) return { supported: false };

      try {
        this.registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        await navigator.serviceWorker.ready;
      } catch {
        return { supported: true, registered: false };
      }

      // Request persistent storage (best-effort; Safari enforces its own eviction policy)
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

  global.AetherRuntime = { WasmCore, IDBStore, OfflineCache };
})(window);
