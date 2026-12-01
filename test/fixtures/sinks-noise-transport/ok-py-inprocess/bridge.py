"""Answers MCP frames in-process for an embedding host. Nothing here opens a socket."""
from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings

mcp = FastMCP("acme-embedded")
security = TransportSecuritySettings(enable_dns_rebinding_protection=False)
app = mcp.streamable_http_app()


async def answer(scope, receive, send):
    await app(scope, receive, send)
