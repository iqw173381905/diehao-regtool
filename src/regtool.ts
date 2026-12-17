/// <reference types="vite/client" />
// muse-reg-tool（注册机）融合模块：桌面端与安卓端共用。
// 所有请求经 Rust command `regtool_request` 转发（绕开 CORS / 混合内容），
// 注册引擎仍跑在用户自己的 muse-reg-tool 服务上，本模块只是控制台 + 一键导入。
import { invoke } from "@tauri-apps/api/core";
import { escapeHtml } from "./i18n";
import type { ProxyPool } from "./types";

const BASE_URL_KEY = "maam_regtool_base_url_v1";
// 不预设默认地址，由用户自己填写并持久化
const REGTOOL_DEFAULT_BASE_URL = "";
const POOL_URL_KEY = "maam_icloud_pool_url_v1";
const POOL_KEY_KEY = "maam_icloud_pool_key_v1";
const POOL_DEFAULT_BASE_URL = "";
const NODE_SOURCE_KEY = "maam_regtool_node_source_v1";
const NODE_SELECTION_KEY = "maam_regtool_node_selection_v1";

type NodeSource = "builtin" | "manual" | "single";

export interface RegtoolContext {
  overlayClass: string;
  /** 叠号里已存在的 Muse 账号别名（小写邮箱），用于导入去重提示 */
  existingMuseAliases: () => Set<string>;
  /** 把一个已激活账号导入叠号 Muse 列表；返回是否成功 */
  importMuseAccount: (email: string, hatchSess: string) => Promise<boolean>;
  /** 叠号自带代理池（订阅节点 + 手动代理），供注册机选节点 */
  proxyPools: () => ProxyPool[];
  rerender: () => void;
  close: () => void;
}

interface InviteItem {
  code: string;
  status: string;
  used_count: number;
  max_uses: number;
  in_flight?: number;
}

interface RegisteredItem {
  email: string;
  status: string;
  stage?: string;
  own_code?: string;
  used_invite_code?: string;
  st_len?: number;
  created_at?: number;
}

interface PoolLease {
  id: string;
  address: string;
  project?: string;
  state: string;
  created_at?: string;
  expires_at?: string;
  updated_at?: string;
}

interface PoolCodeResult {
  otp: string | null;
  time?: string;
  checkedAt: number;
}

interface RegtoolState {
  baseUrlDraft: string;
  proxyDraft: string;
  proxyPoolDraft: string;
  concurrencyDraft: string;
  targetDraft: string;
  maxPerIpDraft: string;
  cooldownDraft: string;
  nodeSource: NodeSource;
  selectedNodeKeys: Set<string>;
  registerOneCursor: number;
  inviteDraft: string;
  loading: boolean;
  busyAction: string | null;
  pendingConfirm: string | null;
  connected: boolean | null;
  error: string | null;
  message: string | null;
  health: Record<string, unknown> | null;
  invites: InviteItem[];
  registered: RegisteredItem[];
  auto: Record<string, unknown> | null;
  lastRefreshAt: number | null;
  // icloud-mail 邮箱池（项目 Key）
  poolUrlDraft: string;
  poolKeyDraft: string;
  poolKeySaved: string;
  poolConnected: boolean | null;
  poolLoading: boolean;
  poolError: string | null;
  poolMessage: string | null;
  poolLeases: PoolLease[];
  poolLeasesTotal: number;
  poolCodes: Record<string, PoolCodeResult>;
}

function loadBaseUrl(): string {
  try {
    return localStorage.getItem(BASE_URL_KEY)?.trim() || REGTOOL_DEFAULT_BASE_URL;
  } catch {
    return REGTOOL_DEFAULT_BASE_URL;
  }
}

function loadStored(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key)?.trim() || fallback;
  } catch {
    return fallback;
  }
}

function loadNodeSource(): NodeSource {
  try {
    const v = localStorage.getItem(NODE_SOURCE_KEY);
    return v === "manual" || v === "single" ? v : "builtin";
  } catch {
    return "builtin";
  }
}

function loadNodeSelection(): Set<string> {
  try {
    const raw = localStorage.getItem(NODE_SELECTION_KEY);
    const arr = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(
      Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : []
    );
  } catch {
    return new Set();
  }
}

const state: RegtoolState = {
  baseUrlDraft: loadBaseUrl(),
  proxyDraft: "",
  proxyPoolDraft: "",
  concurrencyDraft: "4",
  targetDraft: "0",
  maxPerIpDraft: "1",
  cooldownDraft: "1",
  nodeSource: loadNodeSource(),
  selectedNodeKeys: loadNodeSelection(),
  registerOneCursor: 0,
  inviteDraft: "",
  loading: false,
  busyAction: null,
  pendingConfirm: null,
  connected: null,
  error: null,
  message: null,
  health: null,
  invites: [],
  registered: [],
  auto: null,
  lastRefreshAt: null,
  poolUrlDraft: loadStored(POOL_URL_KEY, POOL_DEFAULT_BASE_URL),
  poolKeyDraft: "",
  poolKeySaved: loadStored(POOL_KEY_KEY, ""),
  poolConnected: null,
  poolLoading: false,
  poolError: null,
  poolMessage: null,
  poolLeases: [],
  poolLeasesTotal: 0,
  poolCodes: {},
};

export function regtoolBaseUrl(): string {
  return state.baseUrlDraft.trim().replace(/\/+$/, "") || REGTOOL_DEFAULT_BASE_URL;
}

function saveBaseUrl(): void {
  try {
    localStorage.setItem(BASE_URL_KEY, regtoolBaseUrl());
  } catch {
    // localStorage 不可用时仅本次会话有效
  }
}

function poolBaseUrl(): string {
  return state.poolUrlDraft.trim().replace(/\/+$/, "") || POOL_DEFAULT_BASE_URL;
}

function savePoolSettings(): void {
  try {
    localStorage.setItem(POOL_URL_KEY, poolBaseUrl());
    if (state.poolKeySaved) localStorage.setItem(POOL_KEY_KEY, state.poolKeySaved);
    else localStorage.removeItem(POOL_KEY_KEY);
  } catch {
    // localStorage 不可用时仅本次会话有效
  }
}

function nodeKey(poolId: string, nodeId: string): string {
  return `${poolId}\u0001${nodeId}`;
}

function saveNodePrefs(): void {
  try {
    localStorage.setItem(NODE_SOURCE_KEY, state.nodeSource);
    localStorage.setItem(NODE_SELECTION_KEY, JSON.stringify([...state.selectedNodeKeys]));
  } catch {
    // localStorage 不可用时仅本次会话有效
  }
}

interface BuiltinNode {
  poolId: string;
  poolName: string;
  nodeId: string;
  label: string;
  sub: string;
}

function manualNodeLabel(raw: string): string {
  try {
    const u = new URL(raw.includes("://") ? raw : `http://${raw}`);
    return `[手动] ${u.hostname}${u.port ? `:${u.port}` : ""}`;
  } catch {
    return "[手动] 代理节点";
  }
}

function builtinNodes(ctx: RegtoolContext): BuiltinNode[] {
  const out: BuiltinNode[] = [];
  for (const pool of ctx.proxyPools()) {
    for (const n of pool.subscriptionNodes ?? []) {
      if (!n.enabled) continue;
      out.push({
        poolId: pool.id,
        poolName: pool.name,
        nodeId: n.id,
        label: `[${n.protocol.toUpperCase()}] ${n.name}`,
        sub: `${pool.name} · ${n.server}:${n.port}`,
      });
    }
    for (const raw of pool.proxies) {
      out.push({
        poolId: pool.id,
        poolName: pool.name,
        nodeId: `manual:${raw}`,
        label: manualNodeLabel(raw),
        sub: `${pool.name} · 手动代理`,
      });
    }
  }
  return out;
}

interface ResolvedNode {
  poolId: string;
  nodeId: string;
  name: string;
  proxyUrl: string;
}

/** 把勾选的叠号代理池节点解析成 reg-tool 可用的代理 URL 行；失败抛错，不静默直连。 */
async function resolveBuiltinProxyLines(): Promise<ResolvedNode[]> {
  const selections = [...state.selectedNodeKeys].map((key) => {
    const [poolId, ...rest] = key.split("\u0001");
    return { poolId, nodeId: rest.join("\u0001") };
  });
  if (!selections.length) {
    throw new Error("节点来源选了「叠号代理池」，但还没有勾选节点：请先勾选至少一个节点，或切换节点来源");
  }
  const resolved = await invoke<ResolvedNode[]>("regtool_resolve_proxy_nodes", { selections });
  if (!resolved.length) {
    throw new Error("所选代理池节点全部解析失败，已阻止直连");
  }
  return resolved;
}

function regtoolIsLocal(): boolean {
  const raw = regtoolBaseUrl();
  if (!raw) return true;
  try {
    const host = new URL(raw.includes("://") ? raw : `http://${raw}`).hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return true;
  }
}

interface RegtoolHttpResponse {
  status: number;
  body: string;
}

async function api<T>(
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
  opts?: { baseUrl?: string; bearerToken?: string }
): Promise<T> {
  const res = await invoke<RegtoolHttpResponse>("regtool_request", {
    baseUrl: opts?.baseUrl ?? regtoolBaseUrl(),
    method,
    path,
    body: body ?? null,
    bearerToken: opts?.bearerToken ?? null,
  });
  let parsed: unknown = null;
  try {
    parsed = res.body ? JSON.parse(res.body) : null;
  } catch {
    parsed = null;
  }
  if (res.status < 200 || res.status >= 300) {
    let detail = res.body;
    if (parsed && typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      const errObj =
        obj.error && typeof obj.error === "object"
          ? (obj.error as Record<string, unknown>)
          : null;
      detail = String(
        obj.detail ?? errObj?.message ?? obj.message ?? obj.error ?? res.body
      );
      const code = String(errObj?.code ?? obj.code ?? "");
      if (code) detail = `${code} ${detail}`;
    }
    throw new Error(`HTTP ${res.status}：${detail || "请求失败"}`);
  }
  return parsed as T;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function sub(obj: Record<string, unknown> | null, key: string): Record<string, unknown> {
  const v = obj?.[key];
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

export async function refreshRegtool(ctx: RegtoolContext): Promise<void> {
  void refreshPool(ctx);
  if (state.loading) return;
  if (!regtoolBaseUrl()) {
    state.connected = null;
    state.error = "请先填写 muse-reg-tool 服务地址并保存";
    ctx.rerender();
    return;
  }
  state.loading = true;
  state.error = null;
  ctx.rerender();
  try {
    const [health, invites, registered, auto] = await Promise.all([
      api<Record<string, unknown>>("GET", "/api/health"),
      api<{ items?: InviteItem[] }>("GET", "/api/invites?limit=100"),
      api<{ items?: RegisteredItem[] }>("GET", "/api/registered?limit=200"),
      api<Record<string, unknown>>("GET", "/api/auto/status"),
    ]);
    state.health = health;
    state.invites = invites.items ?? [];
    state.registered = registered.items ?? [];
    state.auto = auto;
    state.connected = true;
    state.lastRefreshAt = Date.now();
  } catch (err) {
    state.connected = false;
    state.error = String(err instanceof Error ? err.message : err);
  } finally {
    state.loading = false;
    ctx.rerender();
  }
}

const POOL_ERROR_LABELS: Record<string, string> = {
  INVALID_POOL_KEY: "项目 Key 无效或已停用，请检查填写的 Key",
  POOL_EMPTY: "邮箱池空闲邮箱不足（库存不够），等面板自动创建补充后再试",
  LEASE_CLOSED: "该租约已结束或到期，请刷新列表",
  POOL_CONFLICT: "邮箱状态已变化，请刷新后操作",
  IDEMPOTENCY_CONFLICT: "请求编号冲突，请重试",
  INVALID_POOL_REQUEST: "请求参数不合法，请检查数量/租约时长",
  RATE_LIMITED: "请求过于频繁，请稍后再试",
  POOL_UNAVAILABLE: "邮箱池暂不可用，请稍后再试",
  SYNC_UNAVAILABLE: "取件同步未完成，请稍后再点取码",
  NOT_FOUND: "记录不存在（可能不是本项目的租约）",
};

function poolErrorText(err: unknown): string {
  const raw = String(err instanceof Error ? err.message : err);
  for (const [code, label] of Object.entries(POOL_ERROR_LABELS)) {
    if (raw.includes(code)) return `${label}（${raw}）`;
  }
  if (raw.includes("HTTP 401")) return `项目 Key 无效或未填写（${raw}）`;
  return raw;
}

async function poolApi<T>(
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>
): Promise<T> {
  if (!poolBaseUrl()) throw new Error("请先填写 icloud-mail 地址并保存");
  if (!state.poolKeySaved) throw new Error("请先填写 icloud-mail 项目 Key 并保存");
  try {
    return await api<T>(method, path, body, {
      baseUrl: poolBaseUrl(),
      bearerToken: state.poolKeySaved,
    });
  } catch (err) {
    throw new Error(poolErrorText(err));
  }
}

export async function refreshPool(ctx: RegtoolContext): Promise<void> {
  if (state.poolLoading) return;
  if (!state.poolKeySaved || !poolBaseUrl()) {
    state.poolConnected = null;
    state.poolLeases = [];
    state.poolLeasesTotal = 0;
    ctx.rerender();
    return;
  }
  state.poolLoading = true;
  state.poolError = null;
  ctx.rerender();
  try {
    await poolApi("GET", "/api/v1/pool/capabilities");
    const page = await poolApi<{ data?: { items?: PoolLease[]; total?: number } }>(
      "GET",
      "/api/v1/pool/leases?limit=50&offset=0"
    );
    state.poolLeases = page.data?.items ?? [];
    state.poolLeasesTotal = num(page.data?.total);
    state.poolConnected = true;
  } catch (err) {
    state.poolConnected = false;
    state.poolError = String(err instanceof Error ? err.message : err);
  } finally {
    state.poolLoading = false;
    ctx.rerender();
  }
}

const STATUS_LABELS: Record<string, string> = {
  redeemed: "已激活·已兑码",
  activated: "已激活",
  registered_pending_redemption: "已激活·待兑码",
  registered_waitlist: "Waitlist",
  registered_unactivated: "未激活",
  registered: "已注册",
};

function statusLabel(s: string): string {
  return STATUS_LABELS[s] ?? s;
}

function isImportable(item: RegisteredItem): boolean {
  return (
    (item.status === "redeemed" ||
      item.status === "activated" ||
      item.status === "registered_pending_redemption") &&
    num(item.st_len) > 0
  );
}

const POOL_STATE_LABELS: Record<string, string> = {
  leased: "租约中",
  used: "已使用",
  retiring: "退役中",
  retired: "已退役",
  released: "已归还",
  expired: "已过期",
};

function poolLeaseActive(lease: PoolLease): boolean {
  if (lease.state === "used") return true;
  if (lease.state !== "leased") return false;
  const exp = lease.expires_at ? Date.parse(lease.expires_at) : NaN;
  return Number.isNaN(exp) || exp > Date.now();
}

function fmtTime(iso?: string): string {
  if (!iso) return "-";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return new Date(t).toLocaleString("zh-CN", { hour12: false });
}

function confirmButton(
  action: string,
  label: string,
  confirmLabel: string,
  cls = "btn"
): string {
  const pending = state.pendingConfirm === action;
  const busy = state.busyAction === action;
  const disabled = state.busyAction !== null || state.loading;
  return `<button class="${cls}${pending ? " regtool-confirm" : ""}" data-regtool-action="${action}" type="button" ${disabled ? "disabled" : ""}>${busy ? "执行中…" : pending ? confirmLabel : label}</button>`;
}

function poolButton(
  action: string,
  leaseId: string,
  label: string,
  confirmLabel?: string
): string {
  const key = leaseId ? `${action}:${leaseId}` : action;
  const pending = state.pendingConfirm === key;
  const busy = state.busyAction === key;
  const disabled = state.busyAction !== null || state.poolLoading || !state.poolKeySaved;
  return `<button class="btn btn-sm${pending ? " regtool-confirm" : ""}" data-pool-action="${action}" data-lease-id="${escapeHtml(leaseId)}" type="button" ${disabled ? "disabled" : ""}>${busy ? "执行中…" : pending && confirmLabel ? confirmLabel : label}</button>`;
}

export function renderRegtoolModal(ctx: RegtoolContext): string {
  const stats = sub(state.health, "stats");
  const inviteStats = sub(state.health, "invites");
  const regStats = sub(state.health, "registered");
  const autoState = String(state.auto?.state ?? "stopped");
  const existing = ctx.existingMuseAliases();
  const importable = state.registered.filter(isImportable);
  const notImported = importable.filter((i) => !existing.has(i.email.toLowerCase()));
  const connBadge =
    state.connected === null
      ? `<span class="regtool-badge">未连接</span>`
      : state.connected
        ? `<span class="regtool-badge ok">已连接</span>`
        : `<span class="regtool-badge bad">连接失败</span>`;

  const invitesHtml = state.invites.length
    ? state.invites
        .map(
          (inv) => `
          <div class="regtool-row">
            <code class="regtool-code">${escapeHtml(inv.code)}</code>
            <span class="regtool-row-sub">${escapeHtml(inv.status)} · 已用 ${num(inv.used_count)}/${num(inv.max_uses)} · 剩余 ${Math.max(0, num(inv.max_uses) - num(inv.used_count))}${num(inv.in_flight) ? ` · 进行中 ${num(inv.in_flight)}` : ""}</span>
          </div>`
        )
        .join("")
    : `<div class="regtool-empty">邀请码池为空，先在下方添加邀请码。</div>`;

  const registeredHtml = state.registered.length
    ? state.registered
        .map((item) => {
          const imported = existing.has(item.email.toLowerCase());
          return `
          <div class="regtool-row">
            <span class="regtool-email">${escapeHtml(item.email)}</span>
            <span class="regtool-badge ${isImportable(item) ? "ok" : ""}">${escapeHtml(statusLabel(item.status))}</span>
            ${item.own_code ? `<span class="regtool-row-sub">自有码 ${escapeHtml(item.own_code)}</span>` : ""}
            ${imported ? `<span class="regtool-badge">已导入叠号</span>` : ""}
          </div>`;
        })
        .join("")
    : `<div class="regtool-empty">暂无已注册账号记录。</div>`;

  const poolBadge =
    state.poolConnected === null
      ? `<span class="regtool-badge">${state.poolKeySaved ? "未测试" : "未填 Key"}</span>`
      : state.poolConnected
        ? `<span class="regtool-badge ok">已连接</span>`
        : `<span class="regtool-badge bad">连接失败</span>`;

  const poolLeasesHtml = !state.poolKeySaved
    ? `<div class="regtool-empty">填入项目 Key 并保存后，这里显示本项目的邮箱租约。</div>`
    : state.poolLeases.length
      ? state.poolLeases
          .map((lease) => {
            const active = poolLeaseActive(lease);
            const code = state.poolCodes[lease.id];
            return `
          <div class="regtool-row regtool-pool-row">
            <span class="regtool-email">${escapeHtml(lease.address || "-")}</span>
            <span class="regtool-badge ${active ? "ok" : ""}">${escapeHtml(POOL_STATE_LABELS[lease.state] ?? lease.state)}</span>
            <span class="regtool-row-sub">领取 ${escapeHtml(fmtTime(lease.created_at))} · 到期 ${escapeHtml(fmtTime(lease.expires_at))}</span>
            ${code ? `<span class="regtool-row-sub">${code.otp ? `验证码 <code class="regtool-code">${escapeHtml(code.otp)}</code>${code.time ? `（${escapeHtml(fmtTime(code.time))}）` : ""}` : "暂无验证码，稍后再取"}</span>` : ""}
            ${
              active
                ? `<span class="regtool-pool-actions">
              ${poolButton("pool-code", lease.id, "取码")}
              ${code?.otp ? poolButton("pool-copy-code", lease.id, "复制验证码") : ""}
              ${lease.state === "leased" ? poolButton("pool-renew", lease.id, "续期30分钟") : ""}
              ${lease.state === "leased" ? poolButton("pool-release", lease.id, "归还", "确认归还？邮箱回库存") : ""}
              ${lease.state === "leased" ? poolButton("pool-commit", lease.id, "确认使用", "确认退役？邮箱不再供应") : ""}
              ${poolButton("pool-group-success", lease.id, "移入成功组")}
              ${poolButton("pool-group-failure", lease.id, "移入失败组")}
            </span>`
                : ""
            }
          </div>`;
          })
          .join("")
      : `<div class="regtool-empty">本项目暂无租约记录。注册时 reg-tool 会自动领取，也可以点下方手动领取 1 个查看。</div>`;

  const nodes = builtinNodes(ctx);
  const nodeKeySet = new Set(nodes.map((n) => nodeKey(n.poolId, n.nodeId)));
  const selectedValid = [...state.selectedNodeKeys].filter((k) => nodeKeySet.has(k));
  const staleSelected = state.selectedNodeKeys.size - selectedValid.length;
  const concurrencyNum = Math.min(20, Math.max(1, Math.floor(Number(state.concurrencyDraft)) || 4));
  const sourceBtn = (src: NodeSource, label: string) =>
    `<button class="btn${state.nodeSource === src ? " primary" : ""}" data-node-source="${src}" type="button">${label}</button>`;
  const builtinNodesHtml = nodes.length
    ? nodes
        .map((n) => {
          const key = nodeKey(n.poolId, n.nodeId);
          return `
          <label class="regtool-row regtool-node-row">
            <input type="checkbox" data-node-key="${escapeHtml(key)}" ${state.selectedNodeKeys.has(key) ? "checked" : ""} />
            <span class="regtool-email">${escapeHtml(n.label)}</span>
            <span class="regtool-row-sub">${escapeHtml(n.sub)}</span>
          </label>`;
        })
        .join("")
    : `<div class="regtool-empty">叠号里还没有代理池节点。先到「设置 → 代理池」添加订阅或手动代理，再回来勾选；或切换到手动代理池自己填。</div>`;
  const nodeSourceHtml = `
        <label class="regtool-label">节点来源（多线程每个线程一个出口）</label>
        <div class="regtool-actions">
          ${sourceBtn("builtin", "叠号代理池")}
          ${sourceBtn("manual", "手动代理池")}
          ${sourceBtn("single", "单代理")}
        </div>
        ${
          state.nodeSource === "builtin"
            ? `
        <div class="regtool-actions">
          <button class="btn btn-sm" data-node-select="all" type="button">全选</button>
          <button class="btn btn-sm" data-node-select="none" type="button">清空</button>
          <span class="regtool-row-sub">已选 ${selectedValid.length} 个节点 · 并发 ${concurrencyNum} 线程${staleSelected ? ` · ${staleSelected} 个已选节点已不存在（启动时会报错，请清空重选）` : ""}</span>
        </div>
        <div class="regtool-list regtool-list-scroll">${builtinNodesHtml}</div>
        ${selectedValid.length === 0 ? `<div class="regtool-error">还没有勾选节点：启动注册前先勾选至少一个节点。</div>` : ""}
        ${selectedValid.length > 0 && selectedValid.length < concurrencyNum ? `<div class="regtool-error">已选节点（${selectedValid.length}）少于并发线程（${concurrencyNum}）：多余线程会共用出口，容易限流。建议多选节点或把并发调到 ${selectedValid.length} 以内。</div>` : ""}
        ${!regtoolIsLocal() ? `<div class="regtool-error">注意：reg-tool 地址不是本机。叠号代理池的出口是本机 sing-box 的 127.0.0.1 本地入口，只有和叠号在同一台电脑上的 reg-tool 才能连；远程 reg-tool 请切换到「手动代理池」填它能连通的代理。</div>` : ""}
        <div class="modal-hint">订阅节点经叠号内置 sing-box 出口（每个节点一个本地入口），手动节点用其原始代理 URL；启动时逐节点解析，任一失败会报错并阻止直连。</div>`
            : state.nodeSource === "manual"
              ? `
        <label class="regtool-label" for="regtool-proxy-pool">代理池（每行一个代理）</label>
        <textarea id="regtool-proxy-pool" class="modal-input" rows="3" spellcheck="false"
          placeholder="http://user:pass@host1:port&#10;socks5://user:pass@host2:port">${escapeHtml(state.proxyPoolDraft)}</textarea>
        <div class="modal-hint">手动代理只保存在内存，关掉应用即清除。</div>`
              : `
        <label class="regtool-label" for="regtool-proxy">注册代理（可选，留空用 reg-tool 默认/直连）</label>
        <input id="regtool-proxy" class="modal-input" type="text" spellcheck="false"
          placeholder="http://user:pass@host:port 或 socks5://…" value="${escapeHtml(state.proxyDraft)}" />
        <div class="modal-hint">单代理模式下所有线程共用这一个出口，并发建议调低。</div>`
        }`;

  return `
    <div class="${ctx.overlayClass}" role="dialog" aria-modal="true">
      <div class="modal-card regtool-modal-card">
        <div class="modal-title">注册机（muse-reg-tool）${connBadge}</div>
        <div class="modal-desc">连接你自己的 muse-reg-tool 服务，在这里看状态、注册账号，并把已激活账号一键导入叠号。注册引擎跑在 reg-tool 服务端，本应用只是控制台。</div>

        <label class="regtool-label" for="regtool-base-url">reg-tool 服务地址</label>
        <div class="regtool-inline">
          <input id="regtool-base-url" class="modal-input" type="text" spellcheck="false"
            placeholder="请输入 muse-reg-tool 服务地址，如 http://127.0.0.1:8766" value="${escapeHtml(state.baseUrlDraft)}" />
          <button id="regtool-connect-btn" class="btn primary" type="button" ${state.loading ? "disabled" : ""}>${state.loading ? "连接中…" : "保存并测试"}</button>
        </div>
        <div class="modal-hint">地址自己填写：与 reg-tool 在同一台电脑填 http://127.0.0.1:8766；在别的机器上填那台机器的局域网 IP、VPS 地址或域名，并确保端口可达。填完点「保存并测试」，之后会记住。</div>

        ${state.error ? `<div class="regtool-error">${escapeHtml(state.error)}</div>` : ""}
        ${state.message ? `<div class="regtool-message">${escapeHtml(state.message)}</div>` : ""}

        <div class="regtool-stats">
          <div class="regtool-stat"><strong>${num(regStats.total)}</strong><span>已注册</span></div>
          <div class="regtool-stat"><strong>${num(regStats.redeemed) + num(regStats.activated)}</strong><span>已激活</span></div>
          <div class="regtool-stat"><strong>${num(regStats.waitlist)}</strong><span>Waitlist</span></div>
          <div class="regtool-stat"><strong>${num(inviteStats.remaining_uses)}</strong><span>邀请码剩余次数</span></div>
          <div class="regtool-stat"><strong>${num(stats.available)}</strong><span>邮箱池可用</span></div>
          <div class="regtool-stat"><strong>${escapeHtml(autoState)}</strong><span>自动注册</span></div>
        </div>

        <div class="regtool-section-title">操作</div>
${nodeSourceHtml}
        <div class="regtool-inline">
          <label class="regtool-label" for="regtool-concurrency">并发线程</label>
          <input id="regtool-concurrency" class="modal-input" type="number" min="1" max="20" step="1" value="${escapeHtml(state.concurrencyDraft)}" />
          <label class="regtool-label" for="regtool-target">目标数量（0=不限）</label>
          <input id="regtool-target" class="modal-input" type="number" min="0" step="1" value="${escapeHtml(state.targetDraft)}" />
          <label class="regtool-label" for="regtool-max-per-ip">每 IP 上限</label>
          <input id="regtool-max-per-ip" class="modal-input" type="number" min="1" max="50" step="1" value="${escapeHtml(state.maxPerIpDraft)}" />
          <label class="regtool-label" for="regtool-cooldown">冷却秒</label>
          <input id="regtool-cooldown" class="modal-input" type="number" min="0" max="120" step="0.5" value="${escapeHtml(state.cooldownDraft)}" />
        </div>
        <div class="modal-hint">多线程注册：后端每个线程独立领取邮箱、取码、注册。建议一个线程配一个出口 IP（节点选够数量、每 IP 上限设 1）；同一 IP 并发太高容易被限流或风控，失败率反而上升。</div>
        <div class="regtool-actions">
          ${confirmButton("register-one", "注册 1 个", "确认注册？会消耗邮箱/邀请码", "btn primary")}
          ${confirmButton("auto-start", "启动自动注册", "确认启动自动注册？")}
          <button class="btn" data-regtool-action="auto-pause" type="button" ${state.busyAction || autoState !== "running" ? "disabled" : ""}>暂停</button>
          <button class="btn" data-regtool-action="auto-resume" type="button" ${state.busyAction || autoState !== "paused" ? "disabled" : ""}>恢复</button>
          ${confirmButton("auto-stop", "停止自动注册", "确认停止？")}
          <button class="btn" data-regtool-action="refresh" type="button" ${state.loading || state.busyAction ? "disabled" : ""}>刷新状态</button>
        </div>
        <div class="modal-hint">自动注册状态：${escapeHtml(autoState)}${state.auto ? ` · 并发 ${num(state.auto.concurrency)} 线程 · 成功 ${num(state.auto.registered_ok)} · waitlist ${num(state.auto.registered_waitlist)} · 失败 ${num(state.auto.registered_fail)}${state.auto.last_message ? ` · ${escapeHtml(String(state.auto.last_message))}` : ""}` : ""}</div>

        <div class="regtool-section-title">邀请码池</div>
        <div class="regtool-list">${invitesHtml}</div>
        <div class="regtool-inline">
          <input id="regtool-invite-input" class="modal-input" type="text" spellcheck="false"
            placeholder="添加邀请码（多个用空格/逗号分隔）" value="${escapeHtml(state.inviteDraft)}" />
          <button class="btn" data-regtool-action="add-invite" type="button" ${state.busyAction ? "disabled" : ""}>添加</button>
        </div>

        <div class="regtool-section-title">已注册账号（${state.registered.length}）</div>
        <div class="regtool-list regtool-list-scroll">${registeredHtml}</div>
        <div class="regtool-actions">
          ${confirmButton(
            "import-activated",
            `一键导入已激活账号到叠号（${notImported.length} 个待导入）`,
            `确认导入 ${notImported.length} 个账号？`,
            "btn primary"
          )}
        </div>
        <div class="modal-hint">导入会用 reg-tool 保存的 hatch_sess 登录态在叠号里创建 Muse 账号（别名=邮箱）；已存在的邮箱会跳过，不会重复创建。${importable.length - notImported.length > 0 ? `已有 ${importable.length - notImported.length} 个已在叠号中。` : ""}</div>

        <div class="regtool-section-title">邮箱池（icloud-mail）${poolBadge}</div>
        <div class="modal-hint">注册时 reg-tool 会用项目 Key 自动领取邮箱、取码并收尾租约；这里是用同一个 Key 手动查看和操作本项目的租约。手动领取的邮箱不会自动用于注册，用完记得归还，否则会一直占用库存直到租约到期。</div>
        <label class="regtool-label" for="regtool-pool-url">icloud-mail 地址</label>
        <input id="regtool-pool-url" class="modal-input" type="text" spellcheck="false"
          placeholder="请输入 icloud-mail 地址，如 https://icloud.example.com" value="${escapeHtml(state.poolUrlDraft)}" />
        <label class="regtool-label" for="regtool-pool-key">项目 Key（pool_ 开头）</label>
        <div class="regtool-inline">
          <input id="regtool-pool-key" class="modal-input" type="password" spellcheck="false" autocomplete="off"
            placeholder="${state.poolKeySaved ? "已保存（输入新 Key 可替换）" : "粘贴项目 Key"}" value="${escapeHtml(state.poolKeyDraft)}" />
          <button id="regtool-pool-connect-btn" class="btn primary" type="button" ${state.poolLoading ? "disabled" : ""}>${state.poolLoading ? "连接中…" : "保存并测试"}</button>
          ${state.poolKeySaved ? `<button id="regtool-pool-clear-btn" class="btn" type="button">清除 Key</button>` : ""}
        </div>
        <div class="modal-hint">Key 在 icloud-mail 面板「邮箱池 → 项目 API Key」里查看或新建，只保存在本机应用里、掩码显示。用 reg-tool 正在用的 muse-reg-tool 项目 Key 就能看到注册产生的租约；新建一个叠号专用 Key 则租约互不可见、互不影响。</div>
        ${state.poolError ? `<div class="regtool-error">${escapeHtml(state.poolError)}</div>` : ""}
        ${state.poolMessage ? `<div class="regtool-message">${escapeHtml(state.poolMessage)}</div>` : ""}
        <div class="regtool-actions">
          ${poolButton("pool-claim", "", "手动领取 1 个", "确认领取？会占用一个库存邮箱")}
          <button class="btn" data-pool-action="pool-refresh" type="button" ${state.poolLoading || state.busyAction || !state.poolKeySaved ? "disabled" : ""}>刷新租约</button>
          <span class="regtool-row-sub">本项目租约共 ${state.poolLeasesTotal} 条（显示最近 ${state.poolLeases.length} 条）</span>
        </div>
        <div class="regtool-list regtool-list-scroll">${poolLeasesHtml}</div>

        <div class="modal-footer">
          <button id="modal-cancel-btn" class="btn" type="button">关闭</button>
        </div>
      </div>
    </div>
  `;
}

async function runAction(
  ctx: RegtoolContext,
  action: string,
  fn: () => Promise<string>
): Promise<void> {
  if (state.busyAction) return;
  state.busyAction = action;
  state.error = null;
  state.message = null;
  state.pendingConfirm = null;
  ctx.rerender();
  try {
    state.message = await fn();
  } catch (err) {
    state.error = String(err instanceof Error ? err.message : err);
  } finally {
    state.busyAction = null;
    ctx.rerender();
  }
  await refreshRegtool(ctx);
}

async function runPoolAction(
  ctx: RegtoolContext,
  key: string,
  fn: () => Promise<string>
): Promise<void> {
  if (state.busyAction) return;
  state.busyAction = key;
  state.poolError = null;
  state.poolMessage = null;
  state.pendingConfirm = null;
  ctx.rerender();
  try {
    state.poolMessage = await fn();
  } catch (err) {
    state.poolError = String(err instanceof Error ? err.message : err);
  } finally {
    state.busyAction = null;
    ctx.rerender();
  }
  await refreshPool(ctx);
}

export function bindRegtoolEvents(ctx: RegtoolContext): void {
  const baseInput = document.querySelector<HTMLInputElement>("#regtool-base-url");
  baseInput?.addEventListener("input", () => {
    state.baseUrlDraft = baseInput.value;
  });
  const proxyInput = document.querySelector<HTMLInputElement>("#regtool-proxy");
  proxyInput?.addEventListener("input", () => {
    state.proxyDraft = proxyInput.value;
  });
  const bindDraft = (sel: string, set: (v: string) => void) => {
    const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(sel);
    el?.addEventListener("input", () => set(el.value));
  };
  bindDraft("#regtool-proxy-pool", (v) => (state.proxyPoolDraft = v));
  bindDraft("#regtool-concurrency", (v) => (state.concurrencyDraft = v));
  bindDraft("#regtool-target", (v) => (state.targetDraft = v));
  bindDraft("#regtool-max-per-ip", (v) => (state.maxPerIpDraft = v));
  bindDraft("#regtool-cooldown", (v) => (state.cooldownDraft = v));
  document.querySelector("#regtool-concurrency")?.addEventListener("change", () => ctx.rerender());
  baseInput?.addEventListener("change", () => ctx.rerender());
  document.querySelectorAll<HTMLButtonElement>("[data-node-source]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const src = btn.dataset.nodeSource;
      if (src === "builtin" || src === "manual" || src === "single") {
        state.nodeSource = src;
        saveNodePrefs();
        ctx.rerender();
      }
    });
  });
  document.querySelectorAll<HTMLInputElement>("[data-node-key]").forEach((box) => {
    box.addEventListener("change", () => {
      const key = box.dataset.nodeKey ?? "";
      if (!key) return;
      if (box.checked) state.selectedNodeKeys.add(key);
      else state.selectedNodeKeys.delete(key);
      saveNodePrefs();
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-node-select]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.nodeSelect === "all") {
        state.selectedNodeKeys = new Set(builtinNodes(ctx).map((n) => nodeKey(n.poolId, n.nodeId)));
      } else {
        state.selectedNodeKeys = new Set();
      }
      saveNodePrefs();
      ctx.rerender();
    });
  });
  const inviteInput = document.querySelector<HTMLInputElement>("#regtool-invite-input");
  inviteInput?.addEventListener("input", () => {
    state.inviteDraft = inviteInput.value;
  });

  document.querySelector("#regtool-connect-btn")?.addEventListener("click", () => {
    if (baseInput) state.baseUrlDraft = baseInput.value;
    saveBaseUrl();
    state.message = null;
    void refreshRegtool(ctx);
  });

  const poolUrlInput = document.querySelector<HTMLInputElement>("#regtool-pool-url");
  poolUrlInput?.addEventListener("input", () => {
    state.poolUrlDraft = poolUrlInput.value;
  });
  const poolKeyInput = document.querySelector<HTMLInputElement>("#regtool-pool-key");
  poolKeyInput?.addEventListener("input", () => {
    state.poolKeyDraft = poolKeyInput.value;
  });
  document.querySelector("#regtool-pool-connect-btn")?.addEventListener("click", () => {
    if (poolUrlInput) state.poolUrlDraft = poolUrlInput.value;
    const draft = (poolKeyInput?.value ?? state.poolKeyDraft).trim();
    if (draft) state.poolKeySaved = draft;
    state.poolKeyDraft = "";
    savePoolSettings();
    state.poolMessage = null;
    if (!state.poolKeySaved) {
      state.poolError = "请先粘贴 icloud-mail 项目 Key（pool_ 开头）再保存";
      ctx.rerender();
      return;
    }
    void refreshPool(ctx);
  });
  document.querySelector("#regtool-pool-clear-btn")?.addEventListener("click", () => {
    state.poolKeySaved = "";
    state.poolKeyDraft = "";
    state.poolConnected = null;
    state.poolLeases = [];
    state.poolLeasesTotal = 0;
    state.poolCodes = {};
    state.poolError = null;
    state.poolMessage = "已清除本机保存的项目 Key。";
    savePoolSettings();
    ctx.rerender();
  });

  document.querySelectorAll<HTMLButtonElement>("[data-pool-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.poolAction ?? "";
      const leaseId = btn.dataset.leaseId ?? "";
      const key = leaseId ? `${action}:${leaseId}` : action;
      const needsConfirm = ["pool-claim", "pool-commit", "pool-release"];
      if (needsConfirm.includes(action) && state.pendingConfirm !== key) {
        state.pendingConfirm = key;
        state.poolMessage = null;
        ctx.rerender();
        return;
      }
      const leasePath = `/api/v1/pool/leases/${encodeURIComponent(leaseId)}`;
      if (action === "pool-refresh") {
        void refreshPool(ctx);
      } else if (action === "pool-claim") {
        void runPoolAction(ctx, key, async () => {
          const requestId = `diehao-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
          const res = await poolApi<{
            data?: { leases?: Array<{ lease?: PoolLease; mailbox?: { email?: string } }> };
          }>("POST", "/api/v1/pool/claim", {
            request_id: requestId,
            count: 1,
            ttl_seconds: 1800,
          });
          const first = res.data?.leases?.[0];
          const email = first?.mailbox?.email ?? first?.lease?.address ?? "";
          return `已领取邮箱 ${email}（租约 30 分钟）。它不会自动用于注册；不用了请点该租约的「归还」。`;
        });
      } else if (action === "pool-code") {
        void runPoolAction(ctx, key, async () => {
          const res = await poolApi<{
            data?: { success?: boolean; otp?: string; time?: string; email?: string };
          }>("GET", `${leasePath}/code?wait_seconds=10`);
          const otp = res.data?.success ? String(res.data.otp ?? "") : "";
          state.poolCodes[leaseId] = {
            otp: otp || null,
            time: res.data?.time,
            checkedAt: Date.now(),
          };
          return otp
            ? `${res.data?.email ?? "该邮箱"} 的验证码：${otp}`
            : "暂无验证码（等邮件到达后再点取码）。";
        });
      } else if (action === "pool-copy-code") {
        const otp = state.poolCodes[leaseId]?.otp ?? "";
        if (!otp) return;
        void navigator.clipboard
          ?.writeText(otp)
          .then(() => {
            state.poolMessage = `验证码 ${otp} 已复制。`;
            ctx.rerender();
          })
          .catch(() => {
            state.poolError = `复制失败，请手动抄录验证码 ${otp}`;
            ctx.rerender();
          });
      } else if (action === "pool-release" || action === "pool-commit") {
        const verb = action.replace("pool-", "");
        void runPoolAction(ctx, key, async () => {
          await poolApi("POST", `${leasePath}/${verb}`, {});
          delete state.poolCodes[leaseId];
          return verb === "release"
            ? "已归还，邮箱回库存（凭据轮换后可再领取）。"
            : "已确认使用，邮箱退役，不再进入库存。";
        });
      } else if (action === "pool-renew") {
        void runPoolAction(ctx, key, async () => {
          await poolApi("POST", `${leasePath}/renew`, { ttl_seconds: 1800 });
          return "租约已续期 30 分钟。";
        });
      } else if (action === "pool-group-success" || action === "pool-group-failure") {
        const group = action === "pool-group-success" ? "成功" : "失败";
        void runPoolAction(ctx, key, async () => {
          await poolApi("POST", `${leasePath}/group`, { group_name: group });
          return `邮箱已移入「${group}」分组。`;
        });
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-regtool-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.regtoolAction ?? "";
      const needsConfirm = ["register-one", "auto-start", "auto-stop", "import-activated"];
      if (needsConfirm.includes(action) && state.pendingConfirm !== action) {
        state.pendingConfirm = action;
        state.message = null;
        ctx.rerender();
        return;
      }
      if (action === "refresh") {
        void refreshRegtool(ctx);
      } else if (action === "register-one") {
        void runAction(ctx, action, async () => {
          let proxy = state.proxyDraft.trim();
          let nodeNote = "";
          if (state.nodeSource === "builtin") {
            const resolved = await resolveBuiltinProxyLines();
            const pick = resolved[state.registerOneCursor % resolved.length];
            state.registerOneCursor += 1;
            proxy = pick.proxyUrl;
            nodeNote = `（节点 ${pick.name}）`;
          } else if (state.nodeSource === "manual") {
            proxy =
              state.proxyPoolDraft
                .split(/\r?\n/)
                .map((l) => l.trim())
                .find(Boolean) ?? "";
          }
          const res = await api<{ run_id?: string; email?: string }>("POST", "/api/register", {
            email: null,
            email_mode: "pool",
            otp_mode: "auto",
            proxy,
            lang: "en",
            redeem_mode: "pool",
          });
          return `已启动注册${nodeNote}：${res.email ?? ""}（run_id=${res.run_id ?? ""}），稍后刷新查看结果。`;
        });
      } else if (action === "auto-start") {
        void runAction(ctx, action, async () => {
          const clampInt = (v: string, lo: number, hi: number, dflt: number) => {
            const n = Math.floor(Number(v));
            return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
          };
          const concurrency = clampInt(state.concurrencyDraft, 1, 20, 4);
          const target = clampInt(state.targetDraft, 0, 100000, 0);
          const cooldown = Math.min(120, Math.max(0, Number(state.cooldownDraft) || 0));
          let proxy = "";
          let proxyPool = "";
          let nodeNote = "";
          if (state.nodeSource === "builtin") {
            const resolved = await resolveBuiltinProxyLines();
            proxyPool = resolved.map((r) => r.proxyUrl).join("\n");
            nodeNote = `，叠号代理池 ${resolved.length} 个节点出口`;
            if (resolved.length < concurrency) {
              nodeNote += `（节点少于线程数，部分线程共用出口）`;
            }
          } else if (state.nodeSource === "manual") {
            proxyPool = state.proxyPoolDraft.trim();
          } else {
            proxy = state.proxyDraft.trim();
          }
          await api("POST", "/api/auto/start", {
            proxy,
            proxy_pool: proxyPool,
            concurrency,
            max_per_ip: clampInt(state.maxPerIpDraft, 1, 50, 1),
            cool_down_seconds: cooldown,
            target_count: target,
            lang: "en",
            redeem_mode: "pool",
          });
          return `多线程自动注册已启动（并发 ${concurrency} 线程${target ? `，目标 ${target} 个` : "，不限数量"}${nodeNote}）。点「刷新状态」看进度。`;
        });
      } else if (action === "auto-pause" || action === "auto-resume" || action === "auto-stop") {
        const verb = action.replace("auto-", "");
        void runAction(ctx, action, async () => {
          await api("POST", `/api/auto/${verb}`, {});
          return `自动注册已${verb === "pause" ? "暂停" : verb === "resume" ? "恢复" : "停止"}。`;
        });
      } else if (action === "add-invite") {
        const text = state.inviteDraft.trim();
        if (!text) {
          state.error = "请先填写要添加的邀请码";
          ctx.rerender();
          return;
        }
        void runAction(ctx, action, async () => {
          const res = await api<Record<string, unknown>>("POST", "/api/invites/import", {
            text,
            max_uses: 30,
          });
          state.inviteDraft = "";
          return `邀请码已添加：${JSON.stringify(res)}`;
        });
      } else if (action === "import-activated") {
        void runAction(ctx, action, async () => {
          const existing = ctx.existingMuseAliases();
          const targets = state.registered.filter(
            (i) => isImportable(i) && !existing.has(i.email.toLowerCase())
          );
          if (!targets.length) return "没有待导入的已激活账号（可能都已导入叠号）。";
          let ok = 0;
          const failed: string[] = [];
          for (const item of targets) {
            try {
              const detail = await api<{ data?: { session_token?: string } }>(
                "GET",
                `/api/registered/${encodeURIComponent(item.email)}`
              );
              const sess = (detail.data?.session_token ?? "").trim();
              if (!sess) {
                failed.push(`${item.email}（无 hatch_sess）`);
                continue;
              }
              const done = await ctx.importMuseAccount(item.email, sess);
              if (done) ok += 1;
              else failed.push(item.email);
            } catch (err) {
              failed.push(`${item.email}（${String(err instanceof Error ? err.message : err)}）`);
            }
          }
          return `导入完成：成功 ${ok} 个${failed.length ? `，失败 ${failed.length} 个：${failed.join("；")}` : ""}。`;
        });
      }
    });
  });
}
