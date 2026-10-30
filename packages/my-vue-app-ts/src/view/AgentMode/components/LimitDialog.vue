<template>
  <!-- 对话条数超限提示弹窗:全屏遮罩 + 居中对话框 -->
  <div v-if="limitDialogOpen" class="dialog-overlay" @click.self="limitDialogOpen = false">
    <div class="dialog">
      <div class="dialog-header">
        <span class="dialog-title">提示</span>
        <button class="dialog-close" title="关闭" @click="limitDialogOpen = false">
          <svg
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
          >
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div class="dialog-body">对话已超过50条,请新建对话</div>
      <div class="dialog-footer">
        <button class="dialog-btn" @click="limitDialogOpen = false">取 消</button>
        <button class="dialog-btn primary" @click="confirmNewChat">确 定</button>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { inject } from "vue";
import { agentKey } from "../context";

const ctx = inject(agentKey)!;
const { limitDialogOpen, confirmNewChat } = ctx;
</script>

<style scoped>
/* ===== 提示弹窗(全屏遮罩 + 居中对话框) ===== */
.dialog-overlay {
  position: fixed;
  inset: 0;
  z-index: 200;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.45);
}

.dialog {
  width: 380px;
  background: #fff;
  border-radius: 12px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.16);
  overflow: hidden;
}

.dialog-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 18px 0;
}

.dialog-title {
  font-size: 15px;
  font-weight: 600;
  color: #1f2329;
}

.dialog-close {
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
.dialog-close:hover {
  background: #f2f2f4;
  color: #1f2329;
}

.dialog-body {
  padding: 16px 18px 22px;
  font-size: 14px;
  line-height: 1.6;
  color: #4b4f58;
}

.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding: 0 18px 16px;
}

.dialog-btn {
  padding: 7px 18px;
  border: 1px solid #e5e5e8;
  border-radius: 8px;
  background: #fff;
  font-size: 14px;
  color: #1f2329;
  cursor: pointer;
  transition: background 0.15s;
}
.dialog-btn:hover {
  background: #f2f2f4;
}
.dialog-btn.primary {
  border-color: #0a7aff;
  background: #0a7aff;
  color: #fff;
}
.dialog-btn.primary:hover {
  background: #0969dd;
}
</style>
