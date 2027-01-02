//! 只把与本次用量对应的耗时计入会话统计。

#[cfg(test)]
pub(crate) fn ensure_schema(conn: &rusqlite::Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS request_display_summaries (
         log_id INTEGER PRIMARY KEY,request_id TEXT NOT NULL,timestamp INTEGER NOT NULL,
         api_key_id TEXT NOT NULL,client_instance_id TEXT NOT NULL,
         client_thread_id TEXT,client_installation_id TEXT,
         client_identity_captured INTEGER NOT NULL DEFAULT 0,
         client_identity_metadata_captured INTEGER NOT NULL DEFAULT 0,
         dispatched INTEGER NOT NULL DEFAULT 0,data_json TEXT NOT NULL);
         CREATE INDEX IF NOT EXISTS idx_request_display_chat ON request_display_summaries
            (api_key_id,client_instance_id,client_thread_id,timestamp DESC,log_id DESC);
         CREATE INDEX IF NOT EXISTS idx_request_display_timestamp ON request_display_summaries
            (timestamp DESC,log_id DESC);
         CREATE INDEX IF NOT EXISTS idx_request_display_request ON request_display_summaries
            (request_id);",
    )
    .map_err(|error| format!("request summary schema unavailable: {error}"))
}

// Older ACP rows combine the entire prompt's usage with the last HTTP
// request's duration. No turn identifier was persisted to reconstruct it.
// Only accept the duration recorded alongside the measured ACP usage.
pub(crate) fn paired_generation_ms<T>(account: Option<&str>, request: Option<T>, acp: Option<T>) -> Option<T> {
    if account.and_then(super::codex_local_access::injection_acp_member).is_some() {
        acp
    } else {
        request
    }
}
