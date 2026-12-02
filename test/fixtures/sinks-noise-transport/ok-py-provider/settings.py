from mcp.server.auth.settings import AuthSettings
from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings

from verifier import TeamTokenVerifier

mcp = FastMCP(
    "acme-tickets",
    host="0.0.0.0",
    token_verifier=TeamTokenVerifier(),
    auth=AuthSettings(issuer_url="https://auth.example.com", resource_server_url="https://mcp.example.com"),
    transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
)
