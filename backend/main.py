"""FastAPI entry point for Twiggy Genie backend."""

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.routing import Route

from app.agent import chat_router
from app.auth import auth_router
from app.commerce import commerce_router
from app.db import init_db
from app.mcp_server import authenticated_mcp_app, mcp


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Initialize database tables and run MCP Streamable HTTP session manager."""
    init_db()
    async with mcp.session_manager.run():
        yield


app = FastAPI(title="Twiggy Genie", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Mcp-Session-Id"],
)

app.include_router(auth_router)
app.include_router(commerce_router)
app.include_router(chat_router)

# Register both /mcp and /mcp/ directly as ASGI routes so POST /mcp never triggers a 307 redirect.
app.router.routes.append(
    Route(
        "/mcp",
        endpoint=authenticated_mcp_app,
        methods=["GET", "POST", "DELETE"],
        include_in_schema=False,
    )
)
app.router.routes.append(
    Route(
        "/mcp/",
        endpoint=authenticated_mcp_app,
        methods=["GET", "POST", "DELETE"],
        include_in_schema=False,
    )
)


@app.get("/health")
def health() -> dict[str, str]:
    """Liveness check endpoint."""
    return {"status": "ok"}
