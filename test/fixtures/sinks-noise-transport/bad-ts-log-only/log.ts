// Records who is calling; never rejects anything.
export function logCaller(req: any, _res: any, next: () => void) {
  const header = String(req.headers.authorization ?? '');
  console.log('caller', header ? 'with bearer token' : 'anonymous', req.method, req.url);
  next();
}
