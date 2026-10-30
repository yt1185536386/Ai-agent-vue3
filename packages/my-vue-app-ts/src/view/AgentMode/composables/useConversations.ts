/**
 * 会话域(composable):
 * 会话列表/当前会话/消息加载(服务端按需拉取)、本地草稿落库、
 * 新建/切换/删除会话(删除时联动清理已上传附件)。
 */
import { ref, computed, nextTick } from "vue";
import type { Ref } from "vue";
import { get, post, del } from "../../../axios";
import type { Conversation, ChatMessage } from "../types";

export function useConversations(deps: {
  /** 回答生成中禁止切换会话(避免 SSE 写入错会话) */
  isLoading: Ref<boolean>;
  /** 新建对话后聚焦输入框(输入框在 Composer 子组件内,由组合根注入回调) */
  focusInput: () => void;
  /** 切换会话后定位到底部(滚动状态在 useMessageNav,由组合根注入) */
  scrollToBottom: (force?: boolean) => Promise<void> | void;
}) {
  const { isLoading, focusInput, scrollToBottom } = deps;

  const newConversation = (): Conversation => ({
    id: crypto.randomUUID(),
    title: "新对话",
    messages: [],
    local: true,
    loaded: true,
  });

  // local: true 表示本地草稿(尚未落库),首次发消息时才创建服务端会话,
  // 避免点击"新建对话"就产生空会话记录
  const conversations = ref<Conversation[]>([newConversation()]);
  const activeId = ref(conversations.value[0].id);

  const activeConv = computed<Conversation>(
    () =>
      conversations.value.find((c) => c.id === activeId.value) ??
      conversations.value[0],
  );
  const activeMessages = computed<ChatMessage[]>(
    () => activeConv.value?.messages ?? [],
  );

  /** 从服务端拉取会话列表(不含消息),并加载第一个会话的消息 */
  const loadConvsFromServer = async (): Promise<void> => {
    try {
      const json = await get<{ conversations?: Partial<Conversation>[] }>(
        "/v1/conversations",
      );
      const list = (json.conversations ?? []).map(
        (c): Conversation => ({
          ...c,
          id: c.id ?? crypto.randomUUID(),
          title: c.title ?? "新对话",
          messages: [],
          local: false,
          loaded: false,
        }),
      );
      if (list.length === 0) return; // 无历史会话:保留初始本地草稿
      conversations.value = list;
      activeId.value = list[0].id;
      await loadMessages(list[0].id);
    } catch (error) {
      console.error("加载会话列表失败", error);
    }
  };

  /** 按需加载某个会话的消息(服务端列表接口不带消息) */
  const loadMessages = async (id: string): Promise<void> => {
    const conv = conversations.value.find((c) => c.id === id);
    if (!conv || conv.local || conv.loaded) return;
    try {
      const json = await get<{ messages?: Record<string, unknown>[] }>(
        `/v1/conversations/${id}`,
      );
      conv.messages = (json.messages ?? []).map(
        (m: Record<string, unknown>): ChatMessage => {
          const flags = m.flags as {
            error?: boolean;
            aborted?: boolean;
            route?: ChatMessage["route"];
          } | undefined;
          return {
            id: (m.id as string) ?? crypto.randomUUID(),
            role: m.role as "user" | "assistant",
            content: String(m.content ?? ""),
            attachments: (m.attachments as ChatMessage["attachments"]) ?? [],
            ...(flags?.error ? { error: true } : {}),
            ...(flags?.aborted ? { aborted: true } : {}),
            // 智能路由徽章:随助手消息 flags 持久化,刷新后仍可展示
            ...(flags?.route ? { route: flags.route } : {}),
          };
        },
      );
      conv.loaded = true;
    } catch (error) {
      console.error("加载会话消息失败", error);
    }
  };

  /** 本地草稿首次发消息时落库;返回后 conv.id 变为服务端 id */
  const ensureServerConv = async (conv: Conversation): Promise<void> => {
    if (!conv.local) return;
    const created = await post<{ id: string }>("/v1/conversations", {
      title: conv.title,
    });
    conv.id = created.id;
    conv.local = false;
    activeId.value = conv.id;
  };

  const newChat = (): void => {
    const conv = newConversation(); // 本地草稿,首条消息发出时才落库
    conversations.value.unshift(conv);
    activeId.value = conv.id;
    nextTick(() => focusInput());
  };

  const selectConv = async (id: string): Promise<void> => {
    if (isLoading.value) return;
    activeId.value = id;
    await loadMessages(id); // 服务端会话按需拉取消息
    scrollToBottom(true); // 切换会话强制定位到底部
  };

  const removeConv = async (id: string): Promise<void> => {
    const idx = conversations.value.findIndex((c) => c.id === id);
    if (idx === -1) return;
    const conv = conversations.value[idx];
    // 联动删除该会话已上传到后端的附件(失败不影响会话删除)
    const fileIds = conv.messages
      .flatMap((m) => m.attachments ?? [])
      .map((a) => a.fileId)
      .filter(Boolean);
    if (fileIds.length > 0) {
      post("/v1/files/delete", { ids: fileIds }).catch((error) =>
        console.error("删除附件失败", error),
      );
    }
    // 服务端会话同步删除(本地草稿无需请求)
    if (!conv.local) {
      del(`/v1/conversations/${id}`).catch((error) =>
        console.error("删除会话失败", error),
      );
    }
    conversations.value.splice(idx, 1);
    if (conversations.value.length === 0) {
      conversations.value.push(newConversation());
    }
    if (activeId.value === id) {
      activeId.value = conversations.value[0].id;
      loadMessages(activeId.value);
    }
  };

  return {
    conversations,
    activeId,
    activeConv,
    activeMessages,
    loadConvsFromServer,
    loadMessages,
    ensureServerConv,
    newChat,
    selectConv,
    removeConv,
  };
}
