<template>
  <!-- 消息滚动容器:ref 以函数形式回填到上下文,供导航/滚动域使用 -->
  <div :ref="setMsgBox" class="messages" @scroll="updateNavActive">
    <!-- key 使用消息稳定 id(本地 UUID / 服务端 id):
         旧实现 :key="index" 在 regenerate 截断、追加时会让 Vue 错误复用
         相邻行(思考/工具步骤状态串行),id key 从根上消除该类错乱 -->
    <MessageItem
      v-for="(msg, index) in activeMessages"
      :key="msg.id"
      :msg="msg"
      :index="index"
    />
  </div>
</template>

<script lang="ts" setup>
import { inject } from "vue";
import { agentKey } from "../context";
import MessageItem from "./MessageItem.vue";

const ctx = inject(agentKey)!;
const { activeMessages, setMsgBox, updateNavActive } = ctx;
</script>

<style scoped>
.messages {
  flex: 1;
  overflow-y: auto;
  /* 兜底:任何情况都不允许消息区出现全局横向滚动 */
  overflow-x: hidden;
  padding: 8px 24px;
}

/* 消息区滚动条样式 */
.messages::-webkit-scrollbar {
  width: 6px;
}
.messages::-webkit-scrollbar-track {
  background: transparent;
}
.messages::-webkit-scrollbar-thumb {
  background: #e0e0e3;
  border-radius: 3px;
}
.messages::-webkit-scrollbar-thumb:hover {
  background: #c8cacd;
}
</style>
