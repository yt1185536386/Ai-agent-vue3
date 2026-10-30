"""
模型来源注册表:以 model-gateway internal 渠道接口为唯一数据源
(GET /v1/channels,X-Service-Key 鉴权,语义与原 channels 表 SQL 对齐:
status=1 且 channelKey 非空,按 priority 排序)。

读收口(消除分布式单体):ai-service 不再直读网关侧 channels 表,
渠道真实地址/密钥只在网关侧,本服务调用统一经网关(MODEL_BASE_URL +
内部服务密钥),key 经 X-Channel-Key 头传给网关做渠道路由,
限流/熔断/计量都在网关侧完成。

缓存策略:15s TTL + 未命中强制刷新(管理端新增渠道后首次调用即可见)。
接口失败时保留旧缓存;进程内还没有任何缓存时,非严格模式可回落环境变量,
MODEL_STRICT_GATEWAY=true 时禁止该直连兜底。接口成功但返回空列表时原样返回空
(管理端全部停用时客户端不应看到任何来源,不能用环境变量绕过禁用)。
"""
import logging
import os
import time

import httpx

log = logging.getLogger(__name__)

CACHE_TTL = 15.0
_cache_at = 0.0


def _strict_gateway() -> bool:
    """严格网关模式:禁止元数据故障时经环境变量直连上游绕过治理。"""
    return os.getenv("MODEL_STRICT_GATEWAY", "false").strip().lower() == "true"


def _strip(url: str | None) -> str:
    return (url or "").rstrip("/")


def _gateway_origin(url: str) -> str:
    """MODEL_BASE_URL 形如 http://host:26015/v1(OpenAI 兼容 base),
    internal 接口挂在该 origin 的 /v1/channels,需剥掉 /v1 后缀防 /v1/v1"""
    return url[:-3] if url.endswith("/v1") else url


def _env_providers() -> dict[str, dict]:
    """环境变量构造的兜底来源(仅在接口失败且无任何缓存时使用)"""
    providers = {
        "company": {
            "key": "company",
            "name": "公司模型",
            "base_url": _strip(os.getenv("MODEL_BASE_URL")),
            "api_key": os.getenv("MODEL_API_KEY", ""),
            "enable_search": os.getenv("MODEL_ENABLE_SEARCH") == "true",
            "supports_tools": os.getenv("MODEL_ENABLE_TOOLS", "false") == "true",
        },
        "bailian": {
            "key": "bailian",
            "name": "百炼模型",
            "base_url": _strip(os.getenv("BAILIAN_MODEL_BASE_URL")),
            "api_key": os.getenv("BAILIAN_MODEL_API_KEY", ""),
            "enable_search": os.getenv("BAILIAN_MODEL_ENABLE_SEARCH") == "true",
            "supports_tools": os.getenv("BAILIAN_MODEL_ENABLE_TOOLS", "true") == "true",
        },
    }
    # 只保留配置了地址的来源
    return {k: v for k, v in providers.items() if v["base_url"]}


# 进程内来源缓存:原地更新(clear+update)而非重绑,main.py 等处以
# `from app.providers.registry import PROVIDERS` 持有的引用始终读到最新数据
PROVIDERS: dict[str, dict] = {} if _strict_gateway() else _env_providers()


async def _fetch_enabled_channels() -> list[dict]:
    """从 model-gateway internal 接口拉取启用渠道列表"""
    gateway_base = _strip(os.getenv("MODEL_BASE_URL"))
    service_key = os.getenv("MODEL_API_KEY", "")
    if not gateway_base or not service_key:
        raise RuntimeError("MODEL_BASE_URL / MODEL_API_KEY 未配置,无法查询渠道")
    async with httpx.AsyncClient(timeout=5.0) as client:
        resp = await client.get(
            f"{_gateway_origin(gateway_base)}/v1/channels",
            headers={"X-Service-Key": service_key},
        )
        resp.raise_for_status()
        payload = resp.json()
    if payload.get("errCode") != "0":
        raise RuntimeError(f"渠道查询失败: {payload.get('errMsg')}")
    return payload.get("data") or []


async def refresh_providers(force: bool = False) -> None:
    """从 model-gateway internal 接口刷新来源缓存;失败时保留旧缓存"""
    global _cache_at
    if not force and time.monotonic() - _cache_at < CACHE_TTL:
        return
    _cache_at = time.monotonic()

    try:
        rows = await _fetch_enabled_channels()
    except Exception as e:
        log.warning("查询启用渠道失败,保留现有来源缓存: %s", e)
        if not PROVIDERS and not _strict_gateway():
            PROVIDERS.update(_env_providers())
        elif not PROVIDERS:
            log.error("MODEL_STRICT_GATEWAY=true,拒绝使用环境变量直连上游")
        return

    # 调用入口统一为 Java model-gateway;上游真实地址/密钥留在网关侧
    gateway_base = _strip(os.getenv("MODEL_BASE_URL"))
    service_key = os.getenv("MODEL_API_KEY", "")
    new: dict[str, dict] = {}
    for row in rows:
        key = row.get("channelKey")
        if not key:
            continue
        if not row.get("models"):
            # 非模型渠道(如 amap:仅在 channels 表托管密钥,经
            # /v1/channels/{key}/api-key 下发),不注册为模型来源
            continue
        new[key] = {
            "key": key,
            "name": row.get("name") or key,
            "base_url": gateway_base,
            "api_key": service_key,
            "enable_search": bool(row.get("enableSearch")),
            "supports_tools": bool(row.get("supportsTools")),
        }
    if not new and not PROVIDERS and not _strict_gateway():
        # 非严格模式首次启动渠道列表为空:回落环境变量,保证首次部署可用
        new = _env_providers()
    PROVIDERS.clear()
    PROVIDERS.update(new)
    log.info("模型来源已刷新: %s", list(PROVIDERS))


async def get_provider(key: str) -> dict | None:
    """按 key 取来源;TTL 过期或缓存未命中时先刷新(新增渠道立即生效)"""
    p = PROVIDERS.get(key)
    if p is None or time.monotonic() - _cache_at > CACHE_TTL:
        await refresh_providers(force=p is None)
        p = PROVIDERS.get(key)
    return p
