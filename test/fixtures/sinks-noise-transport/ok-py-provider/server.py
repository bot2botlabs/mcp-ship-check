import uvicorn

from settings import mcp

app = mcp.streamable_http_app()
uvicorn.run(app, host="0.0.0.0", port=8000)
