-- rag-postgres 初始化脚本（仅卷首次初始化时执行）
-- 库：rag_db（rag-service 向量库）/ ai_checkpoints（ai-service LangGraph 推理轨）/ ai_rag（ai-service 内置 RAG）
CREATE EXTENSION IF NOT EXISTS vector;

CREATE DATABASE ai_checkpoints;
CREATE DATABASE ai_rag;

\connect ai_rag
CREATE EXTENSION IF NOT EXISTS vector;
