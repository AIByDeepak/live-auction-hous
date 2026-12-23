import { createHmac, randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { config } from './config.ts';
const scrypt = promisify(scryptCb) as (p: string, s: Buffer, n: number) => Promise<Buffer>;

export async function hashPassword(p: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(p, salt, 32)).toString('hex')}`;
}
export async function checkPassword(p: string, stored: string) {
  const [salt, hash] = stored.split(':');
  if (!hash) return false;
  return timingSafeEqual(await scrypt(p, Buffer.from(salt, 'hex'), 32), Buffer.from(hash, 'hex'));
}
const sign = (s: string) => createHmac('sha256', config.sessionSecret).update(s).digest('base64url');
export const issueToken = (userId: string, days = 7) => {
  const body = `${userId}.${Date.now() + days * 86_400_000}`;
  return `${body}.${sign(body)}`;
};
export function readToken(t: string | undefined): string | null {
  const [id, exp, mac] = (t ?? '').split('.');
  if (!id || !exp || !mac) return null;
  const want = Buffer.from(sign(`${id}.${exp}`)), got = Buffer.from(mac);
  return want.length === got.length && timingSafeEqual(want, got) && Number(exp) > Date.now() ? id : null;
}
const A = ['Amber', 'Brisk', 'Calm', 'Clever', 'Coral', 'Dusty', 'Eager', 'Gentle', 'Hidden', 'Indigo', 'Jolly', 'Lucky', 'Mellow', 'Noble', 'Quiet', 'Rapid', 'Silver', 'Steady', 'Sunny', 'Velvet'];
const B = ['Badger', 'Crane', 'Falcon', 'Finch', 'Fox', 'Heron', 'Ibis', 'Koala', 'Lynx', 'Magpie', 'Marten', 'Otter', 'Panda', 'Puffin', 'Raven', 'Robin', 'Seal', 'Stork', 'Tiger', 'Wren'];
export const makeAlias = () => `${A[randomInt(A.length)]} ${B[randomInt(B.length)]} ${randomInt(100, 9999)}`;
