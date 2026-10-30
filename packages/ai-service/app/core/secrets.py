"""外部工具配置与密钥运行时解析:ai_agent.external_tool 表为唯一权威。

表结构与加密格式和 hr_spring_ai_adk_agent(ADK)项目对齐(2026-10-28 迁移建表,
scripts/migrate_external_tool.py):
- 一行一个外部工具(tool_key 唯一):base_url / auth_type / auth_key_name /
  api_key / timeout_ms / enabled;
- api_key 为 AES-256-GCM 加密存储:Base64(IV(12B) || 密文 || GCM tag(16B));
  主密钥从 env API_KEY_ENCRYPTION_KEY 读(Base64 编码 32 字节,与 ADK 项目同值),
  不落代码;解密结果内存缓存 10 分钟,禁止写文件/日志;
- **密钥零落码零落配置**:密钥只从 external_tool 表读,无 env 兜底;
  行不存在/停用即抛 RuntimeError(工具按"错误即文本"契约向用户解释)。

注意:解密查询是同步 pymysql(每次调用 ~ms 级,10 分钟缓存摊销),
与 ASR 的同步 httpx 取 key 同一取舍;高频路径不会打到 DB。
"""
import base64
import os
import time
from urllib.parse import urlparse

_KEY_TTL = 600  # 秒,与 ASR 的 10 分钟口径一致
_cache: dict[str, tuple[dict, float]] = {}  # tool_key → (解密后的配置行, 取用时刻)
_master_key: bytes | None = None


def _load_master_key() -> bytes:
    """加载 AES-256-GCM 主密钥(env,Base64 编码 32 字节;进程内只解析一次)。"""
    global _master_key
    if _master_key is not None:
        return _master_key
    raw = os.getenv("API_KEY_ENCRYPTION_KEY", "")
    if not raw:
        raise RuntimeError(
            "未配置 API_KEY_ENCRYPTION_KEY(Base64 编码 32 字节,与 ADK 项目的"
            "加密主密钥同值),无法解密 external_tool.api_key")
    key = base64.b64decode(raw)
    if len(key) != 32:
        raise RuntimeError(
            f"API_KEY_ENCRYPTION_KEY 解码后必须为 32 字节(当前 {len(key)}),"
            f"生成:openssl rand -base64 32")
    _master_key = key
    return key


def _decrypt(enc: str) -> str:
    """AES-256-GCM 解密:Base64(IV(12B) || 密文 || tag(16B)) → 明文。"""
    if not enc:
        return ""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    raw = base64.b64decode(enc)
    try:
        return AESGCM(_load_master_key()).decrypt(raw[:12], raw[12:], None).decode()
    except Exception as e:
        raise RuntimeError(f"external_tool 密钥解密失败(主密钥错误或数据损坏): {e}")


def _query_row(tool_key: str) -> dict | None:
    """直读 ai_agent.external_tool(ai_service 的 DATABASE_URL 同库,同步 pymysql)。"""
    import pymysql
    url = os.getenv("DATABASE_URL", "")
    p = urlparse(url.replace("mysql+aiomysql://", "mysql://"))
    conn = pymysql.connect(
        host=p.hostname, port=p.port or 3306,
        user=p.username, password=p.password,
        database=p.path.lstrip("/"), charset="utf8mb4",
        connect_timeout=5, read_timeout=5)
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT tool_key,name,base_url,auth_type,auth_key_name,api_key,"
                "timeout_ms,enabled FROM external_tool WHERE tool_key=%s",
                (tool_key,))
            r = cur.fetchone()
    finally:
        conn.close()
    if not r:
        return None
    return {
        "tool_key": r[0], "name": r[1], "base_url": r[2], "auth_type": r[3],
        "auth_key_name": r[4], "api_key": r[5],
        "timeout_ms": r[6], "enabled": r[7],
    }


def get_external_tool(tool_key: str) -> dict:
    """按 tool_key 取外部工具配置(api_key 已解密);内存缓存 10 分钟。

    密钥只从 external_tool 表读(行必须 enabled=1),无任何 env 兜底;
    行不存在/停用/库不可达/解密失败均抛 RuntimeError
    (工具按"错误即文本"契约处理,向用户解释并提示管理员配置)。
    """
    now = time.time()
    hit = _cache.get(tool_key)
    if hit and now - hit[1] < _KEY_TTL:
        return hit[0]
    try:
        row = _query_row(tool_key)
    except Exception as e:
        raise RuntimeError(f"读取 external_tool 失败({tool_key}): {e}")
    if not row or row["enabled"] != 1:
        raise RuntimeError(
            f"external_tool 表中未找到启用的 {tool_key} 配置,"
            f"请在 ai_agent.external_tool 中配置并启用")
    row = dict(row)
    row["api_key"] = _decrypt(row["api_key"])
    _cache[tool_key] = (row, now)
    return row
