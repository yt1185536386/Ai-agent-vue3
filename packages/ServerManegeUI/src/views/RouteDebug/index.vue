<template>
  <div class="route-debug">
    <!-- 路由决策:L0 规则 / L1 分类,不执行链路 -->
    <el-card shadow="never" class="card">
      <template #header>
        <div class="card-header">
          <span class="card-title">智能路由决策</span>
          <span class="card-sub">只做 L0 规则 / L1 分类判断,不执行聊天链路</span>
        </div>
      </template>

      <el-input
        v-model="message"
        type="textarea"
        :rows="3"
        maxlength="2000"
        show-word-limit
        placeholder="输入一段用户消息,验证会被路由到普通聊天还是 Agent 工具链…"
      />

      <div class="resolve-bar">
        <el-radio-group v-model="routeMode" size="small">
          <el-radio-button value="auto">auto(自动)</el-radio-button>
          <el-radio-button value="normal">normal(强制普通)</el-radio-button>
          <el-radio-button value="agent">agent(强制 Agent)</el-radio-button>
        </el-radio-group>
        <el-button
          type="primary"
          size="small"
          :loading="resolving"
          :disabled="!message.trim()"
          @click="onResolve"
        >
          立即决策
        </el-button>
      </div>

      <el-descriptions
        v-if="decision"
        :column="3"
        border
        size="small"
        class="decision"
      >
        <el-descriptions-item label="实际链路">
          <el-tag :type="decision.chain === 'agent' ? 'primary' : 'success'" size="small">
            {{ decision.chain === 'agent' ? 'Agent 工具链' : '普通直答' }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="决策层">
          <el-tag size="small" type="info">{{ layerText(decision.layer) }}</el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="请求模式">
          <el-tag size="small">{{ decision.mode }}</el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="决策原因" :span="3">
          {{ decision.reason || '-' }}
        </el-descriptions-item>
      </el-descriptions>
    </el-card>

    <!-- 双轨对照:同一消息分别强制走两条链,对比输出 -->
    <el-card shadow="never" class="card">
      <template #header>
        <div class="card-header">
          <span class="card-title">双轨对照执行</span>
          <span class="card-sub">
            同一消息分别强制走两条链路(adhoc 调用,不落会话库;Agent 链含工具循环)
          </span>
        </div>
      </template>

      <el-row :gutter="16">
        <el-col :span="12">
          <div class="track">
            <div class="track-head">
              <el-tag type="success" size="small">普通链</el-tag>
              <el-button
                size="small"
                :loading="running.normal"
                :disabled="!message.trim()"
                @click="onRun('normal')"
              >
                执行
              </el-button>
            </div>
            <div v-if="results.normal" class="track-body">
              <div v-if="results.normal.route" class="track-route">
                <el-tag size="small" type="info">{{ layerText(results.normal.route.layer) }}</el-tag>
                <span class="track-reason">{{ results.normal.route.reason }}</span>
              </div>
              <div class="track-content">{{ results.normal.content || '(无文本输出)' }}</div>
            </div>
            <div v-else-if="results.normal === null" class="track-empty">执行失败,见错误提示</div>
            <div v-else class="track-empty">未执行</div>
          </div>
        </el-col>
        <el-col :span="12">
          <div class="track">
            <div class="track-head">
              <el-tag type="primary" size="small">Agent 链</el-tag>
              <el-button
                size="small"
                type="primary"
                plain
                :loading="running.agent"
                :disabled="!message.trim()"
                @click="onRun('agent')"
              >
                执行
              </el-button>
            </div>
            <div v-if="results.agent" class="track-body">
              <div v-if="results.agent.route" class="track-route">
                <el-tag size="small" type="info">{{ layerText(results.agent.route.layer) }}</el-tag>
                <span class="track-reason">{{ results.agent.route.reason }}</span>
              </div>
              <div class="track-content">{{ results.agent.content || '(无文本输出)' }}</div>
            </div>
            <div v-else-if="results.agent === null" class="track-empty">执行失败,见错误提示</div>
            <div v-else class="track-empty">未执行</div>
          </div>
        </el-col>
      </el-row>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { routeApi } from '@/api'
import type { RouteDecision } from '@/api'

/** 待路由/对照的测试消息 */
const message = ref('')
const routeMode = ref<'auto' | 'normal' | 'agent'>('auto')
const resolving = ref(false)
const decision = ref<RouteDecision | null>(null)

/** 双轨执行状态:true 执行中 / null 已失败 / 对象为成功结果 */
const running = reactive({ normal: false, agent: false })
const results = reactive<{
  normal: { content: string; route?: RouteDecision } | null | undefined
  agent: { content: string; route?: RouteDecision } | null | undefined
}>({ normal: undefined, agent: undefined })

const LAYER_TEXT: Record<string, string> = {
  forced: '用户强制',
  global: '全局开关',
  L0: 'L0 规则',
  L1: 'L1 小模型分类',
}
const layerText = (layer: string) => LAYER_TEXT[layer] ?? layer

/** 调用 ai-service 路由决策(经 NestJS 代理) */
async function onResolve() {
  resolving.value = true
  try {
    const { data } = await routeApi.resolve({
      message: message.value.trim(),
      route_mode: routeMode.value,
    })
    decision.value = data
  } catch {
    // 错误提示由 http 拦截器统一弹出
  } finally {
    resolving.value = false
  }
}

/** 强制指定链路执行一次聊天(adhoc,不落会话库) */
async function onRun(chain: 'normal' | 'agent') {
  running[chain] = true
  try {
    const { data } = await routeApi.chat({
      messages: [{ role: 'user', content: message.value.trim() }],
      route_mode: chain,
      stream: false,
    })
    const body = data as {
      choices?: { message?: { content?: string } }[]
      route?: RouteDecision
    }
    results[chain] = {
      content: body?.choices?.[0]?.message?.content ?? '',
      route: body?.route,
    }
  } catch {
    results[chain] = null
  } finally {
    running[chain] = false
  }
}
</script>

<style scoped>
.route-debug {
  max-width: 1080px;
  margin: 0 auto;
}
.card {
  margin-bottom: 16px;
}
.card-header {
  display: flex;
  align-items: baseline;
  gap: 10px;
}
.card-title {
  font-size: 15px;
  font-weight: 600;
  color: #1f2d3d;
}
.card-sub {
  font-size: 12px;
  color: #909399;
}
.resolve-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 12px;
}
.decision {
  margin-top: 14px;
}
.track {
  border: 1px solid #ebeef5;
  border-radius: 8px;
  padding: 12px;
  min-height: 160px;
}
.track-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
.track-route {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.track-reason {
  font-size: 12px;
  color: #909399;
}
.track-content {
  font-size: 13px;
  line-height: 1.7;
  color: #303133;
  white-space: pre-wrap;
  word-break: break-word;
}
.track-empty {
  font-size: 13px;
  color: #c0c4cc;
  padding: 24px 0;
  text-align: center;
}
</style>
