"""共享 FastAPI 依赖:内部鉴权与管理台鉴权。

require_service_key: NestJS 网关 → ai-service 的服务间鉴权(原有约定):
  X-Service-Key 必须匹配 + X-User-Id 非空,调用方为受信内部服务。

require_perm(code):   管理台(ServerManegeUI)→ /v1/pe /v1/cx 的鉴权(方案A,替代
  弱鉴权版 require_admin_user 的"X-User-Id 自报身份"):
  1. Authorization: Bearer <JWT> —— 用与 NestJS 共享的 JWT_SECRET 本地验签
     (HS256 + exp),身份由凭证密码学保证,不再信任自报头;
  2. sub(userId) → 调 NestJS GET /internal/auth/context 换取权限快照
     (X-Service-Key 服务间调用,30s TTL 缓存,权限解析权威仍是 NestJS 单份实现);
  3. isSuperAdmin 直通,否则要求快照 permissionCodes 包含指定权限码。
  任何一环失败即 401/403;NestJS 不可达时 fail-close(503,管理台低频操作可接受)。
"""
import os
import time

import hmac
import json

import httpx
import jwt
from fastapi import Header, HTTPException

# 权限快照缓存 TTL(秒),与 NestJS loadAuthContext 30s 语义对齐
_CTX_TTL_SECONDS = 30.0
_ctx_cache: dict[str, tuple[float, dict]] = {}

# 分级密钥映射缓存:AI_SERVICE_ACCEPT_KEYS={"nestjs":"K1",...}(env 改动需重启)
_accept_keys_cache: dict[str, str] | None = None


def _accept_keys() -> dict[str, str]:
    """解析分级服务密钥映射(服务密钥分级:每个调用方持独立密钥,
    泄露一把只暴露该服务的调用面;未配置时回退 NESTJS_SERVICE_KEY 单密钥)"""
    global _accept_keys_cache
    if _accept_keys_cache is None:
        raw = os.getenv("AI_SERVICE_ACCEPT_KEYS", "").strip()
        try:
            data = json.loads(raw) if raw else {}
            _accept_keys_cache = {
                str(k): str(v) for k, v in data.items() if isinstance(v, str) and v
            } if isinstance(data, dict) else {}
        except Exception:
            _accept_keys_cache = {}
    return _accept_keys_cache


def _service_key() -> str | None:
    # 延迟读取:main.py 在 import 后才 load_dotenv
    return os.getenv("NESTJS_SERVICE_KEY")


def _key_matches(presented: str) -> bool:
    """常量时间比较:先比分级映射,再比旧单密钥"""
    for k in _accept_keys().values():
        if hmac.compare_digest(k, presented):
            return True
    legacy = _service_key()
    return bool(legacy) and hmac.compare_digest(legacy, presented)


async def require_service_key(
    x_service_key: str = Header(default=""),
    x_user_id: str | None = Header(default=None),
) -> str:
    """校验内部调用方服务密钥(分级映射或旧单密钥),并确保 user_id 非空"""
    if not _accept_keys() and not _service_key():
        raise HTTPException(500, "AI 服务未配置 NESTJS_SERVICE_KEY")
    if not x_service_key or not _key_matches(x_service_key):
        raise HTTPException(401, "Invalid service key")
    if not x_user_id:
        raise HTTPException(400, "Missing X-User-Id")
    return x_user_id


async def _auth_context(user_id: str) -> dict | None:
    """从 NestJS 换取用户鉴权快照(30s TTL 缓存)。

    返回 None 表示用户不存在;NestJS 不可达时抛 503(fail-close)。
    """
    now = time.monotonic()
    hit = _ctx_cache.get(user_id)
    if hit and hit[0] > now:
        return hit[1]

    base = (os.getenv("NESTJS_SERVICE_BASE_URL") or "http://localhost:26011").rstrip("/")
    key = _service_key()
    if not key:
        raise HTTPException(500, "AI 服务未配置 NESTJS_SERVICE_KEY")
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            resp = await client.get(
                f"{base}/internal/auth/context",
                params={"userId": user_id},
                headers={"X-Service-Key": key},
            )
    except Exception:
        raise HTTPException(503, "鉴权服务(NestJS)不可达,请稍后重试")
    if resp.status_code == 401:
        return None  # 用户不存在(internal API 401 语义)
    if resp.status_code != 200:
        raise HTTPException(503, "鉴权服务返回异常")
    ctx = resp.json()
    _ctx_cache[user_id] = (now + _CTX_TTL_SECONDS, ctx)
    return ctx


def require_perm(code: str):
    """管理台端点鉴权工厂:验真 JWT 身份 + 校验指定权限码。

    用法: Depends(require_perm("prompt:manage")) 或路由 dependencies=[...]。
    超管直通;返回鉴权上下文 dict(含 userId/username/permissionCodes)。
    """
    async def _dependency(authorization: str = Header(default="")) -> dict:
        secret = os.getenv("JWT_SECRET")
        if not secret:
            raise HTTPException(500, "AI 服务未配置 JWT_SECRET")
        token = authorization[7:].strip() if authorization.lower().startswith("bearer ") else ""
        if not token:
            raise HTTPException(401, "缺少访问凭证")
        try:
            payload = jwt.decode(token, secret, algorithms=["HS256"])
        except jwt.ExpiredSignatureError:
            raise HTTPException(401, "登录已过期,请重新登录")
        except jwt.InvalidTokenError:
            raise HTTPException(401, "无效访问凭证")
        # refresh token(30d)不能当 access token 用;无 type 的旧 token 放行,自然过期
        if payload.get("type") not in (None, "access"):
            raise HTTPException(401, "凭证类型错误,请使用 access token")
        user_id = payload.get("sub")
        if not user_id:
            raise HTTPException(401, "无效访问凭证")

        ctx = await _auth_context(user_id)
        if ctx is None:
            raise HTTPException(401, "用户不存在或已被禁用")
        if ctx.get("status") != 1:  # 1=ACTIVE(与 NestJS PermissionGuard 同语义)
            raise HTTPException(403, "账号已被禁用")
        if not ctx.get("isSuperAdmin") and code not in (ctx.get("permissionCodes") or []):
            raise HTTPException(403, f"缺少权限:{code}")
        return ctx

    _dependency.__name__ = f"require_perm_{code.replace(':', '_')}"
    return _dependency
