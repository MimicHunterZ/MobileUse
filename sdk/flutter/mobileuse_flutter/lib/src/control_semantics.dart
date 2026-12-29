// Apps can still use the SDK TextField even when material_ui is installed.
// ignore: deprecated_member_use
import 'package:flutter/material.dart' as sdk show TextField;
import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';
import 'package:material_ui/material_ui.dart' as material show TextField;

import 'generated_protocol.dart' as wire;

(String?, String?) fieldData(Widget widget) {
  String? visibleText(bool obscure, TextEditingController? controller) =>
      obscure ? null : controller?.text;

  if (widget is sdk.TextField) {
    return (
      visibleText(widget.obscureText, widget.controller),
      widget.decoration?.hintText,
    );
  }
  if (widget is material.TextField) {
    return (
      visibleText(widget.obscureText, widget.controller),
      widget.decoration?.hintText,
    );
  }
  return (null, null);
}

// Flutter 3.35 exposes separate presence and value booleans. Later SDKs
// use enums. Both encode the same information in the public flag mask.
extension type _ControlFlags._(int _bits) {
  // ignore: deprecated_member_use
  _ControlFlags(SemanticsData data) : this._(data.flags);

  bool _has(SemanticsFlag flag) => _bits & flag.index != 0;
  bool? _read(SemanticsFlag present, SemanticsFlag value) =>
      _has(present) ? _has(value) : null;

  bool get checkable =>
      _has(SemanticsFlag.hasCheckedState) ||
      _has(SemanticsFlag.hasToggledState);
  bool? get enabled =>
      _read(SemanticsFlag.hasEnabledState, SemanticsFlag.isEnabled);
  bool? get checked => _has(SemanticsFlag.isCheckStateMixed)
      ? null
      : _read(SemanticsFlag.hasCheckedState, SemanticsFlag.isChecked) ??
            _read(SemanticsFlag.hasToggledState, SemanticsFlag.isToggled);
  bool? get selected =>
      _read(SemanticsFlag.hasSelectedState, SemanticsFlag.isSelected);
  bool? get focused =>
      _read(SemanticsFlag.isFocusable, SemanticsFlag.isFocused);
}

void applySemantics(wire.FlutterSnapshotNode node, SemanticsData data) {
  final state = node.state;
  final flags = data.flagsCollection;
  final control = _ControlFlags(data);
  final enabled = control.enabled;
  final checked = control.checked;
  final selected = control.selected;
  final focused = control.focused;
  if (enabled != null) state.enabled = enabled;
  if (checked != null) state.checked = checked;
  if (selected != null) state.selected = selected;
  if (focused != null) state.focused = focused;
  if (flags.isSlider && data.value.isNotEmpty) node.value = data.value;
  final scroll =
      data.hasAction(SemanticsAction.scrollUp) ||
      data.hasAction(SemanticsAction.scrollDown) ||
      data.hasAction(SemanticsAction.scrollLeft) ||
      data.hasAction(SemanticsAction.scrollRight) ||
      data.hasAction(SemanticsAction.scrollToOffset);
  if (scroll || data.scrollPosition != null) state.scrollable = true;
  final actions = node.actions;
  if (!state.enabled) {
    actions.clear();
    return;
  }
  void add(wire.NodeActionKind name) {
    if (!actions.contains(name)) actions.add(name);
  }

  if (data.hasAction(SemanticsAction.tap)) add(wire.NodeActionKind.click);
  if (data.hasAction(SemanticsAction.longPress))
    add(wire.NodeActionKind.longClick);
  if (!flags.isReadOnly &&
      (flags.isTextField || data.hasAction(SemanticsAction.setText))) {
    add(wire.NodeActionKind.setText);
  }
  if (scroll) add(wire.NodeActionKind.scroll);
}

bool ownsControl(SemanticsData data) =>
    data.hasAction(SemanticsAction.tap) ||
    data.hasAction(SemanticsAction.longPress) ||
    data.hasAction(SemanticsAction.setText) ||
    data.scrollPosition != null ||
    data.flagsCollection.isTextField ||
    _ControlFlags(data).checkable;

void applyEditor(
  wire.FlutterSnapshotNode target, {
  required bool focused,
  required bool readOnly,
}) {
  final state = target.state;
  final actions = target.actions;
  state.focused = focused;
  if (readOnly || !state.enabled) {
    actions.remove(wire.NodeActionKind.setText);
  } else if (!actions.contains(wire.NodeActionKind.setText)) {
    actions.add(wire.NodeActionKind.setText);
  }
}
