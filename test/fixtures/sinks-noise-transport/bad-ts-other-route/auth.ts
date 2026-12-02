import { timingSafeEqual } from 'node:crypto';
const expected = Buffer.from(process.env.ACME_KEY ?? '');
export function requireAuth(req: any, res: any, next: () => void) {
  const given = Buffer.from(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return res.status(401).end();
  next();
}
