# 为跨进程验收启动独立 WebDAV，只允许使用验证脚本创建的临时空目录。
from pathlib import Path
import time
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

# 在指定请求抵达后等待隔离客户端保存新设置。只记录方法名，不记录请求正文和凭据。
def observed(environ, start_response):
    if (root / "scheduled-methods").is_file():
        with (root / "scheduled-methods").open("a", encoding="ascii") as log:
            log.write(environ["REQUEST_METHOD"] + "\n")
    if environ["PATH_INFO"].startswith("/pause"):
        with (root / "methods").open("a", encoding="ascii") as log:
            log.write(environ["REQUEST_METHOD"] + "\n")
        methods = (root / "methods").read_text(encoding="ascii").splitlines()
        if len(methods) == int((root / "pause-at").read_text(encoding="ascii")):
            gate = root / "waiting"
            gate.touch()
            deadline = time.monotonic() + 15
            while gate.exists():
                if time.monotonic() >= deadline:
                    raise TimeoutError("WebDAV settings not saved")
                time.sleep(0.01)
    return app(environ, start_response)


server = Server(("127.0.0.1", 0), observed, numthreads=4)
server.prepare()
print(server.socket.getsockname()[1], flush=True)
server.serve()
