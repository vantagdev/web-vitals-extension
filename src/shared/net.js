// Addresses that only exist inside the user's computer or network. URL() has already
// turned every spelling of an IPv4 address (hex, decimal, short) into a.b.c.d.
export function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;
  const privateV4 = (a, b) => a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19)) || (a === 192 && b === 0) || a >= 224;
  const v4 = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (v4) return privateV4(Number(v4[1]), Number(v4[2]));
  if (host.includes(':')) {
    if (host === '::' || host === '::1' || /^f[cd]/.test(host) || /^fe[89a-f]/.test(host)) return true;
    // IPv4 carried inside IPv6: mapped, compatible and NAT64.
    const mapped = host.match(/^(?:::ffff:|::|64:ff9b::)([0-9a-f]{1,4}):[0-9a-f]{1,4}$/);
    if (mapped) return privateV4(parseInt(mapped[1], 16) >> 8, parseInt(mapped[1], 16) & 255);
    return false;
  }
  // Names: this computer, local network suffixes, and single-label intranet names.
  return host === 'localhost' || !host.includes('.') ||
    /\.(localhost|local|internal|intranet|lan|home|corp|home\.arpa)$/.test(host);
}
