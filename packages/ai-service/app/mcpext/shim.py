"""审批垫片:把第三方 MCP 写工具包成本地 HITL 工具。

设计(内外分治下的写操作闭环):**审批是本地职责,执行是远端职责**。
interrupt() 依赖 LangGraph 图进程内存与 checkpoint,无法跨进程传播,
所以第三方写工具不能直接暴露给模型——而是包一层本地工具:
先 interrupt 挂起图、前端渲染审批卡,用户批准后才真正发起 MCP 调用。
与 app/tools/team_member.py 的内部 HITL 写工具同一范式(审批语义、
resume 决策的 str/dict 双兼容都保持一致)。
"""
import json

from langchain_core.tools import StructuredTool
from langgraph.types import interrupt


def wrap_with_approval(mcp_tool, server_name: str) -> StructuredTool:
    """把一个 MCP 工具包装为"先审批后执行"的本地 StructuredTool。

    保留原工具的名称与 args_schema(模型侧无感),描述追加审批提示。
    无 args_schema 时抛异常——调用方(registry)fail-close 跳过该工具,
    防止审批要求被静默绕过。
    """
    if getattr(mcp_tool, "args_schema", None) is None:
        raise ValueError(f"MCP 工具 {mcp_tool.name} 缺少 args_schema,无法安全包装")

    async def _run(**kwargs):
        # [1] 挂起等待人工审批:value 带 server/工具名/参数明细供审批卡渲染
        decision = interrupt({
            "action": f"第三方写操作:{server_name}.{mcp_tool.name}",
            "detail": json.dumps(kwargs, ensure_ascii=False, indent=2, default=str),
            "server": server_name,
            "tool": mcp_tool.name,
            "args": kwargs,
        })
        # 决策兼容 str(旧,直接 "approve")与 dict(新交互式审批,{decision,...})
        approved = (
            decision == "approve"
            if isinstance(decision, str)
            else decision.get("decision") == "approve"
        )
        if not approved:
            return f"已拒绝对第三方工具 {server_name}.{mcp_tool.name} 的调用审批,未执行任何操作。"

        # EDIT:允许审批方用完整 arguments/args 对象替换模型原参数;非法修改不执行。
        final_kwargs = kwargs
        edited = False
        if isinstance(decision, dict):
            modified = decision.get("arguments", decision.get("args"))
            if modified is not None:
                if not isinstance(modified, dict):
                    return "审批参数修改必须是 JSON 对象,未执行任何操作。"
                final_kwargs = modified
                edited = True

        # [2] 审批通过:真正发起 MCP 调用(错误即文本,与全局工具契约一致)
        try:
            result = await mcp_tool.ainvoke(final_kwargs)
        except Exception as e:
            return f"审批已通过,但第三方工具调用出错:{e},请向用户说明情况"
        text = result if isinstance(result, str) else json.dumps(result, ensure_ascii=False, default=str)
        if edited:
            # 让模型知道人工修改后的权威参数,避免下一轮又按用户原话改回旧值。
            text += ("\n人工确认的最终参数:" + json.dumps(final_kwargs, ensure_ascii=False, default=str)
                     + "。请以此和工具实际返回结果为准,不要再调用写工具改回旧参数。")
        return text

    return StructuredTool(
        name=mcp_tool.name,
        description=(mcp_tool.description or "")
        + "\n注意:这是写操作,调用后需等待用户人工审批通过才会真正执行。",
        args_schema=mcp_tool.args_schema,
        coroutine=_run,
    )
