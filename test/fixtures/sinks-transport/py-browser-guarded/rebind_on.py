from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings

# enable_dns_rebinding_protection=False  (old setting, kept as a comment)
security = TransportSecuritySettings(
    enable_dns_rebinding_protection=True,
    allowed_hosts=["127.0.0.1:8000"],
)
mcp = FastMCP("demo", host="127.0.0.1", transport_security=security)
mcp.run(transport="streamable-http")
