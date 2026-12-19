import 'dart:async';
import 'dart:convert';
import 'dart:developer' show Service;
import 'dart:isolate' show Isolate;
import 'dart:ui' show CheckedState;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';

import 'src/widget_sources.dart';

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
      final args = call.arguments;
      final usePoints = args is Map && args['unit'] == 'pt';
      final flat = args is Map && args['flat'] == true;
      if (binding.hasScheduledFrame) await binding.endOfFrame;
      return jsonEncode(_capture(usePoints: usePoints, flat: flat));
    });
    await _channel.invokeMethod<void>('ready');
  }
}

typedef _Node = Map<String, dynamic>;

final _elementIds = Expando<int>();
final _elements = <int, WeakReference<Element>>{};
int _nextElementId = 1;

int _register(Element element) {
  final id = _nextElementId++;
  _elements[id] = WeakReference(element);
  return id;
}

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

int? _platformViewId(RenderObject? renderObject) => switch (renderObject) {
  RenderAndroidView() => renderObject.controller.viewId,
  RenderUiKitView() => renderObject.viewController.id,
  _ => null,
};

@visibleForTesting
Map<String, dynamic> captureSnapshotForTest({
  required bool usePoints,
  required bool flat,
}) => _capture(usePoints: usePoints, flat: flat);

Map<String, dynamic> _capture({required bool usePoints, required bool flat}) {
  final binding = WidgetsBinding.instance;
  final view = binding.platformDispatcher.views.single;
  final scale = view.devicePixelRatio;
  final unitScale = usePoints ? 1.0 : scale;
  Map<String, double> encodeRect(Rect rect) => {
    'x': rect.left * unitScale,
    'y': rect.top * unitScale,
    'width': rect.width * unitScale,
    'height': rect.height * unitScale,
  };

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
    final local = debugIsWidgetLocalCreation(w);
    final visible = rect.intersect(clip);
    final name = w.runtimeType.toString();
    widgetSources.add(w, name, local);
    final platformViewId = _platformViewId(r);
    final node = <String, dynamic>{
      'id': visibleById.length,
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
        if (platformViewId != null) 'platformViewId': platformViewId,
        if (platformViewId != null ||
            (laidOut && !visible.isEmpty && visible != rect))
          'clipRect': encodeRect(clip.isEmpty ? Rect.zero : clip),
        if (!laidOut) 'noBox': true,
      },
      'bounds': encodeRect(rect),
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
      if (flat && parent != null) 'parentId': parent['id'],
      if (!flat) 'children': <_Node>[],
    };
    visibleById.add(visible);
    if (flat || parent == null) {
      roots.add(node);
    } else {
      parent['children'].add(node);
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
            data.flagsCollection.isChecked != CheckedState.none ||
            data.flagsCollection.isToggled.toBoolOrNull() != null)) {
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
      if (local && props.label != null) node['label'] = props.label;
      if (hidden && props.enabled != null) {
        target['state']['enabled'] = props.enabled;
      }
    }
    if (r is RenderEditable) {
      final state = target['state'];
      final actions = target['actions'] as List<String>;
      state['focused'] = r.hasFocus;
      if (r.readOnly || !state['enabled']) {
        actions.remove('setText');
      } else if (!actions.contains('setText')) {
        actions.add('setText');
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
        node['actions'].isNotEmpty ||
        node['state']['enabled'] == false ||
        node['state']['checked'] != null;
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
      node['role'] = 'group';
    }
    return local;
  }

  visit(
    binding.rootElement!,
    null,
    Offset.zero & (view.physicalSize / scale),
    false,
    null,
  );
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
      final id = hit.$1['id'] as int;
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
    if (node['ext']['platformViewId'] != null) {
      final ids = mountBlockers(box, rect)..remove(node['id']);
      if (ids.isNotEmpty) node['ext']['touch'] = {'blockerIds': ids.toList()};
    }
    if (result == null) continue;
    final (blocker, inferred) = result;
    if (identical(blocker, node)) continue;
    node['visibility'] = {
      'kind': 'blocked',
      'byId': blocker['id'],
      'byName': blocker['simpleName'],
      'inferred': inferred,
    };
  }
  // An Element missing from this traversal may still be mounted.
  _elements.removeWhere((_, ref) => ref.target?.mounted != true);
  return {
    'nodes': roots,
    'elements': {
      'isolateId': Service.getIsolateId(Isolate.current),
      'viewId': view.viewId,
      'byNode': elementIds.toList(),
      'retained': _elements.keys
          .where((id) => !elementIds.contains(id))
          .toList(),
    },
    'sources': widgetSources.collect(),
  };
}
