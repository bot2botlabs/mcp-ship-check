import { timingSafeEqual } from 'node:crypto';
const expected = Buffer.from(process.env.ACME_NOTES_KEY ?? '');
export function requireAuth(req: any, res: any, next: () => void) {
  const header = String(req.headers.authorization ?? '');
  const given = Buffer.from(header.replace(/^Bearer /, ''));
  if (!header.startsWith('Bearer ') || given.length !== expected.length || !timingSafeEqual(given, expected)) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  next();
}
