/**
 * 组件注入上下文:
 * 组合根(index.ts)创建全部状态后 provide,子组件 inject 消费,
 * 代替原先 2900 行单文件里的隐式全局作用域。
 * 字段必须覆盖模板用到的全部绑定(与旧 mixin 返回值对齐)。
 */
import type { InjectionKey, Ref, ComputedRef } from "vue";
import type { UseMarkdownReturn } from "./composables/useMarkdown";
import type {
  Attachment,
  ApprovalItem,
  ChatMessage,
  Conversation,
  ModelCaps,
  NavItem,
  Provider,
  RouteMode,
  SerializedAttachment,
} from "./types";

export interface AuthInfo {
  token: string;
  userId: string;
  username: string;
  isSuperAdmin: boolean;
  jobLevelRank: number | null;
  jobLevelName: string | null;
}

export interface AgentContext {
  // —— 会话与布局 ——
  conversations: Ref<Conversation[]>;
  activeId: Ref<string>;
  activeConv: ComputedRef<Conversation>;
  activeMessages: ComputedRef<ChatMessage[]>;
  sidebarCollapsed: Ref<boolean>;
  newChat: () => void;
  selectConv: (id: string) => Promise<void> | void;
  removeConv: (id: string) => void | Promise<void>;
  infoOpen: Ref<boolean>;
  toggleInfo: () => void;
  userMenuOpen: Ref<boolean>;
  toggleUserMenu: () => void;
  goLogin: () => void;
  logout: () => void;
  auth: Ref<AuthInfo | null>;
  isLoggedIn: ComputedRef<boolean>;

  // —— 模型与来源 ——
  models: Ref<string[]>;
  currentModel: Ref<string>;
  showDropdown: Ref<boolean>;
  toggleDropdown: () => void;
  modelFilter: Ref<string>;
  filteredModels: ComputedRef<string[]>;
  selectModel: (m: string) => Promise<void>;
  modelCaps: Ref<ModelCaps>;
  thinkingEnabled: Ref<boolean>;
  toggleThinking: () => void;
  /** 联网搜索开关(显式开启,默认关闭;仅支持搜索的来源生效) */
  searchEnabled: Ref<boolean>;
  toggleSearch: () => void;
  /** 智能路由模式:auto 服务端自动选链;normal/agent 用户强制 */
  routeMode: Ref<RouteMode>;
  setRouteMode: (m: RouteMode) => void;
  routeMenuOpen: Ref<boolean>;
  toggleRouteMenu: () => void;
  currentRouteLabel: ComputedRef<string>;
  providers: Ref<Provider[]>;
  currentProvider: Ref<string>;
  currentProviderName: ComputedRef<string>;
  providerMenuOpen: Ref<boolean>;
  providerBtn: Ref<HTMLElement | null>;
  providerMenuStyle: Ref<Record<string, string>>;
  toggleProviderMenu: () => void;
  selectProvider: (key: string) => void;

  // —— 消息区 ——
  msgBox: Ref<HTMLElement | null>;
  setMsgBox: (el: unknown) => void;
  previewImage: Ref<string | null>;
  renderSegments: UseMarkdownReturn["renderSegments"];
  renderMarkdown: (content: string) => string;
  shouldRenderMarkdown: (msg: ChatMessage) => boolean;
  onMarkdownClick: (e: MouseEvent) => Promise<void> | void;
  copiedIndex: Ref<number>;
  copyMessage: (msg: ChatMessage, index: number) => Promise<void>;
  regenerate: (index: number) => void;
  resendMessage: (msg: ChatMessage) => Promise<void>;
  toolStepsRunning: (msg: ChatMessage) => boolean;
  toolStepSummary: (msg: ChatMessage) => string;
  toolArgsSummary: (step: { args: Record<string, unknown> }) => string;
  submitApproval: (msg: ChatMessage, decision: "approve" | "reject") => Promise<void>;
  submitApprovalWithOptions: (
    msg: ChatMessage,
    item: ApprovalItem,
    decision: "approve" | "reject",
  ) => Promise<void>;
  approvalSelections: Ref<Map<string, { jobLevelId?: number | null; reason?: string }>>;

  // —— 消息导航 ——
  navItems: Ref<NavItem[]>;
  navOpen: Ref<boolean>;
  navActiveIndex: Ref<number>;
  updateNavActive: () => void;
  openNav: () => void;
  jumpTo: (index: number) => void;

  // —— 输入与附件 ——
  userInput: Ref<string>;
  isLoading: Ref<boolean>;
  inputBox: Ref<HTMLTextAreaElement | null>;
  setInputBox: (el: unknown) => void;
  autoResize: () => void;
  handleSend: () => Promise<void>;
  stopAgent: () => void;
  onPaste: (e: ClipboardEvent) => void;
  voiceRecording: Ref<boolean>;
  voiceHint: Ref<string>;
  toggleVoice: () => void;
  attachMenuOpen: Ref<boolean>;
  pickFile: (kind: "doc" | "image") => void;
  attachments: Ref<Attachment[]>;
  removeAttachment: (index: number) => void;
  docInput: Ref<HTMLInputElement | null>;
  imgInput: Ref<HTMLInputElement | null>;
  setDocInput: (el: unknown) => void;
  setImgInput: (el: unknown) => void;
  onPick: (e: Event, kind: "doc" | "image") => void;
  hasUploading: ComputedRef<boolean>;

  // —— 条数上限弹窗 ——
  limitDialogOpen: Ref<boolean>;
  confirmNewChat: () => void;
}

export const agentKey: InjectionKey<AgentContext> = Symbol("agent");
export type { SerializedAttachment };
