import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Secret, TOTP } from 'otpauth';
import { siteName } from '../site.ts';

export function authenticatorUri(email: string, secret: string) {
  return new TOTP({ issuer: siteName, label: email, secret: Secret.fromBase32(secret) }).toString();
}

export function loadAdminMfaKey(value: string | undefined) {
  const encoded = value?.trim() ?? '';
  if (!/^[A-Za-z0-9+/]{43}=$/.test(encoded)) return undefined;
  const key = Buffer.from(encoded, 'base64');
  return key.length === 32 && key.toString('base64') === encoded ? key : undefined;
}

export function createMfaSecret(key: Buffer, accountId: string, scope: 'admin' | 'owner') {
  const secret = new Secret({ size: 20 }).base32;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`${scope}-mfa:${accountId}`));
  const encrypted = Buffer.concat([cipher.update(secret, 'ascii'), cipher.final()]);
  const storedSecret = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
  return { secret, storedSecret };
}

export function verifyMfaCode(key: Buffer, accountId: string, scope: 'admin' | 'owner', storedSecret: string, token: string, timestamp: number, lastCounter: number | null) {
  if (!/^[0-9]{6}$/.test(token)) return null;
  const encrypted = Buffer.from(storedSecret, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, encrypted.subarray(0, 12), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(`${scope}-mfa:${accountId}`));
  decipher.setAuthTag(encrypted.subarray(12, 28));
  const secret = Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString('ascii');

  const totp = new TOTP({ secret: Secret.fromBase32(secret), algorithm: 'SHA1', digits: 6, period: 30 });
  const delta = totp.validate({ token, timestamp, window: 1, afterCounter: lastCounter });
  return delta === null ? null : totp.counter({ timestamp }) + delta;
}
