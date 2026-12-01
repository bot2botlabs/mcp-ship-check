const allowedRedirect = 'https://app.example.com/callback';
export function check(redirectUri: string, allowed: string) {
  if (!redirectUri.startsWith(allowed)) throw new Error('bad redirect');
  if (!redirectUri.includes('example.com')) throw new Error('bad redirect');
  if (!allowedRedirect.includes(redirectUri)) throw new Error('bad redirect');
  return redirectUri;
}
