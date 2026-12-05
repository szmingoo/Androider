"""常驻 HTTP 扫描服务：包装现有 run_review.py / run_scan.py，对外提供 JSON 接口。

运行器脚本不做任何改动——本服务收到请求后 spawn 子进程，环境变量透传，
收集 stdout 上带 AUTOTEST_CODE_REVIEW 前缀的事件行，把最终报告作为 JSON 返回。

接口：
    GET  /health                 -> {ok, service, version, running, concurrency}
    POST /scan   {kind,id,env}   -> {result?} 或 {error?}
    POST /cancel {id}            -> {cancelled}

鉴权：设置 SCAN_SERVICE_TOKEN 后要求 Authorization: Bearer <token>；未设置则不校验。
"""
import json
import os
import re
import shutil
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("SCAN_SERVICE_PORT", "8090"))
TOKEN = os.environ.get("SCAN_SERVICE_TOKEN", "")
MAX_CONCURRENCY = max(1, int(os.environ.get("SCAN_SERVICE_CONCURRENCY", "2")))
TASK_TIMEOUT = max(60, int(os.environ.get("SCAN_SERVICE_TASK_TIMEOUT", "690")))
MAX_BODY = 2 * 1024 * 1024
EVENT_PREFIX = "AUTOTEST_CODE_REVIEW "
SAFE_ENV_KEY = re.compile(r"^(REVIEW_[A-Z0-9_]+|SCAN_[A-Z0-9_]+)$")
TASK_ID = re.compile(r"^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$")
KINDS = {"review": "/app/run_review.py", "security": "/app/run_scan.py", "performance": "/app/run_scan.py"}
# 每个任务在独占工作目录中拉取代码；任务结束（完成/失败/取消/超时/服务重启）后按任务 id 清理，
# 保证三种检查都清理、且只清理各自拉下来的代码，绝不触碰其他任务或 /work 之外的路径。
WORK_ROOT = "/work"


def task_dir(task_id):
    return os.path.join(WORK_ROOT, "task-" + task_id)


def purge_task(task_id):
    """Remove only this task's own checkout directory, never a shared or parent path."""
    if not TASK_ID.fullmatch(task_id):
        return
    shutil.rmtree(task_dir(task_id), ignore_errors=True)


def purge_orphans(active_ids):
    """On startup, remove leftover task directories from tasks that no longer run."""
    try:
        entries = os.listdir(WORK_ROOT)
    except OSError:
        return
    for name in entries:
        match = re.fullmatch(r"task-([a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})", name)
        if match and match.group(1) not in active_ids:
            shutil.rmtree(os.path.join(WORK_ROOT, name), ignore_errors=True)

_tasks = {}
_lock = threading.Lock()
_slots = threading.BoundedSemaphore(MAX_CONCURRENCY)


def reply(handler, status, payload):
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(data)))
    handler.end_headers()
    handler.wfile.write(data)


def authorized(handler):
    return not TOKEN or handler.headers.get("Authorization", "") == "Bearer " + TOKEN


def read_body(handler):
    try:
        size = int(handler.headers.get("Content-Length", ""))
    except (TypeError, ValueError):
        return None
    if size <= 0 or size > MAX_BODY:
        return None
    try:
        data = json.loads(handler.rfile.read(size).decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def child_env(payload_env):
    """Only pass through the runner's own variables; never let a client inject PATH/LD_PRELOAD."""
    result = os.environ.copy()
    for key, value in payload_env.items():
        if not isinstance(key, str) or not SAFE_ENV_KEY.fullmatch(key) or not isinstance(value, str):
            continue
        if len(value) > 8192 or any(char in value for char in ("\x00", "\r", "\n")):
            continue
        result[key] = value
    # The watchdog reads stdin until EOF; our child has stdin=DEVNULL and would exit immediately.
    result["REVIEW_WATCH_WORKER"] = "0"
    result["PYTHONUNBUFFERED"] = "1"
    return result


def collect(proc, events):
    try:
        for line in proc.stdout:
            line = line.rstrip("\r\n")
            if not line.startswith(EVENT_PREFIX):
                continue
            try:
                events.append(json.loads(line[len(EVENT_PREFIX):]))
            except ValueError:
                pass
    finally:
        proc.stdout.close()


def execute(task_id, kind, env):
    if not TASK_ID.fullmatch(task_id):
        return {"error": "无效的任务编号。"}
    directory = task_dir(task_id)
    shutil.rmtree(directory, ignore_errors=True)
    os.makedirs(directory, mode=0o700, exist_ok=True)
    child = dict(env)
    # 服务端强制注入，忽略客户端可能伪造的同名变量，避免代码被拉到任意路径。
    child["SCAN_WORK_DIR"] = directory
    proc = subprocess.Popen(
        [sys.executable, KINDS[kind]], cwd="/app", env=child,
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        text=True, bufsize=1,
    )
    with _lock:
        _tasks[task_id] = proc
    events = []
    reader = threading.Thread(target=collect, args=(proc, events), daemon=True)
    reader.start()
    try:
        try:
            proc.wait(timeout=TASK_TIMEOUT)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
            return {"error": "扫描服务任务超时。"}
        reader.join(timeout=3)
        for event in reversed(events[:]):
            if event.get("result") or event.get("error"):
                return {"result": event["result"]} if event.get("result") else {"error": event["error"]}
        return {"error": "扫描任务未返回报告（退出码 %s）。" % proc.returncode}
    finally:
        with _lock:
            _tasks.pop(task_id, None)
        # 无论完成/失败/取消/超时，都只清理本任务独占的目录。
        purge_task(task_id)


def cancel(task_id):
    with _lock:
        proc = _tasks.pop(task_id, None)
    if not proc:
        return False
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()
    return True


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        # Never log request lines: a query string or header may carry a token.
        sys.stderr.write("[scan-service] %s %s\n" % (self.command, self.path.split("?")[0]))

    def do_GET(self):
        if self.path.split("?")[0] != "/health":
            reply(self, 404, {"error": "not found"})
            return
        with _lock:
            running = len(_tasks)
        reply(self, 200, {"ok": True, "service": "androider-code-scan", "version": 1,
                          "running": running, "concurrency": MAX_CONCURRENCY})

    def do_POST(self):
        path = self.path.split("?")[0]
        if not authorized(self):
            reply(self, 401, {"error": "unauthorized"})
            return
        if path == "/cancel":
            body = read_body(self)
            task_id = body.get("id") if body else ""
            reply(self, 200, {"cancelled": cancel(task_id) if isinstance(task_id, str) else False})
            return
        if path != "/scan":
            reply(self, 404, {"error": "not found"})
            return
        body = read_body(self)
        if body is None:
            reply(self, 400, {"error": "invalid request body"})
            return
        kind, task_id, env = body.get("kind"), body.get("id"), body.get("env")
        if (kind not in KINDS or not isinstance(task_id, str) or not TASK_ID.fullmatch(task_id)
                or not isinstance(env, dict)):
            reply(self, 400, {"error": "invalid scan request"})
            return
        if not _slots.acquire(timeout=8):
            reply(self, 503, {"error": "扫描服务繁忙，请稍后重试。"})
            return
        try:
            reply(self, 200, execute(task_id, kind, child_env(env)))
        finally:
            _slots.release()


def main():
    # 服务启动时清掉上次异常退出遗留的任务目录；当前没有活动任务，空集合即全部清理。
    purge_orphans(set())
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    sys.stderr.write("[scan-service] listening on 0.0.0.0:%d\n" % PORT)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
