<template>
  <header class="main-header">
    <!-- 侧栏收起时:在内容区显示展开和新建会话按钮 -->
    <template v-if="sidebarCollapsed">
      <button class="icon-btn" title="展开侧栏" @click="sidebarCollapsed = false">
        <svg
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
        >
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M9 4v16" />
        </svg>
      </button>
      <button class="icon-btn" title="新建对话" @click="newChat">
        <svg
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
        </svg>
      </button>
    </template>
    <div class="model-select">
      <button class="model-switch" @click="toggleDropdown">
        {{ currentModel || "加载中..." }} · Eric agent
        <svg
          viewBox="0 0 24 24"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      <ul v-if="showDropdown" class="model-dropdown">
        <!-- 搜索框:吸顶,模型多时按名称过滤 -->
        <li class="model-search" @click.stop>
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          <input
            v-model="modelFilter"
            type="text"
            placeholder="搜索模型"
            @keydown.stop
          />
        </li>
        <li v-if="models.length === 0" class="model-option empty">
          暂无可用模型
        </li>
        <li v-else-if="filteredModels.length === 0" class="model-option empty">
          无匹配模型
        </li>
        <li
          v-for="m in filteredModels"
          :key="m"
          :class="['model-option', { active: m === currentModel }]"
          @click="selectModel(m)"
        >
          <span class="model-name">{{ m }}</span>
          <svg
            v-if="m === currentModel"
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
        </li>
      </ul>
    </div>
  </header>
</template>

<script lang="ts" setup>
import { inject } from "vue";
import { agentKey } from "../context";

const ctx = inject(agentKey)!;
const {
  sidebarCollapsed,
  newChat,
  models,
  currentModel,
  showDropdown,
  toggleDropdown,
  modelFilter,
  filteredModels,
  selectModel,
} = ctx;
</script>

<style scoped>
.main-header {
  display: flex;
  align-items: center;
  padding: 12px 20px;
}

.model-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: transparent;
  font-size: 16px;
  font-weight: 600;
  color: #1f2329;
  cursor: pointer;
  padding: 4px 8px;
  border-radius: 8px;
}
.model-switch:hover {
  background: #f2f2f4;
}

.model-select {
  position: relative;
}

.model-dropdown {
  position: absolute;
  top: 100%;
  left: 0;
  z-index: 20;
  min-width: 240px;
  max-height: 320px;
  overflow-y: auto;
  margin: 6px 0 0;
  padding: 6px;
  list-style: none;
  background: #fff;
  border: 1px solid #e5e5e8;
  border-radius: 12px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.1);
}

.model-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 14px;
  color: #1f2329;
  cursor: pointer;
}
.model-option:hover {
  background: #f2f2f4;
}
.model-option.active {
  color: #0a7aff;
}
.model-option.empty {
  color: #8a8f99;
  cursor: default;
}
.model-option.empty:hover {
  background: transparent;
}

/* 模型搜索框:吸顶在弹层最上方,滚动列表时保持可见 */
.model-search {
  position: sticky;
  top: -6px; /* 抵消弹层 padding,吸到最顶 */
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  margin: -6px -6px 4px;
  padding: 10px 12px 8px;
  background: #fff;
  border-bottom: 1px solid #f0f0f2;
  color: #8a8f99;
  cursor: default;
}
.model-search input {
  flex: 1;
  border: none;
  outline: none;
  font-size: 13px;
  color: #1f2329;
  background: transparent;
}
.model-search input::placeholder {
  color: #b6b9c0;
}

.model-name {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
</style>
