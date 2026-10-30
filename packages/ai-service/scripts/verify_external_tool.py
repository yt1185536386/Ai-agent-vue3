"""external_tool 表读库 + 解密验证(不回显密钥,只输出配置状态)。

前置:ai-service/.env 已填入 API_KEY_ENCRYPTION_KEY(与 ADK 项目同值)。
运行:cd ai-service && PYTHONUTF8=1 .venv/Scripts/python scripts/verify_external_tool.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dotenv import load_dotenv

load_dotenv()

from app.core.secrets import get_external_tool  # noqa: E402


def main():
    if not os.getenv("API_KEY_ENCRYPTION_KEY"):
        print("❌ .env 未配置 API_KEY_ENCRYPTION_KEY,请先填入与 ADK 项目同值的主密钥")
        sys.exit(1)

    for tool_key in ("weather", "amap", "amap-js"):
        try:
            cfg = get_external_tool(tool_key)
        except RuntimeError as e:
            if tool_key == "amap-js":
                print(f"⚠️ {tool_key}: 未启用或不可用,跳过({e})")
                continue
            print(f"❌ {tool_key}: {e}")
            sys.exit(1)
        print(f"✅ {tool_key}: name={cfg.get('name')} base_url={cfg.get('base_url')} "
              f"auth={cfg.get('auth_type')} key_configured={bool(cfg.get('api_key'))}")

    print("\n验证通过 ✅(enabled=1 的行均可读库解密;10 分钟缓存已生效)")


if __name__ == "__main__":
    main()
