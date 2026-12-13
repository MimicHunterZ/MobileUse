import 'dart:async';
import 'dart:convert';
import 'dart:ui' show CheckedState;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';

const _channel = OptionalMethodChannel('io.github.mimichunterz.mobileuse/tree');

abstract final class MobileUseFlutter {
  static bool _registered = false;

  static void registerWith() {
    if (!kDebugMode || RootIsolateToken.instance == null || _registered) return;
    _registered = true;
    unawaited(_install());
  }

  static Future<void> _install() async {
    // The registrant runs before main. Only the host can choose the binding and Zone.
    var delay = 16;
    while (BindingBase.debugBindingType() == null) {
      await Future<void>.delayed(Duration(milliseconds: delay));
      if (delay < 1024) delay *= 2;
    }
    final binding = WidgetsBinding.instance;
    binding.ensureSemantics();
    await binding.endOfFrame;
    await binding.waitUntilFirstFrameRasterized;
    _channel.setMethodCallHandler((call) async {
      if (call.method != 'snapshot') throw MissingPluginException();
      return jsonEncode(_capture());
    });
    await _channel.invokeMethod<void>('ready');
  }
}

typedef _Node = Map<String, dynamic>;

void _readSemantics(_Node node, SemanticsData data) {
  final state = node['state'] as Map<String, dynamic>;
  final flags = data.flagsCollection;
  final enabled = flags.isEnabled.toBoolOrNull();
  final checked = switch (flags.isChecked) {
    CheckedState.isTrue => true,
    CheckedState.isFalse => false,
    CheckedState.none => flags.isToggled.toBoolOrNull(),
    CheckedState.mixed => null,
  };
  final selected = flags.isSelected.toBoolOrNull();
  final focused = flags.isFocused.toBoolOrNull();
  if (enabled != null) state['enabled'] = enabled;
  if (checked != null) state['checked'] = checked;
  if (selected != null) state['selected'] = selected;
  if (focused != null) state['focused'] = focused;
  if (flags.isSlider && data.value.isNotEmpty) node['value'] = data.value;
  final scroll =
      data.hasAction(SemanticsAction.scrollUp) ||
      data.hasAction(SemanticsAction.scrollDown) ||
      data.hasAction(SemanticsAction.scrollLeft) ||
      data.hasAction(SemanticsAction.scrollRight) ||
      data.hasAction(SemanticsAction.scrollToOffset);
  if (scroll || data.scrollPosition != null) state['scrollable'] = true;
  final actions = node['actions'] as List<String>;
  if (!state['enabled']) {
    actions.clear();
    return;
  }
  void add(String name) {
    if (!actions.contains(name)) actions.add(name);
  }

  if (data.hasAction(SemanticsAction.tap)) add('click');
  if (data.hasAction(SemanticsAction.longPress)) add('longClick');
  if (!flags.isReadOnly &&
      (flags.isTextField || data.hasAction(SemanticsAction.setText))) {
    add('setText');
  }
  if (scroll) add('scroll');
}

List<_Node> _capture() {
  final binding = WidgetsBinding.instance;
  final view = binding.platformDispatcher.views.single;
  final scale = view.devicePixelRatio;
  final roots = <_Node>[];
  final boxes = <RenderObject, _Node>{};
  final sources = <SemanticsNode>{};
  final checks = <(RenderBox, _Node, Rect)>[];
  var id = 0;
  var contents = 0;
  void visit(
    Element e,
    List<_Node> out,
    Rect clip,
    bool hidden,
    _Node? control,
  ) {
    final w = e.widget;
    final r = e is RenderObjectElement ? e.renderObject : null;
    if (w is Offstage && w.offstage) hidden = true;
    if (w is Opacity && w.opacity == 0) hidden = true;
    if (r is RenderBox &&
        r.hasSize &&
        (r is RenderAbstractViewport || w is ClipRect)) {
      clip = clip.intersect(
        MatrixUtils.transformRect(r.getTransformTo(null), Offset.zero & r.size),
      );
    }
    final box = e.findRenderObject();
    final laidOut = box is RenderBox && box.hasSize;
    final transformed = laidOut
        ? MatrixUtils.transformRect(
            box.getTransformTo(null),
            Offset.zero & box.size,
          )
        : Rect.zero;
    final rect = transformed.isFinite ? transformed : Rect.zero;
    final local = debugIsWidgetLocalCreation(w);
    final gesture = w is GestureDetector && w.onTap != null;
    final visible = rect.intersect(clip);
    final independent =
        local || control == null || control['state']['scrollable'] == true;
    final ownsAction =
        independent &&
        (w is ButtonStyleButton ||
            w is FloatingActionButton ||
            w is Switch ||
            w is IconButton ||
            w is Checkbox ||
            w is TextField ||
            w is ListView ||
            gesture);
    final name = w.runtimeType.toString();
    final node = <String, dynamic>{
      'id': ++id,
      'simpleName': name,
      'className': 'flutter.$name',
      'origin': 'flutter',
      if (w.key is ValueKey<String> && local)
        'testId': (w.key as ValueKey<String>).value,
      if (w is TextField && !w.obscureText && w.controller != null)
        'value': w.controller!.text,
      if (w is Text) 'text': w.data ?? w.textSpan?.toPlainText(),
      if (w is TextField && w.decoration?.hintText != null)
        'hint': w.decoration!.hintText,
      'ext': {
        if (local) 'local': true,
        if (r is RenderAndroidView) 'platformViewId': r.controller.viewId,
        if (!laidOut) 'noBox': true,
      },
      'bounds': {
        'x': (rect.left * scale).round(),
        'y': (rect.top * scale).round(),
        'width': (rect.width * scale).round(),
        'height': (rect.height * scale).round(),
      },
      'actions': <String>[],
      'state': <String, dynamic>{'enabled': true},
      if (hidden)
        'visibility': {'kind': 'hidden'}
      else if (laidOut && !rect.isEmpty && visible.isEmpty)
        'visibility': {
          'kind': 'offscreen',
          'direction': rect.bottom <= clip.top
              ? 'above'
              : rect.top >= clip.bottom
              ? 'below'
              : rect.right <= clip.left
              ? 'left'
              : 'right',
        },
      'children': <_Node>[],
    };
    out.add(node);
    out = node['children'];
    if (laidOut &&
        (w is ModalBarrier || w is AlertDialog || w is BottomSheet)) {
      boxes[box] = node;
    }
    if (ownsAction) {
      control = node;
      if (gesture) node['actions'].add('click');
      if (laidOut && w is! ListView) {
        boxes[box] = node;
        if (!hidden && !visible.isEmpty) checks.add((box, node, visible));
      }
    }
    final semantics = r?.debugSemantics;
    if (semantics != null) sources.add(semantics);
    if (control != null && semantics != null && !semantics.isMergedIntoParent) {
      _readSemantics(control, semantics.getSemanticsData());
    }
    if (control != null && r is RenderEditable) {
      final state = control['state'];
      final actions = control['actions'] as List<String>;
      state['focused'] = r.hasFocus;
      if (r.readOnly || !state['enabled']) {
        actions.remove('setText');
      } else if (!actions.contains('setText')) {
        actions.add('setText');
      }
    }
    final beforeChildren = contents;
    if ((w is Text && control == null) || ownsAction) contents++;
    var localChild = false;
    e.visitChildren((child) {
      localChild |= debugIsWidgetLocalCreation(child.widget);
      visit(child, out, clip, hidden, control);
    });
    if (control != null && semantics != null && !semantics.isMergedIntoParent) {
      // A viewport may expose scrolling on a synthetic node with no Element.
      semantics.visitChildren((child) {
        if (!sources.contains(child) &&
            !child.isMergedIntoParent &&
            child.scrollPosition != null) {
          _readSemantics(control!, child.getSemanticsData());
        }
        return true;
      });
    }
    if (local &&
        localChild &&
        contents - beforeChildren > 1 &&
        (w is StatelessWidget || w is StatefulWidget) &&
        w is! Text &&
        !identical(control, node)) {
      node['role'] = 'group';
    }
  }

  visit(
    binding.rootElement!,
    roots,
    Offset.zero & (view.physicalSize / scale),
    false,
    null,
  );
  for (final (box, node, rect) in checks) {
    final hit = HitTestResult();
    binding.hitTestInView(hit, rect.center, view.viewId);
    if (hit.path.any((entry) => entry.target == box)) continue;
    for (final entry in hit.path) {
      final other = boxes[entry.target];
      if (other == null || other == node) {
        continue;
      }
      node['visibility'] = {
        'kind': 'blocked',
        'byId': other['id'],
        'byName': other['simpleName'],
        'inferred': false,
      };
      break;
    }
  }
  return roots;
}
