"""Agent 业务装配层(薄)。

仓库工具组、用户权限工具组与入口守门子图已随旧权限体系一并移除
(2026-08 权限重构:旧 roles/temp_permissions 体系废除),
Agent = 基础工具 + (有 embed 配置时)RAG 检索工具 + (配置了 env 时)
外部知识库/团队工具 + (配置了 MCP_SERVERS 时)第三方 MCP 工具(app/mcpext/,
内外分治:内部工具不走 MCP,第三方工具才走)。

运行框架在本包(app/agent/:模型客户端 / prompt / ReAct 循环 / SSE / 加工),
基础工具在 app/tools/;公开符号统一由 app/agent/__init__.py 再导出。
"""
from app.agent.client import build_chat
from app.agent.loop import make_agent
from app.tools import (
    BASE_TOOLS,
    build_internal_kb_tool,
    build_public_kb_tool,
    build_query_team_members_tool,
    build_rag_tool,
    build_team_member_tool,
)


async def build_agent(
    provider: dict,
    model: str,
    body: dict,
    *,
    user_id: str | None = None,
    embed_provider: dict | None = None,
    embed_model: str = "text-embedding-v3",
    checkpointer=None,
    guardrail_enabled: bool | None = None,
):
    """按来源与请求参数构建 ReAct Agent(带工具)。
    user_id + embed_provider 齐备时附加 RAG 检索工具(Agent 自主决定是否检索)。
    guardrail_enabled:守门子图已移除,该参数仅为兼容 eval 调用方保留,无效果。

    第二阶段:改用 make_agent 手写循环;想对比 prebuilt 行为时,
    把最后一行换回 create_react_agent(build_chat(...), tools) 即可。"""
    tools = list(BASE_TOOLS)
    if user_id and embed_provider and embed_provider.get("base_url"): # 如果有嵌入配置
        tools.append(build_rag_tool(user_id, embed_provider, embed_model)) # 添加 RAG 工具
    # 普通提问:不添加 RAG 工具
    # 双知识库系统:各自配置了 BASE_URL 才挂载(独立知识库挂进来,Agent 按问题场景自主选择)
    # - 内部知识库(Java rag-service):内部制度/项目文档/团队专属资料,按用户归属隔离
    import os
    if user_id and os.getenv("INTERNAL_KB_BASE_URL"):
        tools.append(build_internal_kb_tool(user_id))
    # - 公共知识库(Python RAG):公共共享资料,混合检索+Rerank 精排
    if user_id and os.getenv("PUBLIC_KB_BASE_URL"):
        tools.append(build_public_kb_tool(user_id))

    # HITL 写工具:配置了 NestJS 业务地址与内部密钥时挂载"调整团队成员职级"。
    # 该工具在内部 interrupt 挂起走人工审批,审批通过后调 NestJS users 接口落库。
    if user_id and os.getenv("NESTJS_SERVICE_BASE_URL") and os.getenv("NESTJS_SERVICE_KEY"):
        # 只读查询:查可见团队成员(供模型回答"我的团队成员/某部门成员")
        tools.append(build_query_team_members_tool(user_id))
        # 写操作:调整成员职级(人工审批后执行)
        tools.append(build_team_member_tool(user_id))

    # 第三方 MCP 工具(配置驱动,内外分治:以上内部工具不走 MCP)。
    # fail-soft:server 不可达仅降级少工具,不影响主链路;
    # 与内部工具重名者跳过,防 bind_tools schema 冲突(OpenAI 要求工具名唯一)。
    if user_id:
        import logging
        from app.mcpext import get_mcp_tools
        log = logging.getLogger(__name__)
        existing = {t.name for t in tools}
        mcp_tools = await get_mcp_tools(user_id, username=provider.get("username", ""))
        for tool in mcp_tools:
            if tool.name in existing:
                server = (getattr(tool, "metadata", None) or {}).get("mcp_server", "unknown")
                log.warning("内部工具与 MCP 工具重名,内部工具优先,跳过 %s.%s", server, tool.name)
                continue
            tools.append(tool)
            existing.add(tool.name)

    return make_agent(build_chat(provider, model, body), tools, checkpointer)


async def init_observability() -> None:
    """启动时装配观测体系:把 prompteng / contexteng 的实现注入 harness 裸钩子。

    harness 只定义注入点(模板加载器 / 装配观测器 / context 快照观测器),
    不 import 业务模块;这里完成接线并预热模板缓存(activate 的 DB 模板
    立即对主链路生效)。观测体系装配失败仅降级为无观测,不影响启动。"""
    import logging
    log = logging.getLogger(__name__)
    from app.contexteng import collector
    from app.agent.loop import set_context_observer
    from app.agent.prompts import set_prompt_observer, set_template_loader
    from app.prompteng import service as pe_service

    set_template_loader(pe_service.load_content)
    set_prompt_observer(pe_service.record_assembly)
    set_context_observer(collector.report_model_call)
    try:
        await pe_service.refresh_cache()
    except Exception:
        log.warning("prompt 模板缓存预热失败(降级为代码默认 prompt)", exc_info=True)
