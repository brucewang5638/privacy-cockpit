

pub(crate) fn decorate_request_route_observer(
    observer: &mut codex_proxy_engine::RequestRouteObserver,
    binding: &str,
) {
    if let Some(summary) = super::codex_proxy_catalog_binding::summary(binding) {
        observer.proxy_name = summary["name"].as_str().unwrap_or_default().to_string();
    } else if let Some((name, node)) = request_route_binding_label(binding) {
        observer.proxy_name = name.clone();
        if node {
            observer.node_names.insert("account-node".into(), name);
        }
    }
}

/// Labels contain no authentication, URL path, query, or raw subscription data.
fn request_route_binding_label(raw: &str) -> Option<(String, bool)> {
    let url = url::Url::parse(raw).ok()?;
    if matches!(url.scheme(), "http" | "https" | "socks5" | "socks5h") {
        return Some((
            format!(
                "{}://{}:{}",
                url.scheme(),
                url.host_str()?,
                url.port_or_known_default()?
            ),
            false,
        ));
    }
    let outbound = super::codex_proxy_node_parser::parse_node_link(raw).ok()?;
    let host = outbound["server"].as_str()?;
    let port = outbound["server_port"].as_u64()?;
    let label = url
        .fragment()
        .and_then(|value| urlencoding::decode(value).ok())
        .filter(|value| !value.trim().is_empty())
        .map(|value| value.into_owned())
        .unwrap_or_else(|| format!("{}://{}:{}", url.scheme(), host, port));
    Some((label, true))
}
