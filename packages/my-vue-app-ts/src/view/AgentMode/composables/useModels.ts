/**
 * 模型与来源域(composable):
 * 模型列表/当前模型/能力开关(图片/文档/思考)、模型来源列表与切换、
 * 模型下拉搜索过滤、思考模式开关、智能路由模式(auto/normal/agent)。
 */
import { ref, computed, watch, onMounted } from "vue";
import { get, put } from "../../../axios";
import type { ModelCaps, Provider, RouteMode } from "../types";

/** 智能路由可选模式(Composer 的路由选择菜单) */
export const ROUTE_OPTIONS: {
  value: RouteMode;
  label: string;
  desc: string;
}[] = [
  {
    value: "auto",
    label: "智能路由",
    desc: "由服务端自动选择普通聊天或 Agent 工具链",
  },
  { value: "normal", label: "普通聊天", desc: "强制直答,不调用工具" },
  { value: "agent", label: "Agent", desc: "强制走 Agent 工具链(可审批操作)" },
];

export function useModels() {
  // 模型列表与当前模型(由后端管理,切换后对后续所有请求生效)
  const models = ref<string[]>([]);
  const currentModel = ref("");
  const showDropdown = ref(false);
  // 当前模型能力:是否支持上传图片 / 文档 / 思考模式(由后端返回)
  const modelCaps = ref<ModelCaps>({ image: true, doc: true, thinking: false });
  // 思考模式开关(仅当前模型支持时可开启)
  const thinkingEnabled = ref(false);
  const toggleThinking = (): void => {
    thinkingEnabled.value = !thinkingEnabled.value;
  };

  // 联网搜索开关(显式开启):后端已改为仅请求体显式 enable_search=true 才搜索,
  // 渠道级默认不再强制 —— 防每个请求隐性烧搜索 token;默认关闭
  const searchEnabled = ref(false);
  const toggleSearch = (): void => {
    searchEnabled.value = !searchEnabled.value;
  };

  // 智能路由模式(替代旧的 Agent 布尔开关):默认 auto,由服务端
  // L0 规则/L1 小模型分类决定每轮走普通直答还是 Agent 工具链;
  // 用户可强制 normal/agent,全局异常时可由后端 ROUTE_MODE 环境变量一键回滚
  const routeMode = ref<RouteMode>("auto");
  const setRouteMode = (m: RouteMode): void => {
    routeMode.value = m;
  };
  // 路由选择菜单开合(Composer 内的浮层)
  const routeMenuOpen = ref(false);
  const toggleRouteMenu = (): void => {
    routeMenuOpen.value = !routeMenuOpen.value;
  };
  const currentRouteLabel = computed(
    () => ROUTE_OPTIONS.find((o) => o.value === routeMode.value)?.label ?? "智能路由",
  );

  // 切换模型后来源能力变化:新模型不支持思考时自动关闭开关
  watch(
    () => modelCaps.value.thinking,
    (supported) => {
      if (!supported) thinkingEnabled.value = false;
    },
  );

  // 模型来源(公司模型 / 百炼模型等,由后端管理)
  const providers = ref<Provider[]>([]);
  const currentProvider = ref("");
  const providerMenuOpen = ref(false);
  const providerBtn = ref<HTMLElement | null>(null);
  const providerMenuStyle = ref<Record<string, string>>({});

  // 浮层用 fixed 定位,悬浮在最上层且不受侧栏滚动容器裁剪
  const toggleProviderMenu = (): void => {
    if (!providerMenuOpen.value && providerBtn.value) {
      const r = providerBtn.value.getBoundingClientRect();
      providerMenuStyle.value = { top: `${r.top}px`, left: `${r.right + 8}px` };
    }
    providerMenuOpen.value = !providerMenuOpen.value;
  };

  const currentProviderName = computed(
    () =>
      providers.value.find((p) => p.key === currentProvider.value)?.name ?? "",
  );

  const loadModels = async (): Promise<void> => {
    try {
      const json = await get<{
        capabilities?: ModelCaps;
        data?: { data?: (string | { id: string })[] };
        current?: string;
      }>("/v1/models");
      if (json.capabilities) modelCaps.value = json.capabilities as ModelCaps;
      // 兼容 { data: [{id}] } 与 { data: ["k3"] } 两种返回格式
      const list: unknown[] = Array.isArray(json.data?.data)
        ? json.data.data
        : [];
      models.value = list.map((m: unknown) =>
        typeof m === "string" ? m : (m as { id: string }).id,
      );

      // 切换来源后:后端返回的 current 可能为空或不在新列表中,
      // 此时默认选中第一个可用模型,避免右侧模型固定写死或为空
      const returned = json.current ?? "";
      if (returned && models.value.includes(returned)) {
        currentModel.value = returned;
      } else if (models.value.length > 0) {
        currentModel.value = models.value[0];
      } else {
        currentModel.value = "";
      }
    } catch (error) {
      console.error("加载模型列表失败", error);
    }
  };

  onMounted(async () => {
    try {
      const json = await get<{ providers?: Provider[]; current?: string }>(
        "/v1/providers",
      );
      providers.value = json.providers ?? [];
      currentProvider.value = json.current ?? "";
    } catch (error) {
      console.error("加载模型来源失败", error);
    }
    loadModels();
  });

  // 切换模型来源:通知后端,然后重新查询新来源的模型列表
  const changeProvider = async (key: string): Promise<void> => {
    if (key === currentProvider.value) return;
    try {
      await put("/v1/providers/current", { provider: key });
      currentProvider.value = key;
      await loadModels();
    } catch (error) {
      console.error("切换模型来源失败", error);
    }
  };

  // 弹出菜单中点击来源:切换并收起菜单
  const selectProvider = (key: string): void => {
    providerMenuOpen.value = false;
    changeProvider(key);
  };

  const toggleDropdown = (): void => {
    showDropdown.value = !showDropdown.value;
    if (showDropdown.value) modelFilter.value = ""; // 每次打开重置搜索
  };

  // 模型搜索过滤(按名称包含匹配,不区分大小写)
  const modelFilter = ref("");
  const filteredModels = computed(() => {
    const kw = modelFilter.value.trim().toLowerCase();
    if (!kw) return models.value;
    return models.value.filter((m) => m.toLowerCase().includes(kw));
  });

  const selectModel = async (m: string): Promise<void> => {
    showDropdown.value = false;
    if (m === currentModel.value) return;
    try {
      const json = await put<{ current: string; capabilities?: ModelCaps }>(
        "/v1/models/current",
        { model: m },
      );
      currentModel.value = json.current;
      if (json.capabilities) modelCaps.value = json.capabilities as ModelCaps;
    } catch (error) {
      console.error("切换模型失败", error);
    }
  };

  return {
    models,
    currentModel,
    showDropdown,
    toggleDropdown,
    modelFilter,
    filteredModels,
    selectModel,
    modelCaps,
    thinkingEnabled,
    toggleThinking,
    searchEnabled,
    toggleSearch,
    routeMode,
    setRouteMode,
    routeMenuOpen,
    toggleRouteMenu,
    currentRouteLabel,
    providers,
    currentProvider,
    currentProviderName,
    providerMenuOpen,
    providerBtn,
    providerMenuStyle,
    toggleProviderMenu,
    selectProvider,
  };
}
