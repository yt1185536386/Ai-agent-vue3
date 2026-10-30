"""第三方 MCP 工具注册表:配置驱动的外部工具接入(内外分治的"外")。

内外分治原则:
- 内部工具(进程内静态工具/直连 HTTP 业务工具)在 app/tools/,不走 MCP;
- 第三方工具走 MCP:server 自声明 schema(tools/list),client 统一接入。

运行治理:
- 按 server 并发发现,单 server 有独立超时和 fail-soft;
- (server_name, user_id) 维度 60s LRU+TTL 缓存,防身份串用和无限增长;
- 跨 server 同名工具保留首个,后续改为 server__tool 别名;
- require_approval 写工具先经本地审批垫片,再接脱敏调用审计。
"""
import asyncio
import hashlib
import json
import logging
import os
import re
import time
from collections import OrderedDict

log = logging.getLogger(__name__)

_SERVERS_CACHE: list[dict] | None = None  # 配置解析缓存(env 改动需重启)
# (server_name, user_id) → (过期时间 monotonic, tools):身份绑定工具按用户隔离
_TOOLS_CACHE: OrderedDict[tuple[str, str], tuple[float, list]] = OrderedDict()
_TOOLS_TTL = 60.0


def _int_env(name: str, default: int, minimum: int) -> int:
    try:
        return max(int(os.getenv(name, str(default))), minimum)
    except ValueError:
        return default


def _discovery_timeout() -> float:
    return float(_int_env("MCP_DISCOVERY_TIMEOUT", 8, 1))


def _cache_max() -> int:
    return _int_env("MCP_TOOLS_CACHE_MAX", 512, 1)


def load_servers() -> list[dict]:
    """解析 MCP_SERVERS;配置非法 fail-soft 为空列表(等同未启用)。"""
    global _SERVERS_CACHE
    if _SERVERS_CACHE is not None:
        return _SERVERS_CACHE
    raw = os.getenv("MCP_SERVERS", "").strip()
    servers: list[dict] = []
    if raw:
        try:
            data = json.loads(raw)
            if isinstance(data, list):
                servers = [
                    s for s in data
                    if isinstance(s, dict) and s.get("name") and s.get("url")
                ]
        except Exception:
            log.warning("MCP_SERVERS 解析失败,第三方 MCP 工具全部禁用", exc_info=True)
    _SERVERS_CACHE = servers
    return servers


def mcp_enabled() -> bool:
    return bool(load_servers())


def _connection(server: dict, user_id: str, username: str) -> dict:
    """构造连接配置:身份来自鉴权上下文,凭据只经 env 名间接引用。"""
    headers = {"X-User-Id": user_id}
    if username:
        headers["X-Username"] = username
    key_env = server.get("api_key_env")
    if key_env:
        api_key = os.getenv(key_env, "")
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
    return {
        "transport": server.get("transport", "streamable_http"),
        "url": server["url"],
        "headers": headers,
    }


def _cache_get(key: tuple[str, str]) -> list | None:
    hit = _TOOLS_CACHE.get(key)
    if not hit:
        return None
    expires_at, tools = hit
    if expires_at <= time.monotonic():
        _TOOLS_CACHE.pop(key, None)
        return None
    _TOOLS_CACHE.move_to_end(key)
    return tools


def _cache_put(key: tuple[str, str], tools: list) -> None:
    now = time.monotonic()
    # 清理过期项,再按 LRU 限制用户×server 缓存总量。
    for old_key in [k for k, (expires, _) in _TOOLS_CACHE.items() if expires <= now]:
        _TOOLS_CACHE.pop(old_key, None)
    _TOOLS_CACHE[key] = (now + _TOOLS_TTL, tools)
    _TOOLS_CACHE.move_to_end(key)
    while len(_TOOLS_CACHE) > _cache_max():
        _TOOLS_CACHE.popitem(last=False)


async def _discover(server: dict, user_id: str, username: str) -> list:
    """单 server 发现、审批包装与观测接线;超时由调用方按 server 隔离。"""
    from langchain_mcp_adapters.client import MultiServerMCPClient

    from app.mcpext.observability import wrap_with_observability
    from app.mcpext.shim import wrap_with_approval

    name = server["name"]
    async with asyncio.timeout(_discovery_timeout()):
        client = MultiServerMCPClient({name: _connection(server, user_id, username)})
        tools = await client.get_tools()

    approval = set(server.get("require_approval") or [])
    mounted = []
    for tool in tools:
        if tool.name in approval:
            try:
                tool = wrap_with_approval(tool, name)
            except Exception:
                log.warning(
                    "MCP 工具 %s.%s 审批垫片包装失败,fail-close 跳过(不挂载)",
                    name, tool.name, exc_info=True,
                )
                continue
        mounted.append(wrap_with_observability(tool, name))
    return mounted


def _alias(server_name: str, tool_name: str) -> str:
    """生成符合 OpenAI tool name 约束且不超过 64 字符的稳定别名。"""
    safe = re.sub(r"[^a-zA-Z0-9_-]", "_", server_name) or "server"
    digest = hashlib.sha1(f"{server_name}.{tool_name}".encode()).hexdigest()[:6]
    suffix = f"__{digest}"
    base = f"{safe}__{tool_name}"
    return base[:64 - len(suffix)] + suffix


async def get_mcp_tools(user_id: str, username: str = "") -> list:
    """并发拉取第三方工具;单 server 故障不影响其他 server。

    跨 server 重名不再静默丢弃:首个保留原名,后续使用稳定 server__tool
    别名。与内部工具冲突仍在 assembly 中由内部工具优先并记录告警。
    """
    discovered: dict[str, list] = {}
    pending: list[tuple[tuple[str, str], dict]] = []
    for server in load_servers():
        key = (server["name"], user_id)
        cached = _cache_get(key)
        if cached is not None:
            discovered[key[0]] = cached
        else:
            pending.append((key, server))

    if pending:
        results = await asyncio.gather(
            *(_discover(server, user_id, username) for _, server in pending),
            return_exceptions=True,
        )
        for (key, server), result in zip(pending, results):
            if isinstance(result, Exception):
                log.warning(
                    "MCP server %s 发现失败/超时(%ss),本次跳过: %s",
                    key[0], _discovery_timeout(), result,
                )
                continue
            _cache_put(key, result)
            discovered[key[0]] = result

    out = [(server, tool)
           for server in load_servers()
           for tool in discovered.get(server["name"], [])]

    # 跨 server 冲突按 MCP_SERVERS 顺序确定原名归属,其余生成稳定别名。
    resolved = []
    claimed: set[str] = set()
    for server, tool in out:
        original = tool.name
        if original in claimed:
            alias = _alias(server["name"], original)
            log.warning(
                "MCP 工具名冲突:%s.%s 与既有工具重名,改用别名 %s",
                server["name"], original, alias,
            )
            try:
                from app.mcpext.observability import rename_tool
                tool = rename_tool(tool, alias)
            except Exception:
                log.warning("MCP 工具 %s.%s 别名创建失败,跳过", server["name"], original, exc_info=True)
                continue
        if tool.name in claimed:
            log.warning("MCP 工具别名仍冲突:%s.%s,跳过", server["name"], original)
            continue
        claimed.add(tool.name)
        resolved.append(tool)
    return resolved


def reset_caches() -> None:
    """清空配置与工具缓存(测试用;生产 env 变更靠重启生效)。"""
    global _SERVERS_CACHE
    _SERVERS_CACHE = None
    _TOOLS_CACHE.clear()
