"""Run the bundled Kea2 engine in an isolated, writable session directory."""
import _thread
import ctypes
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import threading
import time
import xml.etree.ElementTree as ET


def emit(**value):
    try:
        print("@@ANDROIDER@@" + json.dumps(value, ensure_ascii=False), flush=True)
    except (BrokenPipeError, OSError):
        pass


def configure_http_timeouts():
    from uiautomator2 import core

    class BoundedAdbHTTPConnection(core.AdbHTTPConnection):
        def __init__(self, device, port):
            super().__init__(device, port)
            self.device = device
            self.device_port = port

        def connect(self):
            # adbutils defaults to a 600s transport timeout. HTTPConnection.timeout
            # is not applied by u2's custom connect(), including to the response socket.
            transport = None
            timeout = self.timeout if isinstance(self.timeout, (int, float)) and self.timeout > 0 else 10
            try:
                transport = self.device.open_transport(timeout=min(timeout, 10))
                transport.send_command("tcp:" + str(self.device_port))
                transport.check_okay()
                self.sock = transport.conn
                self.sock.settimeout(timeout)
            except Exception as error:
                if transport:
                    transport.close()
                raise core.HTTPError("ADB connection failed or timed out: " + str(error)) from error

    core.AdbHTTPConnection = BoundedAdbHTTPConnection


# Fastbot may pick widgets from the notification shade even when its -p flag
# restricts app launches. Blocking SystemUI widgets keeps random events on the
# accessibility tree of the app under test.
IN_APP_BLOCKED_WIDGETS = (
    ".//node[@package='com.android.systemui']",
    ".//node[@resource-id='com.android.systemui:id/status_bar']",
    ".//node[@resource-id='com.android.systemui:id/quick_settings_panel']",
)


class InAppGuard:
    """Keep every exploration event inside the package under test."""

    SHADE_MARKERS = ("NotificationShade", "StatusBar", "SystemUI", "QuickSettings", "Keyguard")

    def __init__(self, package_name, shell, emit_event=None, delay=time.sleep):
        self.package_name = package_name
        self.shell = shell
        self.emit_event = emit_event or (lambda **_: None)
        self.delay = delay
        self.launch_component = None
        self.counts = {}

    def block_widgets(self, info):
        if not isinstance(info, dict):
            return info
        widgets = list(info.get("block_widgets") or [])
        for widget in IN_APP_BLOCKED_WIDGETS:
            if widget not in widgets:
                widgets.append(widget)
        blocked = dict(info)
        blocked["block_widgets"] = widgets
        return blocked

    def focus(self):
        # MuMu can run the app on a secondary display. `dumpsys window` prints one
        # focus pair per display, and the launcher on display 0 comes first; taking
        # only the first pair makes a foreground app look missing and triggers a
        # relaunch on every event, resetting the screen under test.
        output = self.shell("dumpsys window | grep -E 'mCurrentFocus|mFocusedApp'", timeout=5)
        lines = [line.strip() for line in output.splitlines() if line.strip()]
        current = "\n".join(line for line in lines if "mCurrentFocus" in line)
        focused = "\n".join(line for line in lines if "mFocusedApp" in line)
        return current, focused

    def is_shade(self, current):
        return any(marker in current for marker in self.SHADE_MARKERS)

    def in_app(self, current, focused=""):
        token = self.package_name + "/"
        # Any display showing the app counts: the launcher may be focused on the
        # primary screen while the app is foreground on a secondary one.
        return token in current or token in focused

    def app_task_id(self):
        """Return the task id of the tested app's resumed/visible task."""
        output = self.shell("dumpsys activity activities", timeout=8)
        for line in output.splitlines():
            if "topResumedActivity=" in line and self.package_name + "/" in line:
                match = re.search(r"\bt(\d+)\}\s*$", line.strip())
                if match:
                    return match.group(1)
        for line in output.splitlines():
            if "Task{" in line and self.package_name in line and "visible=true" in line:
                match = re.search(r"#(\d+)", line)
                if match:
                    return match.group(1)
        return None

    def on_primary_display(self):
        """Whether the tested app owns the top task on display 0.

        Returns True when the dump has no per-display sections (single-display
        devices), so migration is only attempted on real multi-display setups.
        """
        output = self.shell("dumpsys activity activities", timeout=8)
        section = None
        saw_primary = False
        for line in output.splitlines():
            match = re.match(r"\s*Display:\s*mDisplayId=(\d+)", line)
            if match:
                section = match.group(1)
                saw_primary = saw_primary or section == "0"
                continue
            if section == "0" and ("topResumedActivity=" in line or "mPreferredTopFocusableRootTask=" in line) \
                    and self.package_name in line:
                return True
        return not saw_primary

    def ensure_primary_display(self):
        """Put the tested app on display 0 before exploration starts.

        Fastbot's native monkey is bound to uiautomator /jsonrpc/0 and only
        dumps/clicks display 0. MuMu can launch the app on a secondary display,
        so the monkey sees only the launcher, relaunches the app on every event
        and resets the screen into an endless loop of repeated operations.
        """
        try:
            if self.on_primary_display():
                return False
            task_id = self.app_task_id()
            if not task_id:
                self.emit_event(inAppGuard="primaryDisplayNoTask")
                return False
            self.shell("am display move-stack " + task_id + " 0", timeout=8)
            self.delay(0.6)
            if self.on_primary_display():
                self.record("primaryDisplay")
                return True
            self.emit_event(inAppGuard="primaryDisplayFailed", guardDetail=task_id)
        except Exception as error:
            self.emit_event(inAppGuard="primaryDisplayError", guardDetail=str(error)[:200])
        return False

    def airplane_on(self):
        return self.shell("settings get global airplane_mode_on", timeout=5).strip() == "1"

    def disable_airplane(self):
        self.shell("cmd connectivity airplane-mode disable", timeout=5)
        if self.airplane_on():
            # Older Android builds may not implement the connectivity command.
            self.shell("settings put global airplane_mode_on 0; am broadcast -a android.intent.action.AIRPLANE_MODE --ez state false", timeout=5)

    def bring_to_front(self):
        if not self.launch_component:
            output = self.shell("cmd package resolve-activity --brief " + self.package_name, timeout=6)
            candidates = [line.strip() for line in output.splitlines() if self.package_name + "/" in line]
            self.launch_component = candidates[-1] if candidates else ""
        if self.launch_component:
            self.shell("am start -n " + self.launch_component, timeout=6)
        else:
            self.shell("monkey -p " + self.package_name + " -c android.intent.category.LAUNCHER 1", timeout=8)
        self.delay(0.3)
        current, focused = self.focus()
        return self.in_app(current, focused)

    def record(self, reason):
        self.counts[reason] = self.counts.get(reason, 0) + 1
        self.emit_event(inAppGuard=reason, guardCount=sum(self.counts.values()))

    def restore(self):
        """Return True when the app under test is ready to receive an event."""
        reason = None
        try:
            if self.airplane_on():
                self.disable_airplane()
                self.record("airplane")
                reason = reason or "airplane"
            current, focused = self.focus()
            if self.is_shade(current):
                self.shell("cmd statusbar collapse", timeout=5)
                # Window focus changes before the shade stops intercepting touches.
                self.delay(0.4)
                current, focused = self.focus()
                if self.is_shade(current):
                    self.shell("input keyevent 4", timeout=5)
                    self.delay(0.2)
                    current, focused = self.focus()
                self.record("shade")
                reason = reason or "shade"
            if not self.in_app(current, focused):
                if not self.bring_to_front():
                    self.record("outside_failed")
                    return False
                self.record("outside")
                reason = reason or "outside"
        except Exception as error:
            self.emit_event(inAppGuard="error", guardDetail=str(error)[:200])
            return False
        return True


def adb_shell(adb_path, device_id):
    prefix = [adb_path, "-s", device_id, "shell"]

    def shell(command, timeout=5):
        try:
            result = subprocess.run(prefix + [command], capture_output=True, text=True, timeout=timeout,
                                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            return result.stdout if result.returncode == 0 else ""
        except (OSError, subprocess.TimeoutExpired):
            return ""

    return shell


def run_arguments(config):
    arguments = ["kea2", "run", "-s", config["deviceId"], "-p", config["packageName"],
                 "-o", config["directory"], "--log-stamp", config["id"],
                 "--running-minutes", str(config["minutes"]), "--throttle", str(config["throttleMs"]),
                 "--max-step", str(config["maxEvents"] or 2147483647),
                 "--profile-period", "25", "--device-output-root", config["deviceRoot"]]
    if config.get("takeScreenshots"):
        arguments += ["--take-screenshots", "--pre-failure-screenshots", "0", "--post-failure-screenshots", "0"]
    if config.get("script"):
        arguments += ["propertytest", "discover", "-s", config["directory"], "-p", "rules.py"]
    return arguments


class ExplorationCoverage:
    def __init__(self, package_name, limit, config=None):
        self.package_name = package_name
        self.limit = limit
        self.screens = set()
        self.unchanged = 0
        self.config = config
        self.sequence = 0
        self.steps = 0
        self.last_capture = -10
        self.last_signature = None

    def observe(self, hierarchy, event_step=None):
        if event_step is not None:
            self.steps = event_step
        if not isinstance(hierarchy, (str, bytes)) or not hierarchy:
            return
        try:
            root = ET.fromstring(hierarchy)
        except (ET.ParseError, TypeError):
            return
        packages = {node.get("package") for node in root.iter("node")}
        permission_dialog = self.config and packages.intersection(
            {"com.android.permissioncontroller", "com.google.android.permissioncontroller"}
        )
        if self.package_name not in packages and not permission_dialog:
            return

        def layout(node):
            children = []
            for child in node:
                signature = layout(child)
                if not children or signature != children[-1]:
                    children.append(signature)
            resource = node.get("resource-id", "")
            title = node.get("text", "") if resource.endswith("/alertTitle") else ""
            key = (node.get("package"), node.get("class"), resource, node.get("clickable"), title, children)
            return hashlib.sha256(repr(key).encode("utf-8")).hexdigest()

        signature = layout(root)
        if signature not in self.screens:
            self.screens.add(signature)
            self.unchanged = 0
            self.publish()
        elif event_step is not None:
            self.unchanged += 1
            if self.unchanged % 10 == 0:
                self.publish()
        if self.config:
            self.capture(root, signature)

    def capture(self, root, signature):
        texts, regions = [], []
        for node in root.iter("node"):
            if node.get("visible-to-user") == "false":
                continue
            for key in ("text", "content-desc"):
                value = node.get(key, "").strip()[:180]
                if value and value not in texts and len(texts) < 120 and node.get("password") != "true":
                    texts.append(value)
            resource = node.get("resource-id", "").lower()
            widget_type = node.get("class", "").lower()
            if len(regions) < 12 and re.search(r"dialog|popup|overlay|sheet|parentpanel|contentpanel", resource + " " + widget_type):
                coords = [int(item) for item in re.findall(r"-?\d+", node.get("bounds", ""))]
                if len(coords) == 4 and coords not in regions:
                    regions.append(coords)

        # Capture here, while Fastbot is between operations, so the screenshot
        # and accessibility labels refer to the same state.
        signature = (signature, tuple(texts))
        now = time.monotonic()
        interval = 2.5 if signature == self.last_signature else 0.45
        if now - self.last_capture < interval:
            return
        self.last_capture = now
        self.last_signature = signature
        self.sequence += 1
        try:
            report = subprocess.run(
                [self.config["adbPath"], "-s", self.config["deviceId"], "exec-out", "screencap -p 2>/dev/null"],
                capture_output=True, timeout=6, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)
            )
            if report.returncode != 0 or not report.stdout.startswith(b"\x89PNG\r\n\x1a\n"):
                raise OSError("ADB did not return a PNG")
            folder = Path(self.config["directory"]) / "coverage" / "samples"
            (folder / f"{self.sequence}.png").write_bytes(report.stdout)
            emit(screen={"id": self.sequence, "event": self.steps, "texts": texts, "regions": regions})
        except (OSError, subprocess.TimeoutExpired):
            if self.sequence == 1 or self.sequence % 10 == 0:
                emit(sampleError=True)

    def publish(self, reason=None):
        emit(observedScreens=len(self.screens), eventsWithoutNewScreen=self.unchanged, endReason=reason)


def main():
    config = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    version = importlib.metadata.version("kea2-python")
    if config["action"] == "probe":
        import kea2
        import uiautomator2
        import rtree
        emit(version=version, ready=True)
        return

    os.environ["ADBUTILS_ADB_PATH"] = config["adbPath"]
    os.environ["PATH"] = str(Path(config["adbPath"]).parent) + os.pathsep + os.environ.get("PATH", "")
    os.environ["NO_PROXY"] = os.environ.get("NO_PROXY", "") + ",localhost,127.0.0.1,::1"
    os.environ["no_proxy"] = os.environ["NO_PROXY"]
    os.chdir(config["directory"])
    sys.path.insert(0, config["directory"])

    from kea2.cli import main as kea_main
    configure_http_timeouts()
    if config["action"] == "report":
        sys.argv = ["kea2", "report", "-p", config["output"]]
        kea_main()
        return

    if config.get("script"):
        import ast
        source = Path("rules.py").read_text(encoding="utf-8-sig")
        tree = ast.parse(source, filename="rules.py")
        markers = {"precondition", "invariant", "invariant_check", "stateful"}
        has_rule = any(isinstance(node, ast.FunctionDef) and any(
            (isinstance(decorator, ast.Call) and getattr(decorator.func, "id", getattr(decorator.func, "attr", "")) in markers)
            or getattr(decorator, "id", getattr(decorator, "attr", "")) in markers
            for decorator in node.decorator_list) for node in ast.walk(tree))
        if not has_rule:
            raise ValueError("规则脚本未包含 Kea2 @precondition 或 @invariant 检查，请使用 Kea2 规则脚本。")

    from kea2.cli import cmd_init
    cmd_init(None)
    from kea2.fastbotManager import FastbotManager
    from kea2.adbUtils import ADBDevice
    from kea2.keaUtils import KeaTestRunner
    from kea2.result import KeaJsonResult
    import shlex

    def report_rule_issue(method, issue):
        def report(result, test, error):
            emit(issue=issue)
            return method(result, test, error)
        return report

    if config.get("captureIssues"):
        KeaJsonResult.addFailure = report_rule_issue(KeaJsonResult.addFailure, "rule-failure")
        KeaJsonResult.addError = report_rule_issue(KeaJsonResult.addError, "rule-error")

    exploration_limit = config.get("explorationStillEvents")
    figma = config.get("figmaCoverage")
    coverage = ExplorationCoverage(config["packageName"], exploration_limit, config if figma else None) if exploration_limit else None
    crud = None
    if config.get("exerciseCrud"):
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from kea2_crud import CrudExplorer
        from kea2.u2Driver import U2Driver
        crud = CrudExplorer(config["packageName"], config["id"], lambda step: emit(crudStep=step),
                            lambda **detail: emit(crudAbandon=detail))
    login_guide = None
    login_config = json.loads(sys.stdin.readline()) if config.get("autoLogin") else config.get("login")
    if isinstance(login_config, dict) and login_config.get("username") and login_config.get("password"):
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from kea2_login import LoginGuide, LoginScreen
        from kea2.u2Driver import U2Driver
        login_guide = LoginGuide(config["packageName"], str(login_config["username"]),
                                 str(login_config["password"]),
                                 lambda **detail: emit(loginResult=detail))
    last_hierarchy = None
    figma_complete = Path(config["directory"]) / "FIGMA_COMPLETE"
    stop_file = Path(config["stopFile"])
    guard = None
    if config.get("inAppGuard"):
        guard = InAppGuard(config["packageName"], adb_shell(config["adbPath"], config["deviceId"]),
                           emit_event=lambda **detail: emit(**detail))
        guard.restore()

    # Correct the window before an event and again after it, so neither Fastbot
    # nor a guided action ever hands its result back as a SystemUI hierarchy.
    native_step = FastbotManager.stepMonkey
    native_dump = FastbotManager.dumpHierarchy

    def guarded_step(self, info):
        if guard is not None and not stop_file.exists():
            guard.restore()
            info = guard.block_widgets(info)
        hierarchy = native_step(self, info)
        if guard is not None and not stop_file.exists() and guard.restore():
            try:
                hierarchy = native_dump(self)
            except Exception:
                pass
        return hierarchy

    def guarded_dump(self):
        if guard is not None and not stop_file.exists():
            guard.restore()
        return native_dump(self)

    FastbotManager.stepMonkey = guarded_step
    FastbotManager.dumpHierarchy = guarded_dump

    if coverage:
        original_step = FastbotManager.stepMonkey
        original_dump = FastbotManager.dumpHierarchy
        original_should_stop = KeaTestRunner.shouldStop

        def step_with_coverage(self, info):
            nonlocal last_hierarchy
            hierarchy = None
            if crud is not None and crud.phase != "done":
                if last_hierarchy is None:
                    last_hierarchy = original_dump(self)
                screen = crud.screen(last_hierarchy)
                if crud.phase != "seek" or crud.can_start(screen):
                    # Kea2 is between events here, so no random action can race the guided action.
                    try:
                        if crud.phase in ("open_delete", "delete_result"):
                            screen = crud.screen(original_dump(self))
                        if stop_file.exists():
                            raise KeyboardInterrupt
                        if crud.advance(screen, U2Driver.getScriptDriver()):
                            hierarchy = original_dump(self)
                    except Exception as exc:
                        crud.report(phase=crud.phase, reason="error", detail=str(exc)[:200])
                        crud.move("done")
                        emit(crudError=True)
                        hierarchy = original_dump(self)
            if hierarchy is None:
                hierarchy = original_step(self, info)
            last_hierarchy = hierarchy
            coverage.observe(hierarchy, event_step=info.get("steps_count", coverage.steps + 1))
            return hierarchy

        def dump_with_coverage(self):
            nonlocal last_hierarchy
            hierarchy = original_dump(self)
            last_hierarchy = hierarchy
            coverage.observe(hierarchy)
            return hierarchy

        def should_stop(self, start_time):
            guiding = crud is not None and crud.phase not in ("seek", "done")
            if figma and figma_complete.exists() and not guiding:
                coverage.publish("figma")
                return True
            if not figma and coverage.unchanged >= coverage.limit and not guiding:
                coverage.publish("coverage")
                return True
            if original_should_stop(self, start_time):
                coverage.publish("time")
                return True
            return False

        FastbotManager.stepMonkey = step_with_coverage
        FastbotManager.dumpHierarchy = dump_with_coverage
        KeaTestRunner.shouldStop = should_stop

    original_stream_getter = ADBDevice.stream_shell.fget

    def tracked_stream(self):
        stream = original_stream_getter(self)

        def launch(command, *args, **kwargs):
            if isinstance(command, list) and "com.android.commands.monkey.Monkey" in command:
                if coverage or not config["minutes"]:
                    # Fastbot accepts an event count in place of a time limit.
                    pos = command.index("--running-minutes")
                    command = command[:pos] + command[pos + 2:] + ["2147483647"]
                root = shlex.quote(config["deviceRoot"])
                tracked = "mkdir -p " + root + "; cat /proc/$$/stat > " + root + "/native.stat; " + shlex.join(command)
                command = "sh -c " + shlex.quote(tracked)
            return stream(command, *args, **kwargs)

        return launch

    ADBDevice.stream_shell = property(tracked_stream)
    original_init = FastbotManager.init
    pending_setups = []
    original_setup = KeaTestRunner.setUpClass

    if login_guide is not None:
        # Kea2 calls class setup before initializing the manager. Run the
        # user's setup hooks once the manager is ready and login has passed.
        def defer_setup(runner, case):
            pending_setups.append((runner, case))

        KeaTestRunner.setUpClass = defer_setup

    def run_startup_login(manager):
        if login_guide is None:
            return
        emit(phase="login")
        driver_error = False
        try:
            device = U2Driver.getScriptDriver()
        except Exception as exc:
            driver_error = True
            login_guide.finish("error", str(exc)[:200])
        if not driver_error:
            app_visible = False
            for _ in range(40):
                if stop_file.exists():
                    raise KeyboardInterrupt
                try:
                    # Use the raw dump here. The guarded dump would try to
                    # relaunch the app on every poll while it is still starting,
                    # which drops the login form and floods the log.
                    hierarchy = native_dump(manager)
                    screen = LoginScreen(hierarchy, config["packageName"])
                    if not screen.app_visible:
                        # Some MuMu instances keep the app on a secondary display;
                        # the focused package is a more reliable visibility hint.
                        try:
                            current = device.app_current()
                            if isinstance(current, dict) and current.get("package") == config["packageName"]:
                                screen.app_visible = True
                        except Exception:
                            pass
                    if screen.app_visible:
                        app_visible = True
                    if login_guide.phase == "wait":
                        if screen.is_login_page():
                            login_guide.bootstrap(hierarchy, device)
                        elif screen.nodes:
                            login_guide.note_ready()
                        else:
                            login_guide.ready_ticks = 0
                    elif not login_guide.done:
                        # Keep advancing even while the app is briefly absent
                        # from the hierarchy, so submit/verify can resolve
                        # instead of hanging until the generic timeout.
                        login_guide.advance(hierarchy, device)
                except Exception as exc:
                    login_guide.finish("error", str(exc)[:200])
                    break
                if login_guide.done:
                    break
                time.sleep(0.5)
            if not login_guide.done:
                reason = "被测应用未在前台，可能启动失败或崩溃" if not app_visible else login_guide.timeout_reason()
                login_guide.finish("failed", reason)
        if driver_error or login_guide.status in ("error", "failed") or (login_guide.login_page_seen and login_guide.status != "submitted"):
            # Login is a hard prerequisite: never send random events to a login form.
            raise SystemExit(3)

    if login_guide is not None:
        step_after_login = FastbotManager.stepMonkey

        def step_requiring_login(manager, info):
            if stop_file.exists():
                raise KeyboardInterrupt
            if login_guide.rearm(guarded_dump(manager)):
                run_startup_login(manager)
                emit(phase="running", version=version)
            return step_after_login(manager, info)

        FastbotManager.stepMonkey = step_requiring_login

    def initialized(self, *args, **kwargs):
        if not config["minutes"]:
            # KeaTestRunner recognizes None as untimed, but Options.__setattr__ ignores None.
            object.__setattr__(self.options, "running_mins", None)
        result = original_init(self, *args, **kwargs)
        # Fastbot's monkey only sees display 0. MuMu may launch the app on a
        # secondary display, so move its task to the primary screen before the
        # login guide and random events, otherwise the monkey keeps restarting.
        if guard is not None:
            guard.ensure_primary_display()
        run_startup_login(self)
        for runner, case in pending_setups:
            original_setup(runner, case)
        pending_setups.clear()
        emit(phase="running", version=version)
        if figma and coverage:
            try:
                self.dumpHierarchy()
            except Exception:
                emit(sampleError=True)
        return result

    FastbotManager.init = initialized
    done = threading.Event()
    parent_handle = None
    if os.name == "nt":
        kernel = ctypes.windll.kernel32
        kernel.OpenProcess.restype = ctypes.c_void_p
        kernel.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
        kernel.CloseHandle.argtypes = [ctypes.c_void_p]
        parent_handle = kernel.OpenProcess(0x00100000, False, config["parentPid"])

    def watch():
        try:
            while not done.wait(0.25):
                parent_gone = parent_handle and kernel.WaitForSingleObject(parent_handle, 0) == 0
                if stop_file.exists() or parent_gone:
                    if parent_gone:
                        # A broken parent pipe must not leave native input injection running.
                        import subprocess
                        import re
                        try:
                            def read_stat(file):
                                result = subprocess.run([config["adbPath"], "-s", config["deviceId"], "shell", "cat", file], capture_output=True, text=True, timeout=5, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
                                match = re.match(r"\s*(\d+)\s+\(.*\)\s+(.*)", result.stdout.strip())
                                fields = match[2].split() if match else []
                                return (match[1], fields[19]) if len(fields) > 19 else None

                            identity = read_stat(config["deviceRoot"] + "/native.stat")
                            if identity and identity == read_stat("/proc/" + identity[0] + "/stat"):
                                subprocess.run([config["adbPath"], "-s", config["deviceId"], "shell", "kill", "-9", identity[0]], capture_output=True, timeout=5, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
                        except Exception:
                            pass
                    emit(phase="stopping")
                    _thread.interrupt_main()
                    return
        finally:
            if parent_handle:
                kernel.CloseHandle(parent_handle)

    threading.Thread(target=watch, daemon=True).start()
    sys.argv = run_arguments(config)
    emit(phase="starting", version=version)
    try:
        kea_main()
    except SystemExit as result:
        if coverage:
            coverage.publish()
        emit(phase="finished", exitCode=result.code if isinstance(result.code, int) else 0)
        raise
    finally:
        done.set()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)
    except Exception:
        import traceback
        traceback.print_exc()
        sys.exit(4)
