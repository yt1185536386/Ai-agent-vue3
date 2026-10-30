/**
 * 附件域(composable):
 * 「+」菜单(上传文档/图片)、文件上传(占位→替换)、粘贴图片直传、
 * 附件移除、上传中禁止发送判定。
 */
import { ref, computed } from "vue";
import type { Ref } from "vue";
import { post } from "../../../axios";
import type { Attachment, ModelCaps } from "../types";

export function useAttachments(deps: {
  /** 当前模型不支持图片时忽略粘贴的图片 */
  modelCaps: Ref<ModelCaps>;
}) {
  const { modelCaps } = deps;

  const attachMenuOpen = ref(false);
  const attachments = ref<Attachment[]>([]);
  const docInput = ref<HTMLInputElement | null>(null);
  const imgInput = ref<HTMLInputElement | null>(null);
  // 由 Composer 子组件以函数 ref 回填(:ref="setDocInput" / :ref="setImgInput")
  const setDocInput = (el: unknown): void => {
    docInput.value = (el as HTMLInputElement) ?? null;
  };
  const setImgInput = (el: unknown): void => {
    imgInput.value = (el as HTMLInputElement) ?? null;
  };

  const pickFile = (kind: "doc" | "image"): void => {
    attachMenuOpen.value = false;
    (kind === "image" ? imgInput : docInput).value?.click();
  };

  /** 上传文件到后端,返回 { id, name, text? } */
  const uploadFile = async (
    f: File,
  ): Promise<{ id: string; name: string; text?: string }> => {
    const fd = new FormData();
    fd.append("files", f);
    const infos = await post<{ id: string; name: string; text?: string }[]>(
      "/v1/files/upload",
      fd,
    );
    return infos[0];
  };

  const readAsDataURL = (f: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(f);
    });

  // 添加附件:先插入带等待效果的占位项,上传完成后替换
  const addAttachment = async (f: File, kind: "doc" | "image"): Promise<void> => {
    const placeholder: Attachment = {
      type: kind === "image" ? "image" : "file",
      name: f.name || "粘贴的图片.png",
      url: kind === "image" ? URL.createObjectURL(f) : undefined,
      uploading: true,
    };
    attachments.value.push(placeholder);
    try {
      const info = await uploadFile(f);
      const finalAtt: Attachment = {
        type: placeholder.type,
        name: info.name,
        fileId: info.id,
        text: info.text,
        url:
          kind === "image"
            ? await readAsDataURL(f) // base64,用于随消息发给模型
            : undefined,
      };
      const idx = attachments.value.indexOf(placeholder);
      if (idx !== -1) attachments.value.splice(idx, 1, finalAtt);
      if (kind === "image") URL.revokeObjectURL(placeholder.url ?? "");
    } catch (error) {
      console.error("上传失败", error);
      const idx = attachments.value.indexOf(placeholder);
      if (idx !== -1) attachments.value.splice(idx, 1);
      alert(`文件「${placeholder.name}」上传失败`);
    }
  };

  const onPick = (e: Event, kind: "doc" | "image"): void => {
    const files = Array.from(
      (e.target as HTMLInputElement).files || [],
    );
    (e.target as HTMLInputElement).value = ""; // 允许重复选择同一文件
    for (const f of files) addAttachment(f, kind);
  };

  // 输入框粘贴图片直接上传
  const onPaste = (e: ClipboardEvent): void => {
    if (!modelCaps.value.image) return; // 当前模型不支持图片
    const items = Array.from(e.clipboardData?.items || []);
    const imageItems = items.filter(
      (it) => it.kind === "file" && it.type.startsWith("image/"),
    );
    if (imageItems.length === 0) return;
    e.preventDefault();
    for (const it of imageItems) {
      const f = it.getAsFile();
      if (f) addAttachment(f, "image");
    }
  };

  const removeAttachment = (index: number): void => {
    attachments.value.splice(index, 1);
  };

  // 是否有附件正在上传中(上传完成前禁止发送)
  const hasUploading = computed(() =>
    attachments.value.some((a) => a.uploading),
  );

  return {
    attachMenuOpen,
    attachments,
    docInput,
    imgInput,
    setDocInput,
    setImgInput,
    pickFile,
    onPick,
    onPaste,
    removeAttachment,
    hasUploading,
  };
}
