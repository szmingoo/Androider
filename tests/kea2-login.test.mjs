import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const python = path.resolve('tools/kea2-runtime/python.exe');

test('login guide skips a logged-in app on startup and logs in before exploration', { skip: !existsSync(python) }, () => {
  const result = execFileSync(python, ['-B', '-c', String.raw`
import sys
from xml.etree.ElementTree import Element, SubElement, tostring
sys.path.insert(0, "scripts")
from kea2_login import LoginGuide

package = "com.example.app"
reports = []

class Device:
    def __init__(self):
        self.actions = []
    def click(self, x, y):
        self.actions.append(("click", x))
    def __call__(self, **selector):
        assert selector["packageName"] == package
        return self
    def set_text(self, value, timeout):
        self.actions.append(("text", value))
    def click(self, timeout=None):
        self.actions.append(("click", "selector"))

device = Device()

def node(parent, x, widget="TextView", resource="", **attributes):
    return SubElement(parent, "node", {"package": package, "class": "android.widget." + widget,
        "bounds": f"[{x},0][{x + 10},10]", "resource-id": resource, **attributes})

def login_page(account="", password_text=""):
    root = Element("hierarchy")
    node(root, 10, "EditText", "com.example.app:id/username", hint="账号", text=account, editable="true")
    node(root, 20, "EditText", "com.example.app:id/password", hint="密码", text=password_text, password="true", editable="true")
    node(root, 30, "Button", "com.example.app:id/login", text="登录", clickable="true")
    return root

def home():
    root = Element("hierarchy")
    node(root, 10, "TextView", "com.example.app:id/title", text="首页")
    return root

skipped = LoginGuide(package, "tester", "secret123", lambda **d: reports.append(d))
assert skipped.bootstrap(tostring(home()), device) is False
assert not skipped.done
for _ in range(5):
    skipped.note_ready()
assert skipped.done and skipped.status == "skipped" and not skipped.login_page_seen
assert device.actions == []

guide = LoginGuide(package, "tester", "secret123", lambda **d: reports.append(d))
def advance(root):
    return guide.advance(tostring(root), device)

assert guide.bootstrap(tostring(login_page()), device) and device.actions[-1] == ("text", "tester")
assert advance(login_page("tester")) and device.actions[-1] == ("text", "secret123")
assert advance(login_page("tester")) and device.actions[-1] == ("click", "selector")
assert advance(home()) is False
assert guide.done and guide.status == "submitted" and reports[-1]["status"] == "submitted"
assert device.actions == [("text", ""), ("text", "tester"), ("text", ""), ("text", "secret123"), ("click", "selector")]

failed = LoginGuide(package, "tester", "secret123", lambda **d: reports.append(d))
failed.finish("failed", "登录未完成")
assert failed.done and failed.status == "failed"

def outside():
    root = Element("hierarchy")
    SubElement(root, "node", {"package": "com.android.launcher", "class": "android.widget.TextView",
        "bounds": "[0,0][10,10]", "text": "桌面"})
    return root

device.actions = []
waiting = LoginGuide(package, "tester", "secret123", lambda **d: reports.append(d))
assert waiting.bootstrap(tostring(outside()), device) is False
assert not waiting.done and waiting.status is None and device.actions == []

stuck = LoginGuide(package, "tester", "secret123", lambda **d: reports.append(d))
stuck.bootstrap(tostring(login_page()), device)
stuck.phase = "verify"
for _ in range(10):
    stuck.advance(tostring(login_page("tester")), device)
assert stuck.done and stuck.status == "failed" and "仍停留在登录页" in reports[-1]["reason"]

switching = LoginGuide(package, "tester", "secret123", lambda **d: reports.append(d))
switching.bootstrap(tostring(login_page()), device)
switching.advance(tostring(login_page("tester")), device)
switching.advance(tostring(login_page("tester")), device)
assert switching.phase == "verify"
assert switching.advance(tostring(outside()), device) is False and not switching.done
assert switching.advance(tostring(home()), device) is False and switching.status == "submitted"

timed_out = LoginGuide(package, "tester", "secret123", lambda **d: reports.append(d))
timed_out.bootstrap(tostring(login_page()), device)
timed_out.waits = 41
assert timed_out.advance(tostring(login_page("tester")), device) is False
assert timed_out.done and timed_out.status == "failed" and "填写密码输入框" in reports[-1]["reason"]

def prefilled():
    root = Element("hierarchy")
    node(root, 10, "EditText", "com.example.app:id/username", hint="账号", text="tester", editable="true")
    node(root, 20, "EditText", "com.example.app:id/password", hint="密码", text="secret123", password="true", editable="true")
    node(root, 30, "Button", "com.example.app:id/login", text="登录", clickable="true")
    return root

device.actions = []
ready = LoginGuide(package, "tester", "secret123", lambda **d: reports.append(d))
assert ready.bootstrap(tostring(prefilled()), device)
assert ready.phase == "fill_password" and device.actions == [("text", ""), ("text", "tester")]
assert ready.advance(tostring(login_page("tester", "••••••")), device)
assert ready.phase == "submit" and device.actions[-2:] == [("text", ""), ("text", "secret123")]

def login_error():
    root = login_page("tester")
    node(root, 40, "TextView", "com.example.app:id/login_error", text="账号或密码错误")
    return root

err = LoginGuide(package, "tester", "secret123", lambda **d: reports.append(d))
assert err.bootstrap(tostring(login_error()), device)
err.phase = "verify"
assert err.advance(tostring(login_error()), device) is False
assert err.done and err.status == "failed" and "账号或密码错误" in reports[-1]["reason"]
print("login guide ok")
`], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.match(result, /login guide ok/);
});

test('credential forms inside the app accept submit/enter actions and single fields', { skip: !existsSync(python) }, () => {
  const result = execFileSync(python, ['-B', '-c', String.raw`
import sys
from xml.etree.ElementTree import Element, SubElement, tostring
sys.path.insert(0, "scripts")
from kea2_login import LoginGuide, LoginScreen

package = "com.example.app"
reports = []

class Device:
    def __init__(self):
        self.actions = []
    def click(self, x=None, y=None, timeout=None):
        self.actions.append(("click", (x, y) if y is not None else "selector"))
    def __call__(self, **selector):
        assert selector["packageName"] == package
        return self
    def set_text(self, value, timeout=None):
        self.actions.append(("text", value))

device = Device()

def node(parent, x, widget, resource, **attributes):
    return SubElement(parent, "node", {"package": package, "class": "android.widget." + widget,
        "bounds": f"[{x},0][{x + 10},10]", "resource-id": resource, **attributes})

def home():
    root = Element("hierarchy")
    node(root, 10, "TextView", "com.example.app:id/title", text="首页")
    return root

def form(button_text="提交", button_id="com.example.app:id/action", password_only=False):
    root = Element("hierarchy")
    if not password_only:
        node(root, 10, "EditText", "com.example.app:id/account", hint="账号", text="tester", editable="true")
    node(root, 20, "EditText", "com.example.app:id/pwd", hint="密码", password="true", editable="true")
    node(root, 30, "Button", button_id, text=button_text, clickable="true")
    return root

def login(root):
    guide = LoginGuide(package, "tester", "secret123", lambda **d: reports.append(d))
    guide.bootstrap(tostring(root), device)
    for _ in range(6):
        if guide.done or guide.phase == "verify":
            break
        guide.advance(tostring(root), device)
    if not guide.done:
        guide.advance(tostring(home()), device)
    return guide

for text in ("提交", "进入", "确定", "继续", "submit", "enter"):
    device.actions = []
    guide = login(form(button_text=text))
    assert guide.done and guide.status == "submitted", text
    assert ("text", "secret123") in device.actions, text
    assert ("click", "selector") in device.actions, text

device.actions = []
by_id = login(form(button_text="", button_id="com.example.app:id/btn_enter"))
assert by_id.done and by_id.status == "submitted" and ("text", "secret123") in device.actions

device.actions = []
password_only = login(form(button_text="进入", password_only=True))
assert password_only.done and password_only.status == "submitted"
assert device.actions == [("text", ""), ("text", "secret123"), ("click", "selector")]

for text in ("取消登录", "返回", "忘记密码"):
    assert not LoginScreen(tostring(form(button_text=text)), package).is_login_page()

skipped = LoginGuide(package, "tester", "secret123", lambda **d: reports.append(d))
skipped.bootstrap(tostring(home()), device)
for _ in range(5):
    skipped.note_ready()
assert skipped.done and skipped.status == "skipped"
assert skipped.rearm(tostring(home())) is False
assert skipped.rearm(tostring(form(button_text="提交"))) is True
assert not skipped.done and skipped.phase == "fill_account" and skipped.login_page_seen
assert skipped.advance(tostring(form(button_text="提交")), device) is True
assert skipped.phase == "fill_password" and device.actions[-2:] == [("text", ""), ("text", "tester")]
assert skipped.advance(tostring(form(button_text="提交")), device) is True
assert skipped.phase == "submit" and ("text", "secret123") in device.actions

failed = LoginGuide(package, "tester", "secret123", lambda **d: reports.append(d))
failed.finish("failed", "登录未完成")
assert failed.rearm(tostring(form(button_text="提交"))) is False

class MultiDisplayDevice(Device):
    def __init__(self):
        super().__init__()
        self.shells = []
    def shell(self, command):
        self.shells.append(command)
        if command == "dumpsys window windows":
            return type("Response", (), {"output":
                "  Window #0 Window{abc u0 com.example.app/.MainActivity}:\n"
                "    mDisplayId=19 taskId=7\n", "exit_code": 0})()
        return type("Response", (), {"output": "", "exit_code": 0})()

display_device = MultiDisplayDevice()
assert LoginGuide.display_id(display_device, package) == 19
display_guide = LoginGuide(package, "tester", "secret123", lambda **d: reports.append(d))
display_root = form(button_text="提交")
display_guide.bootstrap(tostring(display_root), display_device)
display_guide.advance(tostring(display_root), display_device)
display_guide.advance(tostring(display_root), display_device)
assert display_guide.phase == "verify"
assert any(command.startswith("input -d 19 tap ") for command in display_device.shells)
print("in-app login ok")
`], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.match(result, /in-app login ok/);
});

test('broadened action matching handles suffixes, icon labels and avoids sensitive false-positives', { skip: !existsSync(python) }, () => {
  const result = execFileSync(python, ['-B', '-c', String.raw`
import sys
from xml.etree.ElementTree import Element, SubElement
sys.path.insert(0, "scripts")
from kea2_crud import matches

package = "com.example.app"

def node(resource="", text="", desc=""):
    return SubElement(Element("hierarchy"), "node", {"package": package,
        "class": "android.widget.Button", "resource-id": resource,
        "text": text, "content-desc": desc, "bounds": "[0,0][10,10]"})

assert matches(node(text="确定删除"), "confirm")
assert matches(node(text="保存并退出"), "save")
assert matches(node(text="发布"), "create")
assert matches(node(desc="add"), "create")
assert matches(node(resource="com.example.app:id/fab_edit"), "edit")
assert not matches(node(text="取消"), "confirm")
assert not matches(node(text="立即支付"), "confirm")
assert matches(node(text="新建支付单"), "create")
print("matching ok")
`], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.match(result, /matching ok/);
});
