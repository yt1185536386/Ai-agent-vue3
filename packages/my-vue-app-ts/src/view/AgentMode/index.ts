/**
 * AgentMode 组合根:
 * 创建各领域 composable,组装为类型化上下文 provide 给子组件,
 * 并完成原来 mixin.ts 一把梭的全部接线。
 *
 * 结构:
 *   index.vue(布局壳) → AgentSidebar / ChatHeader / MessageList /
 *   MessageNav / Composer / LimitDialog(经 agentKey 注入状态)
 *
 * 组合顺序(依赖自上而下,无循环):
 *   markdown → 布局状态 → 模型域 → 输入域 → 附件域
 *   → 共享运行时(isLoading/msgBox) → 会话域 → 导航域 → 聊天域
 */
import { defineComponent, ref, provide, onMounted } from "vue";
import type { Ref } from "vue";
import { useRouter } from "vue-router";
import { useAuthMixin } from "./auth-mixin";
import { useMarkdown } from "./composables/useMarkdown";
import { useConversations } from "./composables/useConversations";
import { useModels } from "./composables/useModels";
import { useAttachments } from "./composables/useAttachments";
import { useComposerState } from "./composables/useComposerState";
import { useMessageNav } from "./composables/useMessageNav";
import { useChat } from "./composables/useChat";
import { agentKey } from "./context";
import type { AgentContext, AuthInfo } from "./context";
import AgentSidebar from "./components/AgentSidebar.vue";
import ChatHeader from "./components/ChatHeader.vue";
import MessageList from "./components/MessageList.vue";
import MessageNav from "./components/MessageNav.vue";
import Composer from "./components/Composer.vue";
import LimitDialog from "./components/LimitDialog.vue";

export default defineComponent({
  name: "AgentMode",
  components: {
    AgentSidebar,
    ChatHeader,
    MessageList,
    MessageNav,
    Composer,
    LimitDialog,
  },
  setup() {
    const router = useRouter();
    const authState = useAuthMixin();

    // 1. Markdown 渲染域(previewImage + 渲染函数)
    const markdown = useMarkdown();

    // 2. 布局/弹层状态
    const sidebarCollapsed = ref(false);
    const infoOpen = ref(false);
    const toggleInfo = (): void => {
      infoOpen.value = !infoOpen.value;
    };
    const userMenuOpen = ref(false);
    const toggleUserMenu = (): void => {
      userMenuOpen.value = !userMenuOpen.value;
    };

    // 3. 未登录跳转/退出登录
    const goLogin = (): void => {
      userMenuOpen.value = false;
      router.push("/login");
    };
    const logout = (): void => {
      authState.logout();
      userMenuOpen.value = false;
      router.push("/login");
    };

    // 4. 模型与来源域
    const modelsState = useModels();

    // 5. 输入区状态(用户输入/语音/高度自适应)
    const composerState = useComposerState();

    // 6. 附件域(依赖模型能力)
    const attachmentsState = useAttachments({
      modelCaps: modelsState.modelCaps,
    });

    // 7. 共享运行时状态:生成中标志 + 消息滚动容器(由 MessageList 回填)
    const isLoading = ref(false);
    const msgBox = ref<HTMLElement | null>(null);
    const setMsgBox = (el: unknown): void => {
      msgBox.value = (el as HTMLElement) ?? null;
    };

    // 新建对话后聚焦输入框:textarea 在 Composer 内部,经 defineExpose 暴露
    let composerInst: { focusInput: () => void } | null = null;
    const setComposerRef = (inst: unknown): void => {
      composerInst = (inst as { focusInput: () => void } | null) ?? null;
    };
    const focusInput = (): void => {
      composerInst?.focusInput();
    };

    // 8. 会话域(滚动回调在此注入,消息列表尚不存在也不构成循环)
    const conversationsState = useConversations({
      isLoading,
      focusInput,
      scrollToBottom: (force?: boolean) => scrollToBottomRef(force),
    });

    // 9. 导航/滚动域(依赖会话域的消息列表)
    const navState = useMessageNav({
      msgBox,
      activeMessages: conversationsState.activeMessages,
    });
    const scrollToBottomRef = navState.scrollToBottom;

    // 10. 聊天核心域(SSE/审批/发送/重生成)
    const chatState = useChat({
      isLoading,
      scrollToBottom: navState.scrollToBottom,
      currentModel: modelsState.currentModel,
      thinkingEnabled: modelsState.thinkingEnabled,
      searchEnabled: modelsState.searchEnabled,
      routeMode: modelsState.routeMode,
      activeConv: conversationsState.activeConv,
      activeId: conversationsState.activeId,
      conversations: conversationsState.conversations,
      newChat: conversationsState.newChat,
      ensureServerConv: conversationsState.ensureServerConv,
      userInput: composerState.userInput,
      attachments: attachmentsState.attachments,
      hasUploading: attachmentsState.hasUploading,
      stopVoice: composerState.stopVoice,
      resetAfterSend: composerState.resetAfterSend,
      focusInput,
    });

    // 11. 挂载:拉会话列表 + 定位到最新消息
    //     (模型/来源列表由 useModels 内部的 onMounted 自行加载)
    onMounted(async () => {
      await conversationsState.loadConvsFromServer();
      navState.scrollToBottom(true);
    });

    // —— 上下文组装(字段与各组件模板绑定一一对齐) ——
    const ctx: AgentContext = {
      // 会话与布局
      conversations: conversationsState.conversations,
      activeId: conversationsState.activeId,
      activeConv: conversationsState.activeConv,
      activeMessages: conversationsState.activeMessages,
      sidebarCollapsed,
      newChat: conversationsState.newChat,
      selectConv: conversationsState.selectConv,
      removeConv: conversationsState.removeConv,
      infoOpen,
      toggleInfo,
      userMenuOpen,
      toggleUserMenu,
      goLogin,
      logout,
      auth: authState.auth as Ref<AuthInfo | null>,
      isLoggedIn: authState.isLoggedIn,

      // 模型与来源
      ...modelsState,

      // 消息区
      msgBox,
      setMsgBox,
      previewImage: markdown.previewImage,
      renderSegments: markdown.renderSegments,
      renderMarkdown: markdown.renderMarkdown,
      shouldRenderMarkdown: markdown.shouldRenderMarkdown,
      onMarkdownClick: markdown.onMarkdownClick,
      copiedIndex: chatState.copiedIndex,
      copyMessage: chatState.copyMessage,
      regenerate: chatState.regenerate,
      resendMessage: chatState.resendMessage,
      toolStepsRunning: chatState.toolStepsRunning,
      toolStepSummary: chatState.toolStepSummary,
      toolArgsSummary: chatState.toolArgsSummary,
      submitApproval: chatState.submitApproval,
      submitApprovalWithOptions: chatState.submitApprovalWithOptions,
      approvalSelections: chatState.approvalSelections,

      // 消息导航
      navItems: navState.navItems,
      navOpen: navState.navOpen,
      navActiveIndex: navState.navActiveIndex,
      updateNavActive: navState.updateNavActive,
      openNav: navState.openNav,
      jumpTo: navState.jumpTo,

      // 输入与附件
      userInput: composerState.userInput,
      isLoading,
      inputBox: composerState.inputBox,
      setInputBox: composerState.setInputBox,
      autoResize: composerState.autoResize,
      handleSend: chatState.handleSend,
      stopAgent: chatState.stopAgent,
      onPaste: attachmentsState.onPaste,
      voiceRecording: composerState.voiceRecording,
      voiceHint: composerState.voiceHint,
      toggleVoice: composerState.toggleVoice,
      attachMenuOpen: attachmentsState.attachMenuOpen,
      pickFile: attachmentsState.pickFile,
      attachments: attachmentsState.attachments,
      removeAttachment: attachmentsState.removeAttachment,
      docInput: attachmentsState.docInput,
      imgInput: attachmentsState.imgInput,
      setDocInput: attachmentsState.setDocInput,
      setImgInput: attachmentsState.setImgInput,
      onPick: attachmentsState.onPick,
      hasUploading: attachmentsState.hasUploading,

      // 条数上限弹窗
      limitDialogOpen: chatState.limitDialogOpen,
      confirmNewChat: chatState.confirmNewChat,
    };
    provide(agentKey, ctx);

    // 模板(布局壳)直接使用的少量状态;其余组件经 agentKey 注入
    return {
      setComposerRef,
      sidebarCollapsed,
      showDropdown: modelsState.showDropdown,
      attachMenuOpen: attachmentsState.attachMenuOpen,
      previewImage: markdown.previewImage,
    };
  },
});
