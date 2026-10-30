<template>
  <!-- HITL 审批卡片(approval_request 事件):写操作暂停,等待批准/拒绝 -->
  <div class="approval-card">
    <div class="approval-title">⚠️ 以下操作已暂停,等待你的审批:</div>
    <ul class="approval-list">
      <li v-for="(item, ii) in approval.items" :key="ii">
        <span class="ap-action">{{ item.value?.action || "操作" }}</span>
        {{ item.value?.detail }}
      </li>
    </ul>

    <!-- 交互式审批:职级选择 + 理由填写(仅当 item.value.jobLevels 存在)。
         注意:v-if 移到 v-for 内层,避免 Vue 3 中 v-if 优先级高于 v-for
         导致模板变量不可访问 -->
    <template v-for="(item, ii) in approval.items" :key="'form-' + ii">
      <div v-if="item.value?.jobLevels?.length" class="approval-form">
        <div class="form-row">
          <label class="form-label">目标职级</label>
          <select
            class="form-select"
            :value="approvalSelections.get(item.id)?.jobLevelId ?? item.value?.jobLevelId ?? ''"
            @change="onJobLevelChange(item, $event)"
          >
            <option value="" disabled>请选择职级</option>
            <option v-for="jl in item.value.jobLevels" :key="jl.id" :value="jl.id">
              {{ jl.name }}(rank {{ jl.rank }})
            </option>
          </select>
        </div>
        <div class="form-row">
          <label class="form-label">调整理由</label>
          <textarea
            class="form-textarea"
            rows="2"
            placeholder="请填写调整理由(可选)"
            :value="approvalSelections.get(item.id)?.reason ?? ''"
            @input="onReasonInput(item, $event)"
          />
        </div>
        <div class="approval-actions">
          <button
            class="ap-approve"
            @click="submitApprovalWithOptions(msg, item, 'approve')"
          >
            确认调整
          </button>
          <button
            class="ap-reject"
            @click="submitApprovalWithOptions(msg, item, 'reject')"
          >
            拒绝
          </button>
        </div>
      </div>
    </template>

    <!-- 简单审批:无交互字段时保持原样 -->
    <div
      v-if="!approval.items.some((i) => i.value?.jobLevels?.length)"
      class="approval-actions"
    >
      <button class="ap-approve" @click="submitApproval(msg, 'approve')">
        批准执行
      </button>
      <button class="ap-reject" @click="submitApproval(msg, 'reject')">
        拒绝
      </button>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { inject } from "vue";
import { agentKey } from "../context";
import type { ApprovalItem, ChatMessage } from "../types";

defineProps<{
  msg: ChatMessage;
  approval: NonNullable<ChatMessage["approval"]>;
}>();

const ctx = inject(agentKey)!;
const {
  approvalSelections,
  submitApproval,
  submitApprovalWithOptions,
} = ctx;

const onJobLevelChange = (item: ApprovalItem, e: Event): void => {
  const v = Number((e.target as HTMLSelectElement).value) || null;
  approvalSelections.value.set(item.id, {
    ...(approvalSelections.value.get(item.id) || {}),
    jobLevelId: v,
  });
};

const onReasonInput = (item: ApprovalItem, e: Event): void => {
  approvalSelections.value.set(item.id, {
    ...(approvalSelections.value.get(item.id) || {}),
    reason: (e.target as HTMLTextAreaElement).value,
  });
};
</script>

<style scoped>
.approval-card {
  margin-top: 8px;
  border: 1px solid #f5d08a;
  border-radius: 10px;
  background: #fffaf0;
  padding: 10px 12px;
  font-size: 13px;
  max-width: 560px;
}
.approval-title {
  color: #b7791f;
  font-weight: 500;
  margin-bottom: 8px;
}
.approval-list {
  margin: 0 0 10px;
  padding-left: 18px;
  line-height: 1.9;
}
.ap-action {
  display: inline-block;
  padding: 1px 8px;
  margin-right: 6px;
  border-radius: 6px;
  background: #f5d08a;
  color: #744210;
  font-size: 12px;
  font-weight: 500;
}
.approval-actions {
  display: flex;
  gap: 8px;
}
.ap-approve {
  padding: 6px 16px;
  border: none;
  border-radius: 8px;
  background: #0a7aff;
  color: #fff;
  cursor: pointer;
  font-size: 13px;
}
.ap-reject {
  padding: 6px 16px;
  border: 1px solid #dcdfe6;
  border-radius: 8px;
  background: #fff;
  color: #d93026;
  cursor: pointer;
  font-size: 13px;
}
.approval-form {
  margin-top: 8px;
  padding: 10px;
  border: 1px solid #e8e8e8;
  border-radius: 8px;
  background: #fff;
}
.form-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.form-label {
  width: 72px;
  font-size: 13px;
  color: #606266;
  flex-shrink: 0;
}
.form-select {
  flex: 1;
  padding: 6px 10px;
  border: 1px solid #dcdfe6;
  border-radius: 6px;
  font-size: 13px;
  background: #fff;
}
.form-textarea {
  flex: 1;
  padding: 6px 10px;
  border: 1px solid #dcdfe6;
  border-radius: 6px;
  font-size: 13px;
  resize: vertical;
  font-family: inherit;
}
</style>
