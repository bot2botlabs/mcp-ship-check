import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from mcp.server.fastmcp import FastMCP
from pydantic_settings import BaseSettings

class Settings(BaseSettings):
    agent_private_key: str = ""
    max_spend_per_call: float = 0.10

mcp = FastMCP("pay")
app = FastAPI()
app.mount("/mcp", mcp.streamable_http_app())
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=8000)
