# 模型服务网关 (model-gateway)

系统的**唯一模型出口**:所有模型调用(对话 / embedding)都经此网关,
限流 / 熔断 / 计量 / 渠道调度在这里透明完成。Java / Spring Boot 3 实现。

## 在系统中的位置(2026-08 重构)

```
浏览器 → NestJS 网关 (26011,唯一用户权限权威: JWT 签发/权限点/规则引擎)
           │  X-Service-Key + X-User-Id + X-Username
           ▼
        ai-service (26010,Agent 编排)
           │  Authorization: Bearer <service-key> + X-Channel-Key + X-User-Id
           ▼
        model-gateway (26015,本服务,唯一模型出口)
           ▼
        company / 百炼 真实上游(真实 baseUrl/apiKey 只配置在 channels 表)
```

职责切分:
- **NestJS**:用户/部门/职级/权限的唯一权威,JWT 只在这里签发,业务规则引擎只在这里实现。
  权限模型 = `isSuperAdmin` + 两维绑定:职级批量绑定 + 个人逐项覆盖(个人优先于职级)。
- **model-gateway**:不持有用户权限语义。`/v1/**` 只认内部服务密钥
  (推荐按调用方配置独立密钥),用户身份经
  `X-User-Id` / `X-Username`(URL 编码)透传,仅作用户维度限流/计量。
- 管理端 UI(ServerManegeUI)登录走 NestJS;本网关只**校验** NestJS 签发的
  JWT(共享密钥),不签发。权限/禁用状态每次请求从共享 users 表重读并解析
  有效权限码,立即生效。

| 模块 | 包 | 说明 |
| --- | --- | --- |
| 鉴权 | `auth`/`perm` | `ServiceKeyInterceptor`(/v1,内部服务密钥)+ `AuthInterceptor`(/api,校验 NestJS JWT,解析 `isSuperAdmin` + 有效权限码)+ `@RequirePermission` |
| 用户查询 | `user` | 只读列表(写操作已收敛到 NestJS,避免绕过规则引擎直写共享表) |
| 部门/职级/权限 | — | 只读共享 NestJS 表,model-gateway 仅做权限码校验 |
| 仓库管理 | `repo` | 模型渠道接入点:baseUrl/apiKey/模型列表/channelKey/优先级/启停;`X-Channel-Key` 头按 key 精确路由,缺省按模型列表匹配 |
| 限流熔断 | `ratelimit` | 令牌桶限流(QPM/TPM,全局/用户/渠道维度)+ 滑动窗口失败率熔断 |
| 模型调用 | `invoke` | `/v1/chat/completions`(SSE 流式)/ `/v1/embeddings` / `/v1/models`,只编排四层调用链 |
| 接入治理 | `access` | 模型参数校验、全局/用户/渠道限流、日配额;不感知厂商协议 |
| 路由 | `routing` | 逻辑模型 → 候选端点、显式渠道、优先级、熔断过滤与健康结果反馈 |
| 协议适配 | `adapter` | 厂商请求/响应/SSE/错误/usage 归一化;按 `upstreamFormat` 注册 |
| 实例调用 | `client` | 单个端点的 baseUrl、认证、连接超时和真实 HTTP/SSE I/O |
| 计量 | `metering` | TPM 预扣/结算、真实用量、成本快照、日配额和 `invoke_logs` |
| 故障转移 | `invoke` | 同模型候选链,连接/超时/408/429/部分5xx 才切换;非流式响应已返回后不重试,流式仅输出前切换 |
| 数据概览 | `stats` | 看板聚合:调用量/Token/QPM/TPM/错误率/用户×模型分布/趋势 |

新增 OpenAI 兼容来源只需配置渠道;新增原生协议见[模型来源适配指南](docs/provider-adapter-guide.md)。

### 故障转移配置

```bash
MODEL_FALLBACK_ENABLED=true   # 显式渠道也以其为首选,可切到其他同模型渠道
MODEL_FALLBACK_MAX_ATTEMPTS=2 # 含主渠道的最大尝试数,默认主+备一次
```

每次尝试独立执行渠道限流和 TPM 预扣,失败释放预扣;同一 Request ID 下每次尝试
分别写 `invoke_logs`,可直接看出 primary → backup 的实际链路。业务 4xx、401、403
不切换,避免掩盖请求或权限配置错误。

ai-service 侧另有 `MODEL_STRICT_GATEWAY=true`(见 `.env.example`):开启后,渠道元数据
接口故障也禁止通过环境变量直连上游绕过本网关。

## 运行

```bash
# 连接 MySQL(与 NestJS 共用 ai_agent 库),推荐方式:
powershell -File run-mysql.ps1
```

`run-mysql.ps1` 从 `../NestJS/.env` 读取 DB / JWT_SECRET / NESTJS_SERVICE_KEY,
渠道表为空时按脚本内 `CHANNEL_*` 变量播种 company / bailian 真实渠道。
端口 `26015`。

> 注意:`Get-Content` 必须带 `-Encoding UTF8`(PowerShell 5.1 默认按 GBK 读
> 无 BOM 的 UTF-8,中文注释行会吞掉换行导致后续 KEY 解析丢失)。

默认 H2 内存库模式(`mvn spring-boot:run`)保留用于本地试跑,
但管理端登录已收敛到 NestJS,独立演示能力有限。

## 主要接口

```
# /v1: 内部调用方(ai-service 等),X-Service-Key 或 Authorization: Bearer <service-key>
POST /v1/chat/completions              OpenAI 兼容入口(上游 SSE 经适配层归一化)
POST /v1/embeddings                    embedding(RAG 向量化,按适配器能力支持)
GET  /v1/models                        模型列表(带 X-Channel-Key 时经适配器查询上游,否则本地聚合)

# /api: 管理端(ServerManegeUI),NestJS 签发的 JWT
GET  /api/auth/me                      当前用户
GET  /api/users                        用户列表(只读)
GET|POST|PUT|DELETE /api/channels      渠道管理(仅超级管理员)
GET  /api/channels/formats             已安装的协议适配器
POST /api/channels/fetch-models        按所选协议获取上游模型列表(仅超级管理员)
GET|POST|PUT|DELETE /api/policies      限流/熔断策略(需 `policy:manage`)
GET  /api/policies/{id}/circuit-state  熔断器实时状态(需 `policy:manage`)
POST /api/invoke/chat                  调试台调用(登录即可)
GET  /api/logs                         调用日志(需 `log:view`,唯一计量来源)
GET  /api/stats/overview               数据看板聚合(仅超级管理员)
GET  /api/stats/realtime               最近一分钟实时指标(仅超级管理员)
```

业务方接入:把 OpenAI SDK 的 `baseURL` 指向 `http://<gateway>:26015/v1`,
`apiKey` 用内部服务密钥;可选 `X-Channel-Key` 头指定渠道,否则按模型名匹配渠道。
