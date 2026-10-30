<template>
  <div class="layout">
    <!-- 左侧边栏(滑入滑出动画) -->
    <Transition name="sidebar-slide">
      <AgentSidebar v-if="!sidebarCollapsed" />
    </Transition>

    <!-- 右侧:对话内容窗口 -->
    <main class="main">
      <ChatHeader />
      <div
        v-if="showDropdown"
        class="dropdown-overlay"
        @click="showDropdown = false"
      ></div>
      <div
        v-if="attachMenuOpen"
        class="dropdown-overlay"
        @click="attachMenuOpen = false"
      ></div>

      <MessageList />
      <MessageNav />
      <Composer :ref="setComposerRef" />
    </main>

    <!-- 图片放大预览 -->
    <div v-if="previewImage" class="lightbox" @click="previewImage = null">
      <img :src="previewImage" alt="预览" />
    </div>

    <!-- 对话条数超限提示弹窗 -->
    <LimitDialog />
  </div>
</template>

<script lang="ts" src="./index.ts"></script>

<style scoped>
.layout {
  display: flex;
  height: 100svh;
  font-size: 14px;
  color: #1f2329;
  background: #fff;
}

/* ===== 右侧主区域 ===== */
.main {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: #fff;
  position: relative;
}

/* 图片放大预览 */
.lightbox {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.75);
  cursor: zoom-out;
}

.lightbox img {
  max-width: 90vw;
  max-height: 90vh;
  border-radius: 8px;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
}
</style>

<!-- 跨组件共享的工具类:子组件 scoped 样式无法互相覆盖,故放全局 -->
<style>
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: #646a73;
  cursor: pointer;
}
.icon-btn:hover {
  background: #ececef;
}

/* 点击弹窗外任意处关闭的全屏透明遮罩 */
.dropdown-overlay {
  position: fixed;
  inset: 0;
  z-index: 10;
}

/* 附件/来源弹出菜单基础样式(位置类覆盖由各组件 scoped 完成) */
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
</style>
