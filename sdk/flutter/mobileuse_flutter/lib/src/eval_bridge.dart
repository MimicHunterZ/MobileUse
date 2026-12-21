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
    required this.pinId,
    required this.self,
    required this.timer,
    required this.expiresAt,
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
  final DateTime expiresAt;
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
          if (!ancestors.add(value)) {
            _writeHandle(out, value);
            continue;
          }
          if (value is Iterable<Object?>) {
            final items = value.toList(growable: false);
            out.write('[');
            steps.add(_ExitContainerStep(value, ']'));
            for (var i = items.length - 1; i >= 0; i--) {
              steps.add(_EnterStep(items[i]));
              if (i > 0) steps.add(const _TokenStep(','));
            }
            continue;
          }
          if (value is Map<Object?, Object?>) {
            final entries = value.entries.toList(growable: false);
            final stringKeys = _uniqueStringKeys(entries);
            if (stringKeys != null) {
              out.write('{');
              steps.add(_ExitContainerStep(value, '}'));
              for (var i = entries.length - 1; i >= 0; i--) {
                steps.add(_EnterStep(entries[i].value));
                steps.add(_KeyStep(stringKeys[i]));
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
            continue;
          }
          ancestors.remove(value);
          _writeHandle(out, value);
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
  static final Random _random = Random.secure();
  static int? _currentSession;

  @visibleForTesting
  static Duration pinTtl = const Duration(seconds: 15);

  @visibleForTesting
  static MobileUsePinEntry? debugPeekPin(String pinId) => _pendingPins[pinId];

  @visibleForTesting
  static int get debugPendingPinCount => _pendingPins.length;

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
    final requestedPinTtlMs = params.pinTtlMs;
    if (requestedPinTtlMs != null && requestedPinTtlMs <= 0) {
      throw PlatformException(
        code: wire.ErrorCode.invalidArgs.wireValue,
        message: 'Invalid Flutter eval pin TTL: $requestedPinTtlMs',
      );
    }
    final requestedPinTtl = requestedPinTtlMs != null
        ? Duration(milliseconds: requestedPinTtlMs)
        : null;
    _syncSession(params.session);
    _pruneExpiredPins();
    final vmServiceUri = await (resolveVmServiceUri ?? _ensureVmServiceUri)();
    final isolateId = developer.Service.getIsolateId(Isolate.current);
    if (isolateId == null || isolateId.isEmpty) {
      throw PlatformException(
        code: wire.ErrorCode.unsupported.wireValue,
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
            code: wire.ErrorCode.staleRef.wireValue,
            message: 'Object collected or session changed',
          );
        }
        final pinId = _pinTarget(self: obj, ttl: requestedPinTtl);
        return wire.FlutterEvalResolveResult(
          vmServiceUri: vmServiceUri,
          isolateId: isolateId,
          pinId: pinId,
        );
      case wire.EvalNode(:final localId):
        final element = lookupElement?.call(localId);
        if (element == null) {
          throw PlatformException(
            code: wire.ErrorCode.staleRef.wireValue,
            message: 'Element disposed or unknown: $localId',
          );
        }
        if (!element.mounted) {
          throw PlatformException(
            code: wire.ErrorCode.notHittable.wireValue,
            message: 'Element is no longer mounted: $localId',
          );
        }
        final state = element is StatefulElement ? element.state : null;
        final pinId = _pinTarget(
          self: element,
          state: state,
          widget: element.widget,
          renderObject: element.findRenderObject(),
          ttl: requestedPinTtl,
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

  static void _pruneExpiredPins() {
    if (_pendingPins.isEmpty) return;
    final now = DateTime.now();
    final expired = <String>[];
    _pendingPins.forEach((id, entry) {
      if (!entry.expiresAt.isAfter(now)) expired.add(id);
    });
    for (final id in expired) {
      _pendingPins.remove(id)?.timer.cancel();
    }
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
        code: wire.ErrorCode.unsupported.wireValue,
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
    _sessionObjects.removeWhere((_, ref) => ref.target == null);
  }

  static String _pinTarget({
    required Object self,
    State? state,
    Widget? widget,
    RenderObject? renderObject,
    Duration? ttl,
  }) {
    final pinId = 'pin_${_randomHex(8)}';
    final effectiveTtl = ttl ?? pinTtl;
    final timer = Timer(effectiveTtl, () {
      _pendingPins.remove(pinId);
    });
    _pendingPins[pinId] = MobileUsePinEntry(
      pinId: pinId,
      self: self,
      state: state,
      widget: widget,
      renderObject: renderObject,
      timer: timer,
      expiresAt: DateTime.now().add(effectiveTtl),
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
