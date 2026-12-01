from mcp.server.auth.provider import AccessToken, TokenVerifier


class TeamTokenVerifier(TokenVerifier):
    async def verify_token(self, token: str) -> AccessToken | None:
        return await lookup(token)
