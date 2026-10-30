"""独立进程的天气 MCP server(模拟第三方工具提供方)。

与 ai-service 的关系就是"真实第三方 server"的同构形态:
- 独立进程/独立端口,ai-service 只经 MCP 协议(tools/list + tools/call)访问;
- 数据凭据(高德 key)统一从 ai_agent.external_tool 表读取并解密,
  server 与 ai-service 均不保存明文配置;
- 每次调用打印 X-User-Id:演示身份头按请求透传(由 mcpext/registry 注入)。

运行(需先 pip install -r requirements.txt,mcp 已包含):
    PYTHONUTF8=1 .venv/Scripts/python scripts/mcp_weather_server.py

ai-service/.env 挂载配置:
    MCP_SERVERS='[{"name":"weather-mcp","url":"http://127.0.0.1:27146/mcp"}]'
"""
import os
import sys

import httpx

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from dotenv import load_dotenv

load_dotenv()  # 独立进程启动时也加载 ai-service/.env(DB 连接与解密主密钥)

from mcp.server.fastmcp import Context, FastMCP

PORT = int(os.getenv("MCP_WEATHER_PORT", "27146"))


def _amap_cfg() -> dict:
    """高德配置(key/base_url/超时)运行时解析(每次调用时取,内存缓存 10 分钟):
    ai_agent.external_tool 表 amap 行(AES-256-GCM 解密,app/core/secrets.py)。
    密钥零落码:server 不持有任何 env key,全部读库。"""
    from app.core.secrets import get_external_tool
    return get_external_tool("amap")

mcp = FastMCP("weather-mcp", host="127.0.0.1", port=PORT,
              streamable_http_path="/mcp")


@mcp.tool()
async def get_city_weather(city: str, ctx: Context) -> str:
    """查询中国城市实时天气(独立 MCP 服务,数据来源:高德)。

    city: 中文城市名,如 "北京"、"长沙"。不要传省份或国家。
    返回实时天气(现象/气温/风力/湿度)。"""
    caller = "-"
    try:
        req = ctx.request_context.request
        caller = req.headers.get("x-user-id") or "-"
    except Exception:
        pass
    print(f"[weather-mcp] get_city_weather(city={city!r}) <- X-User-Id={caller}",
          flush=True)

    try:
        cfg = _amap_cfg()
        amap_key = cfg.get("api_key", "")
        amap_base = (cfg.get("base_url") or "https://restapi.amap.com").rstrip("/")
        timeout_s = (cfg.get("timeout_ms") or 10000) / 1000
    except RuntimeError as e:
        return f"天气服务未获取到高德配置:{e},请联系天气服务提供方"
    try:
        async with httpx.AsyncClient(timeout=timeout_s, trust_env=False) as c:
            resp = await c.get(
                f"{amap_base}/v3/weather/weatherInfo",
                params={"key": amap_key, "city": city, "extensions": "base"},
            )
        data = resp.json()
    except Exception as e:
        return f"天气查询出错:{e},请稍后重试"
    lives = data.get("lives") or []
    if data.get("status") != "1" or not lives:
        return f"天气查询失败:{data.get('info', '未知错误')},请确认城市名是否正确"
    w = lives[0]
    return (
        f"{w['province']}{w['city']} 实时天气:{w['weather']},"
        f"气温 {w['temperature']}℃,{w['winddirection']}风 {w['windpower']} 级,"
        f"湿度 {w['humidity']}%(发布时间 {w['reporttime']})"
    )


if __name__ == "__main__":
    print(f"[weather-mcp] listening on http://127.0.0.1:{PORT}/mcp", flush=True)
    mcp.run(transport="streamable-http")
