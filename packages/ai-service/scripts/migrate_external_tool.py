"""迁移 external_tool 表:参考库 → 本项目 ai_agent 库(结构 + 全量数据)。

- 源:hr_spring_ai_adk_agent.external_tool(只读)
- 目标:ai_agent.external_tool(不存在则按源 DDL 创建,库名替换后执行)
- 幂等:目标已有数据时按主键/唯一键 replace 覆盖
- 安全:凭据从 .env 读,密钥列打码输出,不打印真实值

运行:cd ai-service && PYTHONUTF8=1 .venv/Scripts/python scripts/migrate_external_tool.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dotenv import load_dotenv

load_dotenv()

import pymysql  # noqa: E402
from urllib.parse import urlparse  # noqa: E402

SRC_DB = "hr_spring_ai_adk_agent"
TABLE = "external_tool"


def _mysql_params(db: str):
    url = os.getenv("DATABASE_URL", "")
    p = urlparse(url.replace("mysql+aiomysql://", "mysql://"))
    return {"host": p.hostname, "port": p.port or 3306,
            "user": p.username, "password": p.password, "database": db}


def _mask(v):
    if v is None:
        return None
    s = str(v)
    return f"{s[:4]}***{s[-2:]}(len={len(s)})" if len(s) > 6 else "***"


def main():
    dst_db = _mysql_params("")["database"] or _mysql_params  # placeholder
    # 目标库 = DATABASE_URL 指向的库
    url = os.getenv("DATABASE_URL", "")
    from urllib.parse import urlparse as up
    dst_db = up(url.replace("mysql+aiomysql://", "mysql://")).path.lstrip("/")

    src = pymysql.connect(**_mysql_params(SRC_DB), charset="utf8mb4")
    dst = pymysql.connect(**_mysql_params(dst_db), charset="utf8mb4")
    try:
        with src.cursor() as c:
            c.execute(f"SHOW CREATE TABLE {TABLE}")
            ddl = c.fetchone()[1]
            c.execute(f"SELECT * FROM {TABLE}")
            cols = [d[0] for d in c.description]
            rows = c.fetchall()

        print(f"=== 源表结构({SRC_DB}.{TABLE})===")
        print(ddl)
        print(f"\n=== 源数据 {len(rows)} 行 ===")

        # 目标建表:DDL 里的库名/表名保持,直接执行(CREATE TABLE 不带库前缀)
        with dst.cursor() as c:
            c.execute(f"SHOW TABLES LIKE '{TABLE}'")
            if not c.fetchone():
                c.execute(ddl)
                print(f"\n目标库 {dst_db} 已建表 {TABLE}")
            else:
                print(f"\n目标库 {dst_db} 已存在 {TABLE},跳过建表")

            if rows:
                placeholders = ",".join(["%s"] * len(cols))
                col_list = ",".join(f"`{c_}`" for c_ in cols)
                c.executemany(
                    f"REPLACE INTO {TABLE} ({col_list}) VALUES ({placeholders})",
                    rows)
                dst.commit()
        print(f"已迁移 {len(rows)} 行 → {dst_db}.{TABLE}")

        # 打码摘要(供后续写消费代码参考列名)
        for r in rows:
            row = dict(zip(cols, r))
            for k in list(row):
                if any(s in k.lower() for s in ("key", "secret", "token", "pass")) and row[k]:
                    row[k] = _mask(row[k])
            print(row)
        print("\n列名:", cols)
    finally:
        src.close()
        dst.close()


if __name__ == "__main__":
    main()
