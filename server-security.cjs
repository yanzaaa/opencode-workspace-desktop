function isAllowedNavigation(url, origin) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' &&
      parsed.hostname === '127.0.0.1' &&
      parsed.origin === origin;
  } catch {
    return false;
  }
}

function isExpectedServerAuth(details, authInfo, origin) {
  try {
    const expected = new URL(origin);
    const request = new URL(details.url);
    return !authInfo.isProxy &&
      request.origin === expected.origin &&
      authInfo.host === expected.hostname &&
      Number(authInfo.port) === Number(expected.port);
  } catch {
    return false;
  }
}

module.exports = {isAllowedNavigation, isExpectedServerAuth};
