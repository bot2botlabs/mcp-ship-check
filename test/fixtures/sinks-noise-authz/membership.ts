interface Client { id: string; redirectUris: string[] }
export function checkRegistered(client: Client, uri: string) {
  if (!client.redirectUris.includes(uri)) throw new Error('redirect_uri is not registered');
  return uri;
}
export function checkListed(redirect_uris: string[], redirectUri: string) {
  if (redirect_uris.indexOf(redirectUri) === -1) throw new Error('redirect_uri is not registered');
  const registered = ['https://app.example.com/callback'];
  if (!registered.includes(redirectUri)) throw new Error('redirect_uri is not registered');
  return redirectUri;
}
