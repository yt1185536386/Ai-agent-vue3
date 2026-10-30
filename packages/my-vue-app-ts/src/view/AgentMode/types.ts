/**
 * AgentMode 领域类型定义:
 * 消息/会话/附件/工具步骤/审批项/导航项/模型能力/智能路由,供 composables 与子组件共用。
 */

/** 智能路由模式:auto 服务端自动选链;normal/agent 用户强制指定 */
export type RouteMode = "auto" | "normal" | "agent";

/** 服务端路由决策快照(SSE route 事件 / 消息 flags 持久化) */
export interface RouteInfo {
  mode: RouteMode;
  /** 实际执行链路:normal 直答 / agent 工具链 */
  chain: "normal" | "agent";
  /** 决策层:forced 用户强制 / global 全局开关 / L0 规则 / L1 小模型分类 */
  layer: "forced" | "global" | "L0" | "L1";
  reason: string;
}

export interface Attachment {
  type: "image" | "file";
  name: string;
  /** 图片:本地预览/随消息发模型的 base64;文件类型无 */
  url?: string;
  /** 已上传后端时返回的文件 id(删除会话时联动清理) */
  fileId?: string | number;
  /** 文档类型:后端解析出的纯文本,发送时拼进 content */
  text?: string;
  /** 上传中占位标记(完成前禁止发送) */
  uploading?: boolean;
}

export interface ToolStep {
  name: string;
  args: Record<string, unknown>;
  status: "running" | "paused" | "done";
  result: string;
}

export interface JobLevel {
  id: number;
  name: string;
  rank: number;
}

export interface ApprovalItemValue {
  action?: string;
  detail?: string;
  /** 存在时渲染交互式审批表单(职级选择 + 理由) */
  jobLevels?: JobLevel[];
  jobLevelId?: number | null;
}

export interface ApprovalItem {
  id: string;
  value?: ApprovalItemValue;
}

export interface ChatMessage {
  /** 稳定 key:本地生成 UUID 或服务端消息 id,杜绝 :key="index" 复用错乱 */
  id: string;
  role: "user" | "assistant";
  content: string;
  attachments?: Attachment[];
  loading?: boolean;
  error?: boolean;
  aborted?: boolean;
  markdown?: boolean;
  reasoning?: string;
  reasoningOpen?: boolean;
  reasoningStreaming?: boolean;
  toolSteps?: ToolStep[];
  toolStepsOpen?: boolean;
  approval?: { items: ApprovalItem[] } | null;
  /** 智能路由:本轮实际执行的链路(服务端 route 事件 / 历史消息 flags 还原) */
  route?: RouteInfo | null;
}

export interface Conversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  /** true = 本地草稿,首次发消息时才落库 */
  local: boolean;
  loaded: boolean;
}

export interface ModelCaps {
  image: boolean;
  doc: boolean;
  thinking: boolean;
}

export interface Provider {
  key: string;
  name: string;
}

export interface NavItem {
  index: number;
  top: number;
  offsetTop: number;
  preview: string;
  role: string;
}

/** 会话内附件的展示元数据(落库字段,不含大字段) */
export interface SerializedAttachment {
  type: string;
  name: string;
  fileId?: string | number;
}
