"""一次性迁移:内置 RAG documents/chunks 从 MySQL(JSON 向量) → PG ai_rag(pgvector)。

用法(必须用 ai-service 的 venv 运行,PG ai_rag 库需已建好):
  .venv/Scripts/python migrate_rag_mysql_to_pg.py               # 迁移 + count/抽样校验
  .venv/Scripts/python migrate_rag_mysql_to_pg.py --rename      # 校验通过后追加 MySQL 旧表 rename *_bak
  .venv/Scripts/python migrate_rag_mysql_to_pg.py --force       # PG 端已有数据时清空重写
  .venv/Scripts/python migrate_rag_mysql_to_pg.py --batch-size 500 --sample 20

步骤:
  1. PG 端建扩展/表(幂等),非空且未 --force 时中止;
  2. 分批读 MySQL documents/chunks(embedding 为 JSON 文本),批量写 PG(向量原生列);
  3. 校验:两端 count 一致 + 随机抽样 chunk 文本一致、向量余弦 >= 0.999999;
  4. 仅 --rename 时把 MySQL 旧表改名为 documents_bak/chunks_bak(保留不删,可回滚)。

说明:
- 迁移后 MySQL 端下次 create_tables 仍会重建空的 documents/chunks 表
  (Base.metadata 保留旧模型作回滚路径),属预期,不影响 PG 权威数据;
- checkpoints.db 不迁移(LangGraph checkpoint 为过程态,直接切 PG 后废弃)。
"""
import argparse
import asyncio
import json
import math
import os
import sys
from pathlib import Path

AI_SERVICE_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(AI_SERVICE_DIR))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(AI_SERVICE_DIR / ".env")

from sqlalchemy import func, select, text  # noqa: E402
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine  # noqa: E402

from app.rag.pg_models import PgBase, PgChunk, PgDocument  # noqa: E402


def parse_args():
    p = argparse.ArgumentParser(description="内置 RAG 存量数据 MySQL → PG 迁移")
    p.add_argument("--batch-size", type=int, default=500, help="每批写入行数(默认 500)")
    p.add_argument("--sample", type=int, default=20, help="抽样校验 chunk 条数(默认 20)")
    p.add_argument("--force", action="store_true", help="PG 端已有数据时 TRUNCATE 重写")
    p.add_argument("--rename", action="store_true",
                   help="校验通过后把 MySQL 旧表改名 *_bak(默认不改,仅打印提示)")
    return p.parse_args()


def cosine(a, b) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return 0.0 if not na or not nb else dot / (na * nb)


async def main() -> int:
    args = parse_args()
    my_engine = create_async_engine(
        os.getenv("DATABASE_URL", "mysql+aiomysql://root:EricPass123!@localhost:3306/ai_agent"))
    pg_engine = create_async_engine(
        os.getenv("RAG_DATABASE_URL", "postgresql+asyncpg://rag:rag@localhost:5433/ai_rag"))
    PgSession = async_sessionmaker(pg_engine, expire_on_commit=False)

    try:
        # ---- 1. PG 端就绪(扩展/表幂等建) + 空表检查 ----
        async with pg_engine.begin() as conn:
            await conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
            await conn.run_sync(PgBase.metadata.create_all)
        async with PgSession() as s:
            n_docs_pg = (await s.execute(select(func.count(PgDocument.id)))).scalar_one()
            n_chunks_pg = (await s.execute(select(func.count(PgChunk.id)))).scalar_one()
        if (n_docs_pg or n_chunks_pg) and not args.force:
            print(f"PG 端已有数据(documents={n_docs_pg}, chunks={n_chunks_pg}),"
                  f"中止;确认可覆盖时加 --force(TRUNCATE 后重写)")
            return 2
        if args.force and (n_docs_pg or n_chunks_pg):
            async with pg_engine.begin() as conn:
                await conn.execute(text("TRUNCATE chunks, documents"))
            print("已 TRUNCATE PG 端旧数据(--force)")

        # ---- 2. 分批读 MySQL → 批量写 PG ----
        async with my_engine.connect() as conn:
            n_docs_my = (await conn.execute(
                text("SELECT COUNT(*) FROM documents"))).scalar_one()
            n_chunks_my = (await conn.execute(
                text("SELECT COUNT(*) FROM chunks"))).scalar_one()
        print(f"MySQL 源:documents={n_docs_my}, chunks={n_chunks_my}")

        async with my_engine.connect() as conn:
            doc_rows = (await conn.execute(text(
                "SELECT id, user_id, name, mime_type, size, created_at FROM documents"
            ))).all()
        async with PgSession() as s:
            for r in doc_rows:
                s.add(PgDocument(id=r.id, user_id=r.user_id, name=r.name,
                                 mime_type=r.mime_type, size=r.size, created_at=r.created_at))
            await s.commit()
        print(f"documents 迁移完成:{len(doc_rows)}")

        migrated = 0
        last_id = ""
        while True:
            async with my_engine.connect() as conn:
                rows = (await conn.execute(text(
                    "SELECT id, document_id, user_id, position, text, embedding "
                    "FROM chunks WHERE id > :last ORDER BY id LIMIT :bs"),
                    {"last": last_id, "bs": args.batch_size})).all()
            if not rows:
                break
            async with PgSession() as s:
                for r in rows:
                    emb = json.loads(r.embedding)
                    if len(emb) != 1024:
                        print(f"维度不符 chunk={r.id} dim={len(emb)}(应为 1024),中止;"
                              f"该文档需用当前嵌入模型重新上传")
                        return 3
                    s.add(PgChunk(id=r.id, document_id=r.document_id, user_id=r.user_id,
                                  position=r.position, text=r.text, embedding=emb))
                await s.commit()
            migrated += len(rows)
            last_id = rows[-1].id
            print(f"chunks 已迁移 {migrated}/{n_chunks_my}")
        if migrated != n_chunks_my:
            print(f"迁移不完整:写入 {migrated} != 源 {n_chunks_my},中止(未 rename)")
            return 3

        # ---- 3. 校验:count + 随机抽样(文本一致 + 向量余弦) ----
        async with PgSession() as s:
            n_docs_pg = (await s.execute(select(func.count(PgDocument.id)))).scalar_one()
            n_chunks_pg = (await s.execute(select(func.count(PgChunk.id)))).scalar_one()
            sample_ids = (await s.execute(
                select(PgChunk.id).order_by(func.random()).limit(args.sample))).scalars().all()
        ok = n_docs_pg == n_docs_my and n_chunks_pg == n_chunks_my
        print(f"count 校验:documents {n_docs_my}→{n_docs_pg}, chunks {n_chunks_my}→{n_chunks_pg}"
              f"{'(一致)' if ok else '(不一致!)'}")

        async with my_engine.connect() as conn:
            for cid in sample_ids:
                src = (await conn.execute(text(
                    "SELECT text, embedding FROM chunks WHERE id = :i"), {"i": cid})).one()
                async with PgSession() as s:
                    dst = (await s.execute(
                        select(PgChunk).where(PgChunk.id == cid))).scalar_one()
                sim = cosine(json.loads(src.embedding), list(dst.embedding))
                if dst.text != src.text or sim < 0.999999:
                    print(f"抽样不符 chunk={cid} text_equal={dst.text == src.text} cos={sim}")
                    ok = False
        print(f"抽样校验:{len(sample_ids)} 条 "
              f"{'全部一致' if ok else '存在不符(见上),请排查后重跑'}")

        # ---- 4. 可选:MySQL 旧表 rename *_bak ----
        if not ok:
            print("校验未通过,不执行 rename")
            return 3
        if args.rename:
            async with my_engine.begin() as conn:
                exists = (await conn.execute(text(
                    "SELECT COUNT(*) FROM information_schema.tables "
                    "WHERE table_schema = DATABASE() "
                    "AND table_name IN ('documents_bak', 'chunks_bak')"))).scalar_one()
                if exists:
                    print("MySQL 已存在 *_bak 表,中止(确认无用后手工删除再跑)")
                    return 2
                await conn.execute(text(
                    "RENAME TABLE documents TO documents_bak, chunks TO chunks_bak"))
            print("MySQL 旧表已改名:documents→documents_bak, chunks→chunks_bak(保留可回滚)")
        else:
            print("未加 --rename:MySQL 旧表保持原名(迁移已校验通过,"
                  "确认无误后可重跑加 --rename 归档)")
        print("迁移完成")
        return 0
    finally:
        await my_engine.dispose()
        await pg_engine.dispose()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
