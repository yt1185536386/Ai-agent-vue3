"""
AI 服务层(FastAPI + LangChain Agent + 会话持久化 + RAG)。

职责:
- 模型调用(OpenAI 兼容,转发到外部来源)
- Agent 编排(工具调用循环)
- 参数加工(时间注入/联网搜索/思考模式剔除)
- 会话与消息持久化(SQLite)
- 文档上传 + 分块 + Embedding + 简单相似度检索

文件按「一次请求的执行顺序」排列,自上而下读 = 请求的完整生命周期:

    [启动] lifespan(建 HTTP 客户端/建表/加载模型来源/装配观测)
       ↓
    [入口] chat_completions(鉴权 → 选模型来源 → 智能路由 → 预处理 → 分流)
       ├─ 路由到 Agent 链: run_agent
       │     ├─ _fork_for_regenerate   regenerate 时间旅行分叉
       │     ├─ run_agent_stream       流式 ReAct 循环(agent 包)
       │     ├─ run_agent_non_stream   非流式 ReAct 循环(agent 包)
       │     └─ persist_*              双轨落库(persistence 包)
       └─ 路由到普通链: forward_upstream
             └─ build_chat             纯模型调用(agent 包)

    智能路由(agent/router.py):每次请求只执行一条链路。auto 模式下
    L0 规则 / L1 小模型分类决定链路,用户可强制 normal/agent,
    全局 ROUTE_MODE 环境变量支持一键回滚;决策经 SSE route 事件 /
    响应 route 字段返回前端,并随请求体(_route)由 Java 网关落 invoke_logs。

    [旁路] /v1/conversations* 会话 CRUD → /v1/documents* 文档与 RAG → /v1/asr* 语音
"""
import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from dotenv import load_dotenv
from fastapi import (
    Depends, FastAPI, File, Header, HTTPException, Query, Request, UploadFile,
)
from fastapi.responses import JSONResponse, StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from langgraph.types import Command

from app.agent import (
    RouteDecision,
    build_agent,
    build_chat,
    completion_payload,
    get_checkpointer,
    init_observability,
    mark_content_format,
    preprocess,
    resolve_route,
    run_agent_non_stream,
    run_agent_stream,
    sse_event as sse_event_bytes,
    to_lc_message,
    trim_history,
)
from app.core.db import (
    count_messages,
    create_conv, create_rag_tables, create_tables, delete_conv,
    get_rag_session, get_session, init_db, init_rag_db,
    insert_message, list_user_convs,
    rag_session_factory, set_storage,
    serialize_conv, serialize_msg, sessionmaker,
)
from app.core.deps import require_service_key
from app.providers.registry import PROVIDERS, get_provider, refresh_providers
from app.persistence import approval as approval_store
from app.persistence.display import (
    get_owned_conv, load_display_history,
    persist_assistant_message, persist_user_message, truncate_display,
)
from app.rag.engine import (
    chunk_class, document_class, emb_value,
    embed_texts, ingest_document, search_chunks,
)

# 注册 pe_*/cx_* 表到 Base.metadata(create_tables 建表用)
import app.prompteng.models  # noqa: F401
import app.contexteng.models  # noqa: F401
from app.prompteng.api import router as pe_router
from app.contexteng.api import router as cx_router
from app.contexteng.api import report_router as cx_report_router
from app.contexteng import collector as cx_collector

load_dotenv(Path(__file__).resolve().parent.parent / ".env")

log = logging.getLogger(__name__)

# root logger 默认 WARNING,不显式开启的话 INFO 级日志(控制台和落库)全被吞掉
logging.basicConfig(level=logging.INFO,
                    format="%(asctime)s %(levelname)s %(name)s - %(message)s")

# MySQL 运行日志(写入 log_ai_service 表):DATABASE_URL 非 MySQL 时自动跳过,失败静默降级
from app.dblog import attach_mysql_logging  # noqa: E402

attach_mysql_logging()

# 模型来源统一以 model-gateway internal 渠道接口为准(GET /v1/channels,
# 读收口后不再直读网关库,见 app/providers/registry.py),
# PROVIDERS 为进程内缓存(15s TTL,原地刷新),环境变量仅作接口失败时的兜底

# NestJS 网关调用 AI 服务时的内部鉴权密钥
NESTJS_SERVICE_KEY = os.getenv("NESTJS_SERVICE_KEY")


# ============================================================
# [启动] 进程启动时执行一次,之后才是任何请求
# ============================================================


def _validate_service_key() -> None:
    """启动时校验内部服务密钥强度。

    NESTJS_SERVICE_KEY 是全链路服务间唯一凭证,弱值/占位符 = 任意用户身份
    可伪造(用户身份仅靠 X-User-Id 头自报)。缺失或已知占位符时:
    生产(APP_ENV=production)直接拒绝启动,开发环境打印警告放行。"""
    key = os.getenv("NESTJS_SERVICE_KEY", "")
    placeholders = {"", "generate-a-random-secret-here",
                    "internal-service-key-between-nestjs-and-ai-service"}
    prod = os.getenv("APP_ENV", "").strip().lower() == "production"
    if key in placeholders:
        msg = ("NESTJS_SERVICE_KEY 未配置或仍是示例占位符,"
               "请生成 ≥32 字符随机密钥(如 openssl rand -hex 32)")
        if prod:
            raise RuntimeError(msg)
        log.warning("%s(开发环境放行,生产将拒绝启动)", msg)
    elif len(key) < 32:
        log.warning("NESTJS_SERVICE_KEY 长度不足 32 字符,建议更换为高强度随机值")


@asynccontextmanager
async def lifespan(app: FastAPI):
    _validate_service_key()
    app.state.http = httpx.AsyncClient(timeout=httpx.Timeout(300.0, connect=15.0))
    init_db(os.getenv("DATABASE_URL", "sqlite+aiosqlite:///./ai_service.db"))
    await create_tables()
    # RAG 向量存储:postgres(默认)→ PG ai_rag 库(pgvector);PG 不可达不阻断启动,
    # 检索工具届时返回可读错误(与"error as text"哲学一致),PG 恢复后无需重启
    _rag_storage = os.getenv("RAG_STORAGE", "postgres").strip().lower()
    set_storage(_rag_storage)
    if _rag_storage == "postgres":
        init_rag_db(os.getenv("RAG_DATABASE_URL",
                              "postgresql+asyncpg://rag:rag@localhost:5433/ai_rag"))
        try:
            await create_rag_tables()
            log.info("RAG 向量库(PG ai_rag)就绪")
        except Exception as e:
            log.warning("RAG 向量库(PG)初始化失败,检索暂不可用:%s", e)
    else:
        log.warning("RAG_STORAGE=mysql:使用旧 JSON 全表扫描路径(仅回滚用)")
    # 启动即从 channels 表加载模型来源(失败则保留环境变量兜底,运行期靠 TTL 自愈)
    await refresh_providers(force=True)
    # 装配观测体系:harness 裸钩子 ← prompteng/contexteng 实现,并预热模板缓存
    await init_observability()
    # 文件上传目录
    os.makedirs(os.getenv("UPLOAD_DIR", "./uploads"), exist_ok=True)
    yield
    await app.state.http.aclose()


app = FastAPI(title="AI Service", lifespan=lifespan)
app.include_router(pe_router)   # /v1/pe/*  Prompt 工程
app.include_router(cx_router)   # /v1/cx/*  Context 工程
app.include_router(cx_report_router)  # /v1/cx/metrics/report(服务密钥鉴权,eval 上报)


# ============================================================
# [通用] 两条分支共用的错误格式与运维端点
# ============================================================


def openai_error(message: str, status: int) -> JSONResponse:
    """统一 OpenAI 兼容错误格式(前端 SDK 只解析 error 字段)"""
    return JSONResponse(
        status_code=status,
        content={"error": {"message": message, "type": "ai_service_error", "param": None, "code": None}},
    )


def current_user_id(x_user_id: str | None = Header(default=None)) -> str:
    """保留旧依赖名但仅用于 /health 等公开端点;受保护端点统一用 require_service_key。"""
    return x_user_id or "default"


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "providers": list(PROVIDERS)}


# ============================================================
# [入口] 聊天补全:所有聊天请求的唯一入口
#        读头 → 鉴权 → 选来源 → 智能路由 → 预处理 → 分流
# ============================================================


@app.post("/v1/chat/completions")
async def chat_completions(
    request: Request,
    x_provider: str = Header(default="company"),
    x_username: str = Header(default=""),
    x_request_id: str | None = Header(default=None),
    user_id: str = Depends(require_service_key),
):
    provider = await get_provider(x_provider) # 获取模型来源(channels 表为准)
    if not provider:
        return openai_error(f"未知的模型来源: {x_provider}", 400)
    # 每次请求拷贝一份并注入用户身份:build_chat/embed_texts 会把它
    # 经 X-User-Id / X-Username 头透传给 Java 模型网关作用户维度限流/计量;
    # request_id 同样透传,让 NestJS → ai-service → Java 全链路日志可按 ID 关联
    provider = {**provider, "user_id": user_id, "username": x_username,
                "request_id": x_request_id}

    body = await request.json() # 解析请求体
    if body.get("conversation_id") and not body.get("resume"):
        # 普通链/Agent 链的新消息都会使旧审批失效,不能只覆盖 Agent 分支。
        await approval_store.expire_pending(body["conversation_id"], user_id)
    # 智能路由:每次请求只执行一条链路(normal 直答 / agent 工具链)。
    # 在 preprocess 之前决策(读用户原始消息);决策结果随 SSE route 事件 /
    # 响应 route 字段返回前端,并经 build_chat 的 _route 字段由 Java 网关落 invoke_logs
    decision = await resolve_route(body, provider)
    body.pop("route_mode", None) # 内部字段,不进入模型调用
    provider = {**provider, "_route": decision.to_dict()}
    # 观测上下文绑定:工具调用/钩子回调经 contextvar 读取 user_id 与会话 ID
    cx_collector.bind_request_context(
        user_id, body.get("conversation_id") or "", x_request_id or "")
    # RAG 已工具化(第一阶段 1.2):不再强制检索注入,
    # 由 Agent 通过 search_docs 工具自主决定是否检索用户文档
    body = preprocess(body, provider) # 预处理请求体

    if decision.chain == "agent": # 路由决策:Agent 工具链(含用户强制指定)
        return await run_agent(request, provider, body, user_id, decision)

    return await forward_upstream(request, provider, body, user_id, decision) # 普通直答链


def _message_text(m) -> str:
    """提取 LC 消息的纯文本(content 为列表时拼 text block)。
    Agent 与直答两条分支落库前都要用它,故放在两分支之前。"""
    if isinstance(m.content, str):
        return m.content
    return "".join(
        b.get("text", "") for b in m.content if isinstance(b, dict)
    )


# ============================================================
# [分支一] 服务端 Agent:ReAct 循环 + HITL + regenerate 分叉
# ============================================================


async def run_agent(
    request: Request, provider: dict, body: dict, user_id: str,
    decision: RouteDecision | None = None,
):
    """服务端 Agent:ReAct 循环(决策 → 工具 → 最终回答),OpenAI 兼容输出。
    Agent 路径强制关闭来源自带的 enable_search:联网检索应由显式工具完成,
    否则模型会绕过工具直接用内置搜索回答,工具调用形同虚设。

    会话持久化(所有权收敛):checkpoint 是推理轨道唯一权威,messages 表是
    展示轨道唯一权威,两端写入都在服务端完成。前端只发本轮新消息;
    无 conversation_id 为 adhoc 模式(不落库,eval/冒烟用)。

    智能路由:前端统一只发本轮新消息,历史上下文由服务端提供(checkpoint
    或展示轨道回填),auto 模式切链不丢上下文。路由决策经 SSE route 事件
    先行下发,并随助手消息 flags 落展示轨道(刷新后徽章仍在)。

    HITL(人机回环):
    - conversation_id 作为 LangGraph thread_id,断点状态存 PG ai_checkpoints;
    - body.resume.decision 存在时,不读 messages,从断点恢复执行
      (前端审批卡片点「批准/拒绝」后走的分支);
    - body.regenerate.keep 存在时,checkpoint 时间旅行分叉重跑。"""

    ### 预处理请求体-----------------------
    body.pop("enable_search", None) # 关闭来源自带的 enable_search
    model = body.get("model", "")  # 获取模型名称
    embed_provider = PROVIDERS.get(os.getenv("EMBED_PROVIDER", "bailian")) # 获取嵌入模型来源
    if embed_provider:
        # 与 chat 来源一样注入用户身份,透传给 Java 模型网关做计量
        embed_provider = {**embed_provider,
                          "user_id": provider.get("user_id", ""),
                          "username": provider.get("username", "")}

    # 构建 Agent-----------------------
    agent = await build_agent(
        provider, # 模型来源
        model, # 模型名称
        body, # 请求体
        user_id=user_id, # 用户 ID
        embed_provider=embed_provider, # 嵌入模型来源
        embed_model=os.getenv("EMBED_MODEL", "text-embedding-v3"), # 嵌入模型名称
        checkpointer=await get_checkpointer(), # 状态检查点
    )

    conv_id = body.get("conversation_id") # 会话 id;缺失 = adhoc 模式(不落库)
    thread_id = conv_id or f"adhoc-{os.urandom(8).hex()}" # 确定档案编号,这次对话用哪个档案夹？
    config = {"configurable": {"thread_id": thread_id}, # 把编号装进 LangGraph 要求的格式
              # 迭代上限(superstep 数):每轮工具调用占 2 步(agent→tools),
              # 防模型陷入工具循环把全量历史反复重发、烧穿 token 预算
              "recursion_limit": int(os.getenv("AGENT_RECURSION_LIMIT", "20"))}
    resume_payload = body.get("resume") or {}
    resume_decision = resume_payload.get("decision") # 判断这次请求是不是"审批恢复"
    if resume_decision and not body.get("stream"):
        return openai_error("审批恢复只支持流式请求(stream=true)", 400)
    claimed_ids: list[str] = []
    if resume_decision:
        async with sessionmaker()() as s:
            if not await get_owned_conv(s, conv_id, user_id):
                return openai_error("会话不存在", 404)
        # 恢复:把审批决策发给每个挂起的 interrupt(多个并行写工具时逐个送达)
        state = await agent.aget_state(config) # 获取状态
        pending_interrupts = [
            intr
            for task in (state.tasks or [])
            for intr in (task.interrupts or [])
        ]
        if not pending_interrupts:
            return openai_error("没有待审批的操作(断点不存在或已完成)", 400)
        try:
            # checkpoint 定位图断点,审批表以 interrupt.id 原子认领,阻断并发/重复恢复执行。
            claimed_ids = await approval_store.claim_for_resume(
                pending_interrupts, resume_payload, conv_id, user_id,
                provider.get("request_id", ""))
        except approval_store.ApprovalConflict as e:
            return openai_error(str(e), 409)
        ids = [intr.id for intr in pending_interrupts]
        # 审批恢复:不读 messages,拿钥匙开柜,从断点继续执行
        # 当 resume 是 dict 时,把整个 dict 作为 resume 值(支持交互式审批传 jobLevelId/reason);
        # 只有字符串 decision 时保持旧行为(单值 resume)
        resume_value = resume_payload if isinstance(resume_payload, dict) else resume_decision
        graph_input = Command(resume={i: resume_value for i in ids})
    else:
        incoming = [to_lc_message(m) for m in body.get("messages", [])] # 转换为 LC 格式
        # 时间/仓库规则的系统提示由 agent_node 调用模型时现注入,
        # 请求体里的系统消息不入图(避免在 checkpoint 里过期、逐轮累加)
        incoming = [m for m in incoming if m.type != "system"] # 过滤掉系统消息
        regen = body.get("regenerate") or None
        state_msgs = None   # checkpoint 历史(守门分类上下文用)
        new_msgs = incoming # 本轮真正的新消息(守门判定用;不含回填历史)

        if not conv_id:
            # adhoc 模式:不落库、不回填、不支持 regenerate(每次新 thread)
            graph_input = {"messages": incoming}
        else:
            async with sessionmaker()() as s:
                if not await get_owned_conv(s, conv_id, user_id):
                    return openai_error("会话不存在", 404)

                if regen:
                    try:
                        config = await _fork_for_regenerate(
                            agent, config, int(regen.get("keep", 0)))
                    except ValueError as e:
                        return openai_error(str(e), 400)
                    new_msgs = []
                    graph_input = {"messages": []}
                else:
                    state = await agent.aget_state(config) # 获取状态
                    state_msgs = (state.values or {}).get("messages") or None
                    # 双轨一致性守卫(智能路由):普通链轮次与普通链 regenerate
                    # 不写 checkpoint,混合链路会话两轨会出现条数差。展示轨道是
                    # 唯一权威:条数不一致即重建推理轨道(删 thread,走下方
                    # 一次性回填),auto 模式切链/重新生成后记忆不串
                    if state_msgs:
                        ckpt_humans = sum(
                            1 for m in state_msgs
                            if getattr(m, "type", "") == "human")
                        display_users = await count_messages(s, conv_id, role="user")
                        if display_users != ckpt_humans:
                            await _reset_checkpoint(conv_id)
                            state_msgs = None
                    # 老客户端守卫:checkpoint 已有历史时只认最后一条 human,
                    # 防止旧前端全量重发造成重复累加
                    if state_msgs and len(incoming) > 1:
                        incoming = incoming[-1:]
                        new_msgs = incoming
                    if not state_msgs:
                        # 老会话/切链一次性回填:先取展示轨道投影再拼本轮新消息,
                        # 之后 checkpoint 接管。(先取后落库:当前消息尚未入库,
                        # 不会在回填里重复出现)
                        incoming = await load_display_history(s, conv_id) + incoming
                    # 本轮新消息进图前落展示轨道(图失败/终止用户消息不丢)
                    if new_msgs and new_msgs[-1].type == "human":
                        await persist_user_message(
                            conv_id, _message_text(new_msgs[-1]),
                            body.get("attachments"))
                    graph_input = {"messages": incoming}

        # 入口守门子图已随旧权限体系移除(2026-08 权限重构);
        # 审批恢复(Command resume)从断点继续、regenerate 从分叉 checkpoint 继续,
        # 落库由 collector 统一接管,无中间态特例

    try:
        # 路由决策元数据:随 SSE route 事件 / 响应 route 字段下发,
        # 并随助手消息 flags 落展示轨道(刷新后徽章仍在;空文案轮次不带,
        # 避免纯审批卡片轮次落出空气泡)
        route_meta = decision.to_dict() if decision else None

        def _route_flags(has_text: bool) -> dict:
            if route_meta and has_text:
                return {"route": route_meta}
            return {}

        if body.get("stream"):  # 如果请求流式输出
            collector = {"text": ""} # 已发 token 累积,流结束落助手消息用

            async def event_stream(): # 异步事件流函数
                if route_meta:
                    # 路由决策先行通知前端(实际链路徽章)
                    yield sse_event_bytes("route", route_meta)
                aborted = False
                try:
                    async for chunk in run_agent_stream(
                            agent, graph_input, model, config, collector): # 异步流
                        # 前端终止(断开连接)时停止生成,避免空跑烧 token
                        if await request.is_disconnected(): # 如果前端已断开连接
                            aborted = True
                            break # 退出循环
                        yield chunk # 发送当前 chunk
                except Exception as e:
                    await approval_store.finish(claimed_ids, "FAILED", str(e))
                    if conv_id:
                        await persist_assistant_message(
                            conv_id, collector["text"],
                            {"error": True, **_route_flags(bool(collector["text"]))})
                    raise
                if conv_id:
                    if claimed_ids:
                        final_status = ("CANCELLED" if aborted else
                                        "FAILED" if collector.get("error") else
                                        "SUCCEEDED" if resume_decision == "approve" else "REJECTED")
                        await approval_store.finish(claimed_ids, final_status, collector["text"])
                    try:
                        # 普通中断登记 PENDING;恢复后再次 interrupt 则登记下一批审批。
                        await approval_store.sync_state(
                            agent, config, conv_id, user_id, provider.get("request_id", ""))
                    except Exception:
                        log.exception("同步 HITL 审批状态失败 conv=%s", conv_id)
                    if aborted:
                        await persist_assistant_message(
                            conv_id, collector["text"],
                            {"aborted": True, **_route_flags(bool(collector["text"]))})
                    else:
                        await persist_assistant_message(
                            conv_id, collector["text"], _route_flags(bool(collector["text"])))

            return StreamingResponse(
                event_stream(),
                media_type="text/event-stream",
                headers={"Cache-Control": "no-cache", "Connection": "keep-alive"},
            )
        if resume_decision:
            return openai_error("审批恢复只支持流式请求(stream=true)", 400)
        payload = await run_agent_non_stream(agent, graph_input["messages"], model, config)
        if route_meta:
            payload["route"] = route_meta
        if conv_id:
            text = payload["choices"][0]["message"].get("content", "")
            try:
                await approval_store.sync_state(
                    agent, config, conv_id, user_id, provider.get("request_id", ""))
            except Exception:
                log.exception("同步非流式 HITL 审批状态失败 conv=%s", conv_id)
            await persist_assistant_message(conv_id, text, _route_flags(bool(text)))
        return JSONResponse(content=payload)
    except Exception as e:
        await approval_store.finish(claimed_ids, "FAILED", str(e))
        return openai_error(f"Agent 执行失败 [{provider['name']}/{model}]: {e}", 502)


async def _reset_checkpoint(conv_id: str) -> None:
    """删除会话的推理轨道(双轨分叉时以展示轨道为唯一权威重建)。
    fail-soft:删除失败只影响下一次回填时机,不影响本轮执行。"""
    try:
        checkpointer = await get_checkpointer()
        await checkpointer.adelete_thread(conv_id)
    except Exception:
        log.exception("清理 checkpoint 失败 conv=%s(下次一致性守卫重试)", conv_id)


async def _fork_for_regenerate(agent, config: dict, keep: int) -> dict:
    """regenerate:checkpoint 时间旅行分叉 + 展示轨道截断(由 run_agent 调用)。

    keep = 前端 splice(index) 保留的展示消息条数。定位规则:
    截断后剩余 user 消息条数 N → 在 checkpoint 历史(新→旧)中找
    "human 总数 == N 且末尾为 human"的最近快照,用其 checkpoint_id 分叉;
    空输入 {"messages": []} 从该点重跑 agent 节点,精确复刻
    旧版"尾部为空重跑"语义——且真正回到该时点(旧版 checkpoint 仍含
    被删轮次,模型仍记得它们,是隐性 bug)。

    顺序:先定位再截断——定位失败(老历史两轨条数不一致)展示轨道不动;
    截断失败抛异常,图未分叉,两轨不分叉。"""
    conv_id = config["configurable"]["thread_id"]
    async with sessionmaker()() as s:
        n_human = await count_messages(s, conv_id, role="user", before_position=keep)
    target = None
    async for snap in agent.aget_state_history(config):
        msgs = (snap.values or {}).get("messages") or []
        n = sum(1 for m in msgs if getattr(m, "type", "") == "human")
        if n != n_human:
            continue
        if n_human > 0 and (not msgs or getattr(msgs[-1], "type", "") != "human"):
            continue
        target = snap.config["configurable"]["checkpoint_id"]
        break
    if not target:
        raise ValueError("无法定位重新生成的断点(会话历史过久或已被修改)")
    await truncate_display(conv_id, keep)
    # 分叉后的新 config 要带上迭代上限,否则 regenerate 路径失去防循环保护
    return {"configurable": {"thread_id": conv_id, "checkpoint_id": target},
            "recursion_limit": config.get("recursion_limit", 20)}


# ============================================================
# [分支二] 普通直答链:路由选定的纯模型调用路径
# ============================================================


async def forward_upstream(
    request: Request, provider: dict, body: dict, user_id: str,
    decision: RouteDecision | None = None,
):
    """普通直答链(build_chat 纯模型调用),输出统一 SSE 事件流。

    推理上下文(智能路由统一契约):前端只发本轮新消息,历史上下文由
    服务端展示轨道提供 —— 与 Agent 链共用同一份会话记忆,auto 模式
    切链不丢上下文;兼容旧客户端全量重发契约(消息数 > 1 时按原样使用)。
    展示轨道落库与 Agent 路径同规则:用户消息进调用前落、助手消息流后落。
    regenerate 无 checkpoint 可分叉:截断展示轨道 + 重建 checkpoint
    (防两轨分叉),推理上下文由服务端历史重载。"""
    model = body.get("model", "")
    conv_id = body.get("conversation_id")
    regen = body.get("regenerate") or None
    route_meta = decision.to_dict() if decision else None

    if conv_id:
        async with sessionmaker()() as s:
            if not await get_owned_conv(s, conv_id, user_id):
                return openai_error("会话不存在", 404)

    if regen and conv_id:
        # 重新生成(普通链):截断展示轨道后从服务端历史重跑;
        # 若两轨曾混跑,旧 checkpoint 会与新展示轨道分叉,直接重建,
        # 下一轮 Agent 轮由一致性守卫从展示轨道回填
        await truncate_display(conv_id, int(regen.get("keep", 0)))
        await _reset_checkpoint(conv_id)
        async with sessionmaker()() as s:
            messages = await load_display_history(s, conv_id)
        if not messages:
            return openai_error("没有可重新生成的历史消息", 400)
    else:
        messages = [to_lc_message(m) for m in body.get("messages", [])]
        if (conv_id and messages and len(messages) == 1
                and messages[-1].type == "human"):
            # 单消息契约:先取服务端历史投影再拼当前消息
            # (先取后落库,当前消息不会在历史里重复出现)
            async with sessionmaker()() as s:
                history = await load_display_history(s, conv_id)
            if history:
                messages = history + messages
        if conv_id and messages and messages[-1].type == "human":
            await persist_user_message(
                conv_id, _message_text(messages[-1]), body.get("attachments"))
    # 普通链与 Agent 链共用历史预算:长会话/大附件不再全量重放
    # (附件文本烘焙在历史消息里,曾是普通链最大的 token 黑洞)
    messages = trim_history(messages)
    chat = build_chat(provider, model, body)

    def _route_flags(has_text: bool) -> dict:
        if route_meta and has_text:
            return {"route": route_meta}
        return {}

    if body.get("stream"):
        async def event_stream():
            if route_meta:
                # 路由决策先行通知前端(实际链路徽章)
                yield sse_event_bytes("route", route_meta)
            collected = ""
            aborted = False
            try:
                async for chunk in chat.astream(messages):
                    # 前端终止(断开连接)时停止生成,避免空跑烧 token
                    if await request.is_disconnected():
                        aborted = True
                        break
                    # 3.3 思考过程流式透传(直答路径)
                    reasoning = getattr(chunk, "additional_kwargs", {}).get("reasoning_content")
                    if reasoning:
                        yield sse_event_bytes("reasoning", {"content": reasoning})
                    content = chunk.content
                    if isinstance(content, str) and content:
                        collected += content
                        yield sse_event_bytes("token", {"content": content})
                    elif isinstance(content, list):
                        for block in content:
                            if block.get("type") == "text":
                                collected += block.get("text", "")
                                yield sse_event_bytes("token", {"content": block.get("text", "")})
            except Exception as e:
                if conv_id:
                    await persist_assistant_message(
                        conv_id, collected or f"请求失败:{e}",
                        {"error": True, **_route_flags(bool(collected))})
                yield sse_event_bytes("error", {"message": str(e)})
            else:
                if conv_id:
                    if aborted:
                        await persist_assistant_message(
                            conv_id, collected,
                            {"aborted": True, **_route_flags(bool(collected))})
                    else:
                        await persist_assistant_message(
                            conv_id, collected, _route_flags(bool(collected)))
            yield sse_event_bytes("done", {})
            yield b"data: [DONE]\n\n"
        return StreamingResponse(
            event_stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "Connection": "keep-alive"},
        )

    try:
        resp = await chat.ainvoke(messages)
        answer = resp.content if isinstance(resp.content, str) else "".join(
            b.get("text", "") for b in resp.content if isinstance(b, dict)
        )
        payload = completion_payload(model, answer)
        # 把思考内容透传到响应(原 NestJS 时代由 LangChain 解析 additional_kwargs)
        if hasattr(resp, "additional_kwargs") and resp.additional_kwargs.get("reasoning_content"):
            payload["choices"][0]["message"]["reasoning_content"] = resp.additional_kwargs["reasoning_content"]
        if route_meta:
            payload["route"] = route_meta
        if conv_id and answer:
            await persist_assistant_message(conv_id, answer, _route_flags(True))
        return JSONResponse(content=mark_content_format(payload))
    except Exception as e:
        return openai_error(f"模型调用失败 [{provider['name']}/{model}]: {e}", 502)


# ============================================================
# [旁路] 路由调试:只做决策不执行链路(管理端路由调试页用)
# ============================================================


@app.post("/v1/route/resolve")
async def route_resolve(
    body: dict,
    user_id: str = Depends(require_service_key),
):
    """路由调试端点:对一段文本做 L0/L1 路由决策并返回快照,不执行任何链路。
    L1 会真实调用一次分类模型(照常经 Java 网关计量);强制/全局开关逻辑
    与真实请求完全一致,便于管理端验证路由规则与回滚开关。"""
    text = str(body.get("message") or "").strip()
    if not text:
        return openai_error("message 不能为空", 400)
    provider = await get_provider(body.get("provider") or "company")
    if not provider:
        return openai_error(f"未知的模型来源: {body.get('provider')}", 400)
    decision = await resolve_route(
        {
            "messages": [{"role": "user", "content": text}],
            "model": body.get("model", ""),
            "route_mode": str(body.get("route_mode") or "auto"),
        },
        provider,
    )
    return JSONResponse(content=decision.to_dict())


# ============================================================
# [旁路一] 会话与消息 CRUD(会话持久化)
# ============================================================


@app.get("/v1/conversations")
async def list_convs(
    user_id: str = Depends(require_service_key),
    session: AsyncSession = Depends(get_session),
):
    convs = await list_user_convs(session, user_id)
    return {"conversations": [serialize_conv(c, with_messages=False) for c in convs]}


@app.post("/v1/conversations", status_code=201)
async def create_new_conv(
    body: dict | None = None,
    user_id: str = Depends(require_service_key),
    session: AsyncSession = Depends(get_session),
):
    title = (body or {}).get("title", "新对话")
    conv = await create_conv(session, user_id, title)
    return serialize_conv(conv)


@app.get("/v1/conversations/{conv_id}")
async def get_conv(
    conv_id: str,
    user_id: str = Depends(require_service_key),
    session: AsyncSession = Depends(get_session),
):
    from sqlalchemy import select
    from sqlalchemy.orm import selectinload
    from app.core.db import Conversation
    result = await session.execute(
        select(Conversation).where(
            Conversation.id == conv_id,
            Conversation.user_id == user_id,
        ).options(selectinload(Conversation.messages))
    )
    conv = result.scalar_one_or_none()
    if not conv:
        raise HTTPException(404, "会话不存在")
    return serialize_conv(conv, with_messages=True)


@app.delete("/v1/conversations/{conv_id}")
async def remove_conv(
    conv_id: str,
    user_id: str = Depends(require_service_key),
    session: AsyncSession = Depends(get_session),
):
    ok = await delete_conv(session, user_id, conv_id)
    if not ok:
        raise HTTPException(404, "会话不存在")
    # 联动清理推理轨道:PG ai_checkpoints 里同名 thread 的断点(原为孤儿数据)
    try:
        checkpointer = await get_checkpointer()
        await checkpointer.adelete_thread(conv_id)
    except Exception:
        log.exception("清理 checkpoint 失败 thread=%s(孤儿断点,无正确性影响)", conv_id)
    return {"deleted": conv_id}


@app.post("/v1/conversations/{conv_id}/messages", status_code=201)
async def append_message(
    conv_id: str,
    body: dict,
    user_id: str = Depends(require_service_key),
    session: AsyncSession = Depends(get_session),
):
    """追加一条消息(用户消息或助手消息都可)。
    所有权收敛后前端不再调用(消息由服务端在聊天流程中落库),
    端点保留给第三方/调试用途"""
    conv = await get_owned_conv(session, conv_id, user_id)
    if not conv:
        raise HTTPException(404, "会话不存在")
    msg = await insert_message(
        session, conv_id,
        role=body["role"],
        content=body.get("content", ""),
        attachments=body.get("attachments", []),
        flags=body.get("flags", {}),
    )
    return serialize_msg(msg)


@app.patch("/v1/conversations/{conv_id}")
async def rename_conv(
    conv_id: str,
    body: dict,
    user_id: str = Depends(require_service_key),
    session: AsyncSession = Depends(get_session),
):
    """更新会话标题(首条消息发出后前端自动截取标题)"""
    from sqlalchemy import select
    from app.core.db import Conversation
    result = await session.execute(
        select(Conversation).where(
            Conversation.id == conv_id,
            Conversation.user_id == user_id,
        )
    )
    conv = result.scalar_one_or_none()
    if not conv:
        raise HTTPException(404, "会话不存在")
    title = (body.get("title") or "").strip()
    if title:
        conv.title = title[:200]
        await session.commit()
    return serialize_conv(conv)


# ============================================================
# [旁路二] 文档与 RAG:上传/检索/重建
# ============================================================


def _parse_text(content: bytes, mime: str, filename: str) -> str:
    """从常见文档格式提取文本(简化版,生产应细分 pdf/docx/xlsx 等)"""
    import io as _io
    text = content.decode("utf-8", errors="replace")
    if "pdf" in mime or filename.lower().endswith(".pdf"):
        try:
            import pypdf
            reader = pypdf.PdfReader(_io.BytesIO(content))
            text = "\n".join(p.extract_text() or "" for p in reader.pages)
        except Exception:
            pass
    elif "word" in mime or filename.lower().endswith(".docx"):
        try:
            import docx
            d = docx.Document(_io.BytesIO(content))
            text = "\n".join(p.text for p in d.paragraphs)
        except Exception:
            pass
    return text


# 文档上传上限:原文件字节 / 提取后文本字符 / 每用户文档数(env 可调)。
# 不设上限时单个大文件会撑爆进程内存,并全量切块烧 embedding 配额(成本漏洞)
UPLOAD_MAX_BYTES = int(os.getenv("UPLOAD_MAX_BYTES", str(10 * 1024 * 1024)))
UPLOAD_MAX_TEXT_CHARS = int(os.getenv("UPLOAD_MAX_TEXT_CHARS", "2000000"))
UPLOAD_MAX_DOCS_PER_USER = int(os.getenv("UPLOAD_MAX_DOCS_PER_USER", "200"))


@app.post("/v1/documents")
async def upload_document(
    file: UploadFile = File(...),
    user_id: str = Depends(require_service_key),
    session: AsyncSession = Depends(get_rag_session),
    request: Request = None,
):
    """上传文档:保存原文件 + 分块 + Embedding 入库"""
    import io
    content = await file.read()
    if len(content) > UPLOAD_MAX_BYTES:
        raise HTTPException(
            413, f"文件过大(上限 {UPLOAD_MAX_BYTES // 1024 // 1024}MB),请拆分后上传")
    text = _parse_text(content, file.content_type or "", file.filename or "unknown")
    if not text.strip():
        raise HTTPException(400, "无法从文档中提取文本")
    if len(text) > UPLOAD_MAX_TEXT_CHARS:
        raise HTTPException(413, "文档文本过长,请拆分后上传")
    # 每用户文档数配额:防无限上传撑爆向量库与 embedding 账单
    from sqlalchemy import func, select
    doc_count = (await session.execute(
        select(func.count()).select_from(document_class())
        .where(document_class().user_id == user_id))).scalar_one()
    if doc_count >= UPLOAD_MAX_DOCS_PER_USER:
        raise HTTPException(
            400, f"文档数量已达上限({UPLOAD_MAX_DOCS_PER_USER}),请先清理后再上传")
    embed_model = os.getenv("EMBED_MODEL", "text-embedding-v3")
    provider = PROVIDERS.get(os.getenv("EMBED_PROVIDER", "bailian"))
    if not provider:
        raise HTTPException(500, "未配置嵌入模型来源")
    # Embedding 也走 OpenAI 兼容端点(百炼 / OpenAI 都支持)
    doc_id = await ingest_document(
        session, user_id,
        name=file.filename or "未命名",
        mime_type=file.content_type or "text/plain",
        size=len(content),
        text=text,
        provider=provider,
        embed_model=embed_model,
    )
    upload_dir = os.getenv("UPLOAD_DIR", "./uploads")
    fp = os.path.join(upload_dir, doc_id)
    with open(fp, "wb") as f:
        f.write(content)
    return {"id": doc_id, "name": file.filename, "size": len(content)}


@app.post("/v1/rag/search")
async def rag_search(
    body: dict,
    user_id: str = Depends(require_service_key),
    session: AsyncSession = Depends(get_rag_session),
    request: Request = None,
):
    """检索相关 chunks;后端在生成回答时调用,前端也可直接调"""
    query = body.get("query", "").strip()
    if not query:
        return {"results": []}
    provider = PROVIDERS.get(os.getenv("EMBED_PROVIDER", "bailian"))
    embed_model = os.getenv("EMBED_MODEL", "text-embedding-v3")
    embs = await embed_texts(provider, embed_model, [query])
    results = await search_chunks(session, user_id, embs[0], query=query, top_k=body.get("top_k", 5))
    return {"results": results}


@app.post("/v1/documents/rebuild")
async def rebuild_documents(
    user_id: str = Depends(require_service_key),
):
    """按当前检索策略重建索引:全部文档重切 + 重 embedding(策略 A/B 用)。
    流程:读取 uploads 原文件 → 按当前 strategy 重切 → 重 embedding →
    事务内替换 chunks(先删后插)。文档多时应改为后台任务 + 进度查询。"""
    from sqlalchemy import delete, select
    from app.rag.engine import chunk_text
    provider = PROVIDERS.get(os.getenv("EMBED_PROVIDER", "bailian"))
    if not provider:
        raise HTTPException(500, "未配置嵌入模型来源")
    embed_model = os.getenv("EMBED_MODEL", "text-embedding-v3")
    upload_dir = os.getenv("UPLOAD_DIR", "./uploads")
    DocCls, ChunkCls = document_class(), chunk_class()
    rebuilt, skipped, failed = [], [], []
    async with rag_session_factory()() as s:
        docs = (await s.execute(
            select(DocCls).where(DocCls.user_id == user_id))).scalars().all()
    for doc in docs:
        fp = os.path.join(upload_dir, doc.id)
        if not os.path.exists(fp):
            skipped.append({"id": doc.id, "name": doc.name, "reason": "原文件缺失"})
            continue
        try:
            with open(fp, "rb") as f:
                content = f.read()
            text = _parse_text(content, doc.mime_type, doc.name)
            pieces = chunk_text(text)  # 按当前策略参数重切
            embeddings = await embed_texts(provider, embed_model, pieces) if pieces else []
            async with rag_session_factory()() as s:
                await s.execute(delete(ChunkCls).where(ChunkCls.document_id == doc.id))
                import json as _json, uuid as _uuid
                for pos, (piece, emb) in enumerate(zip(pieces, embeddings)):
                    s.add(ChunkCls(
                        id=_uuid.uuid4().hex, document_id=doc.id,
                        user_id=user_id, position=pos, text=piece,
                        embedding=emb_value(emb)))
                await s.commit()
            rebuilt.append({"id": doc.id, "name": doc.name, "chunks": len(pieces)})
        except Exception as e:
            failed.append({"id": doc.id, "name": doc.name, "error": str(e)})
    from app.contexteng import strategy as cx_strategy
    return {"strategy": cx_strategy.current(), "rebuilt": rebuilt,
            "skipped": skipped, "failed": failed}


# ============================================================
# [旁路三] ASR:语音转文字(百炼 Paraformer 一次性文件识别)
# ============================================================

# 单段音频上限(前端分段录音,每段 ~3s,10MB 绰绰有余)
ASR_MAX_BYTES = 10 * 1024 * 1024

# dashscope 密钥运行时解析缓存: {key, ts}。密钥统一存数据库 channels(来源)表,
# 经网关内部接口获取,任何文件(.env/代码/文档)不再存放明文
_dsc_key_cache: dict = {"key": "", "ts": 0.0}
_DSC_KEY_TTL = 600  # 秒,10 分钟重取一次,管理端换 key 后最多 10 分钟生效


def _resolve_dashscope_api_key() -> str:
    """ASR 密钥解析: 旧环境变量兜底 → 网关内部接口(channels 表,内存缓存)。"""
    import time

    import httpx

    key = os.getenv("DASHSCOPE_API_KEY", "")
    if key:
        return key  # 向后兼容:旧部署仍可用 env 注入
    now = time.time()
    if _dsc_key_cache["key"] and now - _dsc_key_cache["ts"] < _DSC_KEY_TTL:
        return _dsc_key_cache["key"]
    channel = os.getenv("DASHSCOPE_CHANNEL", "bailian")
    base = os.getenv("MODEL_BASE_URL", "").rstrip("/")
    svc = os.getenv("MODEL_API_KEY", "")
    if not base or not svc:
        raise RuntimeError("未配置 MODEL_BASE_URL/MODEL_API_KEY,无法获取 ASR 密钥")
    url = f"{base}/channels/{channel}/api-key"
    resp = httpx.get(url, headers={"X-Service-Key": svc}, timeout=5)
    if resp.status_code != 200:
        raise RuntimeError(f"获取 ASR 密钥失败({resp.status_code}):请确认渠道表已配置百炼密钥")
    key = (resp.json() or {}).get("data", {}).get("apiKey", "")
    if not key:
        raise RuntimeError("渠道表中未配置百炼密钥,请在管理端仓库管理中设置")
    _dsc_key_cache["key"] = key
    _dsc_key_cache["ts"] = now
    return key


def _asr_recognize(wav_path: str) -> str:
    """同步调用 dashscope Recognition 做一次性文件识别(在线程池里跑)。"""
    import dashscope
    from dashscope.audio.asr import Recognition

    # ASR 走 dashscope SDK 直连(不经 Java 网关);密钥运行时从渠道表解析
    dashscope.api_key = _resolve_dashscope_api_key()
    if not dashscope.api_key:
        raise RuntimeError("未获取到 ASR 密钥,无法调用语音识别")
    recognition = Recognition(
        model=os.getenv("ASR_MODEL", "paraformer-realtime-v2"),
        format="wav",
        sample_rate=16000,
        callback=None,
    )
    result = recognition.call(wav_path)
    if result.status_code != 200:
        raise RuntimeError(f"语音识别失败: {result.message}")
    sentences = result.get_sentence() or []
    return "".join(s.get("text", "") for s in sentences).strip()


@app.post("/v1/asr/transcribe")
async def asr_transcribe(
    file: UploadFile = File(...),
    user_id: str = Depends(require_service_key),
):
    """语音转文字:接收 16kHz mono WAV,返回 {"text": "..."}。
    空音频/静音返回空文本,由前端跳过。"""
    import asyncio
    import tempfile

    content = await file.read()
    if not content:
        raise HTTPException(400, "未接收到音频")
    if len(content) > ASR_MAX_BYTES:
        raise HTTPException(413, "音频过大")
    tmp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
    try:
        with tmp:
            tmp.write(content)
        text = await asyncio.get_event_loop().run_in_executor(
            None, _asr_recognize, tmp.name
        )
    finally:
        os.unlink(tmp.name)
    return {"text": text}
