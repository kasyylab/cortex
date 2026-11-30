import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { classifyIp, isPublicIp, parseIPv6 } from '../../src/domain/net/ip';

describe('SSRF IP classifier', () => {
  it.each([
    '127.0.0.1', '127.255.255.254', '10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '0.0.0.0', '100.64.0.1',
    '224.0.0.1', '255.255.255.255', '198.18.0.1', '192.0.2.5',
    '::', '::1', 'fe80::1', 'fe80::1%eth0', 'fc00::1', 'fd12:3456:789a::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.1.2.3', '::ffff:7f00:1', '::127.0.0.1',
    '64:ff9b::a9fe:a9fe', '2002:c0a8:0101::1', '2001:db8::1', '[::1]',
  ])('blocks %s', (ip) => {
    expect(isPublicIp(ip)).toBe(false);
  });

  it.each(['8.8.8.8', '1.1.1.1', '172.15.255.255', '172.32.0.1', '100.128.0.1', '93.184.216.34', '2606:4700:4700::1111', '2a00:1450:4001:82a::200e', '::ffff:8.8.8.8'])('allows %s', (ip) => {
    expect(isPublicIp(ip)).toBe(true);
  });

  it.each(['', 'localhost', '1.2.3', '1.2.3.4.5', '256.1.1.1', '01.2.3.4', '1:2:3:4:5:6:7:8:9', '1::2::3', 'gggg::1', '::ffff:999.1.1.1'])('rejects malformed %s', (ip) => {
    expect(classifyIp(ip).valid).toBe(false);
    expect(isPublicIp(ip)).toBe(false);
  });

  it('expands IPv6 correctly', () => {
    expect(parseIPv6('2001:db8::1')).toEqual([0x2001, 0xdb8, 0, 0, 0, 0, 0, 1]);
    expect(parseIPv6('::ffff:192.168.0.1')).toEqual([0, 0, 0, 0, 0, 0xffff, 0xc0a8, 0x0001]);
    expect(parseIPv6('1:2:3:4:5:6:7:8')).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('every private IPv4 is also blocked when IPv4-mapped into IPv6', () => {
    fc.assert(
      fc.property(fc.ipV4(), (ip) => {
        expect(isPublicIp(`::ffff:${ip}`)).toBe(isPublicIp(ip));
      }),
      { numRuns: 500 },
    );
  });

  it('RFC1918 ranges are always blocked', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 255 }), fc.integer({ min: 16, max: 31 }), (a, b, c) => {
        expect(isPublicIp(`10.${a}.${b}.1`)).toBe(false);
        expect(isPublicIp(`172.${c}.${a}.${b}`)).toBe(false);
        expect(isPublicIp(`192.168.${a}.${b}`)).toBe(false);
      }),
    );
  });
});
