"""mcpext — 第三方 MCP 工具接入(内外分治的"外")。

内部工具(app/tools/)不走 MCP;只有第三方外部工具经本模块接入。
"""
from app.mcpext.registry import (
    get_mcp_tools,
    load_servers,
    mcp_enabled,
    reset_caches,
)
from app.mcpext.shim import wrap_with_approval

__all__ = [
    "get_mcp_tools", "load_servers", "mcp_enabled", "reset_caches",
    "wrap_with_approval",
]
