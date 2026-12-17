//! muse-reg-tool（注册机）HTTP 转发。
//!
//! 前端「注册机」模块通过本 command 访问用户自建的 muse-reg-tool 服务
//! （默认 http://127.0.0.1:8766）。走 Rust reqwest 转发而不是前端 fetch，
//! 是为了绕开 reg-tool 后端没有 CORS 中间件、以及 WebView 混合内容限制。
//! 只允许 http/https，且 path 必须以 /api/ 开头，避免被当成任意 URL 代理。
//! 同一 command 也转发 icloud-mail 邮箱池接口（/api/v1/pool/*），
//! 项目 Key 以可选 bearer_token 参数传入并写入 Authorization 头。

use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::Duration;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegtoolResponse {
  pub status: u16,
  pub body: String,
}

#[tauri::command]
pub async fn regtool_request(
  webview: tauri::Webview,
  base_url: String,
  method: String,
  path: String,
  body: Option<serde_json::Value>,
  bearer_token: Option<String>,
) -> Result<RegtoolResponse, String> {
  if webview.label() != "manager" {
    return Err("仅账号管理页可以访问注册机服务".to_string());
  }
  let base = base_url.trim().trim_end_matches('/');
  let parsed = url::Url::parse(base)
    .map_err(|e| format!("注册机服务地址无效：{e}（示例 http://127.0.0.1:8766）"))?;
  if parsed.scheme() != "http" && parsed.scheme() != "https" {
    return Err("注册机服务地址只支持 http:// 或 https://".to_string());
  }
  if parsed.host_str().is_none() {
    return Err("注册机服务地址缺少主机名".to_string());
  }
  let clean_path = path.trim();
  if !clean_path.starts_with("/api/") || clean_path.contains("..") {
    return Err("注册机接口路径必须以 /api/ 开头".to_string());
  }
  let url = format!("{base}{clean_path}");
  let verb = match method.trim().to_ascii_uppercase().as_str() {
    "GET" => reqwest::Method::GET,
    "POST" => reqwest::Method::POST,
    "PUT" => reqwest::Method::PUT,
    "DELETE" => reqwest::Method::DELETE,
    other => return Err(format!("不支持的请求方法：{other}")),
  };
  let client = crate::platform::new_reqwest_client_builder()
    .no_proxy()
    .connect_timeout(Duration::from_secs(8))
    .timeout(Duration::from_secs(60))
    .build()
    .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))?;
  let mut req = client.request(verb, &url);
  // icloud-mail 邮箱池项目 Key 走 Bearer 鉴权；token 只进请求头，不打日志。
  if let Some(token) = bearer_token {
    let token = token.trim();
    if !token.is_empty() {
      req = req.bearer_auth(token);
    }
  }
  if let Some(payload) = body {
    if !payload.is_null() {
      req = req.json(&payload);
    }
  }
  let resp = req.send().await.map_err(|e| {
    if e.is_connect() {
      format!("连不上注册机服务 {base}：{e}。请确认 muse-reg-tool 已启动、地址填写正确（安卓端填 127.0.0.1 指手机本机，需填局域网/VPS/域名地址）")
    } else if e.is_timeout() {
      format!("请求注册机服务超时：{e}")
    } else {
      format!("请求注册机服务失败：{e}")
    }
  })?;
  let status = resp.status().as_u16();
  let text = resp
    .text()
    .await
    .map_err(|e| format!("读取注册机服务响应失败：{e}"))?;
  Ok(RegtoolResponse { status, body: text })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegtoolNodeSelection {
  pub pool_id: String,
  pub node_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegtoolResolvedNode {
  pub pool_id: String,
  pub node_id: String,
  pub name: String,
  pub proxy_url: String,
}

/// 把注册机里勾选的叠号代理池节点解析成 reg-tool 可用的代理 URL 列表。
/// 订阅节点走 sing-box sidecar 的本地入口（http://127.0.0.1:<port>），
/// 所以 reg-tool 必须与叠号在同一台机器上才能连通这些出口；
/// 手动节点返回展开模板后的原始代理 URL。解析失败直接报错，不静默直连。
#[tauri::command]
pub async fn regtool_resolve_proxy_nodes(
  app: tauri::AppHandle,
  mgr: tauri::State<'_, Arc<crate::session_manager::SessionManager>>,
  webview: tauri::Webview,
  selections: Vec<RegtoolNodeSelection>,
) -> Result<Vec<RegtoolResolvedNode>, String> {
  if webview.label() != "manager" {
    return Err("仅账号管理页可以解析代理池节点".to_string());
  }
  let pairs: Vec<(String, String)> = selections
    .into_iter()
    .map(|s| (s.pool_id, s.node_id))
    .collect();
  let resolved = mgr.resolve_regtool_proxy_nodes(&app, &pairs).await?;
  Ok(
    resolved
      .into_iter()
      .map(|(pool_id, node_id, name, proxy_url)| RegtoolResolvedNode {
        pool_id,
        node_id,
        name,
        proxy_url,
      })
      .collect(),
  )
}
