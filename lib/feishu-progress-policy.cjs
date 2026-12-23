(function(root, factory) {
  const policy = factory();
  if (typeof module === 'object' && module.exports) module.exports = policy;
  else root.LumiFeishuProgress = policy;
})(typeof window !== 'undefined' ? window : globalThis, function() {
  'use strict';
  const DEFAULT_INTERVAL_SECONDS = 5;
  const MAX_INTERVAL_SECONDS = Math.floor(2147483647 / 1000);
  function validProgressInterval(value) {
    if (typeof value !== 'number' && typeof value !== 'string') return false;
    if (typeof value === 'string' && !value.trim()) return false;
    const seconds = Number(value);
    return Number.isSafeInteger(seconds) && seconds >= 5 && seconds <= MAX_INTERVAL_SECONDS;
  }
  function normalizeProgressInterval(value) {
    return validProgressInterval(value) ? Number(value) : DEFAULT_INTERVAL_SECONDS;
  }
  return {DEFAULT_INTERVAL_SECONDS, MAX_INTERVAL_SECONDS, validProgressInterval, normalizeProgressInterval};
});
