"""轮换 external_tool 密钥主密钥(事务内解密旧值并重新加密)。

用法(仅通过环境变量传密钥,不写命令行参数、不打印密钥):
  OLD_API_KEY_ENCRYPTION_KEY=... NEW_API_KEY_ENCRYPTION_KEY=... \
  PYTHONUTF8=1 .venv/Scripts/python scripts/rotate_external_tool_keys.py

新旧密钥均为 Base64 编码的 32 字节。全部行成功才提交,任一行失败即回滚。
"""
import base64
import os
import sys
from urllib.parse import urlparse

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dotenv import load_dotenv

load_dotenv()

import pymysql  # noqa: E402
from cryptography.hazmat.primitives.ciphers.aead import AESGCM  # noqa: E402


def _key(env_name: str) -> bytes:
    raw = os.getenv(env_name, "")
    if not raw:
        raise SystemExit(f"缺少 {env_name}")
    key = base64.b64decode(raw)
    if len(key) != 32:
        raise SystemExit(f"{env_name} 解码后必须为 32 字节")
    return key


def main():
    old = AESGCM(_key("OLD_API_KEY_ENCRYPTION_KEY"))
    new = AESGCM(_key("NEW_API_KEY_ENCRYPTION_KEY"))
    url = os.getenv("DATABASE_URL", "")
    p = urlparse(url.replace("mysql+aiomysql://", "mysql://"))
    conn = pymysql.connect(
        host=p.hostname, port=p.port or 3306,
        user=p.username, password=p.password,
        database=p.path.lstrip("/"), charset="utf8mb4")
    rotated = 0
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT id, api_key FROM external_tool FOR UPDATE")
            rows = cur.fetchall()
            for row_id, encrypted in rows:
                if not encrypted:
                    continue
                raw = base64.b64decode(encrypted)
                plain = old.decrypt(raw[:12], raw[12:], None)
                nonce = os.urandom(12)
                updated = base64.b64encode(nonce + new.encrypt(nonce, plain, None)).decode()
                cur.execute(
                    "UPDATE external_tool SET api_key=%s WHERE id=%s",
                    (updated, row_id))
                rotated += 1
        conn.commit()
        print(f"主密钥轮换完成:{rotated} 条非空密钥已重新加密")
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


if __name__ == "__main__":
    main()
