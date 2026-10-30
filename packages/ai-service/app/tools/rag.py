"""RAG 检索工具(闭包注入用户与 embedding 配置):
把「是否查文档」从强制注入改为 Agent 自主决策。

检索参数(top_k / threshold)从检索策略对象读取(contexteng.strategy,
API 可热调);每次调用向 contexteng.collector 上报检索事件(失败静默)。
工具描述支持 DB 模板('rag.search_docs')覆盖,激活新模板即调优工具提示。
"""
import time

from langchain_core.tools import tool

# 代码内默认工具描述(DB 无模板时使用)
_DEFAULT_DOC = """当用户的问题可能涉及其上传过的文档资料时调用,
传入检索关键词,返回最相关的文档片段。
闲聊、常识问题、与文档无关的问题不要调用。"""


def build_rag_tool(user_id: str, embed_provider: dict, embed_model: str):
    from app.core.db import rag_session_factory # RAG 存储会话工厂(PG 向量库/MySQL 旧路)
    from app.rag.engine import embed_texts, search_chunks # 引入异步函数

    @tool
    async def search_docs(query: str) -> str:
        """当用户的问题可能涉及其上传过的文档资料时调用,
        传入检索关键词,返回最相关的文档片段。
        闲聊、常识问题、与文档无关的问题不要调用。"""
        from app.contexteng import collector, strategy as cx_strategy
        cfg = cx_strategy.current() # 检索策略(热读,支持调参实验)
        t0 = time.perf_counter()
        try:
            embs = await embed_texts(embed_provider, embed_model, [query]) # 向量化查询
            async with rag_session_factory()() as s: # RAG 存储会话(postgres→PG 向量库)
                hits = await search_chunks(s, user_id, embs[0], query=query, top_k=cfg["top_k"]) # 混合检索(余弦+BM25, RRF 融合)
        except Exception as e:
            # 返回可读错误让模型自行向用户解释,而不是让工具调用崩溃
            # (崩溃会把带 tool_calls 的 AIMessage 残留在 checkpoint,
            #  后续轮次全部被上游 400 拒绝,整个会话废掉)
            return f"文档检索出错:{e},请向用户说明情况并建议稍后重试"
        latency_ms = int((time.perf_counter() - t0) * 1000)
        # 候选最高分(过滤前):零结果时也要记录,便于分析阈值合理性
        candidate_max = hits[0]["score"] if hits else 0.0
        hits = [h for h in hits if h.get("score", 0) > cfg["threshold"]] # 过滤相似度高 chunks
        collector.report_retrieval({ # 检索事件上报(后台落库,失败静默)
            "user_id": user_id,
            "query": query,
            "strategy": cfg["strategy"],
            "top_k": cfg["top_k"],
            "threshold": cfg["threshold"],
            "hits": [{"chunk_id": h["chunk_id"], "doc_id": h["doc_id"],
                      "score": round(h["score"], 4), "position": h["position"]}
                     for h in hits],
            "hit_count": len(hits),
            "max_score": round(hits[0]["score"], 4) if hits else round(candidate_max, 4),
            "latency_ms": latency_ms,
        })
        if not hits: # 如果没有相似度高的 chunks
            return "未在用户文档中找到相关内容,请基于自身知识回答并说明文档中没有相关信息"
        return "\n\n---\n\n".join(h["text"] for h in hits)

    # DB 模板激活时用模板文本覆盖工具描述(模板调优直接改变模型行为)
    try:
        from app.prompteng.service import load_content
        custom = load_content("rag.search_docs")
        if custom:
            search_docs.description = custom
    except Exception:
        pass  # 模板读取失败静默,用代码默认描述

    return search_docs
