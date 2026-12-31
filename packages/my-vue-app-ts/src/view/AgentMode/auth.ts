const TOKEN_KEY = "eric-agent-token";
const REFRESH_KEY = "eric-agent-refresh-token";

export interface AuthInfo {
  token: string;
  userId: string;
  username: string;
  /** 超级管理员标记(旧 token 兜底为 false) */
  isSuperAdmin: boolean;
  jobLevelRank: number | null;
  jobLevelName: string | null;
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
}

export function getRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_KEY);
}

export function setRefreshToken(token: string) {
  localStorage.setItem(REFRESH_KEY, token);
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_KEY);
}

/** 单 flight 刷新:并发 401 共享同一次 refresh 调用,避免重复换发 */
let refreshing: Promise<boolean> | null = null;

/**
 * access token 过期后凭 refresh token 换新(滑动续期,双 token 同时换发)。
 * 成功返回 true 并已写回新 token;失败(refresh 也过期/被禁用)返回 false,
 * 调用方再走 handleUnauthorized 踢回登录页。
 */
export function tryRefreshToken(): Promise<boolean> {
  if (!refreshing) {
    refreshing = doRefresh().finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

async function doRefresh(): Promise<boolean> {
  const rt = getRefreshToken();
  if (!rt) return false;
  try {
    const res = await fetch("/api/auth/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: rt }),
    });
    if (!res.ok) return false;
    const data = await res.json();
    if (!data?.access_token) return false;
    setToken(data.access_token);
    if (data.refresh_token) setRefreshToken(data.refresh_token);
    return true;
  } catch {
    return false;
  }
}

export function parseJwt(token: string): any {
  try {
    const base64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = decodeURIComponent(
      atob(base64)
        .split("")
        .map((c) => "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2))
        .join("")
    );
    return JSON.parse(json);
  } catch {
    return null;
  }
}

export function loadAuth(): AuthInfo | null {
  const token = getToken();
  if (!token) return null;
  const payload = parseJwt(token);
  if (!payload?.sub || !payload?.username) {
    clearToken();
    return null;
  }
  return {
    token,
    userId: payload.sub,
    username: payload.username,
    isSuperAdmin: payload.isSuperAdmin === true,
    jobLevelRank: payload.jobLevelRank ?? null,
    jobLevelName: payload.jobLevelName ?? null,
  };
}

export function getAuthHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}
