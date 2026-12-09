"""常驻 HTTP 扫描服务：包装现有 run_review.py / run_scan.py，对外提供 JSON 接口。

运行器脚本不做任何改动——本服务收到请求后在后台线程 spawn 子进程，环境变量透传，
收集 stdout 上带 AUTOTEST_CODE_REVIEW 前缀的事件行，把最终报告作为 JSON 返回。

接口：
    GET  /health              -> {ok, service, version, running, concurrency}
    POST /scan   {kind,id,env} -> {taskId, accepted}，提交后立即返回，不等待扫描完成
    GET  /result?id=<id>      -> {status: running|completed|failed|cancelled|not_found, result?, error?}
    POST /cancel {id}         -> {cancelled}

任务生命周期独立于 HTTP 连接：客户端断开后服务端仍继续跑完，槽位在任务结束时释放，
不再因客户端超时断开而泄漏。结果保留 RESULT_TTL 秒供轮询；服务重启清理遗留工作目录。

鉴权：设置 SCAN_SERVICE_TOKEN 后要求 Authorization: Bearer <token>；未设置则不校验。
"""
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("SCAN_SERVICE_PORT", "8090"))
TOKEN = os.environ.get("SCAN_SERVICE_TOKEN", "")
MAX_CONCURRENCY = max(1, int(os.environ.get("SCAN_SERVICE_CONCURRENCY", "2")))
TASK_TIMEOUT = max(60, int(os.environ.get("SCAN_SERVICE_TASK_TIMEOUT", "14600")))
RESULT_TTL = max(60, int(os.environ.get("SCAN_SERVICE_RESULT_TTL", "900")))
MAX_BODY = 2 * 1024 * 1024
EVENT_PREFIX = "AUTOTEST_CODE_REVIEW "
SAFE_ENV_KEY = re.compile(r"^(REVIEW_[A-Z0-9_]+|SCAN_[A-Z0-9_]+)$")
TASK_ID = re.compile(r"^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$")
KINDS = {"review": "/app/run_review.py", "security": "/app/run_scan.py", "performance": "/app/run_scan.py"}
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


_tasks = {}          # task_id -> {state, proc, result, error, finishedAt}
_lock = threading.Lock()
_slots = threading.BoundedSemaphore(MAX_CONCURRENCY)


def reply(handler, status, payload):
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(data)))
    handler.end_headers()
    # 客户端可能在提交后立刻断开；那只影响它自己的连接，绝不影响后台任务。
    try:
        handler.wfile.write(data)
    except (BrokenPipeError, ConnectionResetError):
        pass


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


def sweep():
    """Drop finished results older than RESULT_TTL so polling memory stays bounded."""
    now = time.time()
    with _lock:
        stale = [task_id for task_id, task in _tasks.items()
                 if task["state"] != "running" and now - task["finishedAt"] > RESULT_TTL]
        for task_id in stale:
            _tasks.pop(task_id, None)


def execute(task_id, kind, env, task):
    # 如果任务在真正启动前就被取消，不要拉代码、不要启动子进程。
    with _lock:
        if task["state"] != "running":
            return {"error": "任务已取消。"}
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
        if task["state"] == "cancelled":
            proc.terminate()
        else:
            task["proc"] = proc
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
        purge_task(task_id)


def finish_task(task_id, task, outcome):
    with _lock:
        # A cancelled task may be killed by cancel(); never overwrite that state with its runner output.
        if task["state"] != "running":
            return
        now = time.time()
        if outcome.get("result") is not None:
            task.update(state="completed", result=outcome["result"], finishedAt=now)
        else:
            task.update(state="failed", error=outcome.get("error") or "扫描任务失败。", finishedAt=now)


def run_task(task_id, kind, env, task):
    """Run one scan in a background thread. The slot is held from submission to completion,
    independent of the client HTTP connection."""
    try:
        try:
            outcome = execute(task_id, kind, env, task)
        except Exception as error:
            outcome = {"error": "扫描服务内部错误：%s" % str(error)[:240]}
        finish_task(task_id, task, outcome)
    finally:
        _slots.release()


def cancel(task_id):
    with _lock:
        task = _tasks.get(task_id)
        if not task or task["state"] != "running":
            return False
        task["state"] = "cancelled"
        task["finishedAt"] = time.time()
        proc = task.get("proc")
    if proc:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
    return True


def submit(task_id, kind, env):
    """Accept a task without waiting for it. Returns False if all slots are busy or id is active."""
    if not _slots.acquire(blocking=False):
        return False
    task = {"state": "running", "proc": None, "result": None, "error": None, "finishedAt": 0.0}
    with _lock:
        if task_id in _tasks and _tasks[task_id]["state"] == "running":
            _slots.release()
            return False
        _tasks[task_id] = task
    worker = threading.Thread(target=run_task, args=(task_id, kind, env, task), daemon=True)
    worker.start()
    return True


def result_of(task_id):
    with _lock:
        task = _tasks.get(task_id)
    if not task:
        return {"status": "not_found"}
    state = task["state"]
    if state == "running":
        return {"status": "running"}
    if state == "completed":
        return {"status": "completed", "result": task.get("result")}
    return {"status": state, "error": task.get("error") or "扫描任务未成功。"}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        # Never log request lines: a query string or header may carry a token.
        sys.stderr.write("[scan-service] %s %s\n" % (self.command, self.path.split("?")[0]))

    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        sweep()
        if parsed.path == "/health":
            with _lock:
                running = sum(1 for task in _tasks.values() if task["state"] == "running")
            reply(self, 200, {"ok": True, "service": "appauto", "version": 2,
                              "running": running, "concurrency": MAX_CONCURRENCY})
            return
        if parsed.path == "/result":
            task_id = urllib.parse.parse_qs(parsed.query).get("id", [""])[0]
            if not TASK_ID.fullmatch(task_id):
                reply(self, 400, {"error": "invalid task id"})
                return
            reply(self, 200, result_of(task_id))
            return
        reply(self, 404, {"error": "not found"})

    def do_POST(self):
        parsed = urllib.parse.urlsplit(self.path)
        sweep()
        if parsed.path != "/scan" and parsed.path != "/cancel":
            reply(self, 404, {"error": "not found"})
            return
        if not authorized(self):
            reply(self, 401, {"error": "unauthorized"})
            return
        body = read_body(self)
        if body is None:
            reply(self, 400, {"error": "invalid request body"})
            return
        task_id = body.get("id")
        if not isinstance(task_id, str) or not TASK_ID.fullmatch(task_id):
            reply(self, 400, {"error": "invalid scan request"})
            return
        if parsed.path == "/cancel":
            reply(self, 200, {"cancelled": cancel(task_id)})
            return
        kind, env = body.get("kind"), body.get("env")
        if kind not in KINDS or not isinstance(env, dict):
            reply(self, 400, {"error": "invalid scan request"})
            return
        if not submit(task_id, kind, child_env(env)):
            reply(self, 503, {"error": "扫描服务繁忙，请稍后重试。"})
            return
        # Do not wait for execute(): the task owns its slot until it finishes.
        reply(self, 200, {"taskId": task_id, "accepted": True})


def main():
    # 服务启动时清掉上次异常退出遗留的任务目录；当前没有活动任务，空集合即全部清理。
    purge_orphans(set())
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    sys.stderr.write("[scan-service] listening on 0.0.0.0:%d (async)\n" % PORT)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
