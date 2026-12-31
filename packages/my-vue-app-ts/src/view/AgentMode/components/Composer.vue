<template>
  <!-- 隐藏的文件选择框 -->
  <input
    :ref="setDocInput"
    type="file"
    hidden
    multiple
    accept=".pdf,.doc,.docx,.txt,.md,.csv,.xls,.xlsx,.ppt,.pptx"
    @change="onPick($event, 'doc')"
  />
  <input
    :ref="setImgInput"
    type="file"
    hidden
    multiple
    accept="image/*"
    @change="onPick($event, 'image')"
  />
  <div :class="['composer-wrap', { centered: activeMessages.length === 0 }]">
    <!-- 空对话欢迎语:与输入框同一容器,整体垂直居中,不会重叠 -->
    <div v-if="activeMessages.length === 0" class="welcome">
      <img class="welcome-logo" src="../../../assets/Ericicon/icon1.png" alt="logo" />
      <span class="welcome-text">你好,我是 Eric agent</span>
    </div>
    <div :class="['composer', { disabled: isLoading }]">
      <!-- 附件预览区 -->
      <div v-if="attachments.length" class="attach-list">
        <div v-for="(att, i) in attachments" :key="i" class="attach-item">
          <img
            v-if="att.type === 'image'"
            :src="att.url"
            :alt="att.name"
            :class="['attach-thumb', { uploading: att.uploading }]"
          />
          <div v-else class="attach-file">
            <svg
              viewBox="0 0 24 24"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <path d="M14 2v6h6" />
            </svg>
            <span class="attach-name">{{ att.name }}</span>
          </div>
          <!-- 上传中的等待效果 -->
          <div v-if="att.uploading" class="attach-loading">
            <span class="spinner"></span>
          </div>
          <button
            v-else
            class="attach-del"
            title="移除"
            @click="removeAttachment(i)"
          >
            <svg
              viewBox="0 0 24 24"
              width="10"
              height="10"
              fill="none"
              stroke="currentColor"
              stroke-width="2.5"
              stroke-linecap="round"
            >
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>
      <textarea
        :ref="setInputBox"
        v-model="userInput"
        rows="1"
        :placeholder="voiceRecording ? (voiceHint || '正在聆听…') : '输入你的问题'"
        @keydown.enter.exact.prevent="handleSend"
        @input="autoResize"
        @paste="onPaste"
      ></textarea>
      <div class="composer-bar">
        <div class="chips">
          <div v-if="modelCaps.image || modelCaps.doc" class="attach-wrap">
            <button
              :class="['chip', 'plus-btn', { open: attachMenuOpen }]"
              title="附件"
              @click="attachMenuOpen = !attachMenuOpen"
            >
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
              >
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
            <ul v-if="attachMenuOpen" class="attach-menu">
              <li v-if="modelCaps.doc" class="attach-menu-item" @click="pickFile('doc')">
                <svg
                  viewBox="0 0 24 24"
                  width="16"
                  height="16"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <path d="M14 2v6h6M9 15h6M9 11h2" />
                </svg>
                上传文档
              </li>
              <li v-if="modelCaps.image" class="attach-menu-item" @click="pickFile('image')">
                <svg
                  viewBox="0 0 24 24"
                  width="16"
                  height="16"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <circle cx="9" cy="9" r="2" />
                  <path d="m21 15-4.5-4.5L6 21" />
                </svg>
                上传图片
              </li>
            </ul>
          </div>
          <!-- 思考模式:仅当前模型支持时显示,点击开启/关闭 -->
          <button
            v-if="modelCaps.thinking"
            :class="['chip', { active: thinkingEnabled }]"
            :title="thinkingEnabled ? '关闭思考模式' : '开启思考模式'"
            @click="toggleThinking"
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
              <path d="M12 2a7 7 0 0 1 7 7c0 2.4-1.2 4.2-2.6 5.6-.9.9-1.4 2.1-1.4 3.4H9c0-1.3-.5-2.5-1.4-3.4C6.2 13.2 5 11.4 5 9a7 7 0 0 1 7-7z" />
              <path d="M9 21h6" />
            </svg>
            思考
          </button>
          <!-- 联网搜索:显式开启(默认关闭);仅支持搜索的来源(如百炼)生效 -->
          <button
            :class="['chip', { active: searchEnabled }]"
            :title="searchEnabled ? '关闭联网搜索' : '开启联网搜索(需来源支持,会增加 token 消耗)'"
            @click="toggleSearch"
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
              <circle cx="12" cy="12" r="10" />
              <path d="M2 12h20" />
              <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
            </svg>
            联网
          </button>
          <!-- 智能路由:auto 由服务端自动选链;normal/agent 为用户强制指定 -->
          <div class="route-wrap">
            <button
              :class="['chip', { active: routeMode !== 'auto' }]"
              :title="`链路模式:${currentRouteLabel}`"
              @click="toggleRouteMenu"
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
                <rect x="3" y="4" width="6" height="5" rx="1.5" />
                <rect x="3" y="15" width="6" height="5" rx="1.5" />
                <rect x="15" y="9.5" width="6" height="5" rx="1.5" />
                <path d="M9 6.5h3a2 2 0 0 1 2 2v3M9 17.5h3a2 2 0 0 0 2-2v-3" />
              </svg>
              {{ currentRouteLabel }}
            </button>
            <ul v-if="routeMenuOpen" class="route-menu">
              <li
                v-for="o in routeOptions"
                :key="o.value"
                :class="[
                  'route-menu-item',
                  { selected: routeMode === o.value },
                ]"
                @click="selectRoute(o.value)"
              >
                <div class="route-menu-text">
                  <span class="route-menu-label">{{ o.label }}</span>
                  <span class="route-menu-desc">{{ o.desc }}</span>
                </div>
                <svg
                  v-if="routeMode === o.value"
                  viewBox="0 0 24 24"
                  width="14"
                  height="14"
                  fill="none"
                  stroke="#0a7aff"
                  stroke-width="2.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path d="m5 13 4 4L19 7" />
                </svg>
              </li>
            </ul>
          </div>
          <button class="chip">
            <svg
              viewBox="0 0 24 24"
              width="15"
              height="15"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            研究
          </button>
        </div>
        <div class="composer-actions">
          <button
            :class="['icon-btn', 'mic-btn', { active: voiceRecording }]"
            :title="voiceRecording ? '停止语音输入' : '语音输入'"
            @click="toggleVoice"
          >
            <svg
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            >
              <rect x="9" y="3" width="6" height="11" rx="3" />
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
            </svg>
          </button>
          <!-- 等待回答时:发送按钮变为终止按钮,点击中断当前请求 -->
          <button
            v-if="isLoading"
            class="send-btn stop"
            title="终止回答"
            @click="stopAgent"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
              <rect x="6" y="6" width="12" height="12" rx="2" />
            </svg>
          </button>
          <button
            v-else
            class="send-btn"
            :disabled="(!userInput.trim() && attachments.length === 0) || hasUploading"
            title="发送"
            @click="handleSend"
          >
            <svg
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              stroke-width="2.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M12 19V5M5 12l7-7 7 7" />
            </svg>
          </button>
        </div>
      </div>
    </div>
    <p class="disclaimer">内容由AI生成,可能不准确,请注意核实</p>
  </div>
</template>

<script lang="ts" setup>
import { inject, nextTick } from "vue";
import type { RouteMode } from "../types";
import { ROUTE_OPTIONS } from "../composables/useModels";
import { agentKey } from "../context";

const ctx = inject(agentKey)!;
const {
  activeMessages,
  isLoading,
  userInput,
  setInputBox,
  setDocInput,
  setImgInput,
  autoResize,
  handleSend,
  stopAgent,
  onPaste,
  voiceRecording,
  voiceHint,
  toggleVoice,
  attachMenuOpen,
  pickFile,
  attachments,
  removeAttachment,
  onPick,
  hasUploading,
  modelCaps,
  thinkingEnabled,
  toggleThinking,
  searchEnabled,
  toggleSearch,
  routeMode,
  setRouteMode,
  routeMenuOpen,
  toggleRouteMenu,
  currentRouteLabel,
} = ctx;

/** 智能路由可选模式(智能路由 / 普通聊天 / Agent) */
const routeOptions = ROUTE_OPTIONS;

/** 选择路由模式并收起菜单 */
const selectRoute = (m: RouteMode): void => {
  setRouteMode(m);
  routeMenuOpen.value = false;
};

/** 新建对话后聚焦输入框(由组合根经 defineExpose 调用) */
const focusInput = (): void => {
  nextTick(() => ctx.inputBox.value?.focus());
};
defineExpose({ focusInput });
</script>

<style scoped>
/* ===== 底部输入区 ===== */
.composer-wrap {
  padding: 8px 24px 12px;
}

/* 空对话时:欢迎语 + 输入框作为整体垂直居中,发送首条消息后恢复底部布局 */
.composer-wrap.centered {
  position: absolute;
  left: 0;
  right: 0;
  top: 50%;
  transform: translateY(-50%);
  padding: 0 24px;
}
.composer-wrap.centered .disclaimer {
  display: none;
}

.composer {
  max-width: 768px;
  margin: 0 auto;
  border: 1px solid #e5e5e8;
  border-radius: 20px;
  background: #fff;
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.04);
  padding: 12px 12px 8px;
}

.composer.disabled {
  opacity: 0.8;
}

.composer textarea {
  width: 100%;
  border: none;
  outline: none;
  resize: none;
  font-size: 15px;
  line-height: 1.5;
  font-family: inherit;
  color: #1f2329;
  background: transparent;
  max-height: 160px;
  box-sizing: border-box;
}

.composer-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 8px;
}

.chips {
  display: flex;
  gap: 6px;
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 6px 10px;
  border: none;
  border-radius: 10px;
  background: transparent;
  font-size: 13px;
  color: #646a73;
  cursor: pointer;
}
.chip:hover {
  background: #f2f2f4;
}

/* 思考模式开启态:背景灰(同悬浮效果)+ 字体蓝色 */
.chip.active,
.chip.active:hover {
  background: #f2f2f4;
  color: #0a7aff;
}

/* 「+」按钮:菜单展开时旋转 90° */
.plus-btn {
  transition: transform 0.2s ease;
}
.plus-btn.open {
  transform: rotate(90deg);
}

/* 附件弹出菜单 */
.attach-wrap {
  position: relative;
}

.attach-menu {
  position: absolute;
  bottom: calc(100% + 10px);
  left: 0;
  z-index: 20;
  min-width: 150px;
  margin: 0;
  padding: 6px;
  list-style: none;
  background: #fff;
  border: 1px solid #e5e5e8;
  border-radius: 12px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.1);
}

.attach-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 14px;
  color: #1f2329;
  white-space: nowrap;
  cursor: pointer;
}
.attach-menu-item:hover {
  background: #f2f2f4;
}

/* 智能路由选择菜单 */
.route-wrap {
  position: relative;
}

.route-menu {
  position: absolute;
  bottom: calc(100% + 10px);
  left: 0;
  z-index: 20;
  min-width: 240px;
  margin: 0;
  padding: 6px;
  list-style: none;
  background: #fff;
  border: 1px solid #e5e5e8;
  border-radius: 12px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.1);
}

.route-menu-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 8px;
  cursor: pointer;
}

.route-menu-item:hover {
  background: #f2f2f4;
}

.route-menu-item.selected {
  background: #f0f7ff;
}

.route-menu-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.route-menu-label {
  font-size: 14px;
  color: #1f2329;
}

.route-menu-item.selected .route-menu-label {
  color: #0a7aff;
  font-weight: 500;
}

.route-menu-desc {
  font-size: 12px;
  color: #8f959e;
}

/* 输入框内的附件预览 */
.attach-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}

.attach-item {
  position: relative;
}

.attach-thumb {
  display: block;
  width: 56px;
  height: 56px;
  object-fit: cover;
  border-radius: 10px;
  border: 1px solid #e5e5e8;
}

.attach-file {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 200px;
  height: 56px;
  padding: 0 12px;
  border: 1px solid #e5e5e8;
  border-radius: 10px;
  font-size: 13px;
  color: #1f2329;
  box-sizing: border-box;
}

.attach-name {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.attach-del {
  position: absolute;
  top: -6px;
  right: -6px;
  display: none;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border: none;
  border-radius: 50%;
  background: #1f2329;
  color: #fff;
  cursor: pointer;
  padding: 0;
}
.attach-item:hover .attach-del {
  display: inline-flex;
}

/* 上传中的等待效果 */
.attach-thumb.uploading {
  opacity: 0.6;
}

.attach-loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.45);
}

.spinner {
  width: 18px;
  height: 18px;
  border: 2px solid #d0d3d9;
  border-top-color: #1f2329;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

/* 语音按钮录音中:红色脉冲提示 */
.mic-btn.active {
  background: #fde2e2;
  color: #d9363e;
  animation: mic-pulse 1.2s ease-in-out infinite;
}
@keyframes mic-pulse {
  0%,
  100% {
    box-shadow: 0 0 0 0 rgba(217, 54, 62, 0.35);
  }
  50% {
    box-shadow: 0 0 0 6px rgba(217, 54, 62, 0);
  }
}

.composer-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.send-btn {
  width: 32px;
  height: 32px;
  border: none;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: #1f2329;
  color: #fff;
  cursor: pointer;
  transition: background 0.15s;
}
.send-btn:disabled {
  background: #e5e5e8;
  color: #b6b9c0;
  cursor: not-allowed;
}

/* 终止按钮:悬浮时变红提示中断含义 */
.send-btn.stop:hover {
  background: #b3271e;
}

.disclaimer {
  max-width: 768px;
  margin: 6px auto 0;
  text-align: center;
  font-size: 12px;
  color: #b6b9c0;
}

/* 空对话欢迎语:logo + 问候 */
.welcome {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  margin-bottom: 28px;
}

.welcome-logo {
  width: 40px;
  height: 40px;
  border-radius: 10px;
  object-fit: cover;
}

.welcome-text {
  font-size: 22px;
  font-weight: 600;
  color: #1f2329;
}
</style>
