"""MCP 工具观测与命名适配。

观测只记录脱敏、截断后的摘要并异步落库;完整参数/结果仍按原契约回模型。
任何观测失败都不得改变工具执行结果。
"""
import json
import logging
import re
import time

from langchain_core.tools import StructuredTool

from app.contexteng import collector

log = logging.getLogger(__name__)

_MAX_FIELD = 4000
_SECRET_KEY = re.compile(r"(?:api[_-]?key|secret|password|token|authorization|credential)", re.I)
_SECRET_TEXT = re.compile(r"(?i)\b(?:bearer\s+|sk-)[a-z0-9_-]{8,}")


def _clean_string(value: str) -> str:
    return _SECRET_TEXT.sub("[REDACTED]", value)


def _redact(value):
    if isinstance(value, dict):
        return {
            str(k): "[REDACTED]" if _SECRET_KEY.search(str(k)) else _redact(v)
            for k, v in value.items()
        }
    if isinstance(value, list):
        return [_redact(v) for v in value]
    if isinstance(value, tuple):
        return [_redact(v) for v in value]
    if isinstance(value, str):
        return _clean_string(value)
    return value


def _json_text(value) -> str:
    try:
        text = json.dumps(_redact(value), ensure_ascii=False, default=str)
    except Exception:
        text = str(value)
    return text[:_MAX_FIELD]


def _result_text(result) -> str:
    if isinstance(result, str):
        return _clean_string(result)[:_MAX_FIELD]
    if hasattr(result, "content"):
        return _result_text(result.content)
    return _json_text(result)


def _metadata(tool, server_name: str) -> dict:
    return {**(getattr(tool, "metadata", None) or {}), "mcp_server": server_name}


def wrap_with_observability(mcp_tool, server_name: str) -> StructuredTool:
    """包装实际工具调用,记录 Request ID、耗时和脱敏摘要。

    包在审批垫片外侧时,interrupt 尚未真正调用远端,不产生 success 审计;
    恢复并批准后才记录真实 MCP 执行耗时。
    """
    if getattr(mcp_tool, "args_schema", None) is None:
        log.warning("MCP 工具 %s.%s 缺少 args_schema,保留原对象且不接观测", server_name, mcp_tool.name)
        return mcp_tool

    async def _run(**kwargs):
        started = time.perf_counter()
        event = {
            "server_name": server_name,
            "tool_name": mcp_tool.name,
            "args_json": _json_text(kwargs),
        }
        try:
            result = await mcp_tool.ainvoke(kwargs)
        except Exception as e:
            event.update(
                status="error",
                error_message=_clean_string(str(e))[:_MAX_FIELD],
                latency_ms=int((time.perf_counter() - started) * 1000),
            )
            collector.report_tool_call(event)
            raise
        event.update(
            status="success",
            result_text=_result_text(result),
            latency_ms=int((time.perf_counter() - started) * 1000),
        )
        collector.report_tool_call(event)
        return result

    return StructuredTool(
        name=mcp_tool.name,
        description=mcp_tool.description or "",
        args_schema=mcp_tool.args_schema,
        coroutine=_run,
        metadata=_metadata(mcp_tool, server_name),
    )


def rename_tool(mcp_tool, name: str) -> StructuredTool:
    """冲突时给工具一个 OpenAI 合法别名,执行仍委托原工具。"""
    if getattr(mcp_tool, "args_schema", None) is None:
        raise ValueError(f"工具 {mcp_tool.name} 缺少 args_schema,无法安全改名")

    async def _run(**kwargs):
        return await mcp_tool.ainvoke(kwargs)

    return StructuredTool(
        name=name,
        description=mcp_tool.description or "",
        args_schema=mcp_tool.args_schema,
        coroutine=_run,
        metadata=getattr(mcp_tool, "metadata", None) or {},
    )
