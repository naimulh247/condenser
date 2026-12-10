import crypto from 'node:crypto';
import { config } from './config.ts';

const key = crypto.scryptSync(config.secretKey, 'condenser/v1', 32);
/** Key derivation used before the rename to Condenser; only ever used to read old tokens. */
const legacyKey = crypto.scryptSync(config.secretKey, 'steam-cacher/v1', 32);

/** AES-256-GCM, output: base64(iv | tag | ciphertext) */
export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64');
}

function decryptWith(k: Buffer, blob: string): string {
  const buf = Buffer.from(blob, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', k, buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
}

/**
 * Decrypts a value. `legacy` is true when it was written by a pre-rename version,
 * so the caller should re-encrypt it with encrypt().
 */
export function decrypt(blob: string): { value: string; legacy: boolean } {
  try {
    return { value: decryptWith(key, blob), legacy: false };
  } catch {
    return { value: decryptWith(legacyKey, blob), legacy: true };
  }
}
