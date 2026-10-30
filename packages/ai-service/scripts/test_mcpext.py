"""mcpext 冒烟测试:本地 FastMCP server 验证注册表全链路。

覆盖:
1. 工具发现(tools/list → LangChain 工具列表)
2. 只读工具真实调用 + X-User-Id 身份头到达 server
3. require_approval 写工具被包成审批垫片(不执行 interrupt,只验证包装形态)
4. 死 server fail-soft(不抛异常,只跳过)

运行:cd ai-service && .venv/Scripts/python scripts/test_mcpext.py
"""
import asyncio
import json
import os
import sys
import threading
import time

import httpx

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

PORT = 27145

# ---------- 本地 MCP server(daemon 线程,uvicorn 独立事件循环) ----------
from mcp.server.fastmcp import Context, FastMCP

mcp_server = FastMCP("mcpext-smoke", host="127.0.0.1", port=PORT,
                     streamable_http_path="/mcp")
_captured: dict = {}


@mcp_server.tool()
def add(a: int, b: int, ctx: Context) -> int:
    """两数相加(测试只读工具)。"""
    try:
        req = ctx.request_context.request  # streamable-http 下为 starlette Request
        _captured["x-user-id"] = req.headers.get("x-user-id")
    except Exception as e:
        _captured["error"] = repr(e)
    return a + b


@mcp_server.tool()
def delete_record(record_id: str) -> str:
    """删除记录(测试写工具,应被审批垫片包装)。"""
    return f"deleted {record_id}"


def _start_server():
    mcp_server.run(transport="streamable-http")


# ---------- 测试 ----------
os.environ["MCP_SERVERS"] = json.dumps([
    {
        "name": "smoke",
        "url": f"http://127.0.0.1:{PORT}/mcp",
        "require_approval": ["delete_record"],
    },
    {"name": "dead", "url": "http://127.0.0.1:9/mcp"},  # 死 server:fail-soft
])

from app.mcpext import get_mcp_tools, reset_caches  # noqa: E402


async def main():
    reset_caches()

    # 1. 工具发现(含死 server fail-soft:整个过程不得抛异常)
    tools = await get_mcp_tools("user-123", "eric")
    names = {t.name for t in tools}
    assert "add" in names, f"工具发现失败: {names}"
    assert "delete_record" in names, f"写工具缺失: {names}"
    print(f"1. 工具发现 OK:{sorted(names)}(死 server 已静默跳过)")

    # 2. 只读工具真实调用 + 身份头到达
    add_tool = next(t for t in tools if t.name == "add")
    result = await add_tool.ainvoke({"a": 2, "b": 3})
    assert "5" in str(result), f"调用结果异常: {result}"
    assert _captured.get("x-user-id") == "user-123", \
        f"身份头未到达 server: {_captured}"
    print(f"2. 工具调用 OK:add(2,3)={result};server 收到 X-User-Id={_captured['x-user-id']}")

    # 3. 写工具被包成审批垫片(描述带审批提示;不在图内执行,interrupt 无法测试)
    del_tool = next(t for t in tools if t.name == "delete_record")
    assert "人工审批" in del_tool.description, f"垫片描述缺失: {del_tool.description}"
    assert del_tool.args_schema is not None, "垫片丢失 args_schema"
    print(f"3. 审批垫片 OK:{del_tool.name} 描述已含审批提示,schema 保留")

    # 4. TTL 缓存:第二次拉取走缓存(同一对象)
    tools2 = await get_mcp_tools("user-123", "eric")
    assert any(t is add_tool for t in tools2), "TTL 缓存未生效"
    print("4. TTL 缓存 OK(60s 内二次拉取命中)")

    # 5. 审批垫片全链路:真实 LangGraph interrupt → 拒绝/批准两条路径
    from langchain_core.messages import AIMessage
    from langgraph.checkpoint.memory import MemorySaver
    from langgraph.graph import END, START, MessagesState, StateGraph
    from langgraph.prebuilt import ToolNode
    from langgraph.types import Command

    g = StateGraph(MessagesState)
    g.add_node("tools", ToolNode([del_tool]))
    g.add_edge(START, "tools")
    g.add_edge("tools", END)
    graph = g.compile(checkpointer=MemorySaver())
    ai = AIMessage(content="", tool_calls=[
        {"name": "delete_record", "args": {"record_id": "r1"}, "id": "call_1"}])

    # 5a. 调用即挂起(审批卡)
    cfg = {"configurable": {"thread_id": "t-reject"}}
    await graph.ainvoke({"messages": [ai]}, cfg)
    state = await graph.aget_state(cfg)
    assert state.next, "垫片未挂起(interrupt 未触发)"
    print("5a. interrupt 挂起 OK(图停在审批点)")

    # 5b. 拒绝:远端工具不得执行
    out = await graph.ainvoke(Command(resume="reject"), cfg)
    content = str(out["messages"][-1].content)
    assert "已拒绝" in content and "deleted" not in content, f"拒绝路径异常: {content}"
    print("5b. 审批拒绝 OK(远端工具未执行,返回取消文案)")

    # 5c. 批准:真正发起 MCP 调用
    cfg2 = {"configurable": {"thread_id": "t-approve"}}
    await graph.ainvoke({"messages": [ai]}, cfg2)
    out = await graph.ainvoke(Command(resume="approve"), cfg2)
    content = str(out["messages"][-1].content)
    assert "deleted r1" in content, f"批准路径异常: {content}"
    print(f"5c. 审批批准 OK(远端真实执行,返回: {content})")

    # 5d. EDIT:批准的最终参数替换模型原参数,并回显给模型防止改回旧值
    cfg3 = {"configurable": {"thread_id": "t-edit"}}
    await graph.ainvoke({"messages": [ai]}, cfg3)
    out = await graph.ainvoke(Command(resume={
        "decision": "approve", "arguments": {"record_id": "edited-r3"}}), cfg3)
    content = str(out["messages"][-1].content)
    assert "deleted edited-r3" in content and "人工确认的最终参数" in content, f"EDIT 路径异常: {content}"
    print("5d. 审批 EDIT OK(远端收到修改后的参数,最终参数已回显)")

    print("\n全部通过 ✅")


if __name__ == "__main__":
    # Windows 控制台默认 GBK,与 eval CLI 一样强制 UTF-8,避免最后成功标记导致假失败
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    t = threading.Thread(target=_start_server, daemon=True)
    t.start()
    # 等 server 就绪
    for _ in range(50):
        try:
            httpx.get(f"http://127.0.0.1:{PORT}/mcp", timeout=0.5)
            break
        except Exception:
            time.sleep(0.2)
    asyncio.run(main())
