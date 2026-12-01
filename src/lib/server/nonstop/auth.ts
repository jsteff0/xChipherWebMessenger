import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '$env/dynamic/private';
export const cookieName = 'n2k_session';
export function configured() { return !!env.DATABASE_URL && (env.NONSTOP_TOKEN?.length ?? 0) >= 32; }
export function matches(candidate: string) {
  if (!configured()) return false;
  const a = Buffer.from(candidate), b = Buffer.from(env.NONSTOP_TOKEN!);
  return a.length === b.length && timingSafeEqual(a, b);
}
export function session() {
  const expires = String(Date.now() + 8 * 60 * 60 * 1000);
  return expires + '.' + createHmac('sha256', env.NONSTOP_TOKEN!).update('nonstop:' + expires).digest('hex');
}
export function validSession(value: string | undefined) {
  if (!configured() || !value) return false;
  const [expires, signature] = value.split('.');
  if (!/^\d{13}$/.test(expires) || Number(expires) <= Date.now() || Number(expires) > Date.now() + 8 * 3600000 || !/^[a-f0-9]{64}$/.test(signature ?? '')) return false;
  const expected = createHmac('sha256', env.NONSTOP_TOKEN!).update('nonstop:' + expires).digest('hex');
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}
