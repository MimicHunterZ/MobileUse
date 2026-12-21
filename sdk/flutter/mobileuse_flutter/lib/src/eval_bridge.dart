import 'dart:async';
import 'dart:convert';
import 'dart:developer' as developer;
import 'dart:isolate' show Isolate;
import 'dart:math';

import 'package:flutter/services.dart' show PlatformException;
import 'package:flutter/widgets.dart';

import 'generated_protocol.dart' as wire;

const int _maxSafeJsInt = 9007199254740991;
const int _minSafeJsInt = -9007199254740991;
const Duration _pinTtl = Duration(seconds: 15);

final class MobileUsePinEntry {
  MobileUsePinEntry({
    required this.pinId,
    required this.self,
    required this.timer,
    this.state,
    this.widget,
    this.renderObject,
  });

  final String pinId;
  final Object self;
  final State? state;
  final Widget? widget;
  final RenderObject? renderObject;
  final Timer timer;
}

final class FlutterEvalBridgeRuntime {
  FlutterEvalBridgeRuntime._();

  void consumePin(String pinId) {
    MobileUseEvalBridge.consumePin(pinId);
  }

  String encode(Object? value) {
    return jsonEncode(<String, Object?>{'value': _encodeValue(value)});
  }

  Object? _encodeValue(Object? root) {
    final steps = <_EncodeStep>[_EnterStep(root)];
    final results = <Object?>[];
    final ancestors = <Object>[];

    while (steps.isNotEmpty) {
      final step = steps.removeLast();
      switch (step) {
        case _FinishListStep(:final count):
          final start = results.length - count;
          final items = results.sublist(start);
          results.length = start;
          ancestors.removeLast();
          results.add(items);
        case _FinishStringMapStep(:final keys):
          final count = keys.length;
          final start = results.length - count;
          final out = <String, Object?>{};
          for (var i = 0; i < count; i++) {
            out[keys[i]] = results[start + i];
          }
          results.length = start;
          ancestors.removeLast();
          results.add(out);
        case _FinishPairMapStep(:final pairCount):
          final count = pairCount * 2;
          final start = results.length - count;
          final entries = <List<Object?>>[];
          for (var i = 0; i < count; i += 2) {
            entries.add(<Object?>[results[start + i], results[start + i + 1]]);
          }
          results.length = start;
          ancestors.removeLast();
          results.add(entries);
        case _EnterStep(:final value):
          if (value == null || value is bool || value is String) {
            results.add(value);
            continue;
          }
          if (value is int) {
            results.add(
              value > _maxSafeJsInt || value < _minSafeJsInt
                  ? value.toString()
                  : value,
            );
            continue;
          }
          if (value is double) {
            results.add(value.isNaN || value.isInfinite ? value.toString() : value);
            continue;
          }
          if (_containsIdentical(ancestors, value)) {
            results.add(_toHandle(value));
            continue;
          }
          if (value is Iterable<Object?>) {
            final items = value.toList(growable: false);
            ancestors.add(value);
            steps.add(_FinishListStep(items.length));
            for (var i = items.length - 1; i >= 0; i--) {
              steps.add(_EnterStep(items[i]));
            }
            continue;
          }
          if (value is Map<Object?, Object?>) {
            final entries = value.entries.toList(growable: false);
            final stringKeys = _uniqueStringKeys(entries);
            ancestors.add(value);
            if (stringKeys != null) {
              steps.add(_FinishStringMapStep(stringKeys));
              for (var i = entries.length - 1; i >= 0; i--) {
                steps.add(_EnterStep(entries[i].value));
              }
            } else {
              steps.add(_FinishPairMapStep(entries.length));
              for (var i = entries.length - 1; i >= 0; i--) {
                steps.add(_EnterStep(entries[i].value));
                steps.add(_EnterStep(entries[i].key));
              }
            }
            continue;
          }
          results.add(_toHandle(value));
      }
    }
    return results.isEmpty ? null : results.last;
  }

  static bool _containsIdentical(List<Object> list, Object candidate) {
    for (final item in list) {
      if (identical(item, candidate)) return true;
    }
    return false;
  }

  static List<String>? _uniqueStringKeys(
    List<MapEntry<Object?, Object?>> entries,
  ) {
    final seen = <String>{};
    final keys = <String>[];
    for (final entry in entries) {
      final key = entry.key;
      if (key is! String || !seen.add(key)) return null;
      keys.add(key);
    }
    return keys;
  }

  static Map<String, String> _toHandle(Object value) {
    return <String, String>{
      'handle': MobileUseEvalBridge.registerSessionObject(value),
      'type': value.runtimeType.toString(),
    };
  }
}

sealed class _EncodeStep {
  const _EncodeStep();
}

final class _EnterStep extends _EncodeStep {
  const _EnterStep(this.value);
  final Object? value;
}

final class _FinishListStep extends _EncodeStep {
  const _FinishListStep(this.count);
  final int count;
}

final class _FinishStringMapStep extends _EncodeStep {
  const _FinishStringMapStep(this.keys);
  final List<String> keys;
}

final class _FinishPairMapStep extends _EncodeStep {
  const _FinishPairMapStep(this.pairCount);
  final int pairCount;
}

abstract final class MobileUseEvalBridge {
  static final FlutterEvalBridgeRuntime runtime = FlutterEvalBridgeRuntime._();

  static final Map<String, MobileUsePinEntry> _pendingPins =
      <String, MobileUsePinEntry>{};

  static final Expando<String> _objectToId = Expando<String>(
    'mobileuse_session_obj',
  );
  static final Map<String, WeakReference<Object>> _sessionObjects =
      <String, WeakReference<Object>>{};
  static final Random _random = Random.secure();
  static int? _currentSession;

  static void ensureInitialized() {
    // Eagerly evaluate static finals so VM Service getObject never sees @Sentinel NotInitialized.
    runtime.hashCode;
    _pendingPins.isEmpty;
    _sessionObjects.isEmpty;
  }

  static Future<wire.FlutterEvalResolveResult> resolve(
    wire.FlutterEvalResolveParams params, {
    Element? Function(int elementId)? lookupElement,
    Future<String> Function()? resolveVmServiceUri,
  }) async {
    ensureInitialized();
    _syncSession(params.session);
    final vmServiceUri = await (resolveVmServiceUri ?? _ensureVmServiceUri)();
    final isolateId = developer.Service.getIsolateId(Isolate.current);
    if (isolateId == null || isolateId.isEmpty) {
      throw PlatformException(
        code: 'UNSUPPORTED',
        message: 'Dart isolate service ID is unavailable',
      );
    }

    switch (params.target) {
      case wire.EvalUnbound():
        return wire.FlutterEvalResolveResult(
          vmServiceUri: vmServiceUri,
          isolateId: isolateId,
        );
      case wire.EvalObject(:final handle):
        final obj = getSessionObject(handle);
        if (obj == null) {
          throw PlatformException(
            code: 'STALE_REF',
            message: 'Object collected or session changed',
          );
        }
        final pinId = _pinTarget(self: obj);
        return wire.FlutterEvalResolveResult(
          vmServiceUri: vmServiceUri,
          isolateId: isolateId,
          pinId: pinId,
        );
      case wire.EvalNode(:final localId):
        final element = lookupElement?.call(localId);
        if (element == null) {
          throw PlatformException(
            code: 'STALE_REF',
            message: 'Element disposed or unknown: $localId',
          );
        }
        if (!element.mounted) {
          throw PlatformException(
            code: 'NOT_HITTABLE',
            message: 'Element is no longer mounted: $localId',
          );
        }
        final state = element is StatefulElement ? element.state : null;
        final pinId = _pinTarget(
          self: element,
          state: state,
          widget: element.widget,
          renderObject: element.findRenderObject(),
        );
        return wire.FlutterEvalResolveResult(
          vmServiceUri: vmServiceUri,
          isolateId: isolateId,
          pinId: pinId,
        );
    }
  }

  static wire.FlutterEvalReleaseResult release(
    wire.FlutterEvalReleaseParams params,
  ) {
    ensureInitialized();
    return wire.FlutterEvalReleaseResult(released: releasePin(params.pinId));
  }

  static void _syncSession(int session) {
    if (_currentSession == session) return;
    _currentSession = session;
    for (final entry in _pendingPins.values) {
      entry.timer.cancel();
    }
    _pendingPins.clear();
    _sessionObjects.clear();
  }

  static Future<String> _ensureVmServiceUri() async {
    var info = await developer.Service.getInfo();
    if (info.serverWebSocketUri == null && info.serverUri == null) {
      info = await developer.Service.controlWebServer(
        enable: true,
        silenceOutput: true,
      );
    }
    final wsUri = info.serverWebSocketUri ?? _toWebSocketUri(info.serverUri);
    if (wsUri == null) {
      throw PlatformException(
        code: 'UNSUPPORTED',
        message: 'Dart VM Service is unavailable in this Flutter runtime',
      );
    }
    return wsUri.toString();
  }

  static Uri? _toWebSocketUri(Uri? httpUri) {
    if (httpUri == null) return null;
    final scheme = httpUri.scheme == 'https' ? 'wss' : 'ws';
    final path = httpUri.path.endsWith('/')
        ? '${httpUri.path}ws'
        : '${httpUri.path}/ws';
    return httpUri.replace(scheme: scheme, path: path);
  }

  static String _randomHex(int byteLength) {
    final sb = StringBuffer();
    for (var i = 0; i < byteLength; i++) {
      sb.write(_random.nextInt(256).toRadixString(16).padLeft(2, '0'));
    }
    return sb.toString();
  }

  static String registerSessionObject(Object obj) {
    _pruneDeadSessionObjects();
    try {
      final existing = _objectToId[obj];
      if (existing != null && identical(_sessionObjects[existing]?.target, obj)) {
        return existing;
      }
    } on ArgumentError {
      for (final entry in _sessionObjects.entries) {
        if (identical(entry.value.target, obj)) return entry.key;
      }
    }
    final id = 'obj_${_randomHex(16)}';
    _sessionObjects[id] = WeakReference<Object>(obj);
    try {
      _objectToId[obj] = id;
    } on ArgumentError {
      // Non-Expando types (e.g. Records) fall back to identical scan.
    }
    return id;
  }

  static Object? getSessionObject(String id) {
    final ref = _sessionObjects[id];
    if (ref == null) return null;
    final target = ref.target;
    if (target == null) _sessionObjects.remove(id);
    return target;
  }

  static void _pruneDeadSessionObjects() {
    _sessionObjects.removeWhere((_, ref) => ref.target == null);
  }

  static String _pinTarget({
    required Object self,
    State? state,
    Widget? widget,
    RenderObject? renderObject,
  }) {
    final pinId = 'pin_${_randomHex(8)}';
    final timer = Timer(_pinTtl, () {
      _pendingPins.remove(pinId);
    });
    _pendingPins[pinId] = MobileUsePinEntry(
      pinId: pinId,
      self: self,
      state: state,
      widget: widget,
      renderObject: renderObject,
      timer: timer,
    );
    return pinId;
  }

  static Object consumePin(String pinId) {
    final entry = _pendingPins.remove(pinId);
    if (entry == null) {
      throw StateError('Pin not found or expired: $pinId');
    }
    entry.timer.cancel();
    return entry.self;
  }

  static bool releasePin(String pinId) {
    final entry = _pendingPins.remove(pinId);
    if (entry == null) return false;
    entry.timer.cancel();
    return true;
  }
}
