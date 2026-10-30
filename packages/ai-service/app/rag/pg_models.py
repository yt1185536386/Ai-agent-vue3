"""内置 RAG 的 Postgres 模型(向量类内容统一 PG+pgvector)。

独立 PgBase:不进业务库 MySQL 的 metadata(create_all 隔离,互不建表)。
documents + chunks 同库(ai_rag)单事务写入,保证入库原子性——这是把两表
整体从 MySQL 迁来的核心原因(拆两库会破坏 ingest 的事务边界)。
维度 1024 与嵌入模型(text-embedding-v3/qwen3 系)输出一致,
也是 rag-service VECTOR_DIMENSION=1024 的同源口径。
"""
from datetime import datetime

from pgvector.sqlalchemy import Vector
from sqlalchemy import DateTime, Index, Integer, String, Text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class PgBase(DeclarativeBase):
    pass


class PgDocument(PgBase):
    """用户上传的文档(元数据)——与旧 MySQL documents 表同构"""
    __tablename__ = "documents"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(64), index=True)
    name: Mapped[str] = mapped_column(String(200))
    mime_type: Mapped[str] = mapped_column(String(120))
    size: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


class PgChunk(PgBase):
    """文档块:embedding 为 pgvector 原生向量列(替代旧 JSON Text 列)"""
    __tablename__ = "chunks"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    document_id: Mapped[str] = mapped_column(String(64), index=True)
    user_id: Mapped[str] = mapped_column(String(64), index=True)
    position: Mapped[int] = mapped_column(Integer)
    text: Mapped[str] = mapped_column(Text)
    # pgvector 向量列;pgvector.sqlalchemy 会把 Python list 适配为 vector 字面量
    embedding = mapped_column(Vector(1024))


# HNSW 余弦索引(小数据集免训练,优于 ivfflat);检索 SQL 用 embedding <=> :q 走此索引
Index("ix_chunks_embedding_hnsw", PgChunk.embedding,
      postgresql_using="hnsw", postgresql_ops={"embedding": "vector_cosine_ops"})
