import { jwtVerify, createRemoteJWKSet } from 'jose';
const keys = createRemoteJWKSet(new URL('https://auth.example.com/.well-known/jwks.json'));
export async function verifyToken(req: any): Promise<{ ok: boolean; reason?: string }> {
  const header = String(req.headers.authorization ?? '');
  if (!header.startsWith('Bearer ')) return { ok: false, reason: 'missing bearer token' };
  try { await jwtVerify(header.slice(7), keys, { audience: 'acme-mcp' }); return { ok: true }; }
  catch { return { ok: false, reason: 'invalid token' }; }
}
