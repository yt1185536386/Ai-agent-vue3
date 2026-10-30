/**
 * 输入区状态域(composable):
 * 输入框内容、自适应高度、语音输入(转写文本实时追加)。
 * textarea 元素本身在 Composer 子组件内,通过 inputBox ref 由模板回填。
 */
import { ref, nextTick } from "vue";
import { useVoiceInput } from "../voice";

export function useComposerState() {
  const userInput = ref("");
  // 由 Composer 子组件以函数 ref 回填(:ref="setInputBox")
  const inputBox = ref<HTMLTextAreaElement | null>(null);
  const setInputBox = (el: unknown): void => {
    inputBox.value = (el as HTMLTextAreaElement) ?? null;
  };

  /** 输入框自适应高度(最大 160px) */
  const autoResize = (): void => {
    const el = inputBox.value;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 160) + "px";
  };

  // 语音输入:点击麦克风开启/关闭,识别文本实时追加到 userInput
  const { voiceRecording, voiceHint, toggleVoice, stopVoice } = useVoiceInput({
    userInput,
    autoResize,
  });

  /** 清空输入框后重算高度(等 Vue 渲染空值再拿 scrollHeight) */
  const resetAfterSend = (): void => {
    userInput.value = "";
    nextTick(() => autoResize());
  };

  return {
    userInput,
    inputBox,
    setInputBox,
    autoResize,
    resetAfterSend,
    voiceRecording,
    voiceHint,
    toggleVoice,
    stopVoice,
  };
}
