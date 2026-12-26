import 'dart:async';
import 'dart:developer' show Service, registerExtension;
import 'dart:isolate' show Isolate;

import 'package:flutter/foundation.dart';
// Apps can still use the SDK TextField even when material_ui is installed.
// ignore: deprecated_member_use
import 'package:flutter/material.dart' as sdk show TextField;
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart' show RootIsolateToken;
import 'package:flutter/widgets.dart';
import 'package:material_ui/material_ui.dart' as material show TextField;

import 'src/eval_bridge.dart';
import 'src/generated_protocol.dart' as wire;
import 'src/widget_sources.dart';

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
    registerExtension(wire.flutterEvalExtension, MobileUseEvalBridge.evaluate);
    await bindSnapshotChannel();
  }

  @visibleForTesting
  static Future<void> bindSnapshotChannel() {
    final binding = WidgetsBinding.instance;
    return wire.bindSnapshotChannel(
      (usePoints, flat) async {
        if (binding.hasScheduledFrame) await binding.endOfFrame;
        return _capture(usePoints: usePoints, flat: flat);
      },
      evalResolve: (params) => MobileUseEvalBridge.resolve(
        params,
        lookupElement: (id) => _elements[id]?.target,
      ),
      evalRelease: (params) async => MobileUseEvalBridge.release(params),
      evalClose: (params) async => MobileUseEvalBridge.close(params),
    );
  }
}

typedef _Node = wire.FlutterSnapshotNode;

(String?, String?) _fieldData(Widget widget) {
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

final _elementIds = Expando<int>();
final _elements = <int, WeakReference<Element>>{};
int _nextElementId = 1;

int _register(Element element) {
  final id = _nextElementId++;
  _elements[id] = WeakReference(element);
  return id;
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

void _readSemantics(_Node node, SemanticsData data) {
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

int? _platformViewId(RenderObject? renderObject) => switch (renderObject) {
  RenderAndroidView() => renderObject.controller.viewId,
  RenderUiKitView() => renderObject.viewController.id,
  _ => null,
};

wire.FlutterSnapshot _capture({required bool usePoints, required bool flat}) {
  final binding = WidgetsBinding.instance;
  final view = binding.platformDispatcher.views.single;
  final scale = view.devicePixelRatio;
  final unitScale = usePoints ? 1.0 : scale;
  wire.Rect encodeRect(Rect rect) => wire.Rect(
    x: rect.left * unitScale,
    y: rect.top * unitScale,
    width: rect.width * unitScale,
    height: rect.height * unitScale,
  );

  final roots = <_Node>[];
  final elementIds = <int>{};
  final widgetSources = WidgetSources();
  final boxes = <RenderObject, _Node>{};
  final absorbers = <RenderObject, List<(RenderAbsorbPointer, _Node)>>{};
  final sources = <SemanticsNode>{};
  final owners = <_Node>{};
  final checks = <(RenderBox, _Node, Rect)>[];
  final surfaces = <Rect>{};
  var hasMounts = false;
  final visibleById = <Rect>[Rect.zero];
  var contents = 0;
  bool visit(Element e, _Node? parent, Rect clip, bool hidden, _Node? control) {
    if (!elementIds.add(_elementIds[e] ??= _register(e))) {
      throw StateError('Duplicate Flutter element');
    }
    final w = e.widget;
    final r = e is RenderObjectElement ? e.renderObject : null;
    if (w is Offstage && w.offstage) hidden = true;
    if (w is Opacity && w.opacity == 0) hidden = true;
    if (r is RenderBox &&
        r.attached &&
        r.hasSize &&
        (r is RenderAbstractViewport || r is RenderClipRect)) {
      var localClip = Offset.zero & r.size;
      if (r is RenderClipRect && r.clipper != null) {
        localClip = localClip.intersect(r.clipper!.getClip(r.size));
      }
      clip = localClip.isEmpty
          ? Rect.zero
          : clip.intersect(
              MatrixUtils.transformRect(r.getTransformTo(null), localClip),
            );
    }
    final box = e.findRenderObject();
    final laidOut = box is RenderBox && box.attached && box.hasSize;
    final transformed = laidOut && !box.size.isEmpty
        ? MatrixUtils.transformRect(
            box.getTransformTo(null),
            Offset.zero & box.size,
          )
        : Rect.zero;
    final rect = transformed.isFinite ? transformed : Rect.zero;
    final visible = rect.intersect(clip);
    final name = w.runtimeType.toString();
    final local = widgetSources.add(w, name);
    final platformViewId = _platformViewId(r);
    final (value, hint) = _fieldData(w);
    final node = _Node(
      id: visibleById.length,
      simpleName: name,
      className: 'flutter.$name',
      origin: 'flutter',
      testId: w.key is ValueKey<String> && local
          ? (w.key as ValueKey<String>).value
          : null,
      value: value,
      text: w is Text ? w.data ?? w.textSpan?.toPlainText() : null,
      hint: hint,
      flutter: wire.FlutterNodeInfo(
        local: local ? true : null,
        platformViewId: platformViewId,
        clipRect:
            platformViewId != null ||
                (laidOut && !visible.isEmpty && visible != rect)
            ? encodeRect(clip.isEmpty ? Rect.zero : clip)
            : null,
        noBox: !laidOut ? true : null,
      ),
      bounds: encodeRect(rect),
      actions: [],
      state: wire.NodeState(enabled: true),
      parentId: flat ? parent?.id : null,
      children: flat ? null : [],
    );
    if (hidden) {
      node.visibility = wire.NodeVisibilityHidden();
    } else if (laidOut && !rect.isEmpty && visible.isEmpty) {
      node.visibility = wire.NodeVisibilityOffscreen(
        direction: rect.bottom <= clip.top
            ? wire.OffscreenDirection.above
            : rect.top >= clip.bottom
            ? wire.OffscreenDirection.below
            : rect.right <= clip.left
            ? wire.OffscreenDirection.left
            : wire.OffscreenDirection.right,
      );
    }
    visibleById.add(visible);
    if (flat || parent == null) {
      roots.add(node);
    } else {
      parent.children!.add(node);
    }
    final semantics = r?.debugSemantics;
    final separate =
        semantics != null &&
        sources.add(semantics) &&
        !semantics.isMergedIntoParent;
    final data = separate ? semantics.getSemanticsData() : null;
    final barrier =
        box is RenderBlockSemantics && box.blocking && w is StatelessWidget;
    if (local ||
        barrier ||
        control == null ||
        data?.flagsCollection.scopesRoute == true) {
      control = node;
    }
    if (data != null &&
        owners.contains(control) &&
        (data.hasAction(SemanticsAction.tap) ||
            data.hasAction(SemanticsAction.longPress) ||
            data.hasAction(SemanticsAction.setText) ||
            data.scrollPosition != null ||
            data.flagsCollection.isTextField ||
            _ControlFlags(data).checkable)) {
      // Independent boundaries can share a single local wrapper.
      control = node;
    }
    final target = control;
    if (data != null) {
      owners.add(target);
      _readSemantics(target, data);
    }
    if (r is RenderSemanticsAnnotations) {
      final props = r.properties;
      final label = props.label;
      if (local && label != null) node.label = label;
      final enabled = props.enabled;
      if (hidden && enabled != null) {
        target.state.enabled = enabled;
      }
    }
    if (r is RenderEditable) {
      final state = target.state;
      final actions = target.actions;
      state.focused = r.hasFocus;
      if (r.readOnly || !state.enabled) {
        actions.remove(wire.NodeActionKind.setText);
      } else if (!actions.contains(wire.NodeActionKind.setText)) {
        actions.add(wire.NodeActionKind.setText);
      }
    }

    if (r is RenderAbsorbPointer && r.absorbing && r.parent != null) {
      (absorbers[r.parent!] ??= []).add((r, target));
    }
    if (r is RenderPointerListener || r is RenderSemanticsGestureHandler) {
      boxes[r!] = target;
    }
    if (laidOut && (local || barrier)) {
      boxes[box] = node;
    }
    if (!visible.isEmpty &&
        (r is RenderPointerListener ||
            r is RenderAbsorbPointer && r.absorbing ||
            local && r is RenderBox)) {
      surfaces.add(visible);
    }
    final beforeChildren = contents;
    var localChild = false;
    e.visitChildren((child) {
      localChild |= visit(child, node, clip, hidden, target);
    });
    if (separate) {
      // A viewport may expose scrolling on a synthetic node with no Element.
      semantics.visitChildren((child) {
        if (!sources.contains(child) &&
            !child.isMergedIntoParent &&
            child.scrollPosition != null) {
          _readSemantics(target, child.getSemanticsData());
        }
        return true;
      });
    }
    final interactive =
        node.actions.isNotEmpty ||
        node.state.enabled == false ||
        node.state.checked != null;
    if (laidOut &&
        (interactive || platformViewId != null) &&
        !hidden &&
        !visible.isEmpty) {
      checks.add((box, node, visible));
      hasMounts |= platformViewId != null;
    }
    if (interactive || w is Text) contents++;
    if (local &&
        localChild &&
        contents - beforeChildren > 1 &&
        (w is StatelessWidget || w is StatefulWidget) &&
        w is! Text &&
        !interactive) {
      node.role = 'group';
    }
    return local;
  }

  final sourceTable = widgetSources.collect(() {
    visit(
      binding.rootElement!,
      null,
      Offset.zero & (view.physicalSize / scale),
      false,
      null,
    );
    return elementIds.length;
  });
  (_Node, bool)? blockerAt(RenderBox box, Offset point, HitTestResult hit) {
    if (hit.path.any((entry) => entry.target == box)) return null;
    final ancestors = <RenderObject>{};
    for (var p = box.parent; p != null; p = p.parent) {
      ancestors.add(p);
    }
    _Node? blocker;
    var inferred = false;
    for (final entry in hit.path) {
      final object = entry.target;
      // An absorbing render object returns true without adding a hit entry.
      final candidates = absorbers[object];
      if (entry == hit.path.first && candidates != null) {
        for (final (absorber, owner) in candidates.reversed) {
          if (!absorber.hasSize ||
              !absorber.size.contains(absorber.globalToLocal(point))) {
            continue;
          }
          blocker = owner;
          inferred = true;
          break;
        }
      }
      if (inferred || ancestors.contains(object)) break;
      // A translucent listener can join the path without stopping the hit.
      if (object is RenderProxyBoxWithHitTestBehavior &&
          object.behavior == HitTestBehavior.translucent &&
          entry is BoxHitTestEntry &&
          !object.hitTest(BoxHitTestResult(), position: entry.localPosition)) {
        continue;
      }
      final other = boxes[object];
      if (other == null) continue;
      if (object is RenderPointerListener ||
          object is RenderSemanticsGestureHandler) {
        blocker = other;
        break;
      }
      blocker ??= other;
    }
    return blocker == null ? null : (blocker, inferred);
  }

  final hits = <Offset, HitTestResult>{};
  HitTestResult hitAt(Offset point) {
    final cached = hits[point];
    if (cached != null) return cached;
    final hit = HitTestResult();
    binding.hitTestInView(hit, point, view.viewId);
    if (hasMounts) hits[point] = hit;
    return hit;
  }

  Set<int> mountBlockers(RenderBox box, Rect mount) {
    final ids = <int>{};
    final seen = <Rect>{};
    final pending = <Rect>[];
    void add(Rect area) {
      if (!area.isEmpty && seen.add(area)) pending.add(area);
    }

    add(mount);
    for (final surface in surfaces) {
      if (mount.overlaps(surface)) add(mount.intersect(surface));
    }
    for (var i = 0; i < pending.length; i++) {
      final area = pending[i];
      final point = area.center;
      final hit = blockerAt(box, point, hitAt(point));
      if (hit == null) continue;
      final id = hit.$1.id;
      ids.add(id);

      // A narrower blocker can hide the center of another touch surface.
      final cut = area.intersect(visibleById[id]);
      if (cut.isEmpty || cut == area) continue;
      add(Rect.fromLTRB(area.left, area.top, area.right, cut.top));
      add(Rect.fromLTRB(area.left, cut.bottom, area.right, area.bottom));
      add(Rect.fromLTRB(area.left, cut.top, cut.left, cut.bottom));
      add(Rect.fromLTRB(cut.right, cut.top, area.right, cut.bottom));
    }
    return ids;
  }

  for (final (box, node, rect) in checks) {
    final center = rect.center;
    final result = blockerAt(box, center, hitAt(center));
    if (node.flutter.platformViewId != null) {
      final ids = mountBlockers(box, rect)..remove(node.id);
      if (ids.isNotEmpty)
        node.touch = wire.TouchGeometry(blockerIds: ids.toList());
    }
    if (result == null) continue;
    final (blocker, inferred) = result;
    if (identical(blocker, node)) continue;
    node.visibility = wire.NodeVisibilityBlocked(
      byId: blocker.id,
      byName: blocker.simpleName,
      inferred: inferred,
    );
  }
  // An Element missing from this traversal may still be mounted.
  _elements.removeWhere((_, ref) => ref.target?.mounted != true);
  return wire.FlutterSnapshot(
    nodes: roots,
    elements: wire.FlutterElementTable(
      isolateId: Service.getIsolateId(Isolate.current)!,
      viewId: view.viewId,
      byNode: elementIds.toList(),
      retained: _elements.keys.where((id) => !elementIds.contains(id)).toList(),
    ),
    sources: sourceTable,
  );
}
