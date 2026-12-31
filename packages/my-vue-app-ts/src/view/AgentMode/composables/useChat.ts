/**
 * 核心聊天域(composable):
 * SSE 流消费(route/token/reasoning/tool_start/tool_end/approval_request/done)、
 * 请求构建(智能路由统一契约:只发本轮新消息,推理上下文由服务端提供)、
 * HITL 审批恢复、发送/重发/重新生成/终止、条数上限弹窗。
 * 复制等纯展示操作在 useChat 内一并导出,供 MessageItem 注入使用。
 */
import { ref } from "vue";
import type { Ref } from "vue";
import { patch } from "../../../axios";
import { fetchSSE } from "../../../axios/sse";
import type {
  Attachment,
  ChatMessage,
  Conversation,
  ApprovalItem,
  RouteInfo,
  RouteMode,
  SerializedAttachment,
} from "../types";

/** 从后端错误响应里提取可读原因(统一 { error: { message } } 格式) */
const extractApiError = (error: unknown): string => {
  let text = (error as Error)?.message || String(error);
  for (let i = 0; i < 3; i++) {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) break;
    try {
      const j = JSON.parse(match[0]);
      const next = j?.error?.message ?? j?.message;
      if (typeof next !== "string" || next === text) break;
      text = next;
    } catch {
      break;
    }
  }
  return text;
};

export function useChat(deps: {
  isLoading: Ref<boolean>;
  scrollToBottom: (force?: boolean) => Promise<void> | void;
  currentModel: Ref<string>;
  thinkingEnabled: Ref<boolean>;
  searchEnabled: Ref<boolean>;
  routeMode: Ref<RouteMode>;
  activeConv: Ref<Conversation>;
  activeId: Ref<string>;
  conversations: Ref<Conversation[]>;
  newChat: () => void;
  ensureServerConv: (conv: Conversation) => Promise<void>;
  userInput: Ref<string>;
  attachments: Ref<Attachment[]>;
  hasUploading: Ref<boolean>;
  stopVoice: () => void;
  resetAfterSend: () => void;
  focusInput: () => void;
}) {
  const {
    isLoading,
    scrollToBottom,
    currentModel,
    thinkingEnabled,
    searchEnabled,
    routeMode,
    activeConv,
    activeId,
    conversations,
    newChat,
    ensureServerConv,
    userInput,
    attachments,
    hasUploading,
    stopVoice,
    resetAfterSend,
    focusInput,
  } = deps;

  // 消息操作:复制(剪贴板 API 不可用时降级 execCommand)
  const copiedIndex = ref(-1);
  const copyMessage = async (msg: ChatMessage, index: number): Promise<void> => {
    try {
      await navigator.clipboard.writeText(msg.content);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = msg.content;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    copiedIndex.value = index;
    setTimeout(() => {
      if (copiedIndex.value === index) copiedIndex.value = -1;
    }, 1500);
  };

  // 历史消息转 OpenAI 格式:文档文本拼到用户消息,图片仅最后一条带 image_url
  const toOpenAIMessage = (m: ChatMessage, isLast: boolean) => {
    const atts = m.attachments ?? [];
    let text = m.content;
    for (const a of atts) {
      if (a.type === "file" && a.text)
        text += `\n\n【附件文档:${a.name}】\n${a.text}`;
    }
    const images = isLast ? atts.filter((a) => a.type === "image" && a.url) : [];
    if (!isLast && atts.some((a) => a.type === "image")) {
      text += "\n\n(用户此前上传过图片)";
    }
    if (images.length === 0) return { role: m.role, content: text };
    return {
      role: m.role,
      content: [
        { type: "text", text },
        ...images.map((a) => ({ type: "image_url", image_url: { url: a.url } })),
      ],
    };
  };

  // 附件随聊天请求带给服务端(展示元数据;文档文本已拼进 content)
  const serializeAttachments = (
    atts: ChatMessage["attachments"],
  ): SerializedAttachment[] =>
    (atts ?? []).map((a) => ({
      type: a.type,
      name: a.name,
      fileId: a.fileId,
    }));

  // 走 FastAPI 的 SSE 流(自定义事件流):token/tool_start/tool_end/done/error
  let abortController: AbortController | null = null;

  // 通用 SSE 消费:把一轮流式输出写进 assistantMsg。
  // runAgent(新提问)与 submitApproval(HITL 审批恢复)共用。
  // 渲染节流:token 高频到达时按 RENDER_INTERVAL 合帧,避免每 token 强制重渲染
  const streamChat = async (
    _conv: Conversation,
    assistantMsg: ChatMessage,
    body: Record<string, unknown>,
  ): Promise<void> => {
    isLoading.value = true;
    abortController = new AbortController();
    const { signal } = abortController;

    const RENDER_INTERVAL = 120;
    let lastRender = 0;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const flush = (): void => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      assistantMsg.loading = false;
      scrollToBottom();
      lastRender = Date.now();
    };
    const scheduleFlush = (): void => {
      const elapsed = Date.now() - lastRender;
      if (elapsed >= RENDER_INTERVAL) flush();
      else if (!flushTimer)
        flushTimer = setTimeout(flush, RENDER_INTERVAL - elapsed);
    };

    try {
      await fetchSSE({
        url: "/api/v1/chat/completions",
        body,
        signal,
        onEvent: ({ event, data }) => {
          switch (event) {
            case "route":
              // 智能路由:服务端实际执行的链路(auto 模式下由 L0/L1 决定),
              // 徽章即时展示,并随消息落库 flags 在刷新后保留
              assistantMsg.route = {
                mode: (data.mode as RouteInfo["mode"]) || "auto",
                chain: (data.chain as RouteInfo["chain"]) || "normal",
                layer: (data.layer as RouteInfo["layer"]) || "L0",
                reason: (data.reason as string) || "",
              };
              break;
            case "token":
              // 正文开始 = 思考结束:自动收起思考面板(用户仍可手动展开)
              assistantMsg.reasoningStreaming = false;
              if (assistantMsg.reasoningOpen !== undefined) {
                assistantMsg.reasoningOpen = false;
              }
              assistantMsg.content += (data.content as string) || "";
              scheduleFlush();
              break;
            case "reasoning":
              // 思考过程流式透传:与正文分开累积;思考 token 一出现就默认展开
              assistantMsg.reasoningStreaming = true;
              if (assistantMsg.reasoningOpen === undefined) {
                assistantMsg.reasoningOpen = true;
              }
              assistantMsg.reasoning =
                (assistantMsg.reasoning || "") + ((data.content as string) || "");
              scheduleFlush();
              break;
            case "approval_request":
              // HITL:图在写操作工具内 interrupt 暂停,渲染审批卡片;
              // 进行中的工具步骤标记为"已暂停"(不再转圈),等待用户决策
              (assistantMsg.toolSteps || []).forEach((s) => {
                if (s.status === "running") s.status = "paused";
              });
              assistantMsg.approval = {
                items: (data.items as ChatMessage["approval"])?.items || [],
              };
              scheduleFlush();
              break;
            case "tool_start":
              // 工具调用步骤:可折叠步骤列表,进行中自动展开
              if (!assistantMsg.toolSteps) assistantMsg.toolSteps = [];
              assistantMsg.toolSteps.push({
                name: (data.name as string) || "tool",
                args: (data.args as Record<string, unknown>) || {},
                status: "running",
                result: "",
              });
              assistantMsg.toolStepsOpen = true;
              scheduleFlush();
              break;
            case "tool_end": {
              // 收尾最后一个进行中的步骤(优先同名);全部完成时自动收起
              const steps = assistantMsg.toolSteps || [];
              const toolName = data.name as string | undefined;
              let target =
                [...steps]
                  .reverse()
                  .find(
                    (s) => s.status === "running" && s.name === toolName,
                  ) || [...steps].reverse().find((s) => s.status === "running");
              if (target) {
                target.status = "done";
                target.result = String(data.result ?? "").slice(0, 300);
              }
              if (!steps.some((s) => s.status === "running")) {
                assistantMsg.toolStepsOpen = false;
              }
              scheduleFlush();
              break;
            }
            case "done":
              break;
          }
        },
      });
      flush();
    } catch (error) {
      if (signal.aborted) {
        assistantMsg.aborted = true;
        if (!assistantMsg.content) assistantMsg.content = "已终止回答";
      } else {
        console.error(error);
        assistantMsg.content = `请求失败:${extractApiError(error)}`;
        assistantMsg.error = true;
      }
    } finally {
      // 兜底关闭:任何结束路径(完成/出错/终止)都不允许工具步骤一直转圈
      const steps = assistantMsg.toolSteps || [];
      steps.forEach((s) => {
        if (s.status === "running") s.status = "done";
      });
      if (!steps.some((s) => s.status === "running")) {
        assistantMsg.toolStepsOpen = false;
      }
      assistantMsg.loading = false;
      assistantMsg.reasoningStreaming = false;
      isLoading.value = false;
      abortController = null;
      scrollToBottom();
      // 助手消息(含出错/终止标志)由服务端在流收尾时统一落库
    }
  };

  const runAgent = async (
    conv: Conversation,
    extra: Record<string, unknown> = {},
  ): Promise<void> => {
    conv.messages.push({
      id: crypto.randomUUID(),
      role: "assistant",
      content: "",
      loading: true,
    });
    const assistantMsg = conv.messages[conv.messages.length - 1];
    scrollToBottom(true);

    const rawMessages = conv.messages.slice(0, -1);
    const lastUserMsg = [...rawMessages]
      .reverse()
      .find((m) => m.role === "user");
    // 智能路由统一契约:无论哪种模式都只发本轮新消息,历史上下文由服务端
    // 提供(Agent 链走 checkpoint,普通链走展示轨道投影),auto 切链不丢记忆;
    // regenerate 发空 + keep 标记(服务端截断历史后从服务端重载)
    const messages =
      extra.regenerate || !lastUserMsg
        ? []
        : [toOpenAIMessage(lastUserMsg, true)];

    await streamChat(conv, assistantMsg, {
      model: currentModel.value,
      messages,
      stream: true,
      // 思考模式始终显式传布尔值:不传时上游思考型模型默认开思考,
      // 必须显式 false 才会关闭
      enable_thinking: thinkingEnabled.value,
      // 联网搜索显式传布尔值:仅用户开启才搜索(后端已取消渠道级默认强制,
      // 防隐性搜索 token 消耗);Agent 链会忽略此字段(联网由显式工具完成)
      enable_search: searchEnabled.value,
      // 智能路由模式:auto 由服务端 L0/L1 决定链路;normal/agent 为用户强制
      route_mode: routeMode.value,
      // HITL:会话 id 作为 LangGraph thread_id,审批断点按它定位
      conversation_id: conv.id,
      // 展示元数据:服务端落库本轮用户消息用(文档文本已在 content 内)
      ...(lastUserMsg && !extra.regenerate
        ? { attachments: serializeAttachments(lastUserMsg.attachments) }
        : {}),
      ...extra,
    });
  };

  // HITL 审批:把批准/拒绝决策发回后端,图从 interrupt 断点恢复执行,
  // 恢复后的输出流进一条新的 assistant 消息
  const submitApproval = async (
    msg: ChatMessage,
    decision: "approve" | "reject",
  ): Promise<void> => {
    if (isLoading.value) return;
    const conv = activeConv.value;
    msg.approval = null; // 审批卡片一次性
    conv.messages.push({
      id: crypto.randomUUID(),
      role: "assistant",
      content: "",
      loading: true,
    });
    const assistantMsg = conv.messages[conv.messages.length - 1];
    scrollToBottom(true);
    await streamChat(conv, assistantMsg, {
      model: currentModel.value,
      messages: [], // resume 路径不读 messages
      stream: true,
      route_mode: "agent", // 审批恢复语义上必须走 Agent 断点
      conversation_id: conv.id,
      resume: { decision },
    });
  };

  // HITL 交互式审批:审批卡片里的职级选择与理由填写状态
  // key 用 msg.approval.items[0].id(interrupt id),value 存 {jobLevelId, reason}
  const approvalSelections = ref(new Map<string, { jobLevelId?: number | null; reason?: string }>());

  // 提交带选项的审批(职级调整):把用户选择的职级 id 和理由一起塞进 resume
  const submitApprovalWithOptions = async (
    msg: ChatMessage,
    item: ApprovalItem,
    decision: "approve" | "reject",
  ): Promise<void> => {
    if (isLoading.value) return;
    const conv = activeConv.value;
    msg.approval = null;
    conv.messages.push({
      id: crypto.randomUUID(),
      role: "assistant",
      content: "",
      loading: true,
    });
    const assistantMsg = conv.messages[conv.messages.length - 1];
    scrollToBottom(true);

    const sel = approvalSelections.value.get(item.id) || {};
    const resume: Record<string, unknown> = { decision };
    if (decision === "approve") {
      resume.jobLevelId = sel.jobLevelId || null;
      resume.reason = sel.reason || "";
    }
    // 提交后清理本地选择状态,避免内存泄漏
    approvalSelections.value.delete(item.id);

    await streamChat(conv, assistantMsg, {
      model: currentModel.value,
      messages: [],
      stream: true,
      route_mode: "agent", // 审批恢复语义上必须走 Agent 断点
      conversation_id: conv.id,
      resume,
    });
  };

  // 终止当前正在进行的回答;终止后 isLoading 复位,可再次发送
  const stopAgent = (): void => {
    abortController?.abort();
  };

  // 单个对话的消息条数上限(用户 + 助手合计)
  const MAX_MESSAGES = 50;
  // 条数超限提示弹窗
  const limitDialogOpen = ref(false);

  // 达到条数上限:弹出提示,确认后新建对话
  const checkMessageLimit = (conv: Conversation): boolean => {
    if (conv.messages.length < MAX_MESSAGES) return false;
    limitDialogOpen.value = true;
    return true;
  };

  // 弹窗「确定」:关闭弹窗并切换到新对话;已有空白新对话时直接跳转,不再重复创建
  const confirmNewChat = (): void => {
    limitDialogOpen.value = false;
    // 只看已加载的会话:未加载的服务端会话 messages 为空,不能误判为空白对话
    const empty = conversations.value.find(
      (c) => c.loaded && c.messages.length === 0,
    );
    if (empty) {
      activeId.value = empty.id;
      focusInput();
    } else {
      newChat();
    }
  };

  const handleSend = async (): Promise<void> => {
    const text = userInput.value.trim();
    if (
      (!text && attachments.value.length === 0) ||
      isLoading.value ||
      hasUploading.value
    )
      return;

    stopVoice(); // 发送前先停录音,避免识别结果追加到已清空的输入框

    const conv = activeConv.value;
    if (checkMessageLimit(conv)) return; // 达到上限,当前消息不发送
    const atts = (attachments.value ?? []).map((a) => ({ ...a }));
    attachments.value = [];
    resetAfterSend();

    // 记录用户消息;首条消息作为会话标题
    const content = text || "请查看我上传的附件";
    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content,
      attachments: atts,
    };
    conv.messages.push(userMsg);
    const isFirstMessage = conv.messages.length === 1;
    if (conv.title === "新对话") conv.title = content.slice(0, 20);

    try {
      // 本地草稿先落库为服务端会话(conversation_id 是聊天请求的必备字段);
      // 用户消息由服务端在聊天流程中落库,前端不再逐条追加
      await ensureServerConv(conv);
      if (isFirstMessage) {
        patch(`/v1/conversations/${conv.id}`, { title: conv.title }).catch(
          (error) => console.error("更新会话标题失败", error),
        );
      }
    } catch (error) {
      console.error("会话落库失败,本次消息仅保存在本地", error);
    }
    runAgent(conv);
  };

  // 重发:把该用户消息内容作为新消息再次发送
  const resendMessage = async (msg: ChatMessage): Promise<void> => {
    if (isLoading.value) return;
    const conv = activeConv.value;
    if (checkMessageLimit(conv)) return;
    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: msg.content,
    };
    conv.messages.push(userMsg);
    try {
      await ensureServerConv(conv);
    } catch (error) {
      console.error("会话落库失败", error);
    }
    runAgent(conv);
  };

  // 重新生成:删除该助手回复及其后的所有消息,基于之前的上下文重新请求。
  // 发空消息 + keep 标记:auto/normal 模式服务端截断展示轨道后从服务端
  // 历史重跑;强制 agent 模式从对应 checkpoint 分叉重跑(真正回到该时点)
  const regenerate = (index: number): void => {
    if (isLoading.value) return;
    const conv = activeConv.value;
    conv.messages.splice(index);
    runAgent(conv, { regenerate: { keep: index } });
  };

  // 工具步骤块(模板用,避免模板内联箭头函数):
  const toolStepsRunning = (msg: ChatMessage): boolean =>
    (msg.toolSteps || []).some((s) => s.status === "running");

  // 步骤块 summary 文案:"调用工具 2 个 · 进行中/等待审批/已完成"
  const toolStepSummary = (msg: ChatMessage): string => {
    const steps = msg.toolSteps || [];
    const state = steps.some((s) => s.status === "running")
      ? "进行中"
      : steps.some((s) => s.status === "paused")
        ? "等待审批"
        : "已完成";
    return `调用工具 ${steps.length} 个 · ${state}`;
  };

  // 单步参数摘要(截断,完整参数不必上屏)
  const toolArgsSummary = (step: { args: Record<string, unknown> }): string => {
    const s = JSON.stringify(step.args || {});
    return s.length > 60 ? s.slice(0, 60) + "…" : s;
  };

  return {
    copiedIndex,
    copyMessage,
    submitApproval,
    submitApprovalWithOptions,
    approvalSelections,
    stopAgent,
    limitDialogOpen,
    confirmNewChat,
    handleSend,
    resendMessage,
    regenerate,
    toolStepsRunning,
    toolStepSummary,
    toolArgsSummary,
  };
}
