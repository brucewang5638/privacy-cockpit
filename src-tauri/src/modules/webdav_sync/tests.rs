use super::*;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

const NAME: &str = "cockpit_manual_backup_full_test.zip";
const CONTENT: &[u8] = b"test archive";
const LIST: &str = r#"<D:multistatus xmlns:D="DAV:">
  <D:response><D:href>/dav/daily/cockpit_manual_backup_full_test.zip</D:href>
  <D:propstat><D:status>HTTP/1.1 200 OK</D:status><D:prop>
  <D:resourcetype/><D:getcontentlength>12</D:getcontentlength>
  <D:getlastmodified>Wed, 10 Apr 2019 14:00:00 GMT</D:getlastmodified>
  </D:prop></D:propstat></D:response></D:multistatus>"#;

// 仅绑定回环地址，使用临时端口和虚构账号，禁止读取或修改用户的真实 WebDAV 目录。
async fn serve(listener: TcpListener) {
    let mut folder = false;
    let mut uploaded = false;
    loop {
        let (stream, _) = listener.accept().await.unwrap();
        let mut reader = BufReader::new(stream);
        let mut first = String::new();
        reader.read_line(&mut first).await.unwrap();
        let mut length = 0;
        loop {
            let mut header = String::new();
            assert_ne!(reader.read_line(&mut header).await.unwrap(), 0);
            if header == "\r\n" {
                break;
            }
            if let Some(bytes) = header.to_ascii_lowercase().strip_prefix("content-length:") {
                length = bytes.trim().parse().unwrap();
            }
        }
        let mut body = vec![0; length];
        reader.read_exact(&mut body).await.unwrap();
        let mut parts = first.split_ascii_whitespace();
        let method = parts.next().unwrap();
        let path = parts.next().unwrap();
        let (status, payload): (&str, &[u8]) = match (method, path) {
            ("PROPFIND", "/dav/denied") => ("403 Forbidden", b""),
            ("PROPFIND", "/dav/daily") if !folder => ("404 Not Found", b""),
            ("MKCOL", "/dav/daily") => {
                folder = true;
                ("201 Created", b"")
            }
            ("PROPFIND", "/dav/daily") => ("207 Multi-Status", LIST.as_bytes()),
            (_, path) if path == format!("/dav/daily/{NAME}") => match method {
                "PUT" => {
                    assert_eq!(body, CONTENT);
                    uploaded = true;
                    ("201 Created", b"")
                }
                "GET" if uploaded => ("200 OK", CONTENT),
                "DELETE" if uploaded => ("204 No Content", b""),
                _ => panic!("未预期的备份请求 {method}"),
            },
            _ => panic!("未预期的目录请求 {first}"),
        };
        let response = format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            payload.len()
        );
        let mut socket = reader.into_inner();
        socket.write_all(response.as_bytes()).await.unwrap();
        socket.write_all(payload).await.unwrap();
        socket.shutdown().await.unwrap();
        if method == "DELETE" {
            return;
        }
    }
}

#[tokio::test]
async fn loopback_rejects_denied_list_and_exercises_remote_backup_lifecycle() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/dav/", listener.local_addr().unwrap());
    let server = tokio::spawn(serve(listener));
    let denied = connection_from_parts(
        &url,
        "test",
        "example",
        "denied",
        config::WebdavRevision::Isolated,
    )
    .unwrap();
    let conn = connection_from_parts(
        &url,
        "test",
        "example",
        "daily",
        config::WebdavRevision::Isolated,
    )
    .unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(15), async {
        assert!(list_remote_backups(&denied).await.is_err());
        assert!(list_remote_backups(&conn).await.unwrap().is_empty());
        assert!(test_connection(&conn).await.unwrap().ok);
        let client = WebdavSyncClient::new(&conn).unwrap();
        let uploaded = client
            .upload_backup_bytes(NAME, CONTENT.to_vec())
            .await
            .unwrap();
        assert_eq!(uploaded.file_name, NAME);
        let files = list_remote_backups(&conn).await.unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].file_name, NAME);
        assert_eq!(
            read_remote_backup_bytes(&conn, NAME).await.unwrap(),
            CONTENT
        );
        delete_remote_backup(&conn, NAME).await.unwrap();
        server.await.unwrap();
    })
    .await
    .expect("本机 WebDAV 回归超时");
}
