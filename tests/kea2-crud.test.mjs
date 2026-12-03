import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const python = path.resolve('tools/kea2-runtime/python.exe');

test('guided CRUD submits a form, verifies persistence and scopes deletion to the marked record', { skip: !existsSync(python) }, () => {
  const result = execFileSync(python, ['-B', '-c', String.raw`
import sys
from xml.etree.ElementTree import Element, SubElement, tostring
sys.path.insert(0, "scripts")
from kea2_crud import CrudExplorer

package = "com.example.notes"
verified = []
crud = CrudExplorer(package, "123456789-abcd", verified.append)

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

device = Device()

def node(parent, x, text="", widget="TextView", resource="", **attributes):
    return SubElement(parent, "node", {"package": package, "text": text, "class": "android.widget." + widget,
        "bounds": f"[{x},0][{x + 10},10]", "resource-id": resource, **attributes})

def button(parent, x, text, resource="", **attributes):
    return node(parent, x, text, "Button", resource, clickable="true", **attributes)

def listing(value=None, owned=True, dialog=False):
    root = Element("hierarchy")
    view = node(root, 0, widget="LinearLayout")
    button(view, 10, "＋ 新建记录")
    items = node(view, 0, widget="LinearLayout", resource="com.example.notes:id/item_list", scrollable="true")
    for index, title in enumerate(["Existing", value] if value else ["Existing"]):
        row = node(items, 0, widget="LinearLayout")
        node(row, 0, title)
        if index == 0 or owned:
            button(row, 30 + index * 40, "编辑")
            button(row, 40 + index * 40, "删除")
    if dialog:
        modal = node(view, 0, widget="LinearLayout", resource="com.example.notes:id/delete_dialog")
        node(modal, 0, "确定删除“" + value + "”吗？")
        button(modal, 100, "取消")
        button(modal, 120, "确定")
    return root

def editor(value=""):
    root = Element("hierarchy")
    node(root, 0, value, "EditText", "com.example.notes:id/title")
    button(root, 20, "确定")
    return root

def advance(root):
    return crud.advance(crud.screen(tostring(root)), device)

assert advance(listing()) and device.actions[-1] == ("click", 15)
assert advance(editor()) and device.actions[-1] == ("text", crud.marker)
assert advance(editor(crud.marker)) and device.actions[-1] == ("click", 25)
assert advance(editor(crud.marker)) and verified == [] and len(device.actions) == 3
assert advance(listing(crud.marker)) and verified == ["create", "save"]
assert advance(listing(crud.marker)) and device.actions[-1] == ("click", 75)
assert advance(editor(crud.marker)) and device.actions[-1] == ("text", crud.edited)
assert advance(editor(crud.edited)) and device.actions[-1] == ("click", 25)
assert advance(listing(crud.edited)) and verified == ["create", "save", "edit"]
assert advance(listing(crud.edited, owned=False)) and device.actions[-1] == ("click", 25)
assert advance(listing(crud.edited)) and device.actions[-1] == ("click", 85)
assert advance(listing(crud.edited, dialog=True)) and device.actions[-1] == ("click", 125)
assert advance(listing()) and verified == ["create", "save", "edit"]
assert advance(listing()) and verified == ["create", "save", "edit", "delete"]
assert not advance(listing()) and len(device.actions) == 8
print("verified CRUD")
`], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.match(result, /verified CRUD/);
});

test('CRUD saves and confirms even when fields do not echo typed values and dialogs are custom views', { skip: !existsSync(python) }, () => {
  const result = execFileSync(python, ['-B', '-c', String.raw`
import sys
from xml.etree.ElementTree import Element, SubElement, tostring
sys.path.insert(0, "scripts")
from kea2_crud import CrudExplorer, Screen

package = "com.example.custom"
verified = []
crud = CrudExplorer(package, "123456789-abcd", verified.append)

class Device:
    def __init__(self):
        self.actions = []
        self.echo = False
    def click(self, x, y):
        self.actions.append(("click", x))
    def __call__(self, **selector):
        return self
    def set_text(self, value, timeout):
        self.actions.append(("text", value))
        self.echo = True

device = Device()

def node(parent, x, text="", widget="TextView", resource="", **attributes):
    return SubElement(parent, "node", {"package": package, "text": text, "class": "android.widget." + widget,
        "bounds": f"[{x},0][{x + 10},10]", "resource-id": resource, **attributes})

def button(parent, x, text, resource="", **attributes):
    return node(parent, x, text, "Button", resource, clickable="true", **attributes)

def listing(value=None, dialog=False):
    root = Element("hierarchy")
    view = node(root, 0, widget="LinearLayout")
    button(view, 10, "新增")
    items = node(view, 0, widget="LinearLayout", resource="app:id/item_list", scrollable="true")
    row = node(items, 0, widget="LinearLayout")
    node(row, 0, value or "Existing")
    button(row, 30, "编辑"); button(row, 40, "删除")
    if dialog:
        modal = node(view, 0, widget="LinearLayout", resource="app:id/confirm_panel")
        node(modal, 0, "确定要删除这条记录吗？")
        button(modal, 100, "取消"); button(modal, 120, "确定")
    return root

# A form whose field never echoes the typed value back into the accessibility tree.
def form(value=""):
    root = Element("hierarchy")
    node(root, 0, value, "EditText", "app:id/name", hint="名称")
    button(root, 20, "保存")
    return root

def advance(root):
    return crud.advance(crud.screen(tostring(root)), device)

# Create: writes once, then must tap save despite no read-back.
assert advance(listing()) and device.actions[-1] == ("click", 15)
assert advance(form()) and device.actions[-1] == ("text", crud.marker)
assert advance(form()) and device.actions[-1] == ("click", 25), "must tap save without value read-back"
assert advance(listing(crud.marker)) and verified == ["create", "save"]
# Edit form also lacks read-back; it must still reach save.
assert advance(listing(crud.marker)) and device.actions[-1] == ("click", 35)
assert advance(form(crud.marker)) and device.actions[-1] == ("text", crud.edited)
assert advance(form(crud.marker)) and device.actions[-1] == ("click", 25), "edit must tap save without read-back"
assert advance(listing(crud.edited)) and verified == ["create", "save", "edit"]
# Deletion: custom confirm panel with a natural-language prompt.
assert advance(listing(crud.edited)) and device.actions[-1] == ("click", 45)
assert advance(listing(crud.edited, dialog=True)) and device.actions[-1] == ("click", 125), "custom confirm prompt must be recognised"
print("CRUD robust")
`], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.match(result, /CRUD robust/);
});
