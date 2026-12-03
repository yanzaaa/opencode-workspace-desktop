function isAllowedNavigation(url, origin) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' && parsed.origin === origin &&
      (parsed.hostname === '127.0.0.1' || isPrivateIPv4(parsed.hostname));
  } catch {
    return false;
  }
}

function isPrivateIPv4(address) {
  const octets = address.split('.').map(Number);
  if (octets.length !== 4 || octets.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return false;
  }
  const [first, second] = octets;
  return first === 10 || (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 100 && second >= 64 && second <= 127);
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
