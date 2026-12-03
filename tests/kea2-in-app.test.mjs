import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const python = path.resolve('tools/kea2-runtime/python.exe');
const bridge = path.resolve('scripts/kea2-bridge.py');

const harness = String.raw`
import importlib.util
import sys

spec = importlib.util.spec_from_file_location("kea2_bridge", sys.argv[1])
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)

APP_FOCUS = "mCurrentFocus=Window{123 u0 com.example.app/.MainActivity}"
APP_FOCUSED = "mFocusedApp=ActivityRecord{789 u0 com.example.app/.MainActivity}"
SHADE_FOCUS = "mCurrentFocus=Window{456 u0 com.android.systemui/com.android.systemui.statusbar.phone.StatusBar}"
LAUNCHER_FOCUS = "mCurrentFocus=Window{999 u0 com.android.launcher3/.Launcher}"
LAUNCHER_FOCUSED = "mFocusedApp=ActivityRecord{999 u0 com.android.launcher3/.Launcher}"

class Device:
    def __init__(self, focus=APP_FOCUS, focused=APP_FOCUSED, airplane=0, recover=True, activities="", stack_moves_to=None):
        self.focus_line = focus
        self.focused_line = focused
        self.airplane = airplane
        self.recover = recover
        self.activities = activities
        self.stack_moves_to = stack_moves_to
        self.commands = []

    def shell(self, command, timeout=5):
        self.commands.append(command)
        if command.startswith("dumpsys activity activities"):
            return self.activities
        if command.startswith("am display move-stack"):
            self.activities = self.stack_moves_to or self.activities
            return ""
        if command.startswith("dumpsys window"):
            return self.focus_line + "\n" + self.focused_line
        if command == "settings get global airplane_mode_on":
            return str(self.airplane)
        if command == "cmd connectivity airplane-mode disable":
            self.airplane = 0
            return ""
        if command == "cmd statusbar collapse":
            self.focus_line = LAUNCHER_FOCUS
            self.focused_line = LAUNCHER_FOCUSED
            return ""
        if command.startswith("cmd package resolve-activity"):
            return "priority=0 preferredOrder=0\ncom.example.app/.MainActivity" if self.recover else ""
        if command.startswith("am start") or command.startswith("monkey -p"):
            if self.recover:
                self.focus_line = APP_FOCUS
                self.focused_line = APP_FOCUSED
            return ""
        return ""

def guard_for(device):
    events = []
    guard = bridge.InAppGuard("com.example.app", device.shell, lambda **details: events.append(details), lambda _: None)
    return guard, events

def run_case(mode):
    if mode == "restore":
        device = Device(focus=SHADE_FOCUS, focused="mFocusedApp=null", airplane=1)
        guard, events = guard_for(device)
        assert guard.restore() is True
        assert "cmd statusbar collapse" in device.commands
        assert "cmd connectivity airplane-mode disable" in device.commands
        assert any(command.startswith("am start -n com.example.app/.MainActivity") for command in device.commands)
        assert [event["inAppGuard"] for event in events] == ["airplane", "shade", "outside"]
        assert [event["guardCount"] for event in events] == [1, 2, 3]
        blocked = guard.block_widgets({"block_widgets": ["//node[@text='保存']"], "steps_count": 4})
        assert ".//node[@package='com.android.systemui']" in blocked["block_widgets"]
        assert blocked["block_widgets"][0] == "//node[@text='保存']"
        assert blocked["steps_count"] == 4
        print("in-app restore verified")
    elif mode == "stable":
        device = Device()
        guard, events = guard_for(device)
        assert guard.restore() is True
        assert events == []
        assert not any(command.startswith("am start") for command in device.commands)
        assert not any("statusbar collapse" in command for command in device.commands)
        print("in-app steady verified")
    elif mode == "multidisplay":
        device = Device(focus="mCurrentFocus=null\nmCurrentFocus=Window{eea3fd u0 com.example.app/.MainActivity}",
                        focused="mFocusedApp=null\n" + APP_FOCUSED)
        guard, events = guard_for(device)
        assert guard.restore() is True
        assert events == []
        assert not any(command.startswith("am start") or command.startswith("monkey -p") for command in device.commands)
        print("in-app multidisplay verified")
    elif mode == "display_primary":
        # App task already owns display 0: no migration needed.
        activities = ("Display: mDisplayId=0 (organized)\n"
                      "      mPreferredTopFocusableRootTask=Task{a1 #32 com.example.app}\n"
                      "      topResumedActivity=ActivityRecord{aa u0 com.example.app/.MainActivity t32}")
        device = Device(activities=activities)
        guard, events = guard_for(device)
        assert guard.ensure_primary_display() is False
        assert not any("move-stack" in command for command in device.commands)
        print("primary display verified")
    elif mode == "display_secondary":
        # App task on display 25, launcher on display 0: migrate app task to 0.
        before = ("Display: mDisplayId=0 (organized)\n"
                  "      mPreferredTopFocusableRootTask=Task{bb #1 com.android.launcher3}\n"
                  "      topResumedActivity=ActivityRecord{bb u0 app.lawnchair/.LawnchairLauncher t1}\n"
                  "  Display: mDisplayId=25 (organized)\n"
                  "      mPreferredTopFocusableRootTask=Task{a1 #32 com.example.app}\n"
                  "      topResumedActivity=ActivityRecord{aa u0 com.example.app/.MainActivity t32}")
        after = ("Display: mDisplayId=0 (organized)\n"
                 "      mPreferredTopFocusableRootTask=Task{a1 #32 com.example.app}\n"
                 "      topResumedActivity=ActivityRecord{aa u0 com.example.app/.MainWindow t32}")
        device = Device(activities=before, stack_moves_to=after)
        guard, events = guard_for(device)
        assert guard.ensure_primary_display() is True
        moves = [command for command in device.commands if "move-stack" in command]
        assert moves == ["am display move-stack 32 0"]
        assert any(event.get("inAppGuard") == "primaryDisplay" for event in events)
        print("secondary display migration verified")
    elif mode == "display_no_task":
        device = Device(activities="Display: mDisplayId=0 (organized)\n      mPreferredTopFocusableRootTask=Task{bb #1 com.android.launcher3}")
        guard, events = guard_for(device)
        assert guard.ensure_primary_display() is False
        assert any(event.get("inAppGuard") == "primaryDisplayNoTask" for event in events)
        print("no-task display verified")
    else:
        device = Device(focus=LAUNCHER_FOCUS, focused=LAUNCHER_FOCUSED, recover=False)
        guard, events = guard_for(device)
        assert guard.restore() is False
        assert events[-1]["inAppGuard"] == "outside_failed"
        print("in-app failure verified")

run_case(sys.argv[2])
`;

function runPython(mode) {
  return execFileSync(python, ['-B', '-c', harness, bridge, mode], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
}

test('探索约束会收起快捷设置、关闭飞行模式并返回被测应用', { skip: !existsSync(python) }, () => {
  assert.match(runPython('restore'), /in-app restore verified/);
});

test('应用已在前台时探索约束不产生额外操作', { skip: !existsSync(python) }, () => {
  assert.match(runPython('stable'), /in-app steady verified/);
});

test('无法返回被测应用时明确记录失败', { skip: !existsSync(python) }, () => {
  assert.match(runPython('failure'), /in-app failure verified/);
});

test('应用已在主屏时不迁移 task', { skip: !existsSync(python) }, () => {
  assert.match(runPython('display_primary'), /primary display verified/);
});

test('应用在副屏时迁移 task 到主屏', { skip: !existsSync(python) }, () => {
  assert.match(runPython('display_secondary'), /secondary display migration verified/);
});

test('找不到被测 task 时不迁移', { skip: !existsSync(python) }, () => {
  assert.match(runPython('display_no_task'), /no-task display verified/);
});
