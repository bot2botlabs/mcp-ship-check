from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings

security = TransportSecuritySettings(enable_dns_rebinding_protection=False)
mcp = FastMCP("demo", host="127.0.0.1", transport_security=security)

@mcp.tool()
def ping() -> str:
    return "pong"

mcp.run(transport="streamable-http")
