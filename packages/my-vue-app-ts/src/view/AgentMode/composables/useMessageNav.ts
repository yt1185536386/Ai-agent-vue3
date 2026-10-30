/**
 * 消息导航与滚动域(composable):
 * 右侧提问导航(短横线+悬浮预览+跳转)、消息区滚动定位、贴底跟随。
 *
 * 性能修复(原 mixin 债务):
 * 旧实现 watch(activeMessages, refreshNav, { deep: true }) —— 流式期间每个
 * token 都触发 deep 回调,refreshNav 里 querySelectorAll + offsetTop 读取
 * 造成每 token 强制回流。导航条只关心「用户提问」的位置与预览,而提问内容
 * 在入列时即完整,助手流式内容不影响导航 → 只监听消息条数变化即可。
 */
import { ref, watch, nextTick } from "vue";
import type { Ref } from "vue";
import type { ChatMessage, NavItem } from "../types";

export function useMessageNav(deps: {
  msgBox: Ref<HTMLElement | null>;
  activeMessages: Ref<ChatMessage[]>;
}) {
  const { msgBox, activeMessages } = deps;

  // 是否贴着消息区底部(用户上滑查看历史时置 false,回到底部恢复 true)
  const stickToBottom = ref(true);
  const BOTTOM_THRESHOLD = 40; // 距底部多少像素内算"贴底"

  // 右侧消息导航:仅针对用户的提问生成短横线,悬浮显示提问预览,点击跳转
  const navItems = ref<NavItem[]>([]);
  const navOpen = ref(false);
  // 当前阅读位置对应的提问(滚动消息区时更新,导航面板中高亮为蓝色)
  const navActiveIndex = ref(-1);

  const refreshNav = async (): Promise<void> => {
    await nextTick();
    const box = msgBox.value;
    if (!box) return;
    const rows = box.querySelectorAll(".msg-row");
    const total = box.scrollHeight || 1;
    navItems.value = Array.from(rows)
      .map((el, i) => ({
        el,
        msg: activeMessages.value[i] ?? ({} as ChatMessage),
        index: i,
      }))
      .filter(({ msg }) => msg.role === "user")
      .map(({ el: rawEl, msg, index }) => {
        const el = rawEl as HTMLElement;
        const text = (msg.content || "")
          .replace(/!\[[^\]]*\]\([^)]*\)/g, "[图片]")
          .trim();
        return {
          index,
          top: Math.min((el.offsetTop / total) * 100, 99),
          offsetTop: el.offsetTop,
          preview: text ? text.slice(0, 24) : "[附件]",
          role: msg.role,
        };
      });
    updateNavActive();
  };

  // 滚动事件:更新导航当前项,同时记录用户是否贴底
  // (上滑查看历史时暂停流式自动滚动,回到底部恢复)
  const updateNavActive = (): void => {
    const box = msgBox.value;
    if (!box) return;
    stickToBottom.value =
      box.scrollHeight - box.scrollTop - box.clientHeight <= BOTTOM_THRESHOLD;
    if (navItems.value.length === 0) return;
    const readLine = box.scrollTop + 80;
    let active = navItems.value[0].index;
    for (const item of navItems.value) {
      if (item.offsetTop <= readLine) active = item.index;
      else break;
    }
    navActiveIndex.value = active;
  };

  const openNav = (): void => {
    refreshNav(); // 图片加载后高度可能变化,悬浮时重新计算位置
    navOpen.value = true;
  };

  const jumpTo = (index: number): void => {
    const rows = msgBox.value?.querySelectorAll(".msg-row");
    (rows?.[index] as HTMLElement | undefined)?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  };

  // 仅消息条数变化(新提问入列/regenerate 截断)时重算导航;
  // 流式 token 只改内容,不再触发全量 DOM 测量
  watch(
    () => activeMessages.value.length,
    () => {
      refreshNav();
    },
  );

  // 滚动到底部;force 用于发送消息/切换会话等必须到底的场景。
  // 流式输出期间用户上滑后 stickToBottom=false,不再强制跟随
  const scrollToBottom = async (force = false): Promise<void> => {
    if (!force && !stickToBottom.value) return;
    await nextTick();
    if (msgBox.value) {
      msgBox.value.scrollTop = msgBox.value.scrollHeight;
      stickToBottom.value = true;
    }
  };

  return {
    navItems,
    navOpen,
    navActiveIndex,
    refreshNav,
    updateNavActive,
    openNav,
    jumpTo,
    stickToBottom,
    scrollToBottom,
  };
}
