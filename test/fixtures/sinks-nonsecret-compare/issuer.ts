export function check(tokenIssuer: string, tokenType: string, apiKey: string, token: string, expected: string, config: { issuer: string; type: string }) {
  if (tokenIssuer !== config.issuer) return false;
  if (tokenType === config.type) return true;
  if (apiKey === process.env.API_KEY) return true;
  return token === expected;
}
