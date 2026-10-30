# mcpext — 第三方 MCP 工具接入

> 内外分治:内部工具(app/tools/)不走 MCP,只有**第三方外部工具**经本模块接入。

## 为什么是这个边界

- **HITL**:interrupt() 依赖图进程内存 + checkpoint,无法跨进程——内部写工具必须进程内;
- **统一协议**:MCP 的价值在工具 schema 自声明、第三方配置化接入;
- **装配简化**:内部工具数量稳定,手写装配是常数成本;第三方工具配置驱动。

## 三层职责

| 层 | 文件 | 职责 |
|---|---|---|
| 发现与注册 | `registry.py` | 多 Server 并发 tools/list、单 Server 超时、身份头、LRU+TTL、fail-soft、重名别名 |
| 本地治理 | `shim.py` + `observability.py` | 写工具 interrupt/EDIT;真实调用脱敏审计、Request ID、耗时与结果摘要 |
| Agent 装配 | `agent/assembly.py` + ToolNode | 内外工具合并、内部工具重名优先并告警、bind_tools 与 ReAct 执行 |

HITL 另由 `persistence/approval.py` 提供审批持久化和恢复执行防重:
interrupt.id 为审批主键,resume 前以 `PENDING → EXECUTING` 原子认领;
checkpoint 仍是图状态权威,审批表是审计与并发防重权威。

## 配置(env)

```bash
MCP_SERVERS=[{"name":"some-crm","url":"http://host:27000/mcp","api_key_env":"SOME_CRM_MCP_KEY","require_approval":["update_record"]}]
SOME_CRM_MCP_KEY=third-party-credential   # 按 server 单独签发,绝不用 NESTJS_SERVICE_KEY
MCP_DISCOVERY_TIMEOUT=8                   # 单 server 发现超时(秒)
MCP_TOOLS_CACHE_MAX=512                   # 用户×server LRU 缓存上限,TTL 60s
```

## 冲突与故障语义

- 单 Server 不可达/超时:只跳过该 Server,其他工具照常装配;
- 跨 Server 同名:首个保留原名,后续生成稳定的 `server__tool__hash` 别名;
- 与内部工具同名:内部工具优先,跳过 MCP 工具并记录告警;
- 审批包装缺少 args_schema:fail-close 跳过该写工具;
- 观测落库失败:不影响工具执行;
- resume 审批认领失败或重复:不恢复图、不执行远端写操作。

## 观测接口

- `GET /v1/cx/tool-calls`:MCP 实际调用审计(需 `ctx:view`),支持 Request ID/用户/会话/Server/状态过滤;
- `GET /v1/cx/approvals`:HITL 审批状态、决策与执行结果。

审计参数和结果会脱敏、截断,不能把它们当作完整业务凭证或日志原文。

## 验证

```bash
.venv/Scripts/python scripts/test_mcpext_registry.py
.venv/Scripts/python scripts/test_mcpext.py
.venv/Scripts/python scripts/test_approval_store.py
```

覆盖缓存上限、重名别名、真实工具调用、身份头、审批批准/拒绝/EDIT、审批防重与属主隔离。

## 后续优化

- 工具描述投毒目前靠只接审核过的 Server,可继续加描述/结果扫描;
- 多实例审批认领依赖同一业务库;生产应使用正式 migration 管理 `agent_approvals`、`cx_tool_calls`;
- MCP Server 权限、出站 ACL 和按参数风险审批仍需由接入方业务策略补充。
