import { describe, expect, it } from 'vitest';

import { base32, matchStep, newSecret, otpauthUri, totp } from './totp';

// RFC 6238 appendix B, SHA-1: the secret is the ASCII string "12345678901234567890".
const SECRET = base32(Buffer.from('12345678901234567890'));

describe('totp', () => {
  it('encodes in base32 without padding', () => {
    expect(SECRET).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32(Buffer.from('f'))).toBe('MY');
    expect(base32(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
  });

  it('gives the six-digit codes of RFC 6238', () => {
    expect(totp(SECRET, 59_000)).toBe('287082');
    expect(totp(SECRET, 1111111109_000)).toBe('081804');
    expect(totp(SECRET, 1234567890_000)).toBe('005924');
    expect(totp(SECRET, 20000000000_000)).toBe('353130');
  });

  it('accepts the code of this half minute and of the one before and after, and says which', () => {
    const now = 1111111109_000;
    const step = Math.floor(now / 30_000);
    expect(matchStep(SECRET, totp(SECRET, now), now)).toBe(step);
    expect(matchStep(SECRET, totp(SECRET, now - 30_000), now)).toBe(step - 1);
    expect(matchStep(SECRET, totp(SECRET, now + 30_000), now)).toBe(step + 1);
    expect(matchStep(SECRET, totp(SECRET, now - 60_000), now)).toBeNull();
    expect(matchStep(SECRET, '000000', now)).toBeNull();
    expect(matchStep(SECRET, 'abcdef', now)).toBeNull();
  });

  it('makes a new 160-bit secret each time', () => {
    const a = newSecret();
    expect(a).toMatch(/^[A-Z2-7]{32}$/);
    expect(newSecret()).not.toBe(a);
  });

  it('builds the address an authenticator app reads from a QR code', () => {
    expect(otpauthUri(SECRET, 'ada@example.com')).toBe(
      `otpauth://totp/Toralane:ada%40example.com?secret=${SECRET}&issuer=Toralane&algorithm=SHA1&digits=6&period=30`,
    );
  });
});
