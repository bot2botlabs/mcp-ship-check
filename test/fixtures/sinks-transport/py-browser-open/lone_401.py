from mcp.server.fastmcp import FastMCP
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import JSONResponse
import uvicorn

mcp = FastMCP("demo")
app = mcp.streamable_http_app()
app.add_middleware(CORSMiddleware, allow_origins=["*"])


@app.route("/weather")
async def weather(request):
    # Nothing here checks who is calling. The 401 below only relays an
    # upstream failure, so it must not count as this server authenticating.
    upstream = await fetch_forecast(request.query_params.get("city"))
    if upstream is None:
        return JSONResponse({"error": "forecast provider refused the request"}, status_code=401)
    return JSONResponse(upstream)


uvicorn.run(app, host="127.0.0.1", port=3000)
