/**
 * IP address classification for SSRF protection. Pure parsing; no DNS here.
 * Only globally routable unicast addresses are considered public.
 */

export type IpVersion = 4 | 6;

export function parseIPv4(input: string): number[] | null {
  const parts = input.split('.');
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    if (p.length > 1 && p.startsWith('0')) return null; // ambiguous octal form
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

/** Parses IPv6 (with optional zone and embedded IPv4) into 8 16-bit groups. */
export function parseIPv6(input: string): number[] | null {
  let s = input.trim();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  if (!s.includes(':')) return null;
  const lastColon = s.lastIndexOf(':');
  const maybeV4 = s.slice(lastColon + 1);
  if (maybeV4.includes('.')) {
    const v4 = parseIPv4(maybeV4);
    if (!v4) return null;
    const hi = (((v4[0] ?? 0) << 8) | (v4[1] ?? 0)).toString(16);
    const lo = (((v4[2] ?? 0) << 8) | (v4[3] ?? 0)).toString(16);
    s = `${s.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const doubleColon = s.indexOf('::');
  if (doubleColon !== s.lastIndexOf('::')) return null;
  const parseGroups = (part: string): number[] | null => {
    if (part === '') return [];
    const groups = part.split(':');
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  let groups: number[];
  if (doubleColon >= 0) {
    const head = parseGroups(s.slice(0, doubleColon));
    const rest = parseGroups(s.slice(doubleColon + 2));
    if (!head || !rest) return null;
    const missing = 8 - head.length - rest.length;
    if (missing < 1) return null;
    groups = [...head, ...new Array<number>(missing).fill(0), ...rest];
  } else {
    const all = parseGroups(s);
    if (!all) return null;
    groups = all;
  }
  return groups.length === 8 ? groups : null;
}

function inV4(ip: number[], base: number[], prefix: number): boolean {
  const toInt = (a: number[]): number => (((a[0] ?? 0) << 24) | ((a[1] ?? 0) << 16) | ((a[2] ?? 0) << 8) | (a[3] ?? 0)) >>> 0;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (toInt(ip) & mask) === (toInt(base) & mask);
}

const V4_BLOCKED: [number[], number, string][] = [
  [[0, 0, 0, 0], 8, 'this-network'],
  [[10, 0, 0, 0], 8, 'private'],
  [[100, 64, 0, 0], 10, 'carrier-grade NAT'],
  [[127, 0, 0, 0], 8, 'loopback'],
  [[169, 254, 0, 0], 16, 'link-local'],
  [[172, 16, 0, 0], 12, 'private'],
  [[192, 0, 0, 0], 24, 'IETF protocol assignments'],
  [[192, 0, 2, 0], 24, 'documentation'],
  [[192, 88, 99, 0], 24, '6to4 relay'],
  [[192, 168, 0, 0], 16, 'private'],
  [[198, 18, 0, 0], 15, 'benchmarking'],
  [[198, 51, 100, 0], 24, 'documentation'],
  [[203, 0, 113, 0], 24, 'documentation'],
  [[224, 0, 0, 0], 4, 'multicast'],
  [[240, 0, 0, 0], 4, 'reserved'],
];

export interface IpClassification {
  valid: boolean;
  version: IpVersion | null;
  public: boolean;
  reason: string;
}

export function classifyIp(address: string): IpClassification {
  const v4 = parseIPv4(address);
  if (v4) {
    for (const [base, prefix, reason] of V4_BLOCKED) {
      if (inV4(v4, base, prefix)) return { valid: true, version: 4, public: false, reason };
    }
    return { valid: true, version: 4, public: true, reason: 'public' };
  }
  const v6 = parseIPv6(address);
  if (!v6) return { valid: false, version: null, public: false, reason: 'invalid address' };
  const [g0 = 0, g1 = 0, , , , g5 = 0, g6 = 0, g7 = 0] = v6;
  const allZeroUntil = (n: number): boolean => v6.slice(0, n).every((g) => g === 0);
  if (v6.every((g) => g === 0)) return { valid: true, version: 6, public: false, reason: 'unspecified' };
  if (allZeroUntil(7) && g7 === 1) return { valid: true, version: 6, public: false, reason: 'loopback' };
  const embedded = [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff];
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d) addresses inherit the IPv4 verdict.
  if ((allZeroUntil(5) && g5 === 0xffff) || allZeroUntil(6)) {
    const inner = classifyIp(embedded.join('.'));
    return { valid: true, version: 6, public: inner.public, reason: inner.public ? 'public' : `IPv4-mapped ${inner.reason}` };
  }
  // NAT64 well-known prefix 64:ff9b::/96
  if (g0 === 0x64 && g1 === 0xff9b && v6.slice(2, 6).every((g) => g === 0)) {
    const inner = classifyIp(embedded.join('.'));
    return { valid: true, version: 6, public: inner.public, reason: inner.public ? 'public' : `NAT64 ${inner.reason}` };
  }
  if ((g0 & 0xffc0) === 0xfe80) return { valid: true, version: 6, public: false, reason: 'link-local' };
  if ((g0 & 0xffc0) === 0xfec0) return { valid: true, version: 6, public: false, reason: 'site-local' };
  if ((g0 & 0xfe00) === 0xfc00) return { valid: true, version: 6, public: false, reason: 'unique-local' };
  if ((g0 & 0xff00) === 0xff00) return { valid: true, version: 6, public: false, reason: 'multicast' };
  if (g0 === 0x2001 && g1 === 0x0db8) return { valid: true, version: 6, public: false, reason: 'documentation' };
  if (g0 === 0x0100 && v6.slice(1, 4).every((g) => g === 0)) return { valid: true, version: 6, public: false, reason: 'discard-only' };
  if (g0 === 0x2002) {
    const inner = classifyIp([g1 >> 8, g1 & 0xff, (v6[2] ?? 0) >> 8, (v6[2] ?? 0) & 0xff].join('.'));
    if (!inner.public) return { valid: true, version: 6, public: false, reason: `6to4 ${inner.reason}` };
  }
  if ((g0 & 0xe000) !== 0x2000) return { valid: true, version: 6, public: false, reason: 'not global unicast' };
  return { valid: true, version: 6, public: true, reason: 'public' };
}

export function isPublicIp(address: string): boolean {
  return classifyIp(address).public;
}
