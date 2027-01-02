# 为跨进程验收启动独立 WebDAV，只允许使用验证脚本创建的临时空目录。
from pathlib import Path
from cheroot.wsgi import Server
from wsgidav.wsgidav_app import WsgiDAVApp

root = Path.cwd()
if not (root.name.startswith("cockpit-delivery-") and (root / "fixture-only").is_file()):
    raise RuntimeError("missing temporary fixture")
share = root / "dav"
share.mkdir()
app = WsgiDAVApp({
    "provider_mapping": {"/": str(share)},
    "http_authenticator": {"accept_basic": True, "accept_digest": False, "default_to_digest": False},
    "simple_dc": {"user_mapping": {"*": {"fixture": {"password": "test-only"}}}},
    "verbose": 0, "logging": {"enable": False},
})
server = Server(("127.0.0.1", 0), app, numthreads=4)
server.prepare()
print(server.socket.getsockname()[1], flush=True)
server.serve()
