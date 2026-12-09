"""Guide Fastbot through one CRUD flow using the active Android accessibility tree."""

import re
import secrets
import string
from datetime import datetime
import xml.etree.ElementTree as ET


def marker_value():
    """Unique, traceable input: AT + YYYYMMDDHHMMSS + 5 random digits."""
    stamp = datetime.now().strftime("%Y%m%d%H%M%S")
    suffix = "".join(secrets.choice(string.digits) for _ in range(5))
    return "AT" + stamp + suffix


def identifier(node):
    value = node.get("resource-id", "").rsplit("/", 1)[-1]
    return re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", value).replace("_", " ").lower()


def label(value):
    return value.lower().strip(" +＋:：…!.")


# Safety guard: only block clearly destructive/credential actions, not merely
# labels that mention them (e.g. "新建支付单" must still be creatable).
SENSITIVE = re.compile(
    r"^(?:登出|退出登录|注销登录|清空|重置|清空全部|全部删除|删除全部|立即支付|确认支付|立即购买|立即转账)"
    r"$|^(?:delete all|clear all|sign out|log out|log off|reset all|pay now|checkout now)$"
)
# Button words are matched as a contained token so suffixes like "确定删除" or
# "保存并退出" are recognised. Negations are rejected before action matching.
NEGATIVE = re.compile(r"^(?:取消|撤销|返回|关闭|放弃|稍后|不保存|不许|否)|^(?:cancel|dismiss|back|close|no|never|later)\b")
ACTIONS = {
    "create": re.compile(r"^(?:新建|新增|添加|创建|发布|发表|添加新|写|撰写)[\u4e00-\u9fff]{0,10}$|^(?:add|new|create|post|compose|write)(?: [a-z]+){0,3}$|^plus$"),
    "save": re.compile(r"^(?:保存|提交|完成|保存并[\u4e00-\u9fff]{1,8}|提交后[\u4e00-\u9fff]{1,8})|^(?:save|submit|done|apply)(?: [a-z]+){0,3}$"),
    "confirm": re.compile(r"^(?:确定|确认|好的|确定[\u4e00-\u9fff]{0,8}|确认[\u4e00-\u9fff]{0,8})|^(?:ok|okay|confirm|yes|sure|done)(?:[ ,.!][a-z ]{0,8})?$"),
    "edit": re.compile(r"^(?:编辑|修改|更改|修订)[\u4e00-\u9fff]{0,8}$|^(?:edit|modify|change|update)(?: [a-z]+){0,3}$"),
    "delete": re.compile(r"^(?:删除|移除|删掉|去除)[\u4e00-\u9fff]{0,8}$|^(?:delete|remove)(?: [a-z]+){0,3}$"),
}
ACTION_IDS = {
    "create": {"add", "new", "create", "post", "compose", "plus"},
    "save": {"save", "submit", "done", "apply", "confirm"},
    "confirm": {"confirm", "ok", "yes", "positive", "button1"},
    "edit": {"edit", "modify", "change", "update"},
    "delete": {"delete", "remove"},
}
FIELD_EXCLUSIONS = re.compile(
    r"密码|验证码|账号|账户|邮箱|电话|金额|价格|搜索|日期|时间|"
    r"\b(password|pin|otp|user ?name|email|phone|amount|price|search|date|time|number|url)\b"
)


def bounds(node):
    coords = tuple(map(int, re.findall(r"-?\d+", node.get("bounds", ""))))
    if len(coords) == 4 and 0 <= coords[0] < coords[2] and 0 <= coords[1] < coords[3]:
        return coords
    return None


def is_field(node):
    return node.get("class", "").endswith("EditText") or node.get("editable") == "true"


def matches(node, action):
    text = node.get("text", "")
    description = re.split(r"[:：]", node.get("content-desc", ""), maxsplit=1)[0]
    name = identifier(node)
    values = tuple(label(value) for value in (text, description) if value)
    if any(SENSITIVE.fullmatch(value) for value in values):
        return False
    if any(NEGATIVE.match(value) for value in values):
        return False
    if action == "create" and any(value.strip() in ("+", "＋", "plus") for value in (text, description, name)):
        return True
    if any(ACTIONS[action].fullmatch(value) for value in values):
        return True
    # Icon-only buttons often carry the semantic action in a descriptive id.
    return bool(ACTION_IDS[action].intersection(name.split()))


def has_value(node, value):
    if node.get("text", "").strip() == value:
        return True
    return bool(re.search(r"(?<![A-Za-z0-9])" + re.escape(value) + r"(?![A-Za-z0-9])", node.get("content-desc", "")))


class Screen:
    def __init__(self, hierarchy, package):
        try:
            root = ET.fromstring(hierarchy or "<hierarchy/>")
        except (ET.ParseError, TypeError, ValueError):
            root = ET.Element("hierarchy")
        self.nodes = [node for node in root.iter("node")
                      if node.get("package") == package and node.get("visible-to-user") != "false" and bounds(node)]
        self.parents = {child: parent for parent in self.nodes for child in parent}
        self.fields = [node for node in self.nodes if is_field(node)]
        self.eligible_fields = [node for node in self.fields if node.get("enabled") != "false" and
                                not FIELD_EXCLUSIONS.search(identifier(node) + " " + node.get("hint", "") + " " + node.get("text", ""))]
        permission = any("permissioncontroller" in node.get("package", "") for node in root.iter("node"))
        # A password box alone is not a reason to stop (e.g. a profile form with a
        # "new password" field). Only a real login screen — password input plus a
        # login/submit action — should suspend CRUD guidance.
        password_field = any(node.get("password") == "true" for node in self.fields)
        login_action = any(re.search(r"登录|登陆|登入|sign in|log in|login|signin", label(value), re.I)
                           for node in self.nodes if not is_field(node)
                           for value in (node.get("text", ""), node.get("content-desc", ""), identifier(node)))
        self.blocked = permission or (password_field and login_action)

    def ancestors(self, node):
        while node is not None:
            yield node
            node = self.parents.get(node)

    def controls(self, action, scope=None):
        choices = []
        for node in self.nodes:
            if is_field(node) or not matches(node, action):
                continue
            if scope is not None and scope not in self.ancestors(node):
                continue
            target = next((parent for parent in self.ancestors(node) if parent.get("clickable") == "true"), None)
            if target is not None and target.get("enabled") != "false" and (scope is None or scope in self.ancestors(target)):
                if all(target is not previous for previous in choices):
                    choices.append(target)
        return choices

    def record(self, value):
        return next((node for node in self.nodes if not is_field(node) and node.get("class", "") != "android.widget.Toast"
                     and (node.get("text", "").strip() == value or node.get("content-desc", "").strip() == value)), None)

    def record_button(self, action, value, opened_details=False):
        record = self.record(value)
        if record is None:
            return None
        choices = self.controls(action)
        exact = [node for node in choices if has_value(node, value)]
        if len(exact) == 1:
            return exact[0]
        if opened_details and len(choices) == 1 and not self.list_key() and not self.eligible_fields:
            return choices[0]
        # Find actions in the same row/card. Never widen to the whole list or window.
        for ancestor in self.ancestors(self.parents.get(record)):
            resource = identifier(ancestor)
            if (ancestor.get("scrollable") == "true" or re.search(r"\b(list|recycler|scroll|root|screen)\b", resource)
                    or self.parents.get(ancestor) is None or self.controls("create", ancestor)):
                break
            own = self.controls(action, ancestor)
            edits = self.controls("edit", ancestor)
            deletes = self.controls("delete", ancestor)
            if len(own) == 1 and len(edits) == 1 and len(deletes) == 1:
                return own[0]
        return None

    def record_link(self, value):
        record = self.record(value)
        if record is None:
            return None
        for ancestor in self.ancestors(record):
            if ancestor.get("scrollable") == "true" or self.controls("create", ancestor):
                return None
            if ancestor.get("clickable") == "true":
                return record
        return None

    def dialog_button(self, actions, record_value=None):
        # A confirmation may be a standard AlertDialog or a custom in-app view.
        # Recognise both by either dialog markers or confirmation wording nearby.
        confirmation_words = re.compile(
            r"确认|确定|是否|删除|移除|保存|提交|放弃|warning|sure|confirm|delete|remove|save|submit|discard", re.I)
        for action in actions:
            for button in self.controls(action):
                for parent in self.ancestors(button):
                    # Never treat a button inside a scrollable list/window as a
                    # dialog confirmation: those are ordinary record actions.
                    if parent.get("scrollable") == "true" or re.search(r"\b(list|recycler)\b", identifier(parent)):
                        break
                    android_button = button.get("resource-id", "") == "android:id/button1"
                    dialog = re.search(r"dialog|parentpanel|alert|modal|popup|sheet", identifier(parent).replace(" ", ""))
                    prompt = " ".join(node.get("text", "").strip().lower() for node in parent.iter("node") if node is not button)
                    if not dialog and not android_button and not confirmation_words.search(prompt):
                        continue
                    if record_value:
                        # Accept the marked record itself, a generic deletion prompt,
                        # or any confirmation wording (e.g. "确定要删除这条记录吗？").
                        if not (record_value.lower() in prompt or confirmation_words.search(prompt)):
                            continue
                    elif not dialog and not android_button and not confirmation_words.search(prompt):
                        continue
                    return button
        return None

    def list_key(self):
        creates = self.controls("create")
        if not creates:
            return None
        return tuple((node.get("resource-id"), node.get("text"), node.get("content-desc")) for node in creates)

    def form_title(self, action):
        return next((node.get("text") for node in self.nodes if not is_field(node)
                     and node.get("clickable") != "true" and ACTIONS[action].fullmatch(label(node.get("text", "")))), None)

    def empty_create_form(self):
        title = self.form_title("create")
        if self.eligible_fields and title and all(
            not (text := field.get("text", "").strip()) or text == field.get("hint", "").strip()
            or re.match(r"^(?:例如[：:]|请输入|enter |type )", text, re.I) for field in self.eligible_fields
        ):
            return (title, tuple(field.get("resource-id") for field in self.eligible_fields))
        return None


class CrudExplorer:
    def __init__(self, package, session_id, publish, report=None):
        self.package = package
        self.report = report if report is not None else (lambda **detail: None)
        self.marker = marker_value()
        self.edited = marker_value()
        while self.edited == self.marker:
            self.edited = marker_value()
        self.publish = publish
        self.phase = "seek"
        self.attempted = {}
        self.waits = 0
        self.list_key = None
        self.confirmed = False
        self.scrolled = False
        self.opened_details = False
        self.form_title = None
        self.missing = False
        self.failure = None
        self.stalled = 0
        self.attempt_key = None
        self.written = set()

    def move(self, phase):
        self.phase = phase
        self.waits = 0
        self.confirmed = False
        self.scrolled = False
        self.opened_details = False
        self.form_title = None
        self.written = set()

    def wait(self, reason=None):
        self.waits += 1
        if self.waits <= 12:
            return True
        self.failure = reason or self.phase
        # A stalled attempt should not end all guidance: go back to seek and try
        # a different entry. Only give up after exhausting a few entries.
        self.stalled += 1
        if self.phase == "create_form":
            # A form we never saved can be retried without duplicate-record risk.
            self.attempted.pop(self.attempt_key, None)
        if self.stalled >= 4 or self.phase in ("delete_result", "create_saved", "edit_saved"):
            self.report(phase=self.phase, reason=self.failure, stalled=self.stalled)
            self.move("done")
        else:
            self.move("seek")
        return False

    @staticmethod
    def display_id(device, package):
        """MuMu may run the app on a secondary display; find its display id."""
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
    def write(device, screen, field, value):
        keys = {name: field.get(attr) for name, attr in
                (("resourceId", "resource-id"), ("className", "class"), ("text", "text"), ("description", "content-desc"))
                if field.get(attr)}
        attrs = {"resourceId": "resource-id", "className": "class", "text": "text", "description": "content-desc"}
        package = screen.nodes[0].get("package")
        # Prefer an exact selector when the field can be uniquely identified.
        if keys and sum(all(node.get(attrs[key]) == expected for key, expected in keys.items()) for node in screen.nodes) == 1:
            try:
                device(packageName=package, **keys).set_text(value, timeout=0)
                return True
            except Exception:
                # The text attribute is volatile: a hint echoed into text or a
                # value typed by an earlier step breaks the exact selector.
                relaxed = {key: expected for key, expected in keys.items() if key != "text"}
                if relaxed:
                    try:
                        device(packageName=package, **relaxed).set_text(value, timeout=0)
                        return True
                    except Exception:
                        pass
        # Fallback: focus by coordinates, then type into the focused field. This
        # covers apps whose EditTexts share an empty resource-id / class.
        try:
            CrudExplorer.tap(device, field, CrudExplorer.display_id(device, package))
            if hasattr(device, "send_keys"):
                device.send_keys(value)
            else:
                device(packageName=package, focused="true").set_text(value, timeout=0)
            return True
        except Exception:
            return False

    def screen(self, hierarchy):
        return Screen(hierarchy, self.package)

    def can_start(self, screen):
        key = screen.empty_create_form() if screen.eligible_fields else screen.list_key()
        if screen.blocked or not key or len(self.attempted) >= 3:
            return False
        return self.attempted.get(key, 0) < 2

    def advance(self, screen, device):
        if screen.blocked:
            return self.wait() if self.phase != "seek" else False
        if self.phase == "seek":
            if not self.can_start(screen):
                return False
            form = screen.empty_create_form()
            self.list_key = None if form else screen.list_key()
            self.attempt_key = form or self.list_key
            self.attempted[self.attempt_key] = self.attempted.get(self.attempt_key, 0) + 1
            if not form:
                self.tap(device, screen.controls("create")[0])
            self.move("create_form")
            if form:
                return self.advance(screen, device)
            return True

        if self.phase in ("create_form", "edit_form"):
            creating = self.phase == "create_form"
            value = self.marker if creating else self.edited
            title = screen.form_title("create" if creating else "edit")
            has_marker = any(has_value(field, value) for field in screen.fields)
            eligible = screen.eligible_fields if creating else [
                field for field in screen.eligible_fields if has_value(field, self.marker)]
            if not creating and not eligible:
                # The editor may not echo back the previously typed marker; use the
                # writable fields on the edit form rather than abandoning the flow.
                eligible = screen.eligible_fields
            # Some apps never expose typed text in the accessibility tree. Trust a
            # confirmed successful write instead of insisting on a read-back.
            written_all = bool(eligible) and len(self.written) >= len(eligible)
            if has_marker or written_all or (self.scrolled and title and title == self.form_title):
                controls = screen.controls("save") or screen.controls("confirm")
                if controls:
                    self.tap(device, controls[0])
                    self.move("create_saved" if creating else "edit_saved")
                    return True
                if not self.scrolled:
                    scroll = next((node for node in screen.nodes if node.get("scrollable") == "true"), None)
                    if scroll is not None:
                        left, top, right, bottom = bounds(scroll)
                        x = (left + right) // 2
                        device.swipe(x, (top + 4 * bottom) // 5, x, (4 * top + bottom) // 5, 0.35)
                        self.scrolled = True
                        self.form_title = title
                        return True
            else:
                for field in eligible:
                    key = (field.get("resource-id"), field.get("bounds"), field.get("hint"))
                    if key in self.written:
                        continue
                    if self.write(device, screen, field, value):
                        self.written.add(key)
                        return True
                if self.written and eligible:
                    # All writable fields were attempted; try the save action even
                    # though the tree did not echo the values back.
                    controls = screen.controls("save") or screen.controls("confirm")
                    if controls:
                        self.tap(device, controls[0])
                        self.move("create_saved" if creating else "edit_saved")
                        return True
            return self.wait()

        if self.phase in ("create_saved", "edit_saved"):
            creating = self.phase == "create_saved"
            value = self.marker if creating else self.edited
            has_marker_field = any(has_value(field, value) for field in screen.fields)
            if (screen.record(value) is not None and not has_marker_field
                    and (screen.list_key() or screen.record_button("edit", value, opened_details=True))):
                self.list_key = screen.list_key() or self.list_key
                for step in (("create", "save") if creating else ("edit",)):
                    self.publish(step)
                self.move("open_edit" if creating else "open_delete")
                return True
            confirmation = None if self.confirmed or has_marker_field else screen.dialog_button(("save", "confirm"))
            if confirmation is not None:
                self.tap(device, confirmation)
                self.confirmed = True
                return True
            return self.wait()

        if self.phase in ("open_edit", "open_delete"):
            editing = self.phase == "open_edit"
            value = self.marker if editing else self.edited
            button = screen.record_button("edit" if editing else "delete", value, self.opened_details)
            if button is None and not screen.list_key() and screen.record_button("edit", value, opened_details=True):
                button = screen.record_button("edit" if editing else "delete", value, opened_details=True)
            if button is not None:
                self.tap(device, button)
                self.move("edit_form" if editing else "delete_result")
                return True
            link = None if self.opened_details else screen.record_link(value)
            if link is not None:
                self.tap(device, link)
                self.opened_details = True
                return True
            return self.wait()

        if self.phase == "delete_result":
            confirmation = None if self.confirmed else screen.dialog_button(("delete", "confirm"), self.edited)
            if confirmation is not None:
                self.tap(device, confirmation)
                self.confirmed = True
                return True
            missing = self.list_key is not None and screen.list_key() == self.list_key and screen.record(self.edited) is None
            if missing and self.missing:
                self.publish("delete")
                self.move("done")
                return True
            self.missing = missing
            return self.wait()
        return False
