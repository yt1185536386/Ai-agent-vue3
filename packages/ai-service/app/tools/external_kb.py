"""外部知识库检索工具(闭包注入用户与服务配置):双知识库系统。

ai-service 内嵌 RAG(search_docs,走自身 documents/chunks)之外的独立知识库系统:
- 内部知识库(INTERNAL_KB_*):Java rag-service,公司内部/团队专属资料,按用户归属隔离;
- 公共知识库(PUBLIC_KB_*):Python RAG(D:\selfFile\python\RAG),公共共享资料,
  混合检索 + Rerank 精排。

两者接口契约一致:POST /api/rag/search,X-Service-Key 内部鉴权(+X-User-Id 透传身份),
响应 {"data":[{chunkIndex,content,source?...}]}。各自配置了 BASE_URL 才挂载,
Agent 按问题场景自主选择调哪个。
"""
import os

from langchain_core.tools import tool

# 结果注入上限:外部知识库返回量不受本服务控制,无截断会把过量内容
# 灌进上下文(且随 ReAct 循环每轮重发),按条数 + 总字符双闸门控制
_MAX_HITS = int(os.getenv("KB_MAX_HITS", "5"))
_MAX_CHARS = int(os.getenv("KB_MAX_CHARS", "6000"))


def _build_kb_tool(tool_name: str, tool_description: str,
                   base_url: str, service_key: str, user_id: str):
    """通用知识库检索工具工厂:两个知识库系统共用同一接口契约,仅名字/描述/地址不同。"""
    base_url = base_url.rstrip("/")

    async def _search_impl(question: str, knowledge_base_id: str = "") -> str:
        """检索知识库,返回最相关的文档片段。"""
        import httpx

        if not service_key:
            return ("知识库服务未配置内部服务密钥,"
                    "请提示管理员设置后重启 ai-service")
        payload = {"question": question, "knowledgeBaseId": knowledge_base_id}
        try:
            # trust_env=False:服务间内网调用不走系统代理环境变量(HTTP_PROXY 等),
            # 避免终端代理(如 Clash)把 localhost 请求劫持到代理导致连不上本机服务
            async with httpx.AsyncClient(timeout=15.0, trust_env=False) as c:
                resp = await c.post(
                    f"{base_url}/api/rag/search",
                    headers={
                        "X-Service-Key": service_key,
                        "X-User-Id": user_id,
                        "Content-Type": "application/json",
                    },
                    json=payload,
                )
            if resp.status_code != 200:
                return f"知识库查询失败(HTTP {resp.status_code}),请告知用户稍后重试"
            data = resp.json()
        except Exception as e:
            # 返回可读错误让模型自行向用户解释,而不是让工具调用崩溃
            return f"知识库查询出错:{e},请向用户说明情况"

        hits = (data.get("data") or [])[:_MAX_HITS]
        if not hits:
            return "知识库中未找到相关内容,请基于自身知识回答并说明知识库中没有相关信息"
        parts = []
        used = 0
        for i, h in enumerate(hits):
            header = f"[片段 {h.get('chunkIndex', i + 1)}]"
            source = h.get("source")
            if source:
                header += f" 来源:{source}"
            piece = f"{header} {h.get('content', '')}"
            if used + len(piece) > _MAX_CHARS:
                remaining = _MAX_CHARS - used
                if remaining > 0:
                    parts.append(piece[:remaining] + "…(已按长度上限截断)")
                break
            parts.append(piece)
            used += len(piece)
        return "\n\n---\n\n".join(parts)

    _search_impl.__name__ = tool_name
    _search_impl.__doc__ = tool_description
    return tool(_search_impl)


def build_internal_kb_tool(user_id: str):
    """内部知识库工具(Java rag-service :26016):公司内部/团队专属资料,按用户归属隔离。"""
    return _build_kb_tool(
        "search_internal_knowledge",
        ("当用户的问题涉及内部知识库/内部资料(公司制度、项目文档、团队专属信息等)时调用。"
         "传入检索问题(question)与知识库 ID(knowledge_base_id,可选,"
         "缺省检索该用户全部知识库)。"
         "普通聊天、常识问题、公共领域知识不要调用本工具。"),
        os.getenv("INTERNAL_KB_BASE_URL", ""),
        os.getenv("INTERNAL_KB_SERVICE_KEY", ""),
        user_id,
    )


def build_public_kb_tool(user_id: str):
    """公共知识库工具(Python RAG :26020):公共共享资料,混合检索+Rerank 精排。"""
    return _build_kb_tool(
        "search_public_knowledge",
        ("当用户的问题涉及公共知识库/共享资料库(公共文档、百科类资料等)时调用。"
         "传入检索问题(question);knowledge_base_id 可选。"
         "公司内部专属信息请用 search_internal_knowledge;"
         "普通聊天与常识问题不要调用本工具。"),
        os.getenv("PUBLIC_KB_BASE_URL", ""),
        os.getenv("PUBLIC_KB_SERVICE_KEY", ""),
        user_id,
    )
