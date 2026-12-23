function shouldReuseExistingChrome({ cdpReady }) {
  return Boolean(cdpReady);
}

module.exports = { shouldReuseExistingChrome };
