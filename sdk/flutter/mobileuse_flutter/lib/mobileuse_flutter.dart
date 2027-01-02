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

final class _Control {
  _Control(this.node, this.visible);

  final _Node node;
  final Rect visible;
  bool hasSemantics = false;
}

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
  state.enabled = control.enabled ?? state.enabled;
  state.checked = control.checked ?? state.checked;
  state.selected = control.selected ?? state.selected;
  state.focused = control.focused ?? state.focused;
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

bool _isUnrendered(RenderObject? object) =>
    object == null ||
    !object.attached ||
    (object is RenderBox && !object.hasSize) ||
    (object is RenderSliver && object.geometry == null);

Rect _intersectClip(Rect clip, Matrix4 transform, Rect localClip) {
  if (localClip.isEmpty) return Rect.zero;
  final global = MatrixUtils.transformRect(transform, localClip);
  return global.isFinite ? clip.intersect(global) : clip;
}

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
  final boxes = <RenderObject, _Control>{};
  final absorbers = <RenderObject, List<(RenderAbsorbPointer, _Control)>>{};
  final sources = <SemanticsNode>{};
  final checks = <(RenderBox, _Node, Rect)>[];
  final surfaces = <Rect>{};
  Map<Offset, HitTestResult>? hits;
  void visit(
    Element e,
    _Node? parent,
    Rect clip,
    bool hidden,
    _Control? control,
  ) {
    if (!elementIds.add(_elementIds[e] ??= _register(e))) {
      throw StateError('Duplicate Flutter element');
    }
    final w = e.widget;
    final r = e is RenderObjectElement ? e.renderObject : null;
    final keptAlive = switch (r?.parentData) {
      SliverMultiBoxAdaptorParentData(keptAlive: true) => true,
      _ => false,
    };
    if (r is RenderOffstage && r.offstage ||
        r is RenderSliverOffstage && r.offstage ||
        r is RenderOpacity && r.opacity == 0 ||
        r is RenderSliverOpacity && r.opacity == 0 ||
        r is RenderAnimatedOpacity && r.opacity.value == 0 ||
        r is RenderSliverAnimatedOpacity && r.opacity.value == 0 ||
        (w is Visibility && !w.visible && w.maintainSize) ||
        (w is SliverVisibility && !w.visible && w.maintainSize) ||
        (r != null && _isUnrendered(r)) ||
        keptAlive) {
      hidden = true;
    }
    Matrix4? renderTransform;
    Matrix4 transformOf(RenderBox target) => identical(target, r)
        ? (renderTransform ??= target.getTransformTo(null))
        : target.getTransformTo(null);
    if (r is RenderBox &&
        r.attached &&
        r.hasSize &&
        (r is RenderAbstractViewport || r is RenderClipRect)) {
      var localClip = Offset.zero & r.size;
      if (r is RenderClipRect && r.clipper != null) {
        localClip = localClip.intersect(r.clipper!.getClip(r.size));
      }
      clip = _intersectClip(clip, transformOf(r), localClip);
    }
    final box = e.findRenderObject();
    final laidOut = box is RenderBox && box.attached && box.hasSize;
    final transformed = laidOut && !box.size.isEmpty
        ? MatrixUtils.transformRect(transformOf(box), Offset.zero & box.size)
        : Rect.zero;
    final rect = transformed.isFinite ? transformed : Rect.zero;
    final nodeHidden =
        hidden ||
        _isUnrendered(box) ||
        (laidOut && !box.size.isEmpty && rect.isEmpty);
    final visible = rect.intersect(clip);
    final name = w.runtimeType.toString();
    final local = widgetSources.add(w, name);
    final platformViewId = _platformViewId(r);
    final (value, hint) = _fieldData(w);
    final node = _Node(
      id: elementIds.length,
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
    if (nodeHidden) {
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
      control = _Control(node, visible);
    } else if (data != null &&
        control.hasSemantics &&
        (data.hasAction(SemanticsAction.tap) ||
            data.hasAction(SemanticsAction.longPress) ||
            data.hasAction(SemanticsAction.setText) ||
            data.scrollPosition != null ||
            data.flagsCollection.isTextField ||
            _ControlFlags(data).checkable)) {
      // Independent boundaries can share a single local wrapper.
      control = _Control(node, visible);
    }
    final target = control.node;
    if (data != null) {
      control.hasSemantics = true;
      _readSemantics(target, data);
    }
    if (r is RenderSemanticsAnnotations) {
      final props = r.properties;
      final label = props.label;
      if (local && label != null) node.label = label;
      final enabled = props.enabled;
      if (nodeHidden && enabled != null) {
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
      (absorbers[r.parent!] ??= []).add((r, control));
    }
    if (r is RenderPointerListener || r is RenderSemanticsGestureHandler) {
      boxes[r!] = control;
    }
    if (laidOut && (local || barrier)) {
      boxes[box] = control;
    }
    if (!visible.isEmpty &&
        (r is RenderPointerListener ||
            r is RenderAbsorbPointer && r.absorbing ||
            local && r is RenderBox)) {
      surfaces.add(visible);
    }
    var childIndex = 0;
    e.visitChildren((child) {
      final index = childIndex++;
      final childHidden =
          hidden || (r is RenderIndexedStack && index != r.index);
      var childClip = clip;
      if (!childHidden && r is RenderBox && r.attached && r.hasSize) {
        final childRender = child.findRenderObject();
        if (childRender != null &&
            !_isUnrendered(childRender) &&
            identical(childRender.parent, r)) {
          final paintClip = r.describeApproximatePaintClip(childRender);
          if (paintClip != null) {
            childClip = _intersectClip(childClip, transformOf(r), paintClip);
          }
        }
      }
      visit(child, node, childClip, childHidden, control);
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
        !nodeHidden &&
        !visible.isEmpty) {
      checks.add((box, node, visible));
      if (platformViewId != null) hits ??= {};
    }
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
  HitTestResult hitAt(Offset point) {
    final cached = hits?[point];
    if (cached != null) return cached;
    final hit = HitTestResult();
    binding.hitTestInView(hit, point, view.viewId);
    hits?[point] = hit;
    return hit;
  }

  (_Control, bool)? blockerAt(RenderBox box, Offset point) {
    final hit = hitAt(point);
    if (hit.path.any((entry) => entry.target == box)) return null;
    final ancestors = <RenderObject>{};
    for (var p = box.parent; p != null; p = p.parent) {
      ancestors.add(p);
    }
    _Control? blocker;
    for (final entry in hit.path) {
      final object = entry.target;
      // An absorbing render object returns true without adding a hit entry.
      final candidates = absorbers[object];
      if (entry == hit.path.first && candidates != null) {
        for (final (absorber, owner) in candidates.reversed) {
          if (absorber.hasSize &&
              absorber.size.contains(absorber.globalToLocal(point))) {
            return (owner, true);
          }
        }
      }
      if (ancestors.contains(object)) break;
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
        return (other, false);
      }
      blocker ??= other;
    }
    return blocker == null ? null : (blocker, false);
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
      final blocker = blockerAt(box, area.center)?.$1;
      if (blocker == null) continue;
      ids.add(blocker.node.id);

      // A narrower blocker can hide the center of another touch surface.
      final cut = area.intersect(blocker.visible);
      if (cut.isEmpty || cut == area) continue;
      add(Rect.fromLTRB(area.left, area.top, area.right, cut.top));
      add(Rect.fromLTRB(area.left, cut.bottom, area.right, area.bottom));
      add(Rect.fromLTRB(area.left, cut.top, cut.left, cut.bottom));
      add(Rect.fromLTRB(cut.right, cut.top, area.right, cut.bottom));
    }
    return ids;
  }

  for (final (box, node, rect) in checks) {
    final result = blockerAt(box, rect.center);
    if (node.flutter.platformViewId != null) {
      final ids = mountBlockers(box, rect)..remove(node.id);
      if (ids.isNotEmpty)
        node.touch = wire.TouchGeometry(blockerIds: ids.toList());
    }
    if (result == null) continue;
    final (owner, inferred) = result;
    final blocker = owner.node;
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
