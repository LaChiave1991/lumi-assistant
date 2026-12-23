function shouldReuseExistingChrome({ headless, cdpReady }) {
  return Boolean(headless && cdpReady);
}

module.exports = { shouldReuseExistingChrome };
