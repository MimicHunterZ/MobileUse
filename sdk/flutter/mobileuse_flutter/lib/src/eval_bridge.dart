import 'dart:async';
import 'dart:developer' as developer;
import 'dart:isolate' show Isolate;
import 'dart:math';

import 'package:flutter/services.dart' show PlatformException;
import 'package:flutter/widgets.dart';

import 'generated_protocol.dart' as wire;

const int _maxSafeJsInt = 9007199254740991;
const int _minSafeJsInt = -9007199254740991;

final class MobileUsePinEntry {
  MobileUsePinEntry({
    required this.self,
    required this.timer,
    this.state,
    this.widget,
    this.renderObject,
  });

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
    final buffer = StringBuffer();
    wire.writeEvalValue(buffer, (out) => _writeJsonValue(out, value));
    return buffer.toString();
  }

  static void _writeJsonValue(StringBuffer out, Object? root) {
    final steps = <_EncodeStep>[_EnterStep(root)];
    final ancestors = Set<Object>.identity();

    while (steps.isNotEmpty) {
      final step = steps.removeLast();
      switch (step) {
        case _TokenStep(:final token):
          out.write(token);
        case _KeyStep(:final key):
          wire.writeJsonString(out, key);
          out.write(':');
        case _ExitContainerStep(:final container, :final closing):
          ancestors.remove(container);
          out.write(closing);
        case _EnterStep(:final value):
          if (value == null) {
            out.write('null');
            continue;
          }
          if (value is bool) {
            out.write(value ? 'true' : 'false');
            continue;
          }
          if (value is String) {
            wire.writeJsonString(out, value);
            continue;
          }
          if (value is int) {
            if (value > _maxSafeJsInt || value < _minSafeJsInt) {
              wire.writeJsonString(out, value.toString());
            } else {
              out.write(value);
            }
            continue;
          }
          if (value is double) {
            if (value.isNaN || value.isInfinite) {
              wire.writeJsonString(out, value.toString());
            } else {
              out.write(value);
            }
            continue;
          }
          if (value is! Iterable<Object?> && value is! Map<Object?, Object?>) {
            _writeHandle(out, value);
            continue;
          }
          if (!ancestors.add(value)) {
            _writeHandle(out, value);
            continue;
          }
          if (value is Iterable<Object?>) {
            final items = value is List<Object?>
                ? value
                : value.toList(growable: false);
            out.write('[');
            steps.add(_ExitContainerStep(value, ']'));
            for (var i = items.length - 1; i >= 0; i--) {
              steps.add(_EnterStep(items[i]));
              if (i > 0) steps.add(const _TokenStep(','));
            }
          } else if (value is Map<Object?, Object?>) {
            final entries = value.entries.toList(growable: false);
            if (_hasUniqueStringKeys(entries)) {
              out.write('{');
              steps.add(_ExitContainerStep(value, '}'));
              for (var i = entries.length - 1; i >= 0; i--) {
                steps.add(_EnterStep(entries[i].value));
                steps.add(_KeyStep(entries[i].key as String));
                if (i > 0) steps.add(const _TokenStep(','));
              }
            } else {
              out.write('[');
              steps.add(_ExitContainerStep(value, ']'));
              for (var i = entries.length - 1; i >= 0; i--) {
                steps.add(const _TokenStep(']'));
                steps.add(_EnterStep(entries[i].value));
                steps.add(const _TokenStep(','));
                steps.add(_EnterStep(entries[i].key));
                steps.add(const _TokenStep('['));
                if (i > 0) steps.add(const _TokenStep(','));
              }
            }
          }
      }
    }
  }

  static void _writeHandle(StringBuffer out, Object value) {
    final handle = MobileUseEvalBridge.registerSessionObject(value);
    final typeName = value.runtimeType.toString();
    if (handle == null) {
      wire.writeEvalValueSummary(
        out,
        type: typeName,
        description: value.toString(),
      );
      return;
    }
    wire.writeEvalHandle(out, handle: handle, type: typeName);
  }

  static bool _hasUniqueStringKeys(List<MapEntry<Object?, Object?>> entries) {
    final seen = <String>{};
    for (final entry in entries) {
      final key = entry.key;
      if (key is! String || !seen.add(key)) return false;
    }
    return true;
  }
}

sealed class _EncodeStep {
  const _EncodeStep();
}

final class _EnterStep extends _EncodeStep {
  const _EnterStep(this.value);
  final Object? value;
}

final class _TokenStep extends _EncodeStep {
  const _TokenStep(this.token);
  final String token;
}

final class _KeyStep extends _EncodeStep {
  const _KeyStep(this.key);
  final String key;
}

final class _ExitContainerStep extends _EncodeStep {
  const _ExitContainerStep(this.container, this.closing);
  final Object container;
  final String closing;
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
  static const int _initialPruneThreshold = 64;
  static int _nextPruneAt = _initialPruneThreshold;
  static final Random _random = Random.secure();
  static int? _currentSession;

  @visibleForTesting
  static Duration pinTtl = const Duration(seconds: 15);

  @visibleForTesting
  static MobileUsePinEntry? debugPeekPin(String pinId) => _pendingPins[pinId];

  @visibleForTesting
  static int get debugPendingPinCount => _pendingPins.length;

  @visibleForTesting
  static int get debugSessionObjectCount => _sessionObjects.length;

  @visibleForTesting
  static int get debugNextPruneAt => _nextPruneAt;

  static void ensureInitialized() {
    // Eagerly evaluate static finals so VM Service getObject never sees @Sentinel NotInitialized.
    runtime.hashCode;
    _pendingPins.isEmpty;
    _sessionObjects.isEmpty;
  }

  static Never _fail(wire.ErrorCode code, String message) =>
      throw PlatformException(code: code.wireValue, message: message);

  static Future<wire.FlutterEvalResolveResult> resolve(
    wire.FlutterEvalResolveParams params, {
    Element? Function(int elementId)? lookupElement,
    Future<String> Function()? resolveVmServiceUri,
  }) async {
    ensureInitialized();
    final requestedPinTtlMs = params.pinTtlMs;
    if (requestedPinTtlMs != null && requestedPinTtlMs <= 0) {
      _fail(
        wire.ErrorCode.invalidArgs,
        'Invalid Flutter eval pin TTL: $requestedPinTtlMs',
      );
    }
    final requestedPinTtl = requestedPinTtlMs != null
        ? Duration(milliseconds: requestedPinTtlMs)
        : null;
    _syncSession(params.session);
    final vmServiceUri = await (resolveVmServiceUri ?? _ensureVmServiceUri)();
    final isolateId = developer.Service.getIsolateId(Isolate.current);
    if (isolateId == null || isolateId.isEmpty) {
      _fail(
        wire.ErrorCode.unsupported,
        'Dart isolate service ID is unavailable',
      );
    }

    final pinId = switch (params.target) {
      wire.EvalUnbound() => null,
      wire.EvalObject(:final handle) => _pinTarget(
        self:
            getSessionObject(handle) ??
            _fail(
              wire.ErrorCode.staleRef,
              'Object collected or session changed',
            ),
        ttl: requestedPinTtl,
      ),
      wire.EvalNode(:final localId) => _pinElement(
        localId,
        lookupElement?.call(localId),
        requestedPinTtl,
      ),
    };
    return wire.FlutterEvalResolveResult(
      vmServiceUri: vmServiceUri,
      isolateId: isolateId,
      pinId: pinId,
    );
  }

  static String _pinElement(int localId, Element? element, Duration? ttl) {
    if (element == null) {
      _fail(wire.ErrorCode.staleRef, 'Element disposed or unknown: $localId');
    }
    if (!element.mounted) {
      _fail(
        wire.ErrorCode.notHittable,
        'Element is no longer mounted: $localId',
      );
    }
    return _pinTarget(
      self: element,
      state: element is StatefulElement ? element.state : null,
      widget: element.widget,
      renderObject: element.findRenderObject(),
      ttl: ttl,
    );
  }

  static wire.EvalReleaseResult release(wire.EvalReleaseParams params) {
    ensureInitialized();
    return wire.EvalReleaseResult(released: releasePin(params.pinId));
  }

  static void _syncSession(int session) {
    if (_currentSession == session) return;
    _currentSession = session;
    for (final entry in _pendingPins.values) {
      entry.timer.cancel();
    }
    _pendingPins.clear();
    _sessionObjects.clear();
    _nextPruneAt = _initialPruneThreshold;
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
      _fail(
        wire.ErrorCode.unsupported,
        'Dart VM Service is unavailable in this Flutter runtime',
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

  static String? registerSessionObject(Object obj) {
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
    final WeakReference<Object> weakRef;
    try {
      weakRef = WeakReference<Object>(obj);
    } on ArgumentError {
      return null;
    }
    final id = 'obj_${_randomHex(16)}';
    _sessionObjects[id] = weakRef;
    try {
      _objectToId[obj] = id;
    } on ArgumentError {
      // Non-Expando weak-referenceable types fall back to identical scan.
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
    if (_sessionObjects.length < _nextPruneAt) return;
    _sessionObjects.removeWhere((_, ref) => ref.target == null);
    _nextPruneAt = max(_initialPruneThreshold, _sessionObjects.length * 2);
  }

  static String _pinTarget({
    required Object self,
    State? state,
    Widget? widget,
    RenderObject? renderObject,
    Duration? ttl,
  }) {
    final pinId = 'pin_${_randomHex(8)}';
    final timer = Timer(ttl ?? pinTtl, () {
      _pendingPins.remove(pinId);
    });
    _pendingPins[pinId] = MobileUsePinEntry(
      self: self,
      state: state,
      widget: widget,
      renderObject: renderObject,
      timer: timer,
    );
    return pinId;
  }

  static void consumePin(String pinId) {
    if (!releasePin(pinId)) {
      throw StateError('Pin not found or expired: $pinId');
    }
  }

  static bool releasePin(String pinId) {
    final entry = _pendingPins.remove(pinId);
    if (entry == null) return false;
    entry.timer.cancel();
    return true;
  }
}
