<template>
  <!-- 左侧边栏:历史对话 + 新建对话(滑入滑出动画) -->
  <aside class="sidebar">
    <div class="sidebar-body">
      <div class="brand">
        <span class="brand-name">Eric agent</span>
        <div class="brand-actions">
          <button class="icon-btn" title="搜索">
            <svg
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
          </button>
          <button
            class="icon-btn"
            title="收起侧栏"
            @click="sidebarCollapsed = true"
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
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M9 4v16" />
            </svg>
          </button>
        </div>
      </div>

      <button class="new-chat" @click="newChat">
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
        新建对话
      </button>

      <nav class="menu">
        <button class="menu-item">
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
            <path
              d="M3 9a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"
            />
          </svg>
          我的空间
        </button>
        <!-- 模型来源:点击弹出来源列表,点击切换 -->
        <div class="menu-item-wrap">
          <button
            :ref="setProviderBtn"
            class="menu-item"
            @click="toggleProviderMenu"
          >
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
              <path d="m12 2 9 5-9 5-9-5z" />
              <path d="m3 12 9 5 9-5" />
              <path d="m3 17 9 5 9-5" />
            </svg>
            模型来源
            <span class="provider-tag">{{ currentProviderName }}</span>
          </button>
          <ul
            v-if="providerMenuOpen"
            class="attach-menu provider-menu"
            :style="providerMenuStyle"
          >
            <li
              v-for="p in providers"
              :key="p.key"
              :class="['attach-menu-item', { active: p.key === currentProvider }]"
              @click="selectProvider(p.key)"
            >
              <span>{{ p.name }}</span>
              <svg
                v-if="p.key === currentProvider"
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
      </nav>
      <div
        v-if="providerMenuOpen"
        class="dropdown-overlay"
        @click="providerMenuOpen = false"
      ></div>

      <div class="section-label">最近对话</div>
      <ul class="conv-list">
        <li
          v-for="c in conversations"
          :key="c.id"
          :class="['conv-item', { active: c.id === activeId }]"
          @click="selectConv(c.id)"
        >
          <span class="conv-title">{{ c.title }}</span>
          <button class="conv-del" title="删除" @click.stop="removeConv(c.id)">
            <svg
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            >
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </li>
      </ul>
    </div>

    <div class="sidebar-user">
      <!-- 用户区域:点击弹出用户菜单 -->
      <div class="user-profile" @click="toggleUserMenu">
        <img
          class="avatar"
          src="../../../assets/Ericicon/icon1.png"
          :alt="auth?.username || '用户'"
        />
        <span class="username">{{ auth?.username || '未登录' }}</span>
      </div>
      <div v-if="userMenuOpen" class="user-popup">
        <div class="user-item">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
          设置
        </div>
        <div class="user-item">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M12 7v6m0 0-3-3m3 3 3-3"/><path d="M8 21h8"/></svg>
          客户端下载
        </div>
        <div class="user-item">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>
          深色模式
        </div>
        <div class="user-item">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 13a8 8 0 0 1 16 0"/><rect x="3" y="13" width="4" height="6" rx="2"/><rect x="17" y="13" width="4" height="6" rx="2"/><path d="M20 19a3 3 0 0 1-3 3h-3"/></svg>
          客服中心
        </div>
        <div class="user-item">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m8 9-4 3 4 3"/><path d="m16 9 4 3-4 3"/><path d="m13 6-2 12"/></svg>
          API 服务
        </div>
        <div v-if="isLoggedIn" class="user-item" @click="logout">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>
          退出登录
        </div>
        <div v-else class="user-item" @click="goLogin">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><path d="m10 17 5-5-5-5"/><path d="M15 12H3"/></svg>
          用户登录
        </div>
      </div>
      <!-- 关于信息:感叹号固定在最右侧,点击开启/关闭弹窗 -->
      <div class="info-wrap">
        <button class="info-btn" title="关于" @click="toggleInfo">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><path d="M12 16.5h.01"/></svg>
        </button>
        <div v-if="infoOpen" class="info-popup">
          <div class="info-item">联系我们</div>
          <div class="info-item">用户协议</div>
          <div class="info-item">隐私政策</div>
          <div class="info-item">侵权投诉</div>
          <div class="info-footer">
            Eric agent 团队出品<br />
            内部工具,仅限学习交流使用<br />
            联系我们:eric_yang@example.com
          </div>
        </div>
      </div>
    </div>
    <!-- 点击弹窗外任意处关闭 -->
    <div v-if="infoOpen" class="dropdown-overlay" @click="infoOpen = false"></div>
    <div
      v-if="userMenuOpen"
      class="dropdown-overlay"
      @click="userMenuOpen = false"
    ></div>
  </aside>
</template>

<script lang="ts" setup>
import { inject } from "vue";
import { agentKey } from "../context";

const ctx = inject(agentKey)!;
const {
  conversations,
  activeId,
  selectConv,
  removeConv,
  newChat,
  sidebarCollapsed,
  infoOpen,
  toggleInfo,
  userMenuOpen,
  toggleUserMenu,
  goLogin,
  logout,
  auth,
  isLoggedIn,
  providers,
  currentProvider,
  currentProviderName,
  providerMenuOpen,
  providerMenuStyle,
  toggleProviderMenu,
  selectProvider,
} = ctx;

/** 模型来源按钮的函数 ref(浮层定位需要它的 getBoundingClientRect) */
const setProviderBtn = (el: unknown): void => {
  ctx.providerBtn.value = (el as HTMLElement) ?? null;
};
</script>

<style scoped>
/* ===== 左侧边栏 ===== */
.sidebar {
  width: 260px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: #f9f9fa;
  border-right: 1px solid #f0f0f2;
  overflow: hidden;
}

/* 侧栏滑入滑出动画(Transition 挂在父级,类名作用在本组件根元素上) */
.sidebar-slide-enter-active,
.sidebar-slide-leave-active {
  transition:
    width 0.25s ease,
    transform 0.25s ease,
    opacity 0.2s ease;
}
.sidebar-slide-enter-from,
.sidebar-slide-leave-to {
  width: 0;
  transform: translateX(-40px);
  opacity: 0;
}

.sidebar-body {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
}

.brand {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 6px 12px;
}

.brand-name {
  font-size: 17px;
  font-weight: 700;
  color: #1f2329;
  white-space: nowrap;
}

.brand-actions {
  display: flex;
  gap: 2px;
}

.new-chat {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  padding: 9px 0;
  margin-bottom: 8px;
  border: 1px solid #e5e5e8;
  border-radius: 10px;
  background: #fff;
  font-size: 14px;
  color: #1f2329;
  cursor: pointer;
  transition: background 0.15s;
  white-space: nowrap;
}
.new-chat:hover {
  background: #f2f2f4;
}

.menu {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-bottom: 16px;
}

.menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  font-size: 14px;
  color: #1f2329;
  cursor: pointer;
  text-align: left;
  white-space: nowrap;
}
.menu-item:hover {
  background: #ececef;
}

/* 模型来源弹出菜单 */
.menu-item-wrap {
  position: relative;
}

.menu-item-wrap .menu-item {
  width: 100%;
}

.provider-tag {
  margin-left: auto;
  font-size: 12px;
  color: #8a8f99;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

/* 模型来源浮层:fixed 定位悬浮在最上层,背景与侧栏一致 */
.attach-menu.provider-menu {
  position: fixed;
  bottom: auto;
  min-width: 140px;
  background: #f9f9fa;
}

.provider-menu .attach-menu-item {
  justify-content: space-between;
}

.provider-menu .attach-menu-item.active {
  color: #0a7aff;
}

.section-label {
  padding: 0 10px 6px;
  font-size: 12px;
  color: #8a8f99;
}

.conv-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.conv-item {
  display: flex;
  align-items: center;
  padding: 8px 10px;
  border-radius: 8px;
  cursor: pointer;
  color: #1f2329;
}
.conv-item:hover {
  background: #ececef;
}
.conv-item.active {
  background: #e7e7ea;
}

.conv-title {
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.conv-del {
  display: none;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #8a8f99;
  cursor: pointer;
  flex-shrink: 0;
}
.conv-item:hover .conv-del {
  display: inline-flex;
}
.conv-del:hover {
  background: #dddde1;
  color: #1f2329;
}

.sidebar-user {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid #f0f0f2;
  position: relative;
}

.avatar {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  object-fit: cover;
  flex-shrink: 0;
}

.username {
  flex: 1;
  min-width: 0; /* 允许收缩,超长时显示省略号 */
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  color: #1f2329;
}

/* 用户区域(头像 + 用户名):可点击,弹出用户菜单 */
.user-profile {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 6px;
  margin: -4px -6px;
  border-radius: 8px;
  cursor: pointer;
}
.user-profile:hover {
  background: #f2f2f4;
}

/* 用户菜单弹窗:显示在用户区域上方,样式与模型下拉一致 */
.user-popup {
  position: absolute;
  bottom: calc(100% + 10px);
  left: 0;
  width: 200px;
  padding: 6px;
  background: #fff;
  border: 1px solid #e5e5e8;
  border-radius: 12px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
  z-index: 30;
}

.user-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 14px;
  color: #1f2329;
  cursor: pointer;
}
.user-item svg {
  color: #8a8f99;
  flex-shrink: 0;
}
.user-item:hover {
  background: #f2f2f4;
}
.user-item:hover svg {
  color: #1f2329;
}

/* 感叹号按钮:固定在最右侧 */
.info-btn {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #b6b9c0;
  cursor: pointer;
}
.info-btn:hover {
  background: #f2f2f4;
  color: #1f2329;
}

/* 弹窗:v-if 控制显隐,显示在感叹号上方 */
.info-popup {
  position: absolute;
  bottom: calc(100% + 10px);
  right: 0;
  width: 230px;
  padding: 6px;
  background: #fff;
  border: 1px solid #e5e5e8;
  border-radius: 12px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
  z-index: 30;
}

/* 菜单项样式与模型选择下拉一致 */
.info-item {
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 14px;
  color: #1f2329;
  cursor: pointer;
}
.info-item:hover {
  background: #f2f2f4;
}

.info-footer {
  margin-top: 6px;
  padding: 10px 10px 4px;
  border-top: 1px solid #f0f0f2;
  font-size: 12px;
  line-height: 1.8;
  color: #8a8f99;
}
</style>
