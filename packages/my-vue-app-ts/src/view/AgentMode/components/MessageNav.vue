<template>
  <!-- 右侧消息导航:仅标记用户提问位置,悬浮显示提问预览,点击跳转 -->
  <div v-if="navItems.length > 1" class="msg-nav" @mouseenter="openNav" @mouseleave="navOpen = false">
    <span
      v-for="item in navItems"
      :key="item.index"
      class="nav-dash"
      :style="{ top: item.top + '%' }"
    ></span>
    <div v-if="navOpen" class="nav-panel">
      <div
        v-for="item in navItems"
        :key="item.index"
        :class="['nav-item', { active: item.index === navActiveIndex }]"
        @click="jumpTo(item.index)"
      >
        {{ item.preview }}
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { inject } from "vue";
import { agentKey } from "../context";

const ctx = inject(agentKey)!;
const { navItems, navOpen, navActiveIndex, openNav, jumpTo } = ctx;
</script>

<style scoped>
/* 右侧消息导航条 */
.msg-nav {
  position: absolute;
  right: 4px;
  top: 48px;
  bottom: 120px;
  width: 14px;
  z-index: 15;
}

.nav-dash {
  position: absolute;
  right: 0;
  width: 10px;
  height: 2px;
  border-radius: 1px;
  background: #d9dade;
  transform: translateY(-50%);
}
.msg-nav:hover .nav-dash {
  background: #b6b9c0;
}

.nav-panel {
  position: absolute;
  right: 18px;
  top: 50%;
  transform: translateY(-50%);
  width: 260px;
  max-height: 60vh;
  overflow-y: auto;
  padding: 6px;
  background: #fff;
  border: 1px solid #e5e5e8;
  border-radius: 12px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.1);
}

.nav-item {
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 13px;
  color: #8f939c;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.nav-item:hover {
  background: #f2f2f4;
}
/* 当前阅读位置对应的提问高亮为蓝色 */
.nav-item.active {
  color: #0a7aff;
  font-weight: 500;
}
</style>
