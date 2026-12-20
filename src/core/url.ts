// Pure public-host and IP validation for untrusted external URLs (e.g. MPRIS artwork).

function parseIpv4(text: string): number[] | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function isPublicIpv4(octets: number[]) {
  const [a, b, c] = octets;
  if (a === 0) return false; // 0.0.0.0/8 unspecified
  if (a === 10) return false; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64.0.0/10 CGNAT
  if (a === 127) return false; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return false; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF / TEST-NET-1
  if (a === 192 && b === 168) return false; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmark
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a >= 224) return false; // multicast + reserved + broadcast
  return true;
}

function parseIpv6(raw: string): number[] | null {
  let text = raw.toLowerCase();
  const zone = text.indexOf('%');
  if (zone !== -1) text = text.slice(0, zone);
  if (!text.includes(':')) return null;

  // Handle trailing IPv4 notation (e.g. ::ffff:127.0.0.1)
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIpv4(tail);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    text = text.slice(0, lastColon + 1) + hi + ':' + lo;
  }

  const halves = text.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (groups.length !== 8) return null;
  const out: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out.push(parseInt(g, 16));
  }
  return out;
}

export function isPublicIp(address: string) {
  const clean = address.trim().replace(/^\[|\]$/g, '');
  const v4 = parseIpv4(clean);
  if (v4) return isPublicIpv4(v4);
  const v6 = parseIpv6(clean);
  if (!v6) return false;
  const [g0, g1, g2] = v6;
  const g5 = v6[5],
    g6 = v6[6],
    g7 = v6[7];
  if (g0 === 0 && g1 === 0 && g2 === 0 && v6[3] === 0 && v6[4] === 0 && g5 === 0xffff)
    return isPublicIpv4([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]); // ::ffff:0:0/96
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && v6[3] === 0 && v6[4] === 0 && g5 === 0)
    return isPublicIpv4([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]); // 64:ff9b::/96 NAT64
  // Allowlist global unicast 2000::/3 only; reject non-public prefixes inside it.
  if ((g0 & 0xe000) !== 0x2000) return false;
  if (g0 === 0x2001 && g1 === 0) return false; // 2001::/32 Teredo
  if (g0 === 0x2001 && g1 === 0x0002 && g2 === 0) return false; // 2001:2::/48 benchmarking
  if (g0 === 0x2001 && ((g1 & 0xfff0) === 0x0010 || (g1 & 0xfff0) === 0x0020)) return false; // ORCHID / ORCHIDv2
  if (g0 === 0x2001 && g1 === 0x0db8) return false; // 2001:db8::/32 documentation
  if (g0 === 0x3fff && (g1 & 0xf000) === 0) return false; // 3fff::/20 documentation
  if (g0 === 0x2002) return false; // 2002::/16 6to4
  return true;
}

export function publicHttpsHost(raw: string): string | null {
  if (!raw.startsWith('https://')) return null;
  // Parse authority without relying on WHATWG URL (which may not exist in all GJS builds).
  const rest = raw.slice('https://'.length);
  const end = rest.search(/[/?#]/);
  const authority = end === -1 ? rest : rest.slice(0, end);
  if (!authority || authority.includes('@')) return null;
  let host = authority;
  if (host.startsWith('[')) {
    const close = host.indexOf(']');
    if (close === -1) return null;
    const after = host.slice(close + 1);
    if (after && !/^:\d{1,5}$/.test(after)) return null;
    host = host.slice(1, close);
    return isPublicIp(host) ? host : null;
  }
  const colon = host.lastIndexOf(':');
  if (colon !== -1) {
    const port = host.slice(colon + 1);
    if (!/^\d{1,5}$/.test(port)) return null;
    host = host.slice(0, colon);
  }
  host = host.toLowerCase().replace(/\.$/, '');
  if (!host || host.length > 253) return null;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  )
    return null;
  // Reject numeric, hex, octal, or shorthand IPv4 encodings.
  if (/^(?:\d+|0x[0-9a-f]+)$/i.test(host)) return null;
  if (/^[0-9a-fx.]+$/i.test(host) && !/[g-z-]/i.test(host)) {
    const parts = host.split('.');
    if (parts.every((p) => /^(?:0x[0-9a-f]+|\d+)$/i.test(p))) return isPublicIp(host) ? host : null;
  }
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host) || host.includes('..')) return null;
  return host;
}

export function isLoopbackUrl(raw: string): boolean {
  if (!raw || raw.length > 2048 || /[\s\r\n\0]/.test(raw)) return false;
  if (!raw.startsWith('http://')) return false;
  const rest = raw.slice('http://'.length);
  const end = rest.search(/[/?#]/);
  const authority = end === -1 ? rest : rest.slice(0, end);
  if (!authority || authority.includes('@')) return false;
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close === -1) return false;
    const host = authority.slice(1, close);
    const after = authority.slice(close + 1);
    if (host !== '::1') return false;
    if (!after) return true;
    if (!/^:\d{1,5}$/.test(after)) return false;
    const port = Number(after.slice(1));
    return port >= 1 && port <= 65535;
  }
  const colon = authority.lastIndexOf(':');
  let host = authority;
  if (colon !== -1) {
    const portText = authority.slice(colon + 1);
    if (!/^\d{1,5}$/.test(portText)) return false;
    const port = Number(portText);
    if (port < 1 || port > 65535) return false;
    host = authority.slice(0, colon);
  }
  const lower = host.toLowerCase();
  return lower === '127.0.0.1' || lower === 'localhost';
}

export function normalizeCalendarUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\s\r\n\0]/.test(trimmed)) return null;
  const normalized = /^webcal:\/\//i.test(trimmed) ? 'https://' + trimmed.slice(9) : trimmed;
  return publicHttpsHost(normalized) !== null ? normalized : null;
}
