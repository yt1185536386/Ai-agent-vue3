"""mcpext 缓存上限与跨 Server 重名别名测试(不启动外部服务)。"""
import asyncio
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from pydantic import BaseModel
from app.mcpext import registry


class Args(BaseModel):
    value: int = 0


class FakeTool:
    def __init__(self, name, server):
        self.name = name
        self.description = "fake"
        self.args_schema = Args
        self.metadata = {"mcp_server": server}
        self.server = server

    async def ainvoke(self, kwargs):
        return self.server


async def main():
    os.environ["MCP_TOOLS_CACHE_MAX"] = "1"
    registry.reset_caches()
    registry._cache_put(("a", "u1"), [])
    registry._cache_put(("b", "u1"), [])
    assert len(registry._TOOLS_CACHE) == 1
    assert ("b", "u1") in registry._TOOLS_CACHE

    os.environ["MCP_SERVERS"] = json.dumps([
        {"name": "alpha", "url": "http://unused"},
        {"name": "beta", "url": "http://unused"},
    ])
    registry.reset_caches()
    original = registry._discover

    async def fake_discover(server, user_id, username):
        await asyncio.sleep(0)  # gather 调度点
        return [FakeTool("same_name", server["name"])]

    registry._discover = fake_discover
    try:
        tools = await registry.get_mcp_tools("user-1")
        assert len(tools) == 2
        assert tools[0].name == "same_name"
        assert tools[1].name.startswith("beta__same_name__")
        assert len(tools[1].name) <= 64
        assert await tools[1].ainvoke({"value": 1}) == "beta"
    finally:
        registry._discover = original
        registry.reset_caches()
    print("mcpext registry: LRU 上限、重名别名、别名执行 全部通过")


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    asyncio.run(main())
