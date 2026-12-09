/* Progress disclosure persistence.
 * Exposes window.PetWorldProgressDisclosure.isOpen(scope, nodeId, defaultOpen).
 * Native <details> remains the sole controller of open/close and ARIA/focus.
 * This asset only records the pre-click intent so re-renders can restore it.
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'pw-progress-disclosure:v1';
  var MAX_ENTRIES = 300;
  var MAX_ID = 120;
  var MAX_SCOPE = 200;

  if (typeof window === 'undefined') return;
  if (window.PetWorldProgressDisclosure && window.PetWorldProgressDisclosure.__pwOnce) return;

  // In-memory mirror; also the fallback order for private / broken storage.
  var memory = { order: [], map: {} };
  var storageUsable = false;

  function isSafeString(value, max) {
    return typeof value === 'string' && value.length > 0 && value.length <= max;
  }

  function isPlainObject(value) {
    return Object.prototype.toString.call(value) === '[object Object]';
  }

  function sanitizeEntry(value) {
    if (!isPlainObject(value)) return null;
    if (typeof value.open !== 'boolean') return null;
    var ts = typeof value.ts === 'number' && isFinite(value.ts) ? value.ts : 0;
    return { open: value.open, ts: ts };
  }

  // Rebuild a bounded LRU snapshot from untrusted input.
  function sanitizeSnapshot(raw) {
    var clean = { order: [], map: {} };
    if (!isPlainObject(raw) || !Array.isArray(raw.order) || !isPlainObject(raw.map)) return clean;
    var order = raw.order;
    for (var i = 0; i < order.length && clean.order.length < MAX_ENTRIES; i++) {
      var key = order[i];
      if (!isSafeString(key, MAX_SCOPE + MAX_ID + 2)) continue;
      if (clean.map[key]) continue;
      var entry = sanitizeEntry(raw.map[key]);
      if (!entry) continue;
      clean.order.push(key);
      clean.map[key] = entry;
    }
    return clean;
  }

  function touch(key, entry) {
    var idx = memory.order.indexOf(key);
    if (idx !== -1) memory.order.splice(idx, 1);
    memory.order.push(key);
    memory.map[key] = entry;
    while (memory.order.length > MAX_ENTRIES) {
      delete memory.map[memory.order.shift()];
    }
  }

  function readStorage() {
    try {
      var store = window.sessionStorage;
      if (!store) return null;
      var text = store.getItem(STORAGE_KEY);
      if (text === null) return { order: [], map: {} };
      if (typeof text !== 'string' || text.length > 400000) return null;
      return sanitizeSnapshot(JSON.parse(text));
    } catch (err) {
      return null;
    }
  }

  function writeStorage() {
    if (!storageUsable) return;
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ order: memory.order, map: memory.map }));
    } catch (err) {
      // Quota or serialization failure: keep memory authoritative, stay silent.
      storageUsable = false;
    }
  }

  // Probe storage once; on any failure remain memory-only.
  (function init() {
    var snapshot = readStorage();
    if (!snapshot) return;
    try {
      window.sessionStorage.setItem(STORAGE_KEY + ':probe', '1');
      window.sessionStorage.removeItem(STORAGE_KEY + ':probe');
      storageUsable = true;
    } catch (err) {
      storageUsable = false;
    }
    memory = snapshot;
  })();

  function compositeKey(scope, nodeId) {
    if (!isSafeString(scope, MAX_SCOPE) || !isSafeString(nodeId, MAX_ID)) return null;
    return scope + '\u0000' + nodeId;
  }

  function getRecord(key) {
    if (!key) return null;
    return memory.map[key] || null;
  }

  function setRecord(key, open) {
    if (!key) return null;
    touch(key, { open: !!open, ts: Date.now() });
    writeStorage();
    return memory.map[key];
  }

  var api = {
    isOpen: function (scope, nodeId, defaultOpen) {
      var key = compositeKey(scope, nodeId);
      var record = getRecord(key);
      var fallback = defaultOpen === true;
      if (record) return record.open;
      return fallback;
    },
    // Root integrator helper: record desired state without mutating any details element.
    setOpen: function (scope, nodeId, open) {
      return !!(setRecord(compositeKey(scope, nodeId), open));
    },
    forget: function (scope, nodeId) {
      var key = compositeKey(scope, nodeId);
      if (!key || !memory.map[key]) return false;
      delete memory.map[key];
      var idx = memory.order.indexOf(key);
      if (idx !== -1) memory.order.splice(idx, 1);
      writeStorage();
      return true;
    }
  };
  api.__pwOnce = true;
  window.PetWorldProgressDisclosure = api;

  // Delegated capture click: record intent BEFORE the native toggle runs.
  // We never cancel the event, so native toggling, keyboard activation, ARIA and
  // focus management stay owned by the browser.
  function findDetails(target) {
    var el = target;
    if (!el || typeof el.closest !== 'function') return null;
    return el.closest('details[data-progress-nodeid]');
  }

  function findRoot(details) {
    var el = details && details.parentElement;
    if (!el || typeof el.closest !== 'function') return null;
    return el.closest('[data-progress-scope]');
  }

  function isSummary(clicked, details) {
    return !!(clicked && details && clicked.closest && clicked.closest('summary') && details.querySelector(':scope > summary') === clicked.closest('summary'));
  }

  function onClick(event) {
    if (!event || event.defaultPrevented) return;
    var clicked = event.target;
    if (!clicked || typeof clicked.closest !== 'function') return;
    var details = findDetails(clicked);
    if (!details) return;
    if (!isSummary(clicked, details)) return;
    var scopeEl = findRoot(details);
    if (!scopeEl) return;
    var scope = scopeEl.getAttribute('data-progress-scope');
    var nodeId = details.getAttribute('data-progress-nodeid');
    var key = compositeKey(scope, nodeId);
    if (!key) return;
    // Current state is still pre-toggle here; flip it to represent the intended result.
    setRecord(key, !details.open);
  }

  var attached = false;
  function attach() {
    if (attached) return;
    attached = true;
    document.addEventListener('click', onClick, true);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attach, { once: true });
  } else {
    attach();
  }
})();
