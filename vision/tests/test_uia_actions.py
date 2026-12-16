"""P1b UIA semantic actions: worker dispatch + adapter pattern/value mapping."""

from __future__ import annotations

import types
import unittest

from vhcu_daemon.uia_worker import (
    PATTERN_ACTIONS,
    UiaAutomationAdapter,
    UiaElementStale,
    UiaFailed,
    UiaWorker,
)


class _Rect:
    def __init__(self, left, top, right, bottom):
        self.left = left
        self.top = top
        self.right = right
        self.bottom = bottom


class _InvokePattern:
    def __init__(self):
        self.calls = 0

    def Invoke(self):
        self.calls += 1
        return True


class _ValuePattern:
    def __init__(self, value="hello", read_only=False, *, password_probe=None):
        self._value = value
        self.IsReadOnly = read_only
        self.value_calls = 0
        self.set_calls = []
        self._password_probe = password_probe

    @property
    def Value(self):
        self.value_calls += 1
        return self._value

    @Value.setter
    def Value(self, value):
        self._value = value

    def SetValue(self, value):
        if self._password_probe is not None:
            self._password_probe()
        self.set_calls.append(value)
        self._value = value


class _SelectionItemPattern:
    def __init__(self):
        self.IsSelected = False
        self.calls = 0

    def Select(self):
        self.calls += 1
        self.IsSelected = True


class _TogglePattern:
    def __init__(self, state=1):
        self.ToggleState = state
        self.calls = 0

    def Toggle(self):
        self.calls += 1
        self.ToggleState = 0 if self.ToggleState == 1 else 1


class _ExpandCollapsePattern:
    def __init__(self, state=0):
        self.ExpandCollapseState = state
        self.expand_calls = 0
        self.collapse_calls = 0

    def Expand(self):
        self.expand_calls += 1
        self.ExpandCollapseState = 1

    def Collapse(self):
        self.collapse_calls += 1
        self.ExpandCollapseState = 0


class _Control:
    def __init__(self, name="", automation_id="", control_type=50000, class_name="Button",
                 bounds=(10, 10, 110, 40), *, password=False, children=None, patterns=None):
        self.Name = name
        self.AutomationId = automation_id
        self.ControlType = control_type
        self.ClassName = class_name
        self.BoundingRectangle = _Rect(*bounds)
        self.IsPassword = password
        self._children = list(children or [])
        self.patterns = dict(patterns or {})

    def GetChildren(self):
        return list(self._children)

    def GetPattern(self, pattern_id):
        return self.patterns.get(pattern_id)


_PATTERN_IDS = {
    "invoke": 10000,
    "value": 10002,
    "expand": 10005,
    "selection": 10010,
    "toggle": 10015,
}


def _auto(root):
    auto = types.ModuleType("uiautomation")
    auto.ControlTypeNames = {50000: "ButtonControl", 50004: "EditControl"}
    auto.PatternId = types.SimpleNamespace(
        InvokePattern=_PATTERN_IDS["invoke"],
        ValuePattern=_PATTERN_IDS["value"],
        TogglePattern=_PATTERN_IDS["toggle"],
        SelectionItemPattern=_PATTERN_IDS["selection"],
        ExpandCollapsePattern=_PATTERN_IDS["expand"],
    )
    auto.ControlFromHandle = lambda hwnd: root
    return auto


def _target(**overrides):
    target = {
        "name": "Prefs",
        "automation_id": "toggle1",
        "control_type": "Button",
        "bounds": {"x": 10, "y": 10, "width": 100, "height": 30},
        "is_password": False,
    }
    target.update(overrides)
    return target


def _rich_control(password=False):
    return _Control(
        "Prefs", "toggle1", patterns={
            _PATTERN_IDS["invoke"]: _InvokePattern(),
            _PATTERN_IDS["value"]: _ValuePattern("hello"),
            _PATTERN_IDS["selection"]: _SelectionItemPattern(),
            _PATTERN_IDS["toggle"]: _TogglePattern(1),
            _PATTERN_IDS["expand"]: _ExpandCollapsePattern(0),
        }, password=password,
    )


def _adapter(root):
    adapter = UiaAutomationAdapter()
    adapter._auto = _auto(root)  # bypass real uiautomation import; exercise adapter methods only
    return adapter


class _SemanticFakeAdapter:
    def __init__(self):
        self.calls = []
        self.initialized = False
        self.uninitialized = False

    def initialize(self):
        self.initialized = True

    def uninitialize(self):
        self.uninitialized = True

    def patterns(self, hwnd, target, options):
        self.calls.append(("patterns", hwnd, dict(target), dict(options or {})))
        return {"actions": [{"pattern": "Toggle.Toggle", "pattern_name": "Toggle", "supported": True}]}

    def perform(self, hwnd, target, options, pattern, argument=None):
        self.calls.append(("perform", hwnd, dict(target), pattern, argument))
        return {"performed": True, "pattern": pattern, "method": "uia.pattern"}

    def value(self, hwnd, target, options):
        self.calls.append(("value", hwnd, dict(target)))
        return {"readable": True, "value": None, "selected": None, "checked": True, "expanded": None}


class WorkerSemanticDispatchTest(unittest.TestCase):
    def test_worker_dispatches_patterns_perform_value_without_elapsed_ms(self):
        fake = _SemanticFakeAdapter()
        worker = UiaWorker(adapter_factory=lambda: fake)
        try:
            patterns = worker.patterns(7, {"name": "Prefs"}, {"max_depth": 2}, timeout_ms=1000)
            performed = worker.perform(7, {"name": "Prefs"}, "Toggle.Toggle", "ignored",
                                       options={"max_depth": 2}, timeout_ms=1000)
            value = worker.value(7, {"name": "Prefs"}, {"max_depth": 2}, timeout_ms=1000)
        finally:
            worker.close()
        self.assertEqual(patterns, {"actions": [{"pattern": "Toggle.Toggle", "pattern_name": "Toggle", "supported": True}]})
        self.assertEqual(performed, {"performed": True, "pattern": "Toggle.Toggle", "method": "uia.pattern"})
        self.assertEqual(value, {"readable": True, "value": None, "selected": None, "checked": True, "expanded": None})
        self.assertEqual([call[0] for call in fake.calls], ["patterns", "perform", "value"])
        self.assertEqual(fake.calls[1][3], "Toggle.Toggle")
        self.assertEqual(fake.calls[1][4], "ignored")
        self.assertTrue(fake.initialized and fake.uninitialized)

    def test_worker_rejects_invalid_semantic_requests(self):
        fake = _SemanticFakeAdapter()
        worker = UiaWorker(adapter_factory=lambda: fake)
        try:
            with self.assertRaises(UiaFailed):
                worker.perform(7, {"name": "Prefs"}, "   ")
            with self.assertRaises(UiaFailed):
                worker.patterns(7, "not-a-dict", {})
            with self.assertRaises(ValueError):
                worker.patterns(0, {"name": "Prefs"}, {})
            with self.assertRaises(ValueError):
                worker.value(7, {"name": "Prefs"}, {"unknown": True})
        finally:
            worker.close()
        self.assertEqual(fake.calls, [])


class AdapterPatternsTest(unittest.TestCase):
    def test_adapter_patterns_lists_available_actions_and_skips_password_value(self):
        normal = _rich_control()
        adapter = _adapter(normal)
        listed = adapter.patterns(1, _target(), {"max_depth": 2})
        self.assertEqual(
            [item["pattern"] for item in listed["actions"]],
            ["Invoke.Invoke", "Value.SetValue", "Toggle.Toggle", "SelectionItem.Select",
             "ExpandCollapse.Expand", "ExpandCollapse.Collapse"],
        )
        self.assertTrue(all(item["supported"] is True for item in listed["actions"]))

        password = _Control("Secret", "editPassword", control_type=50004, class_name="Edit",
                            password=True, patterns={_PATTERN_IDS["value"]: _ValuePattern("never")})
        adapter = _adapter(password)
        listed = adapter.patterns(1, _target(name="Secret", automation_id="editPassword", control_type="Edit"), {"max_depth": 2})
        self.assertEqual(listed, {"actions": []})

        # Stale token target: control disappeared from the window.
        missing_root = _Control("Window", bounds=(0, 0, 500, 500), children=[])
        adapter = _adapter(missing_root)
        with self.assertRaises(UiaElementStale):
            adapter.patterns(1, _target(), {"max_depth": 2})
        self.assertEqual(set(PATTERN_ACTIONS), {"Invoke.Invoke", "Value.SetValue", "SelectionItem.Select",
                                                "Toggle.Toggle", "ExpandCollapse.Expand", "ExpandCollapse.Collapse"})

    def test_adapter_perform_dispatches_each_whitelisted_action(self):
        control = _rich_control()
        adapter = _adapter(control)
        options = {"max_depth": 2}
        expected = {
            "Invoke.Invoke": control.patterns[_PATTERN_IDS["invoke"]],
            "Value.SetValue": control.patterns[_PATTERN_IDS["value"]],
            "SelectionItem.Select": control.patterns[_PATTERN_IDS["selection"]],
            "Toggle.Toggle": control.patterns[_PATTERN_IDS["toggle"]],
            "ExpandCollapse.Expand": control.patterns[_PATTERN_IDS["expand"]],
            "ExpandCollapse.Collapse": control.patterns[_PATTERN_IDS["expand"]],
        }
        for pattern in expected:
            argument = "new value" if pattern == "Value.SetValue" else None
            result = adapter.perform(1, _target(), options, pattern, argument)
            self.assertEqual(result, {"performed": True, "pattern": pattern, "method": "uia.pattern"})
        self.assertEqual(expected["Invoke.Invoke"].calls, 1)
        self.assertEqual(expected["Value.SetValue"].set_calls, ["new value"])
        self.assertEqual(expected["SelectionItem.Select"].IsSelected, True)
        self.assertEqual(expected["Toggle.Toggle"].ToggleState, 0)
        self.assertEqual(expected["ExpandCollapse.Expand"].expand_calls, 1)
        self.assertEqual(expected["ExpandCollapse.Expand"].collapse_calls, 1)

    def test_adapter_perform_rejects_unknown_unsupported_and_invalid_arguments(self):
        control = _rich_control()
        adapter = _adapter(control)
        options = {"max_depth": 2}
        with self.assertRaises(UiaFailed):
            adapter.perform(1, _target(), options, "Invoke.Nope", None)
        with self.assertRaises(UiaFailed):
            adapter.perform(1, _target(), options, "Value.SetValue", {"bad": True})
        with self.assertRaises(UiaFailed):
            adapter.perform(1, _target(), options, "Value.SetValue", None)
        read_only = _Control("RO", "ro1", patterns={_PATTERN_IDS["value"]: _ValuePattern("fixed", read_only=True)})
        adapter = _adapter(read_only)
        with self.assertRaises(UiaFailed):
            adapter.perform(1, _target(name="RO", automation_id="ro1"), options, "Value.SetValue", "new")
        no_toggle = _Control("Plain", "plain1", patterns={})
        adapter = _adapter(no_toggle)
        with self.assertRaises(UiaFailed):
            adapter.perform(1, _target(name="Plain", automation_id="plain1"), options, "Toggle.Toggle", None)
        password = _rich_control(password=True)
        adapter = _adapter(password)
        with self.assertRaises(UiaFailed):
            adapter.perform(1, _target(), options, "Value.SetValue", "secret")
        self.assertEqual(password.patterns[_PATTERN_IDS["value"]].set_calls, [])

    def test_adapter_value_reads_state_and_never_reads_password_value(self):
        control = _rich_control()
        control.patterns[_PATTERN_IDS["selection"]].IsSelected = True
        adapter = _adapter(control)
        state = adapter.value(1, _target(), {"max_depth": 2})
        self.assertEqual(state, {
            "readable": True,
            "value": "hello",
            "selected": True,
            "checked": True,
            "expanded": False,
        })
        control.patterns[_PATTERN_IDS["toggle"]].ToggleState = 2
        control.patterns[_PATTERN_IDS["expand"]].ExpandCollapseState = 1
        state = adapter.value(1, _target(), {"max_depth": 2})
        self.assertEqual(state["checked"], "mixed")
        self.assertEqual(state["expanded"], True)

        password_probes = []
        password_value = _ValuePattern("never", password_probe=lambda: password_probes.append("set"))
        password = _Control("Secret", "editPassword", control_type=50004, class_name="Edit",
                            password=True, patterns={_PATTERN_IDS["value"]: password_value})
        adapter = _adapter(password)
        state = adapter.value(
            1, _target(name="Secret", automation_id="editPassword", control_type="Edit", is_password=True),
            {"max_depth": 2},
        )
        self.assertEqual(state, {"readable": False, "value": None, "selected": None, "checked": None, "expanded": None})
        self.assertEqual(password_value.value_calls, 0)
        self.assertEqual(password_probes, [])


if __name__ == "__main__":
    unittest.main()
