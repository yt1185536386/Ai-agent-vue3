"""agent_approvals 原子认领/防重/过期测试(独立内存 SQLite,不触碰业务库)。"""
import asyncio
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker
from sqlalchemy.pool import StaticPool

from app.core import db
from app.persistence import approval as store


async def main():
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:", poolclass=StaticPool,
        connect_args={"check_same_thread": False})
    db._engine = engine
    db._SessionLocal = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as conn:
        await conn.run_sync(store.AgentApproval.__table__.create)

    intr = SimpleNamespace(id="interrupt-1", value={"action": "删除记录", "id": 1})
    await store.register_pending([intr], "conv-1", "user-1", "req-1")
    ids = await store.claim_for_resume([intr], {"decision": "approve"}, "conv-1", "user-1", "req-2")
    assert ids == ["interrupt-1"]

    # 同一断点并发/重复恢复:只有第一次 PENDING→EXECUTING 能成功。
    try:
        await store.claim_for_resume([intr], {"decision": "approve"}, "conv-1", "user-1", "req-3")
        raise AssertionError("重复审批未被拦截")
    except store.ApprovalConflict as e:
        assert "EXECUTING" in str(e)
    await store.finish(ids, "SUCCEEDED", "deleted")

    page = await store.list_approvals(conversation_id="conv-1")
    assert page["events"][0]["status"] == "SUCCEEDED"
    assert page["events"][0]["request_id"] == "req-2"

    intr2 = SimpleNamespace(id="interrupt-2", value={"action": "调整职级"})
    await store.register_pending([intr2], "conv-1", "user-1")
    await store.expire_pending("conv-1")
    try:
        await store.claim_for_resume([intr2], {"decision": "approve"}, "conv-1", "user-1")
        raise AssertionError("过期审批未被拦截")
    except store.ApprovalConflict as e:
        assert "EXPIRED" in str(e)

    # 属主隔离:即使 interrupt id 相同,其他用户也不能认领。
    intr3 = SimpleNamespace(id="interrupt-3", value={"action": "调整职级"})
    await store.register_pending([intr3], "conv-2", "user-1")
    try:
        await store.claim_for_resume([intr3], {"decision": "approve"}, "conv-2", "user-2")
        raise AssertionError("跨用户审批未被拦截")
    except store.ApprovalConflict as e:
        assert "PENDING" in str(e)
    await store.expire_pending("conv-2", "user-2")
    # 其他用户不能使原审批过期,真实属主仍可继续认领。
    assert await store.claim_for_resume(
        [intr3], {"decision": "approve"}, "conv-2", "user-1") == ["interrupt-3"]

    await engine.dispose()
    print("approval_store: register/claim/dedup/finish/expire/owner 全部通过")


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    asyncio.run(main())
