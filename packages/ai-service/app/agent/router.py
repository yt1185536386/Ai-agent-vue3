"""智能路由器:每次聊天请求只执行一条链路(普通直答 / Agent 工具链)。

替代旧的「前端布尔开关二选一」:auto 模式下由路由层决定本轮走哪条链,
用户仍可强制指定(normal/agent),全局开关支持一键回滚。

三层决策(额外成本从低到高):
- L0 规则层:本地正则规则,零模型调用 —— 命中业务名词/工具动词的请求直接进
  Agent,命中纯问答信号的直接直答;双向信号冲突时视为边界请求;
- L1 分类层:仅边界请求触发,用小模型做一次轻量分类(ROUTER_MODEL 可配;
  超时/失败/输出不可解析一律降级 Agent —— Agent 链是普通链的超集,
  L2(bind_tools 后模型自决)可对普通问题直接回答,降级方向取能力安全侧;
- L2 自决层:进入 Agent 链后由第一次模型调用自主决定是否用工具
  (loop.py 的 should_continue),无需额外路由调用。

全局开关与回滚:
- 环境变量 ROUTE_MODE = auto(默认)/ normal / agent;非 auto 时覆盖请求级
  auto 决策,线上异常时改一个环境变量即可回滚。用户显式指定的 route_mode
  优先于全局开关(显式意愿 > 应急开关)。

代价模型:每次请求只执行最终选中的一条链,绝不并行生成两份答案;
L0 命中零成本,L1 每次多一次小模型调用(仅限信号冲突的边界请求)。
"""
import json
import os
import re
from dataclasses import dataclass

from app.agent.client import ThinkingChatOpenAI

# ---- L0 规则:业务工具意图( grounded 在本系统真实工具集:
#      团队成员/人事数据查询、文档与知识库检索、天气/计算/公交、HITL 写操作 )----
_AGENT_RE = re.compile(
    r"资产|权限|职级|薪资|工资|薪酬|待遇|考勤|绩效|审批|报销|加班|"
    r"假期|年假|请假|调休|离职|入职|转正|"
    r"组织|部门|员工|同事|人员|团队成员|下属|上级|人事|花名册|"
    r"知识库|检索|查(文档|资料|知识)|搜(文档|资料|知识)|我的(文档|资料|文件)|"
    r"天气|公交|地铁|线路|"
    r"帮我(查|搜|找|看|看看|看下|调|改|创建|新建|删除|提交|申请|调整|发送|安排|审批|生成)|"
    r"查(一?下)?(我的|我们|公司|团队)|算(一)?下|计算一下|统计一下"
)

# ---- L0 规则:通用问答意图(无需业务工具)----
_NORMAL_RE = re.compile(
    r"是什么|什么是|为什么|怎么回事|如何理解|怎么理解|"
    r"解释(一下)?|介绍(一下)?|翻译|润色|续写|扩写|总结(一下)?|"
    # 写作/生成类:宾语紧邻(写代码/写一篇文章)或只带量词(写一篇/帮我写)
    r"(帮?我)?写(一|个|篇|段|份)?(文章|文案|代码|邮件|报告|大纲|脚本|函数|测试|文档)|"
    r"(帮?我)?(写|翻译|润色|续写|扩写|总结)(一|个|篇|段|份)?|"
    r"优化(一下)?(代码|文案|文章)|"
    r"你好|您好|在吗|谢谢|感谢|辛苦了"
)

# ---- L1 分类提示词:只输出一个 JSON,便于低成本解析 ----
_CLASSIFY_SYSTEM = (
    "你是聊天请求路由器。判断用户这条消息是否必须调用业务工具才能回答。"
    "业务工具包括:查询内部系统数据(资产/人员/组织/审批/绩效等)、"
    "检索用户文档与知识库、执行业务操作(创建/修改/审批等)、"
    "以及天气/计算/公交线路等实用查询。"
    "通用知识问答、写作、翻译、编程、闲聊不需要工具。"
    '只输出一个 JSON 对象,禁止输出任何其他内容:'
    '{"chain": "agent"} 或 {"chain": "normal"}'
)


@dataclass
class RouteDecision:
    """一次路由决策的完整快照(SSE route 事件 / 响应元数据 / 日志共用)。

    chain:实际执行链路 normal(直答)| agent(工具链)
    mode:请求指定的模式 auto | normal | agent
    layer:决策层 forced(用户/语义强制)| global(全局开关)| L0(规则)| L1(分类)
    reason:可读原因(前端徽章 tooltip 与排障日志用)
    """

    chain: str
    mode: str
    layer: str
    reason: str

    def to_dict(self) -> dict:
        return {
            "mode": self.mode,
            "chain": self.chain,
            "layer": self.layer,
            "reason": self.reason,
        }


def last_user_text(body: dict) -> str:
    """提取最后一条用户消息的纯文本(preprocess 注入的时间系统消息不参与路由)"""
    for m in reversed(body.get("messages", [])):
        if isinstance(m, dict) and m.get("role") == "user":
            content = m.get("content", "")
            if isinstance(content, list):
                content = "".join(
                    b.get("text", "") for b in content if isinstance(b, dict)
                )
            return str(content)
    return ""


def _rule_route(text: str) -> tuple[str, str] | None:
    """L0 规则路由:命中单向信号直接定链;双向冲突返回 None(交给 L1);
    无任何信号默认普通直答(绝大多数日常对话无需工具,零成本放行;
    少数漏网的工具请求可由用户强制 agent 或调宽规则覆盖)。"""
    agent_hit = _AGENT_RE.search(text)
    normal_hit = _NORMAL_RE.search(text)
    if agent_hit and normal_hit:
        # 信号冲突(如「帮我写一篇关于职级制度的文章」),交给 L1 分类
        return None
    if agent_hit:
        return "agent", f"规则命中工具意图「{agent_hit.group(0)}」"
    if normal_hit:
        return "normal", f"规则命中通用问答「{normal_hit.group(0)}」"
    return "normal", "无工具意图信号,默认普通直答"


async def _classify(text: str, provider: dict, body: dict) -> tuple[str, str]:
    """L1 小模型分类(仅边界请求触发)。
    任何失败(超时/网络/输出不可解析)一律降级 agent:
    Agent 链能覆盖普通链的全部能力,反之不行,降级方向取能力安全侧。"""
    model = os.getenv("ROUTER_MODEL", "").strip() or body.get("model", "")
    try:
        timeout = float(os.getenv("ROUTER_TIMEOUT", "8") or 8)
    except ValueError:
        timeout = 8.0
    headers = {}
    if provider.get("key"):
        headers["X-Channel-Key"] = provider["key"]
    if provider.get("user_id"):
        headers["X-User-Id"] = provider["user_id"]
    if provider.get("username"):
        headers["X-Username"] = provider["username"]
    if provider.get("request_id"):
        headers["X-Request-Id"] = provider["request_id"]
    try:
        from langchain_core.messages import HumanMessage, SystemMessage

        chat = ThinkingChatOpenAI(
            model=model,
            api_key=provider["api_key"] or "not-needed",
            base_url=provider["base_url"],
            temperature=0,
            max_tokens=16,
            timeout=timeout,
            **({"default_headers": headers} if headers else {}),
        )
        resp = await chat.ainvoke([
            SystemMessage(content=_CLASSIFY_SYSTEM),
            HumanMessage(content=text[:800]),
        ])
        raw = resp.content if isinstance(resp.content, str) else "".join(
            b.get("text", "") for b in resp.content if isinstance(b, dict)
        )
        m = re.search(r"\{[^{}]*\}", raw)
        if m:
            chain = json.loads(m.group(0)).get("chain")
            if chain in ("agent", "normal"):
                return chain, f"L1 分类:{'需要工具' if chain == 'agent' else '无需工具'}"
    except Exception as e:  # noqa: BLE001 降级不抛
        return "agent", f"L1 分类失败,降级 Agent({type(e).__name__})"
    return "agent", "L1 分类输出不可解析,降级 Agent"


async def resolve_route(body: dict, provider: dict) -> RouteDecision:
    """路由总入口:在 preprocess 之前调用(读的是用户原始消息)。
    决策优先级:审批恢复/显式强制 > 用户 route_mode > 全局 ROUTE_MODE > 内容路由。"""
    requested = str(body.get("route_mode") or "auto").strip().lower()
    if requested not in ("auto", "normal", "agent"):
        requested = "auto"

    # 语义强制:HITL 审批恢复是 Agent 断点的延续,无条件走 Agent
    if body.get("resume"):
        return RouteDecision("agent", requested, "forced", "审批恢复,从 Agent 断点继续")
    if requested == "normal":
        return RouteDecision("normal", requested, "forced", "用户指定普通聊天")
    if requested == "agent" or body.get("use_agent") or body.get("tools"):
        reason = ("用户指定 Agent" if requested == "agent"
                  else "请求显式携带 tools/use_agent")
        return RouteDecision("agent", requested, "forced", reason)

    # 全局开关(应急回滚):仅覆盖 auto 请求,用户显式指定已在上面返回
    global_mode = os.getenv("ROUTE_MODE", "auto").strip().lower()
    if global_mode in ("normal", "agent"):
        return RouteDecision(
            global_mode, requested, "global", f"全局开关 ROUTE_MODE={global_mode}")

    # auto + regenerate:从展示轨道重建上下文重跑,统一走普通链
    # (展示轨道是唯一权威,普通链 regenerate 永远可用;checkpoint 分叉
    # 仅保留给用户强制 agent 的场景)
    if body.get("regenerate"):
        return RouteDecision("normal", requested, "L0", "重新生成:从会话历史重建重跑")

    text = last_user_text(body)
    if not text:
        return RouteDecision(
            "normal", requested, "L0", "无用户文本(纯附件/空消息),普通直答")
    rule = _rule_route(text)
    if rule:
        return RouteDecision(rule[0], requested, "L0", rule[1])
    # L0 信号冲突 → L1 小模型分类
    chain, reason = await _classify(text, provider, body)
    return RouteDecision(chain, requested, "L1", reason)
