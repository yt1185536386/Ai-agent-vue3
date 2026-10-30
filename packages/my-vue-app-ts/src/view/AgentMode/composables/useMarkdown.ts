/**
 * Markdown 渲染域(composable):
 * markdown-it 渲染器配置(代码块高亮/行号/复制按钮)、字面 \n 还原、
 * 裸代码识别、图片段落拆分、markdown 判定、v-html 点击委托(复制/图片放大)。
 * 渲染函数均为纯函数,唯一的响应式状态是图片放大预览 previewImage。
 */
import { ref } from "vue";
import type { ChatMessage } from "../types";
import MarkdownIt from "markdown-it";
// highlight.js 按需引入:只注册实际用到的语言,避免全量打包(压缩后省 ~900KB)
import hljs from "highlight.js/lib/core";
import javascript from "highlight.js/lib/languages/javascript";
import typescript from "highlight.js/lib/languages/typescript";
import json from "highlight.js/lib/languages/json";
import cssLang from "highlight.js/lib/languages/css";
import xml from "highlight.js/lib/languages/xml";
import python from "highlight.js/lib/languages/python";
import java from "highlight.js/lib/languages/java";
import bash from "highlight.js/lib/languages/bash";
import sql from "highlight.js/lib/languages/sql";
import "highlight.js/styles/vs.css"; // 浅色高亮主题(绿色注释,贴近参考图)
import beautify from "js-beautify";

hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("json", json);
hljs.registerLanguage("css", cssLang);
hljs.registerLanguage("xml", xml); // html/svg/vue 等走 xml 规则
hljs.registerLanguage("html", xml);
hljs.registerLanguage("python", python);
hljs.registerLanguage("java", java);
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("sql", sql);

// Markdown 渲染器:不放行原始 HTML(防 XSS),自动识别链接,换行转 <br>
const md = new MarkdownIt({ html: false, linkify: true, breaks: true });

/** 展示前格式化代码,压掉超长单行;格式化失败回退原文 */
const formatCode = (code: string, lang: string): string => {
  try {
    if (lang === "json") return JSON.stringify(JSON.parse(code), null, 2);
    const opts = { indent_size: 2 };
    if (/^(javascript|js|typescript|ts|jsx|tsx)$/.test(lang))
      return beautify.js(code, opts);
    if (/^(css|scss|less)$/.test(lang)) return beautify.css(code, opts);
    if (/^(html|xml|vue|svg)$/.test(lang))
      return beautify.html(code, { ...opts, wrap_line_length: 80 });
  } catch {
    /* 无法解析时用原文展示 */
  }
  return code;
};

/**
 * 模型有时把换行输出为字面 "\n" 两个字符(转义产物),渲染时会显示成一行。
 * 当字面 \n 远多于真实换行时,判定为转义产物并还原。
 */
const unescapeLiteralNewlines = (text: string): string => {
  const literal = (text.match(/\\n/g) || []).length;
  const real = (text.match(/\n/g) || []).length;
  if (literal < 2 || literal <= real * 2) return text; // 正常内容不动
  return text
    .replace(/\\n/g, "\n")
    .replace(/\\t/g, "\t")
    .replace(/\\"/g, '"');
};

/** 判断一段(不在代码块内的)文本是否其实是裸代码(模型不包 ``` 直接返回) */
export const looksLikeCode = (text: string): boolean => {
  const signals = [
    /\/\*\*/, // JSDoc 开头
    /\bfunction\s+\w*\s*\(/, // 函数定义
    /\b(const|let|var)\s+\w+\s*=/, // 变量声明
    /=\>\s*\{?/, // 箭头函数
    /\b(for|while)\s*\(/, // 循环
    /\bif\s*\([^)]*\)\s*\{/, // 条件块
    /\bclass\s+\w+/, // 类定义
    /[;}\)]\s*$/m, // 以分号/大括号/右括号结尾的行
  ];
  let hits = 0;
  for (const re of signals) if (re.test(text)) hits++;
  return hits >= 3;
};

/** 渲染前预处理:裸代码段自动包进代码块,交给 fence 统一高亮 */
const normalizeCodeBlocks = (content: string): string =>
  content
    .split(/(```[\s\S]*?(?:```|$))/g)
    .map((part) => {
      if (part.startsWith("```") || !looksLikeCode(part)) return part;
      return "\n```\n" + part.trim() + "\n```\n";
    })
    .join("");

/**
 * 把高亮后的 HTML 按行包上 .code-line(配合 CSS 计数器显示行号)。
 * 跨行高亮 <span> 在行尾临时闭合、下一行重新打开,保证 HTML 合法。
 */
const wrapCodeLines = (html: string): string => {
  const openTags: string[] = [];
  return html
    .split("\n")
    .map((line) => {
      let out = openTags.join("") + line;
      const re = /<\/?span[^>]*>/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line)) !== null) {
        if (m[0].startsWith("</")) openTags.pop();
        else openTags.push(m[0]);
      }
      out += "</span>".repeat(openTags.length);
      return `<span class="code-line">${out}</span>`;
    })
    .join("");
};

// 自定义代码块渲染:头部(语言名 + 复制按钮) + 行号代码体
md.renderer.rules.fence = (tokens, idx): string => {
  const token = tokens[idx];
  const raw = token.content.replace(/\n+$/, "");
  let lang = (token.info || "").trim().split(/\s+/)[0].toLowerCase();
  // 无语言标记时在常见语言范围内自动识别(模型经常只写 ``` 不带语言)
  if (!lang || !hljs.getLanguage(lang)) {
    const auto = hljs.highlightAuto(raw, [
      "javascript",
      "typescript",
      "json",
      "css",
      "xml",
      "python",
      "java",
      "bash",
      "sql",
    ]);
    if (auto.language && auto.relevance >= 5) lang = auto.language;
  }
  const code = formatCode(raw, lang);
  let codeHtml: string;
  if (lang && hljs.getLanguage(lang)) {
    try {
      codeHtml = hljs.highlight(code, { language: lang }).value;
    } catch {
      codeHtml = md.utils.escapeHtml(code);
    }
  } else {
    codeHtml = md.utils.escapeHtml(code);
  }
  const langLabel = md.utils.escapeHtml(lang || "text");
  return (
    `<div class="code-block">` +
    `<div class="code-header"><span class="code-lang">${langLabel}</span>` +
    `<button type="button" class="code-copy-btn">复制</button></div>` +
    `<pre class="code-body hljs"><code>${wrapCodeLines(codeHtml)}</code></pre>` +
    `</div>`
  );
};

export function useMarkdown() {
  // 图片放大预览(消息附件/正文图片/Markdown 图片共用)
  const previewImage = ref<string | null>(null);

  /** 把助手回复拆分为文本 / 图片(Markdown 图片语法)片段 */
  const renderSegments = (
    content: string,
  ): { type: "text" | "image"; text?: string; url?: string; alt?: string }[] => {
    const segs: { type: "text" | "image"; text?: string; url?: string; alt?: string }[] = [];
    const re = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      if (m.index > last)
        segs.push({ type: "text", text: content.slice(last, m.index) });
      segs.push({ type: "image", url: m[2], alt: m[1] });
      last = re.lastIndex;
    }
    if (last < content.length)
      segs.push({ type: "text", text: content.slice(last) });
    return segs;
  };

  /** Markdown 渲染:先还原字面 \n,再把裸代码段包进代码块 */
  const renderMarkdown = (content: string): string =>
    md.render(normalizeCodeBlocks(unescapeLiteralNewlines(content || "")));

  // 是否按 Markdown 渲染:优先用后端标识;流式/历史消息实时检测兜底
  const MD_PATTERN =
    /(^|\n)\s*(#{1,6}\s|[-*+]\s|\d+\.\s|>\s)|```|(\|[^|\n]+\|){2,}|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\n]+\)/;
  const shouldRenderMarkdown = (msg: ChatMessage): boolean =>
    !!msg.markdown ||
    MD_PATTERN.test(String(msg.content ?? "")) ||
    looksLikeCode(String(msg.content ?? ""));

  // Markdown 内容内的点击委托(v-html 无法直接绑事件):
  // 点击代码块「复制」复制原文;点击图片放大预览
  const onMarkdownClick = async (e: MouseEvent): Promise<void> => {
    const target = e.target as HTMLElement;
    const copyBtn = target?.closest?.(".code-copy-btn") as HTMLElement | null;
    if (copyBtn) {
      const code =
        (
          copyBtn.closest(".code-block")?.querySelector("code") as HTMLElement | null
        )?.innerText ?? "";
      try {
        await navigator.clipboard.writeText(code);
        copyBtn.textContent = "已复制";
        setTimeout(() => {
          copyBtn.textContent = "复制";
        }, 1500);
      } catch {
        /* 剪贴板不可用时静默 */
      }
      return;
    }
    if (target?.tagName === "IMG")
      previewImage.value = (target as HTMLImageElement).src;
  };

  return {
    previewImage,
    renderSegments,
    renderMarkdown,
    shouldRenderMarkdown,
    onMarkdownClick,
  };
}

export type UseMarkdownReturn = ReturnType<typeof useMarkdown>;
