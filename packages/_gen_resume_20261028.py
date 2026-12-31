# -*- coding: utf-8 -*-
"""生成 2026-10-28 版 AI 应用开发简历，并保留原文件备份。"""
from pathlib import Path
from shutil import copy2

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK, WD_LINE_SPACING, WD_TAB_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

OUT = Path(r"D:\selfFile\AI应用开发-杨顺发-20261028.docx")
BACKUP = OUT.with_name(OUT.stem + "-原版备份.docx")
PREVIOUS = OUT.with_name(OUT.stem + "-上一版备份.docx")
BLUE = RGBColor(0x17, 0x36, 0x5D)
DARK = RGBColor(0x26, 0x26, 0x26)
GRAY = RGBColor(0x59, 0x59, 0x59)
ACCENT = RGBColor(0x9E, 0x48, 0x00)

if OUT.exists():
    if not BACKUP.exists():
        copy2(OUT, BACKUP)
    copy2(OUT, PREVIOUS)

doc = Document()
section = doc.sections[0]
section.page_width = Cm(21)
section.page_height = Cm(29.7)
section.top_margin = Cm(1.35)
section.bottom_margin = Cm(1.3)
section.left_margin = Cm(1.6)
section.right_margin = Cm(1.6)
section.header_distance = Cm(0.6)
section.footer_distance = Cm(0.65)

styles = doc.styles
normal = styles["Normal"]
normal.font.name = "微软雅黑"
normal._element.rPr.rFonts.set(qn("w:eastAsia"), "微软雅黑")
normal._element.rPr.rFonts.set(qn("w:ascii"), "Arial")
normal._element.rPr.rFonts.set(qn("w:hAnsi"), "Arial")
normal.font.size = Pt(9.5)
normal.font.color.rgb = DARK
normal.paragraph_format.space_after = Pt(1.8)
normal.paragraph_format.line_spacing = 1.1
normal.paragraph_format.widow_control = True


def font(run, size=9.5, bold=False, color=DARK, name="微软雅黑"):
    run.font.name = name
    run._element.get_or_add_rPr().rFonts.set(qn("w:eastAsia"), name)
    run._element.rPr.rFonts.set(qn("w:ascii"), "Arial")
    run._element.rPr.rFonts.set(qn("w:hAnsi"), "Arial")
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = color
    run._element.get_or_add_rPr().append(OxmlElement("w:lang"))
    run._element.rPr[-1].set(qn("w:eastAsia"), "zh-CN")
    return run


def paragraph(text="", *, size=9.5, bold=False, color=DARK, align=None,
              before=0, after=1.8, keep=False, line=1.1):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(before)
    p.paragraph_format.space_after = Pt(after)
    p.paragraph_format.line_spacing = line
    p.paragraph_format.keep_with_next = keep
    p.paragraph_format.widow_control = True
    if align is not None:
        p.alignment = align
    if text:
        font(p.add_run(text), size=size, bold=bold, color=color)
    return p


def rich(parts, *, before=0, after=1.8, keep=False, indent=0, hanging=0, line=1.1):
    p = paragraph(before=before, after=after, keep=keep, line=line)
    if indent:
        p.paragraph_format.left_indent = Cm(indent)
    if hanging:
        p.paragraph_format.first_line_indent = Cm(-hanging)
    for text, bold, color in parts:
        font(p.add_run(text), bold=bold, color=color)
    return p


def heading(text):
    p = paragraph(text, size=12.5, bold=True, color=BLUE, before=6, after=3.2, keep=True)
    p_pr = p._p.get_or_add_pPr()
    borders = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    for key, value in (("val", "single"), ("sz", "7"), ("space", "2"), ("color", "17365D")):
        bottom.set(qn("w:" + key), value)
    borders.append(bottom)
    p_pr.append(borders)
    return p


def entry(title, meta):
    p = paragraph(before=2.8, after=1.6, keep=True)
    p.paragraph_format.tab_stops.add_tab_stop(Cm(17.7), WD_TAB_ALIGNMENT.RIGHT)
    font(p.add_run(title), size=10.2, bold=True, color=BLUE)
    if meta:
        font(p.add_run("\t" + meta), size=9.2, bold=True, color=GRAY)
    return p


def bullet(label, text):
    return rich([
        ("• ", True, BLUE),
        (label, True, DARK),
        (text, False, DARK),
    ], after=1.8, indent=0.38, hanging=0.38, line=1.09)


def field(p, instruction):
    begin = OxmlElement("w:fldChar")
    begin.set(qn("w:fldCharType"), "begin")
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = instruction
    separate = OxmlElement("w:fldChar")
    separate.set(qn("w:fldCharType"), "separate")
    text = OxmlElement("w:t")
    text.text = "1"
    end = OxmlElement("w:fldChar")
    end.set(qn("w:fldCharType"), "end")
    for element in (begin, instr, separate, text, end):
        p._r.append(element)


# 页眉信息
p = paragraph("杨顺发", size=20, bold=True, color=BLUE,
              align=WD_ALIGN_PARAGRAPH.CENTER, after=0.5)
p = paragraph("求职意向：AI 应用开发工程师（长沙）", size=11.5, bold=True, color=ACCENT,
              align=WD_ALIGN_PARAGRAPH.CENTER, after=2.5)
paragraph("17373678849  ｜  1997.02  ｜  本科·计算机科学与技术  ｜  8 年软件开发经验  ｜  全职",
          size=9.2, color=GRAY, align=WD_ALIGN_PARAGRAPH.CENTER, after=1)
paragraph("湖南文理学院芙蓉学院", size=9.2, color=GRAY,
          align=WD_ALIGN_PARAGRAPH.CENTER, after=2.5)

heading("个人概述")
paragraph("由前端逐步转型 AI 应用开发，具备 Vue、Python、TypeScript 与 Java 服务协同开发经验。当前围绕 Agent、RAG、模型网关完成工程化落地，能够把模型能力接入权限、存储、审计、评估和流式交互，而非停留在对话 Demo。",
          after=2.5, line=1.15)

heading("核心技能")
bullet("AI 应用架构：", "能够按业务边界拆分对话编排、知识检索、模型接入与权限审计；关注可维护性、降级路径和调用成本，避免简单场景过度 Agent 化。")
bullet("Agent 与会话：", "熟悉 LangGraph / ReAct、Tool Calling、L0/L1/L2 分级路由、PostgreSQL checkpoint、HITL 与 MCP；理解 MessagesState reducer、条件边、ToolNode、interrupt/resume，能手写 ReAct 状态图；掌握 CoT、ToT、Plan-and-Execute 的基本原理、适用场景与成本取舍。")
bullet("RAG 与质量评估：", "掌握文档切分、Embedding、pgvector、全文/BM25 检索、RRF 融合、Rerank、查询改写与引用溯源；使用 Recall@K、Precision@K、RAGAS 等指标驱动迭代。")
bullet("向量索引与多租户：", "掌握 HNSW、IVF-Flat、IVF-PQ 与 PQ 量化的基本原理，能围绕召回率、构建成本、内存占用和数据规模做选型；理解 PostgreSQL RLS 行级安全及共享库/独立库等多租户隔离方案。")
bullet("后端与稳定性：", "使用 Python / FastAPI、TypeScript / NestJS，参与 Java / Spring Boot 服务开发；实践 JWT、细粒度权限、OpenAI 兼容接口、限流熔断、异步任务与线程池隔离。")
bullet("数据与工程化：", "使用 MySQL、PostgreSQL / pgvector、Redis；理解事务一致性、缓存失效、连接池与密钥加密；使用 Linux、Docker Compose、日志和 Request ID 排查跨服务问题。")
bullet("前端（保留优势）：", "Vue2 / Vue3、TypeScript、Pinia、Vue Router、Vite、Element Plus、ECharts；能够实现 SSE 对话、工具步骤与人工审批等复杂交互。")

heading("工作经历")
entry("创智和宇信息技术有限公司（长沙）", "2020.10–至今｜AI 应用开发 / 前端开发工程师")
paragraph("由前端开发逐步转向 AI 模块核心开发，负责 Agent 编排、RAG、模型网关与会话链路，参与技术选型、架构拆解、风险治理和联调交付；早期承担和宇云 PaaS、智慧医保及分布式数据库云平台的前端开发。",
          after=2.5)
entry("金联达智能包装科技有限公司（深圳）", "2018.10–2020.09｜前端开发工程师")
paragraph("负责包装宝平台 Web、H5、小程序业务迭代，完成组件化、路由状态管理及多端功能交付。", after=2.5)

heading("项目经验")
entry("1. 企业级对话式 AI 智能助手平台", "2025–至今｜4 人团队")
rich([("业务与职责：", True, DARK),
      ("面向内部业务问答与操作提效，负责 Agent 会话、工具编排、RAG 接入及 SSE 链路，参与模型网关和权限体系的设计落地。", False, DARK)],
     after=2.1)
rich([("整体架构：", True, DARK),
      ("核心拆分为 6 个服务（Vue3 对话端/管理端、NestJS BFF、FastAPI Agent、Spring Boot 模型网关与 RAG 服务），按职责边界使用 MySQL、PostgreSQL（pgvector / checkpoint）和 Redis；NestJS 统一权限判定，模型网关统一模型出口。", False, DARK)],
     after=2.1, line=1.12)
bullet("分级智能路由：", "默认 auto，L0 本地规则零额外模型调用，信号冲突才进入 L1 小模型分类，失败降级 Agent；进入工具链后由 L2 模型自决是否调用工具。每轮仅执行一条链，支持强制 normal/agent 与全局回滚，路由结果同步 SSE 徽章和网关调用日志。")
bullet("统一会话与双轨持久化：", "普通/Agent 共用会话与展示历史，前端只发本轮新消息；PG checkpoint 与 MySQL messages 分别承担图状态恢复和展示持久化。普通链从 messages 重建上下文，混合切链时校验并重建推理轨，审批恢复强制 Agent，避免双答案并行与切链失忆。")
bullet("工具治理与人工审批：", "内部工具进程内调用，第三方工具通过 MCP 配置化接入并支持故障降级；敏感写操作先 interrupt 挂起，审批后从断点恢复，再由 NestJS 按操作者身份二次鉴权并记录审计，避免把前端确认当作最终授权。")
bullet("模型网关与成本治理：", "实现多渠道调度、QPM/TPM 限流、熔断及调用计量；TPM 采用请求前预扣、响应后按真实 usage 结算、失败退还，流式请求在流末提取用量；Redis 异常时降级本地计数，恢复后自动探活。")
bullet("权限与密钥管理：", "落地 JWT、部门数据范围、职级继承与个人覆盖的权限模型，权限变更同步失效网关缓存；渠道及外部工具密钥集中管理，支持 AES-256-GCM 加密存储，减少密钥在前端和多个服务配置中的扩散。")
bullet("框架与 Prompt 治理：", "通过裸钩子装配 Prompt 模板与 Context 观测，实现 Agent 核心与业务解耦；模板支持 DB 激活、缓存预热及使用归因，模板或观测加载失败时降级，不阻断对话主链路。")
bullet("流式交互与可观测：", "通过 astream_events 拆分正文、思考、工具开始/结束和审批事件，统一异常为可读 error 事件；记录 Request ID、检索片段、上下文构成、token 水位与调用耗时，观测写入失败不影响主链路。")
bullet("质量保障：", "建设独立评测包，覆盖工具选择、端到端流程、回答质量、Prompt 回归和检索召回 5 类套件；输出 JSON 报告与失败退出码，可接入 CI，用真实模型验证线上同套 Agent 装配。")
rich([("持续优化：", True, ACCENT),
      ("以真实 tokenizer 替代经验估算，补充长历史裁剪/压缩策略；沉淀路由 badcase 回归集，持续扩充评估数据并完善跨服务 Trace 可视化。", False, GRAY)],
     after=2.5)

entry("2. 企业级私有文档问答与知识库平台（RAG）", "2025–至今｜独立负责")
rich([("业务与职责：", True, DARK),
      ("针对企业文档分散、检索低效的问题，独立完成为内部页面与外部系统提供的知识库问答服务，覆盖需求拆解、入库、检索、生成、开放接口与评估。", False, DARK)],
     after=2.1)
bullet("生产化存储与文档一致性：", "将 ChromaDB 原型迁移至 PostgreSQL / pgvector，配置 HNSW 索引；文档元数据、向量片段与全文索引同事务写入/删除，并通过咨询锁处理同名文档并发重传，降低重复数据与元数据不一致风险。")
bullet("混合检索与降级：", "采用 500/50 递归切分，并行执行向量语义召回和 PG FTS 关键词召回，使用 RRF（k=60）融合后交给 gte-rerank-v2 精排；单路检索异常可降级为另一路，Rerank 失败回退 RRF，兼顾精确术语命中、语义召回和链路可用性。")
bullet("可信回答与流式输出：", "对多轮问题先改写为独立查询；无有效资料或 Rerank 置信度过低时直接兜底、不调用大模型，回答附 [资料 N] 引用；SSE 先推来源再逐 token 输出，阻塞检索通过线程池隔离。")
bullet("空间隔离与开放接口：", "文档、检索与缓存均按 space_id 隔离，避免跨空间数据串用；人工访问使用 JWT，系统间检索使用 X-Service-Key，统一接口契约供 Agent 按需调用。")
bullet("缓存与评估闭环：", "实现精确答案缓存和基于 pgvector 的语义缓存，文档变更后按空间失效，缓存异常自动绕过；接入 RAGAS 的忠实度、答案相关性、上下文精度/召回率评估，并支持测试集生成与召回评测。")
rich([("持续优化：", True, ACCENT),
      ("后续可扩展 Office / OCR 文档解析，并补充更大规模、越权与对抗性测试集。", False, GRAY)], after=2.5)

entry("3. 和宇云 PaaS 平台、分布式数据库云平台", "2020.10–2025｜30 人团队")
bullet("前端与权限交付：", "参与前端技术选型和组件化规范，开发分布式权限模块与动态路由，按公司/个人控制资源访问；基于 ECharts 完成主机监控与告警可视化。")

entry("4. 贵联控股－包装宝平台系统", "2018.10–2020.09｜8 人团队")
bullet("多端业务开发：", "使用 Vue 完成 Web / H5 / 小程序相关功能交付，负责路由、状态管理、公共组件及 axios 接口封装，积累复杂业务页面的工程化经验。")

# 页脚与页码
footer = section.footer
fp = footer.paragraphs[0]
fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
font(fp.add_run("杨顺发  ｜  AI 应用开发工程师    第 "), size=8, color=GRAY)
field(fp.add_run(), "PAGE")
font(fp.add_run(" 页 / 共 "), size=8, color=GRAY)
field(fp.add_run(), "NUMPAGES")
font(fp.add_run(" 页"), size=8, color=GRAY)
for run in fp.runs:
    font(run, size=8, color=GRAY)

# 文档属性与打印设置
doc.core_properties.title = "杨顺发－AI 应用开发工程师简历"
doc.core_properties.subject = "Agent、RAG、模型网关与企业级 AI 应用工程化"
doc.core_properties.author = "杨顺发"
doc.core_properties.keywords = "AI应用开发, LangGraph, RAG, Agent, FastAPI, pgvector"
settings = doc.settings._element
update = OxmlElement("w:updateFields")
update.set(qn("w:val"), "true")
settings.append(update)

OUT.parent.mkdir(parents=True, exist_ok=True)
try:
    doc.save(OUT)
except PermissionError:
    # 原文件可能正在 WPS/Word 中预览，保留它并输出增强版，不强制关闭用户进程。
    OUT = OUT.with_name(OUT.stem + "-技术增强版.docx")
    doc.save(OUT)
print(f"SAVED: {OUT}")
print(f"BACKUP: {BACKUP}")
print(f"PARAGRAPHS: {len(doc.paragraphs)}")
print(f"CHARACTERS: {sum(len(p.text) for p in doc.paragraphs)}")
