"""HITL 审批持久化与恢复执行认领。

checkpoint 仍是图状态权威;本表是审批审计与并发防重权威,不替代 LangGraph。
interrupt.id 在断点与 resume 之间稳定,适合作为审批记录主键。
"""
import json
import logging
from datetime import datetime

from sqlalchemy import String, Text, DateTime, select, update
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, sessionmaker

log = logging.getLogger(__name__)


class AgentApproval(Base):
    __tablename__ = "agent_approvals"
    __table_args__ = {"comment": "HITL 审批:interrupt 断点审计与恢复执行防重"}

    id: Mapped[str] = mapped_column(String(128), primary_key=True, comment="LangGraph interrupt.id")
    conversation_id: Mapped[str] = mapped_column(String(64), index=True, comment="会话 ID")
    user_id: Mapped[str] = mapped_column(String(64), index=True, comment="发起会话的用户 ID")
    request_id: Mapped[str] = mapped_column(String(64), index=True, default="", comment="最近请求 Request ID")
    action: Mapped[str] = mapped_column(String(256), default="", comment="审批动作摘要")
    detail_json: Mapped[str] = mapped_column(Text, default="{}", comment="interrupt.value JSON")
    status: Mapped[str] = mapped_column(
        String(16), index=True, default="PENDING",
        comment="PENDING/EXECUTING/SUCCEEDED/REJECTED/EXPIRED/FAILED/CANCELLED")
    decision_json: Mapped[str] = mapped_column(Text, default="{}", comment="人工决策 JSON")
    result_text: Mapped[str] = mapped_column(Text, default="", comment="执行结果或失败原因摘要")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    decided_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class ApprovalConflict(RuntimeError):
    """审批已被处理、正在处理或不属于当前用户/会话。"""


def _json(value) -> str:
    return json.dumps(value, ensure_ascii=False, default=str)


def _action(value) -> str:
    return str(value.get("action") or value.get("tool") or "人工审批")[:256] if isinstance(value, dict) else "人工审批"


async def register_pending(interrupts: list, conversation_id: str, user_id: str, request_id: str = "") -> None:
    """登记当前断点;已存在记录不覆盖其状态。初始登记失败只记日志。"""
    if not interrupts or not conversation_id:
        return
    try:
        async with sessionmaker()() as s:
            for intr in interrupts:
                exists = await s.get(AgentApproval, intr.id)
                if exists is None:
                    s.add(AgentApproval(
                        id=intr.id,
                        conversation_id=conversation_id,
                        user_id=user_id,
                        request_id=request_id or "",
                        action=_action(intr.value),
                        detail_json=_json(intr.value),
                        status="PENDING",
                    ))
                elif exists.status == "PENDING":
                    exists.request_id = request_id or exists.request_id
            await s.commit()
    except Exception:
        # 首次审批仍可由 checkpoint 恢复;resume 认领时会 fail-close 再尝试登记。
        log.exception("登记 HITL 审批失败 conv=%s", conversation_id)


async def sync_state(agent, config: dict, conversation_id: str, user_id: str, request_id: str = "") -> None:
    """从图终态登记新出现的待审批断点(支持一次恢复后再次 interrupt)。"""
    state = await agent.aget_state(config)
    pending = [
        intr
        for task in (state.tasks or [])
        for intr in (task.interrupts or [])
    ]
    await register_pending(pending, conversation_id, user_id, request_id)


async def claim_for_resume(interrupts: list, decision, conversation_id: str,
                           user_id: str, request_id: str = "") -> list[str]:
    """原子把 PENDING 改为 EXECUTING;任一冲突则整批回滚,不恢复图执行。"""
    if not interrupts:
        raise ApprovalConflict("没有待审批的操作")
    await register_pending(interrupts, conversation_id, user_id, request_id)
    ids = [intr.id for intr in interrupts]
    try:
        async with sessionmaker()() as s:
            try:
                for intr in interrupts:
                    result = await s.execute(
                        update(AgentApproval)
                        .where(
                            AgentApproval.id == intr.id,
                            AgentApproval.conversation_id == conversation_id,
                            AgentApproval.user_id == user_id,
                            AgentApproval.status == "PENDING",
                        )
                        .values(
                            status="EXECUTING",
                            request_id=request_id or "",
                            decision_json=_json(decision),
                            decided_at=datetime.utcnow(),
                            result_text="",
                        )
                    )
                    if result.rowcount != 1:
                        current = await s.get(AgentApproval, intr.id)
                        state = current.status if current else "NOT_FOUND"
                        raise ApprovalConflict(f"审批 {intr.id} 不可重复处理,当前状态:{state}")
                await s.commit()
            except Exception:
                await s.rollback()
                raise
    except ApprovalConflict:
        raise
    except Exception as e:
        # 持久化防重不可用时不允许绕过它直接执行写操作。
        raise ApprovalConflict(f"审批认领失败,未执行任何操作:{e}") from e
    return ids


async def finish(ids: list[str], status: str, result: str = "") -> None:
    """恢复执行结束后落最终状态;审计失败不改变已经完成的图执行结果。"""
    if not ids:
        return
    try:
        async with sessionmaker()() as s:
            await s.execute(
                update(AgentApproval)
                .where(AgentApproval.id.in_(ids), AgentApproval.status == "EXECUTING")
                .values(status=status, result_text=(result or "")[:8000])
            )
            await s.commit()
    except Exception:
        log.exception("更新 HITL 审批结果失败 ids=%s status=%s", ids, status)


async def expire_pending(conversation_id: str, user_id: str | None = None) -> None:
    """用户开始新问题时作废旧审批;传入 user_id 时同时强制属主隔离。"""
    if not conversation_id:
        return
    try:
        async with sessionmaker()() as s:
            stmt = (
                update(AgentApproval)
                .where(AgentApproval.conversation_id == conversation_id,
                       AgentApproval.status == "PENDING")
            )
            if user_id is not None:
                stmt = stmt.where(AgentApproval.user_id == user_id)
            await s.execute(stmt.values(status="EXPIRED", result_text="用户开始了新的对话"))
            await s.commit()
    except Exception:
        log.exception("作废旧 HITL 审批失败 conv=%s", conversation_id)


async def list_approvals(*, conversation_id: str | None = None, user_id: str | None = None,
                         status: str | None = None, page: int = 1, size: int = 20) -> dict:
    from sqlalchemy import func
    async with sessionmaker()() as s:
        conds = []
        if conversation_id:
            conds.append(AgentApproval.conversation_id == conversation_id)
        if user_id:
            conds.append(AgentApproval.user_id == user_id)
        if status:
            conds.append(AgentApproval.status == status)
        stmt = select(AgentApproval)
        count_stmt = select(func.count(AgentApproval.id))
        for cond in conds:
            stmt = stmt.where(cond)
            count_stmt = count_stmt.where(cond)
        total = (await s.execute(count_stmt)).scalar_one()
        rows = (await s.execute(
            stmt.order_by(AgentApproval.created_at.desc()).offset((page - 1) * size).limit(size)
        )).scalars().all()
    return {
        "total": total, "page": page, "size": size,
        "events": [{
            "id": row.id, "conversation_id": row.conversation_id, "user_id": row.user_id,
            "request_id": row.request_id, "action": row.action,
            "detail_json": row.detail_json, "status": row.status,
            "decision_json": row.decision_json, "result_text": row.result_text,
            "created_at": row.created_at.isoformat() if row.created_at else None,
            "decided_at": row.decided_at.isoformat() if row.decided_at else None,
            "updated_at": row.updated_at.isoformat() if row.updated_at else None,
        } for row in rows],
    }
