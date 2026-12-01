export function unauthorized(res: any, reason = 'unauthorized') {
  res.writeHead(401, { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer' });
  res.end(JSON.stringify({ error: reason }));
}
