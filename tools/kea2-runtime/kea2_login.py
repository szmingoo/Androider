"""Best-effort login guide driven by the Android accessibility tree.

It recognises a login form (an account field + a password field + a login
action), fills user-supplied credentials and submits. It never invents
credentials and always yields control back to Fastbot, even on failure.
"""

import re
import xml.etree.ElementTree as ET


USERNAME_HINT = re.compile(
    r"账号|账户|用户名|手机号|邮箱|登录名|user ?name|email|phone|mobile|login ?id|account", re.I)
PASSWORD_HINT = re.compile(r"密码|口令|password|passwd|pwd", re.I)
LOGIN_ERROR = re.compile(r"失败|错误|不存在|不正确|无效|超时|网络异常|invalid|incorrect|error", re.I)
# A credential form is not always labelled "login": many in-app screens use a
# generic submit/enter action instead. Match the action text, its content
# description or its resource id, but never treat a cancel/reset action as one.
LOGIN_ACTION = re.compile(
    r"登录|登陆|登入|登\s*录|提交|进入|确定|确认|下一步|继续|开始|"
    r"sign\s*in|log\s*in|login|signin|submit|enter|confirm|continue|next|go", re.I)
NOT_ACTION = re.compile(r"取消|返回|重置|关闭|退出|忘记|注册|cancel|back|reset|exit|forget|sign\s*up", re.I)


def identifier(node):
    value = node.get("resource-id", "").rsplit("/", 1)[-1]
    return re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", value).replace("_", " ").lower()


def bounds(node):
    coords = tuple(map(int, re.findall(r"-?\d+", node.get("bounds", ""))))
    if len(coords) == 4 and 0 <= coords[0] < coords[2] and 0 <= coords[1] < coords[3]:
        return coords
    return None


def is_field(node):
    return node.get("class", "").endswith("EditText") or node.get("editable") == "true"


def label(node):
    return " ".join(filter(None, (node.get("text", ""), node.get("hint", ""),
                                  node.get("content-desc", ""), identifier(node))))


class LoginScreen:
    def __init__(self, hierarchy, package):
        try:
            root = ET.fromstring(hierarchy or "<hierarchy/>")
        except (ET.ParseError, TypeError, ValueError):
            root = ET.Element("hierarchy")
        self.app_visible = any(node.get("package") == package for node in root.iter("node"))
        self.nodes = [node for node in root.iter("node")
                      if node.get("package") == package and node.get("visible-to-user") != "false" and bounds(node)]
        self.parents = {child: parent for parent in self.nodes for child in parent}
        self.fields = [node for node in self.nodes if is_field(node)]
        self.password_fields = [node for node in self.fields
                                if node.get("password") == "true" or PASSWORD_HINT.search(label(node))]
        self.account_fields = [node for node in self.fields
                               if node not in self.password_fields and USERNAME_HINT.search(label(node))]
        self.credential_fields = [node for node in self.fields
                                  if node in self.password_fields or node in self.account_fields]
        self.login_buttons = [self._clickable(node) for node in self.nodes
                              if not is_field(node) and LOGIN_ACTION.search(label(node))
                              and not NOT_ACTION.search(label(node))]
        self.login_buttons = list(self._dedupe(node for node in self.login_buttons if node is not None))
        self.errors = [node.get("text", "").strip() for node in self.nodes
                       if node.get("text", "").strip() and LOGIN_ERROR.search(node.get("text", ""))
                       and "error" in identifier(node)]

    def _clickable(self, node):
        current = node
        while current is not None:
            if current.get("clickable") == "true" and current.get("enabled") != "false":
                return current
            current = self.parents.get(current)
        return None

    @staticmethod
    def _dedupe(nodes):
        seen = set()
        for node in nodes:
            if id(node) in seen:
                continue
            seen.add(id(node))
            yield node

    def is_login_page(self):
        if not self.login_buttons:
            return False
        if self.account_fields and self.password_fields:
            return True
        # Credential forms inside an app often expose only one labelled input
        # (password-only or account-only), or a masked field without a hint.
        return bool(self.credential_fields)

class LoginGuide:
    def __init__(self, package, username, password, report=None):
        self.package = package
        self.username = username
        self.password = password
        self.report = report if report is not None else (lambda **detail: None)
        self.phase = "wait"
        self.waits = 0
        self.verify_waits = 0
        self.ready_ticks = 0
        self.done = False
        self.status = None
        self.login_page_seen = False

    @staticmethod
    def display_id(device, package):
        """Find the display hosting the app; MuMu can launch it on a secondary screen."""
        try:
            response = device.shell("dumpsys window windows")
            text = response.output if hasattr(response, "output") else str(response)
            for block in re.split(r"(?:^|\n)\s*Window #", text, flags=re.M)[1:]:
                if package in block.split("\n", 1)[0]:
                    match = re.search(r"mDisplayId=(\d+)", block[:500])
                    if match:
                        return int(match.group(1))
        except Exception:
            pass
        return 0

    @staticmethod
    def tap(device, node, display=0):
        left, top, right, bottom = bounds(node)
        x, y = (left + right) // 2, (top + bottom) // 2
        if display:
            try:
                response = device.shell(f"input -d {display} tap {x} {y}")
                if getattr(response, "exit_code", 0) == 0:
                    return
            except Exception:
                pass
        device.click(x, y)

    @staticmethod
    def click(device, screen, node, display=0):
        """Click on the app's own display, falling back to a stable selector."""
        package = screen.nodes[0].get("package") if screen.nodes else None
        if display:
            left, top, right, bottom = bounds(node)
            try:
                response = device.shell(f"input -d {display} tap {(left + right) // 2} {(top + bottom) // 2}")
                if getattr(response, "exit_code", 0) == 0:
                    return True
            except Exception:
                pass
            # The display tap failed; a selector may still reach the widget.
        resource = node.get("resource-id")
        if package and resource:
            for selector in ({"packageName": package, "resourceId": resource},
                             {"packageName": package, "resourceId": resource, "className": node.get("class", "")}):
                try:
                    device(**selector).click(timeout=0)
                    return True
                except TypeError:
                    try:
                        device(**selector).click()
                        return True
                    except Exception:
                        pass
                except Exception:
                    pass
        LoginGuide.tap(device, node)
        return True

    @staticmethod
    def write(device, screen, field, value):
        keys = {name: field.get(attr) for name, attr in
                (("resourceId", "resource-id"), ("className", "class"))
                if field.get(attr)}
        attrs = {"resourceId": "resource-id", "className": "class"}
        package = screen.nodes[0].get("package")

        def replace(target):
            return target.set_text("", timeout=0) is not False and target.set_text(value, timeout=0) is not False

        if keys and sum(all(node.get(attrs[key]) == expected for key, expected in keys.items()) for node in screen.nodes) == 1:
            try:
                if replace(device(packageName=package, **keys)):
                    return True
            except Exception:
                pass
        try:
            LoginGuide.tap(device, field, LoginGuide.display_id(device, package))
            focused = device(packageName=package, focused=True, **keys)
            try:
                if replace(focused):
                    return True
            except Exception:
                pass
            if hasattr(device, "send_keys") and focused.exists(timeout=0):
                return device.send_keys(value, clear=True) is not False
        except Exception:
            pass
        return False

    def finish(self, status, reason=None):
        self.done = True
        self.status = status
        self.report(status=status, reason=reason, phase=self.phase)

    def bootstrap(self, hierarchy, device):
        """Begin only when an actual login form is visible."""
        if self.done:
            return False
        screen = LoginScreen(hierarchy, self.package)
        if not screen.is_login_page():
            return False
        self.login_page_seen = True
        self.phase = "fill_account"
        return self.advance(hierarchy, device)

    def note_ready(self):
        """The app is visible without a login form; skip after a short grace period."""
        if self.done or self.phase != "wait":
            return
        self.ready_ticks += 1
        if self.ready_ticks >= 5:
            self.finish("skipped", "未发现登录表单")

    def timeout_reason(self):
        return {
            "fill_account": "无法清空并填写账号输入框",
            "fill_password": "无法清空并填写密码输入框",
            "submit": "未能提交登录表单",
            "verify": "提交后未能确认登录结果",
        }.get(self.phase, "自动登录超时")

    def rearm(self, hierarchy):
        """Resume guiding if a credential form reappears inside the app."""
        if not self.done or self.status not in ("skipped", "submitted"):
            return False
        screen = LoginScreen(hierarchy, self.package)
        if not screen.is_login_page():
            return False
        self.done = False
        self.status = None
        self.phase = "fill_account"
        self.waits = 0
        self.verify_waits = 0
        self.ready_ticks = 0
        self.login_page_seen = True
        return True

    def advance(self, hierarchy, device):
        """Return True when an action was performed. Always bounded and safe."""
        if self.done:
            return False
        screen = LoginScreen(hierarchy, self.package)
        self.waits += 1
        if self.waits > 40:
            self.finish("failed", self.timeout_reason())
            return False

        if self.phase == "wait":
            if not screen.is_login_page():
                return False
            self.login_page_seen = True
            self.phase = "fill_account"
            return self.advance(hierarchy, device)

        if not screen.is_login_page():
            if self.phase == "verify" and screen.nodes:
                self.finish("submitted")
            return False

        if self.phase == "verify" and screen.errors:
            self.finish("failed", f"登录失败：{screen.errors[0][:80]}")
            return False

        if self.phase == "fill_account":
            if screen.account_fields:
                if not self.write(device, screen, screen.account_fields[0], self.username):
                    return False
                self.phase = "fill_password"
                return True
            # An in-app form may only ask for a password.
            self.phase = "fill_password"
            return self.advance(hierarchy, device)

        if self.phase == "fill_password":
            if screen.password_fields:
                if not self.write(device, screen, screen.password_fields[0], self.password):
                    return False
                self.phase = "submit"
                return True
            self.phase = "submit"
            return self.advance(hierarchy, device)

        if self.phase == "submit":
            # A soft keyboard can cover the login button; dismiss it without
            # using BACK, which would also background the app when no IME is up.
            try:
                if hasattr(device, "hide_keyboard"):
                    device.hide_keyboard()
            except Exception:
                pass
            self.click(device, screen, screen.login_buttons[0], LoginGuide.display_id(device, self.package))
            self.phase = "verify"
            return True

        if self.phase == "verify":
            self.verify_waits += 1
            if self.verify_waits >= 8:
                self.finish("failed", "提交后仍停留在登录页")
            return False
        return False
