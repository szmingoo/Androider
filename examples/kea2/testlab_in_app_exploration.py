"""计划测试台 1.0.3 的应用内探索规则，适用于 Androider 内置 Kea2 1.2.4。"""

import unittest
from time import sleep
from xml.etree import ElementTree

from kea2 import invariant
from kea2.fastbotManager import FastbotManager


PACKAGE = "com.androider.testlab"
TABS = {"计划": "nav_plan", "日记": "nav_diary", "我的": "nav_profile"}
ENTRIES = {
    "add_plan_button", "plan_edit", "plan_date", "add_diary_button", "diary_edit",
    "change_avatar_button", "change_password_button",
}


def package_id(name):
    return f"{PACKAGE}:id/{name}"


def end_exploration(reason):
    print(f"[应用内探索] {reason}", flush=True)
    raise KeyboardInterrupt


class InAppExplorer:
    def __init__(self, device):
        self.device = device
        self.attempted = set()
        self.visited_tabs = set()
        self.last_back = None

    def focused_window(self):
        return self.device.shell("dumpsys window | grep -m 1 mCurrentFocus", timeout=5).output

    def keep_app_in_front(self):
        focus = self.focused_window()
        if "NotificationShade" in focus or "com.android.systemui" in focus:
            self.device.shell("cmd statusbar collapse", timeout=5)
            # Window focus may return before the shade stops intercepting touches.
            sleep(0.5)
            focus = self.focused_window()
            print("[应用内探索] 已收起 Android 快捷设置。", flush=True)
        if f"{PACKAGE}/" not in focus:
            self.device.app_start(PACKAGE, wait=True)
            if f"{PACKAGE}/" not in self.focused_window():
                end_exploration("无法返回计划测试台，结束本轮。")

    def step(self, hierarchy):
        nodes = [node for node in ElementTree.fromstring(hierarchy).iter("node")
                 if node.get("package") == PACKAGE]
        visible = {node.get("resource-id"): node for node in nodes}
        if package_id("login_username") in visible or package_id("server_address") in visible:
            end_exploration("已到登录页，结束本轮。请先在模拟器里登录再启动探索。")

        title = visible.get(package_id("screen_title"))
        screen = title.get("text") if title is not None else ""
        dialog = any(node.get("resource-id", "").endswith(":id/alertTitle")
                     or node.get("class") == "android.widget.DatePicker" for node in nodes)
        if dialog:
            self.go_back((screen, "dialog"))
            return
        if not screen:
            end_exploration("当前窗口无法识别为应用内页面，结束本轮。")

        if screen in TABS:
            self.visited_tabs.add(screen)

        for node in nodes:
            resource = node.get("resource-id", "")
            name = resource.removeprefix(f"{PACKAGE}:id/")
            action = (screen, name)
            if name not in ENTRIES or node.get("enabled") != "true" or action in self.attempted:
                continue
            self.attempted.add(action)
            self.last_back = None
            self.device(resourceId=resource).click(timeout=4)
            print(f"[应用内探索] {screen} → {name}", flush=True)
            return

        scroll = next((node for node in nodes if node.get("scrollable") == "true"), None)
        if scroll is not None and (screen, "scroll") not in self.attempted:
            self.attempted.add((screen, "scroll"))
            self.last_back = None
            self.device(scrollable=True, packageName=PACKAGE).scroll.forward()
            return

        if screen not in TABS:
            self.go_back((screen, "page"))
            return

        for tab, resource in TABS.items():
            if tab not in self.visited_tabs and package_id(resource) in visible:
                self.visited_tabs.add(tab)
                self.last_back = None
                self.device(resourceId=package_id(resource)).click(timeout=4)
                print(f"[应用内探索] {screen} → {tab}", flush=True)
                return

        end_exploration("应用内可探索的入口已遍历，结束本轮。")

    def go_back(self, page):
        if page == self.last_back:
            end_exploration("返回后页面未变化，结束本轮。")
        self.last_back = page
        self.device.press("back")
        print("[应用内探索] 返回，继续检查其他入口。", flush=True)


class TestAppExploration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        explorer = InAppExplorer(cls.d)
        original_request = FastbotManager.request

        def controlled_request(manager, method, path, data=None, timeout=10):
            if path != "/stepMonkey":
                return original_request(manager, method, path, data, timeout)

            # Keep Kea2's normal step loop and replace the random event with one app action.
            explorer.keep_app_in_front()
            before = original_request(manager, "GET", "/dumpHierarchy", timeout=timeout)
            explorer.step(before.json()["result"])
            sleep(manager.options.throttle / 1000)
            return original_request(manager, "GET", "/dumpHierarchy", timeout=timeout)

        FastbotManager.request = controlled_request

    @invariant
    def test_stays_in_app(self):
        self.assertTrue(self.d(packageName=PACKAGE).exists, "探索步骤结束后目标 App 不在当前视图")
