//! SSH 适配器共用的 POSIX 参数编码。凭据同步和服务器选择由 ssh_server 管理。

/// Single-quote for remote shell (POSIX): wrap in '…' and escape embedded ' as '\''.
pub(crate) fn shell_single_quote(path: &str) -> String {
    let mut out = String::from("'");
    for ch in path.chars() {
        if ch == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(ch);
        }
    }
    out.push('\'');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_empty_spaces_and_embedded_apostrophes_as_one_argument() {
        assert_eq!(shell_single_quote(""), "''");
        assert_eq!(shell_single_quote("a b"), "'a b'");
        assert_eq!(shell_single_quote("user's dir"), r"'user'\''s dir'");
    }
}
