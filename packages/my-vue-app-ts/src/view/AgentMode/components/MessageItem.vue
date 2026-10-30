<template>
  <div :class="['msg-row', msg.role]">
    <div class="msg-col">
      <div :class="['bubble', { 'error-bubble': msg.error }]">
        <div v-if="msg.attachments?.length" class="msg-attach-list">
          <template v-for="(att, i) in msg.attachments" :key="i">
            <img
              v-if="att.type === 'image'"
              :src="att.url"
              :alt="att.name"
              class="msg-attach-thumb clickable"
              @click="previewImage = att.url ?? null"
            />
            <span v-else class="msg-attach-file">
              <svg
                viewBox="0 0 24 24"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path
                  d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"
                />
                <path d="M14 2v6h6" />
              </svg>
              {{ att.name }}
            </span>
          </template>
        </div>
        <!-- 思考过程(reasoning SSE 事件):思考一开始默认展开,思考结束自动收起;
             思考进行中标题显示动态提示,告知用户正文需等思考完成才生成 -->
        <details v-if="msg.reasoning" class="reasoning" :open="msg.reasoningOpen">
          <summary>
            <svg
              v-if="msg.reasoningStreaming"
              viewBox="0 0 24 24" width="12" height="12" fill="none"
              stroke="currentColor" stroke-width="2" stroke-linecap="round"
              stroke-linejoin="round" class="tool-spin reasoning-spin"
            >
              <path d="M12 2v4"/><path d="M12 18v4"/><path d="m4.93 4.93 2.83 2.83"/><path d="m16.24 16.24 2.83 2.83"/><path d="M2 12h4"/><path d="M18 12h4"/><path d="m4.93 19.07 2.83-2.83"/><path d="m16.24 7.76 2.83-2.83"/>
            </svg>
            <span v-if="msg.reasoningStreaming" class="reasoning-hint">
              深度思考中…正文将在思考完成后生成
            </span>
            <template v-else>思考过程</template>
          </summary>
          <div class="reasoning-body">{{ msg.reasoning }}</div>
        </details>
        <span v-if="msg.loading" class="typing"><i></i><i></i><i></i></span>
        <!-- 智能路由徽章:本轮实际执行链路(SSE route 事件 / 历史消息 flags),
             hover 显示决策原因;仅 auto 模式与非 forced 层展示决策层标识 -->
        <span
          v-if="msg.role === 'assistant' && msg.route"
          class="route-badge"
          :class="{ 'is-agent': msg.route.chain === 'agent' }"
          :title="msg.route.reason"
        >
          <svg
            viewBox="0 0 24 24"
            width="11"
            height="11"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <rect x="3" y="4" width="6" height="5" rx="1.5" />
            <rect x="3" y="15" width="6" height="5" rx="1.5" />
            <rect x="15" y="9.5" width="6" height="5" rx="1.5" />
            <path d="M9 6.5h3a2 2 0 0 1 2 2v3M9 17.5h3a2 2 0 0 0 2-2v-3" />
          </svg>
          {{ routeBadgeText(msg) }}
        </span>
        <!-- 工具调用步骤(tool_start/tool_end 事件):可折叠步骤列表,
             进行中自动展开+转圈,审批暂停显示⏸,全部完成自动收起 -->
        <details v-if="msg.toolSteps?.length" class="tool-steps" :open="msg.toolStepsOpen">
          <summary>
            <svg
              v-if="toolStepsRunning(msg)"
              viewBox="0 0 24 24" width="13" height="13" fill="none"
              stroke="currentColor" stroke-width="2" stroke-linecap="round"
              stroke-linejoin="round" class="tool-spin"
            >
              <path d="M12 2v4"/><path d="M12 18v4"/><path d="m4.93 4.93 2.83 2.83"/><path d="m16.24 16.24 2.83 2.83"/><path d="M2 12h4"/><path d="M18 12h4"/><path d="m4.93 19.07 2.83-2.83"/><path d="m16.24 7.76 2.83-2.83"/>
            </svg>
            <span v-else class="tool-wrench">🔧</span>
            {{ toolStepSummary(msg) }}
          </summary>
          <div class="tool-steps-body">
            <div v-for="(s, si) in msg.toolSteps" :key="si" class="tool-step">
              <span
                :class="['tool-step-icon', `is-${s.status}`]"
                :title="s.status === 'running' ? '进行中' : s.status === 'paused' ? '等待审批' : '已完成'"
              >
                <svg
                  v-if="s.status === 'running'"
                  viewBox="0 0 24 24" width="12" height="12" fill="none"
                  stroke="currentColor" stroke-width="2" stroke-linecap="round"
                  stroke-linejoin="round" class="tool-spin"
                >
                  <path d="M12 2v4"/><path d="M12 18v4"/><path d="m4.93 4.93 2.83 2.83"/><path d="m16.24 16.24 2.83 2.83"/><path d="M2 12h4"/><path d="M18 12h4"/><path d="m4.93 19.07 2.83-2.83"/><path d="m16.24 7.76 2.83-2.83"/>
                </svg>
                <template v-else-if="s.status === 'paused'">⏸</template>
                <template v-else>✓</template>
              </span>
              <span class="tool-step-name">{{ s.name }}</span>
              <span class="tool-step-args">{{ toolArgsSummary(s) }}</span>
              <div v-if="s.result" class="tool-step-result">
                {{ s.result }}
              </div>
            </div>
          </div>
        </details>
        <!-- assistant 的文字内容:与工具步骤独立渲染(工具调用和正文可同时存在),
             不能用 v-else-if 挂在 toolSteps 后面,否则有工具调用的回复正文永远不显示 -->
        <template v-if="msg.role === 'assistant'">
          <!-- 后端标识或实时判定为 markdown 的回复:用 Markdown 渲染(图片点击可放大) -->
          <div
            v-if="shouldRenderMarkdown(msg)"
            class="markdown-body"
            v-html="renderMarkdown(msg.content)"
            @click="onMarkdownClick"
          ></div>
          <template v-else>
            <template v-for="(seg, si) in renderSegments(msg.content)" :key="si">
              <img
                v-if="seg.type === 'image'"
                :src="seg.url"
                :alt="seg.alt"
                class="msg-attach-thumb clickable"
                @click="previewImage = seg.url ?? null"
              />
              <template v-else>{{ seg.text }}</template>
            </template>
          </template>
        </template>
        <template v-else>{{ msg.content }}</template>
        <ApprovalCard
          v-if="msg.approval?.items?.length"
          :msg="msg"
          :approval="msg.approval"
        />
      </div>
      <div v-if="!msg.loading" class="msg-actions">
        <button
          class="action-btn"
          :title="copiedIndex === index ? '已复制' : '复制'"
          @click="copyMessage(msg, index)"
        >
          <svg
            v-if="copiedIndex !== index"
            viewBox="0 0 24 24"
            width="15"
            height="15"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <rect x="9" y="9" width="12" height="12" rx="2" />
            <path d="M5 15V5a2 2 0 0 1 2-2h10" />
          </svg>
          <svg
            v-else
            viewBox="0 0 24 24"
            width="15"
            height="15"
            fill="none"
            stroke="currentColor"
            stroke-width="2.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M20 6 9 17l-5-5" />
          </svg>
        </button>
        <button
          v-if="msg.role === 'assistant' && index > 0"
          class="action-btn"
          title="重新生成"
          @click="regenerate(index)"
        >
          <svg
            viewBox="0 0 24 24"
            width="15"
            height="15"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <path d="M21 3v6h-6" />
          </svg>
        </button>
        <button
          v-if="msg.role === 'user'"
          class="action-btn"
          :disabled="isLoading"
          :title="isLoading ? '回答生成中,暂不可重发' : '重发'"
          @click="resendMessage(msg)"
        >
          <svg
            viewBox="0 0 24 24"
            width="15"
            height="15"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="m22 2-7 20-4-9-9-4z" />
            <path d="M22 2 11 13" />
          </svg>
        </button>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { inject } from "vue";
import { agentKey } from "../context";
import type { ChatMessage } from "../types";
import ApprovalCard from "./ApprovalCard.vue";

defineProps<{
  msg: ChatMessage;
  /** 消息在当前会话中的位置(复制高亮/重新生成/重发用) */
  index: number;
}>();

const ctx = inject(agentKey)!;
const {
  isLoading,
  previewImage,
  renderSegments,
  renderMarkdown,
  shouldRenderMarkdown,
  onMarkdownClick,
  copiedIndex,
  copyMessage,
  regenerate,
  resendMessage,
  toolStepsRunning,
  toolStepSummary,
  toolArgsSummary,
} = ctx;

/** 路由徽章文案:实际链路 + 决策层(auto 模式下才有路由信息) */
const routeBadgeText = (msg: ChatMessage): string => {
  const route = msg.route;
  if (!route) return "";
  const chain = route.chain === "agent" ? "Agent" : "普通聊天";
  const layerMap: Record<string, string> = {
    forced: "指定",
    global: "全局",
    L0: "规则",
    L1: "分类",
  };
  return route.layer === "forced" ? chain : `${chain} · ${layerMap[route.layer] ?? route.layer}`;
};
</script>

<style scoped>
/* 智能路由徽章:小号圆角 pill,普通链灰 / Agent 链蓝 */
.route-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 6px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 16px;
  color: #646a73;
  background: #f2f2f4;
  cursor: default;
}

.route-badge.is-agent {
  color: #0a7aff;
  background: #f0f7ff;
}

.msg-row {
  max-width: 768px;
  margin: 0 auto 16px;
  display: flex;
}

.msg-row.user {
  justify-content: flex-end;
}

.msg-row.assistant {
  justify-content: flex-start;
}

.msg-col {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  max-width: 100%;
  /* flex 子项默认 min-width:auto,不设 0 时长内容会撑破容器产生横向滚动 */
  min-width: 0;
}

.msg-row.user .msg-col {
  align-items: flex-end;
  max-width: 100%;
  min-width: 0;
}

.msg-actions {
  display: flex;
  gap: 2px;
  margin-top: 2px;
  opacity: 0;
  transition: opacity 0.15s;
}

.msg-row:hover .msg-actions {
  opacity: 1;
}

.msg-row.user .msg-actions {
  justify-content: flex-end;
}

.action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #8a8f99;
  cursor: pointer;
}
.action-btn:hover {
  background: #f2f2f4;
  color: #1f2329;
}

/* 禁用态(回答生成中):置灰且不可点击 */
.action-btn:disabled,
.action-btn:disabled:hover {
  background: transparent;
  color: #d4d6dc;
  cursor: not-allowed;
}

.bubble {
  padding: 10px 14px;
  border-radius: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  /* 气泡不超出消息列;长 URL / 无空格字符串强制断行 */
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  overflow-wrap: anywhere;
}

.msg-row.user .bubble {
  background: #f2f2f4;
  max-width: 100%;
  box-sizing: border-box;
  border-top-right-radius: 4px;
}

.msg-row.assistant .bubble {
  background: transparent;
  padding-left: 0;
  padding-right: 0;
}

/* ===== Markdown 渲染内容(v-html 生成的标签需用 :deep 命中) ===== */
/* 渲染出的 HTML 自带块级结构,不再保留 pre-wrap 换行 */
.bubble:has(.markdown-body) {
  white-space: normal;
}

:deep(.markdown-body) {
  line-height: 1.7;
  font-size: 14px;
  color: #1f2329;
  /* 内容不撑破气泡:长串强制断行,宽块(代码/表格)内部横向滚动 */
  max-width: 100%;
  min-width: 0;
  overflow-wrap: anywhere;
}
:deep(.markdown-body h1),
:deep(.markdown-body h2),
:deep(.markdown-body h3),
:deep(.markdown-body h4) {
  margin: 14px 0 8px;
  line-height: 1.4;
}
:deep(.markdown-body h1) {
  font-size: 20px;
}
:deep(.markdown-body h2) {
  font-size: 18px;
}
:deep(.markdown-body h3) {
  font-size: 16px;
}
:deep(.markdown-body h4) {
  font-size: 15px;
}
:deep(.markdown-body p) {
  margin: 8px 0;
}
:deep(.markdown-body ul),
:deep(.markdown-body ol) {
  margin: 8px 0;
  padding-left: 22px;
}
:deep(.markdown-body li) {
  margin: 4px 0;
}
:deep(.markdown-body a) {
  color: #0a7aff;
  text-decoration: none;
}
:deep(.markdown-body a:hover) {
  text-decoration: underline;
}
:deep(.markdown-body code) {
  /* 全局 style.css 里 code 是 inline-flex,行内代码改回 inline,长代码才能随文换行 */
  display: inline;
  background: #f2f2f4;
  border-radius: 4px;
  padding: 2px 5px;
  font-size: 13px;
  font-family: Consolas, Monaco, monospace;
}
:deep(.markdown-body pre) {
  background: #f7f8fa;
  border-radius: 8px;
  padding: 12px 14px;
  overflow-x: auto;
  margin: 10px 0;
}
:deep(.markdown-body pre code) {
  background: transparent;
  color: inherit;
  padding: 0;
}
:deep(.markdown-body blockquote) {
  margin: 10px 0;
  padding: 4px 12px;
  border-left: 3px solid #d9dade;
  color: #6b7280;
}
:deep(.markdown-body table) {
  border-collapse: collapse;
  margin: 10px 0;
  width: 100%;
  /* 宽表格不撑破容器,表格自身出现横向滚动条 */
  display: block;
  overflow-x: auto;
}
:deep(.markdown-body th),
:deep(.markdown-body td) {
  border: 1px solid #e5e5e8;
  padding: 6px 10px;
  text-align: left;
}
:deep(.markdown-body th) {
  background: #f7f7f9;
}
:deep(.markdown-body img) {
  max-width: 100%;
  border-radius: 8px;
  cursor: zoom-in;
}
:deep(.markdown-body hr) {
  border: none;
  border-top: 1px solid #e5e5e8;
  margin: 14px 0;
}

/* ===== 代码块(头部语言栏 + 复制 + 行号 + 浅色高亮) ===== */
:deep(.code-block) {
  margin: 10px 0;
  border: 1px solid #ececf0;
  border-radius: 10px;
  overflow: hidden;
  background: #f7f8fa;
  max-width: 100%;
}
:deep(.code-header) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px;
  background: #f0f0f3;
  border-bottom: 1px solid #ececf0;
}
:deep(.code-lang) {
  font-size: 12px;
  color: #6b7280;
  font-family: Consolas, Monaco, monospace;
}
:deep(.code-copy-btn) {
  border: none;
  background: transparent;
  font-size: 12px;
  color: #6b7280;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
}
:deep(.code-copy-btn:hover) {
  background: #e5e5e8;
  color: #1f2329;
}
:deep(.code-body) {
  margin: 0;
  padding: 10px 0;
  overflow-x: auto;
  background: transparent;
  counter-reset: codeline;
  font-size: 13px;
  line-height: 1.6;
}
:deep(.code-body code) {
  /* 全局 style.css 里 code 是 inline-flex,会把每行代码横排成 flex 项,必须改回 block */
  display: block;
  background: transparent;
  padding: 0;
  font-family: Consolas, Monaco, monospace;
}
/* 每行一个块,CSS 计数器生成行号 */
:deep(.code-line) {
  display: block;
  position: relative;
  padding-left: 46px;
  padding-right: 14px;
  counter-increment: codeline;
  min-height: 1.6em;
  white-space: pre;
}
:deep(.code-line)::before {
  content: counter(codeline);
  position: absolute;
  left: 14px;
  color: #b6b9c0;
  user-select: none;
}
:deep(.code-line:hover) {
  background: rgba(0, 0, 0, 0.03);
}

/* 错误提示消息 */
.msg-row.assistant .bubble.error-bubble {
  background: #fff2f0;
  color: #cf1322;
  padding: 10px 14px;
  border-radius: 12px;
  font-size: 13px;
  word-break: break-all;
}

/* 打字中动画 */
.typing {
  display: inline-flex;
  gap: 4px;
  padding: 4px 2px;
}
.typing i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #b6b9c0;
  animation: blink 1.2s infinite;
}
.typing i:nth-child(2) {
  animation-delay: 0.2s;
}
.typing i:nth-child(3) {
  animation-delay: 0.4s;
}
@keyframes blink {
  0%,
  60%,
  100% {
    opacity: 0.3;
  }
  30% {
    opacity: 1;
  }
}

/* 工具调用步骤 */
.tool-steps {
  margin: 4px 0;
  border-radius: 8px;
  background: #f7f8fa;
  border: 1px solid #ececf1;
  font-size: 13px;
  color: #6b7280;
  max-width: 560px;
}
.tool-steps summary {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  cursor: pointer;
  user-select: none;
  color: #9ca3af;
}
.tool-wrench {
  font-size: 12px;
}
.tool-steps-body {
  padding: 0 12px 8px;
  max-height: 240px;
  overflow-y: auto;
}
.tool-step {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 3px 0;
  line-height: 1.5;
}
.tool-step-icon {
  flex-shrink: 0;
  width: 16px;
  text-align: center;
  font-size: 12px;
}
.tool-step-icon.is-done {
  color: #16a34a;
}
.tool-step-icon.is-paused {
  color: #b7791f;
}
.tool-step-name {
  font-family: Consolas, Monaco, monospace;
  color: #0a7aff;
  font-weight: 500;
}
.tool-step-args {
  color: #9ca3af;
  font-size: 12px;
  word-break: break-all;
}
.tool-step-result {
  flex-basis: 100%;
  margin-left: 22px;
  color: #9ca3af;
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-word;
}

/* 思考过程面板 */
.reasoning {
  margin: 4px 0;
  border-radius: 8px;
  background: #f7f8fa;
  border: 1px solid #ececf1;
  font-size: 13px;
  color: #6b7280;
}
.reasoning summary {
  padding: 6px 12px;
  cursor: pointer;
  user-select: none;
  color: #9ca3af;
  display: flex;
  align-items: center;
  gap: 6px;
}
.reasoning-hint {
  color: #0a7aff;
  animation: reasoning-pulse 1.6s ease-in-out infinite;
}
@keyframes reasoning-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}
.reasoning-body {
  padding: 0 12px 8px;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 240px;
  overflow-y: auto;
  line-height: 1.6;
}

/* 旋转图标(loading) */
.tool-spin {
  color: #0a7aff;
  animation: spin 1s linear infinite;
  flex-shrink: 0;
}
@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

/* 消息气泡内的附件展示 */
.msg-attach-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 6px;
}

.msg-attach-thumb {
  max-width: 200px;
  max-height: 200px;
  border-radius: 8px;
  display: block;
}

.msg-attach-thumb.clickable {
  cursor: zoom-in;
}

.msg-attach-file {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border: 1px solid #e5e5e8;
  border-radius: 8px;
  font-size: 13px;
  background: #fff;
}
</style>
