import { gzipSync } from 'node:zlib';
import { Readable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { unpack, isBlockedAddress } from './fetchSitemap.js';

describe('fetchSitemap safety helpers', () => {
  it('blocks private, loopback, metadata, mapped, and documentation addresses', () => {
    expect(isBlockedAddress('127.0.0.1')).toBe(true);
    expect(isBlockedAddress('10.0.0.7')).toBe(true);
    expect(isBlockedAddress('172.20.0.1')).toBe(true);
    expect(isBlockedAddress('192.168.1.10')).toBe(true);
    expect(isBlockedAddress('169.254.169.254')).toBe(true);
    expect(isBlockedAddress('100.64.0.1')).toBe(true);
    expect(isBlockedAddress('192.0.2.1')).toBe(true);
    expect(isBlockedAddress('::1')).toBe(true);
    expect(isBlockedAddress('fe80::1')).toBe(true);
    expect(isBlockedAddress('::ffff:169.254.169.254')).toBe(true);
    expect(isBlockedAddress('2001:db8::1')).toBe(true);
    expect(isBlockedAddress('93.184.216.34')).toBe(false);
    expect(isBlockedAddress('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
  });

  it('enforces decompressed gzip size while streaming', async () => {
    const compressed = gzipSync('x'.repeat(128));

    const stream = unpack(Readable.from([compressed]), () => {}, 32);
    await expect(stream.next()).rejects.toThrow('Response too large.');
  });

  it('recognizes split gzip headers and counts all wire bytes', async () => {
    const compressed = gzipSync('hello');
    let bytes = 0;
    const body = Readable.from([compressed.subarray(0, 1), compressed.subarray(1)]);
    const chunks = [];
    for await (const part of unpack(body, (size) => { bytes += size; })) chunks.push(part);
    expect(Buffer.concat(chunks).toString()).toBe('hello');
    expect(bytes).toBe(compressed.length);
  });
});
