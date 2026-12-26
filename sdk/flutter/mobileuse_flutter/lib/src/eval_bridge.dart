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

  final Object? self;
  final State? state;
  final Widget? widget;
  final RenderObject? renderObject;
  final Timer timer;
  Future<dynamic> Function()? _body;

  bool prepare(Future<dynamic> Function() body) {
    if (!timer.isActive || _body != null) return false;
    _body = body;
    return true;
  }

  void _dispose() {
    timer.cancel();
    _body = null;
  }
}

String encodeEvalValue(Object? value) =>
    wire.EvalDataWriter.encode((out) => _writeEvalData(out, value));

void _writeEvalData(wire.EvalDataWriter out, Object? root) {
  final steps = <_EncodeStep>[_EnterStep(root)];
  final ancestors = Set<Object>.identity();

  while (steps.isNotEmpty) {
    final step = steps.removeLast();
    switch (step) {
      case _MapEntriesStep(:final entries, :final asObject):
        if (!entries.moveNext()) continue;
        final entry = entries.current;
        steps.add(step);
        if (asObject) {
          out.writeKey(entry.key as String);
          steps.add(_EnterStep(entry.value));
        } else {
          out.beginArray();
          steps.add(const _EndPairStep());
          steps.add(_EnterStep(entry.value));
          steps.add(_EnterStep(entry.key));
        }
      case _EndPairStep():
        out.endContainer();
      case _ExitContainerStep(:final container):
        ancestors.remove(container);
        out.endContainer();
      case _EnterStep(:final value):
        switch (value) {
          case null:
            out.writeNull();
          case bool():
            out.writeBool(value);
          case String():
            out.writeString(value);
          case int() when value > _maxSafeJsInt || value < _minSafeJsInt:
          case double() when !value.isFinite:
            out.writeString(value.toString());
          case num():
            out.writeNumber(value);
          case Iterable<Object?>() when ancestors.add(value):
            out.beginArray();
            steps.add(_ExitContainerStep(value));
            final items = value is List<Object?>
                ? value
                : value.toList(growable: false);
            for (var i = items.length - 1; i >= 0; i--) {
              steps.add(_EnterStep(items[i]));
            }
          case Map<Object?, Object?>() when ancestors.add(value):
            final entries = value.entries.toList(growable: false);
            final asObject = _hasUniqueStringKeys(entries);
            if (asObject) {
              out.beginObject();
            } else {
              out.beginArray();
            }
            steps.add(_ExitContainerStep(value));
            steps.add(_MapEntriesStep(entries.iterator, asObject));
          default:
            _writeHandle(out, value);
        }
    }
  }
}

void _writeHandle(wire.EvalDataWriter out, Object value) {
  final handle = MobileUseEvalBridge.registerSessionObject(value);
  final type = value.runtimeType.toString();
  if (handle == null) {
    out.writeEvalValueSummary(type: type, description: value.toString());
    return;
  }
  out.writeEvalHandle(handle: handle, type: type);
}

bool _hasUniqueStringKeys(List<MapEntry<Object?, Object?>> entries) {
  final seen = <String>{};
  for (final entry in entries) {
    final key = entry.key;
    if (key is! String || !seen.add(key)) return false;
  }
  return true;
}

sealed class _EncodeStep {
  const _EncodeStep();
}

final class _EnterStep extends _EncodeStep {
  const _EnterStep(this.value);
  final Object? value;
}

final class _MapEntriesStep extends _EncodeStep {
  const _MapEntriesStep(this.entries, this.asObject);
  final Iterator<MapEntry<Object?, Object?>> entries;
  final bool asObject;
}

final class _EndPairStep extends _EncodeStep {
  const _EndPairStep();
}

final class _ExitContainerStep extends _EncodeStep {
  const _ExitContainerStep(this.container);
  final Object container;
}

abstract final class MobileUseEvalBridge {
  static final Map<String, MobileUsePinEntry> _pendingPins =
      <String, MobileUsePinEntry>{};
  static final _running = <String, Completer<Object?>>{};

  static final Expando<String> _objectToId = Expando<String>(
    'mobileuse_session_obj',
  );
  static final Map<String, WeakReference<Object>> _sessionObjects =
      <String, WeakReference<Object>>{};
  static const int _initialPruneThreshold = 64;
  static int _nextPruneAt = _initialPruneThreshold;
  static final Random _random = Random.secure();
  static int? _currentSession;

  static const _defaultPinTtl = Duration(seconds: 15);

  @visibleForTesting
  static MobileUsePinEntry? debugPeekPin(String pinId) => _pendingPins[pinId];

  @visibleForTesting
  static int get debugPendingPinCount => _pendingPins.length;

  @visibleForTesting
  static int get debugSessionObjectCount => _sessionObjects.length;

  @visibleForTesting
  static int get debugNextPruneAt => _nextPruneAt;

  static Never _fail(wire.ErrorCode code, String message) =>
      throw PlatformException(code: code.wireValue, message: message);

  static Future<wire.FlutterEvalResolveResult> resolve(
    wire.FlutterEvalResolveParams params, {
    Element? Function(int elementId)? lookupElement,
    Future<String> Function()? resolveVmServiceUri,
  }) async {
    final requestedPinTtlMs = params.pinTtlMs;
    if (requestedPinTtlMs != null && requestedPinTtlMs <= 0) {
      _fail(
        wire.ErrorCode.invalidArgs,
        'Invalid Flutter eval pin TTL: $requestedPinTtlMs',
      );
    }
    final requestedPinTtl = requestedPinTtlMs != null
        ? Duration(milliseconds: requestedPinTtlMs)
        : _defaultPinTtl;
    _syncSession(params.session);
    final vmServiceUri = await (resolveVmServiceUri ?? _ensureVmServiceUri)();
    if (_currentSession != params.session) {
      _fail(wire.ErrorCode.staleRef, 'Flutter eval session changed');
    }
    final isolateId = developer.Service.getIsolateId(Isolate.current);
    if (isolateId == null || isolateId.isEmpty) {
      _fail(
        wire.ErrorCode.unsupported,
        'Dart isolate service ID is unavailable',
      );
    }

    final pinId = switch (params.target) {
      wire.EvalUnbound() => _pinTarget(self: null, ttl: requestedPinTtl),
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

  static String _pinElement(int localId, Element? element, Duration ttl) {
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

  static developer.ServiceExtensionResponse _error(
    wire.ErrorCode code,
    String message,
  ) {
    return developer.ServiceExtensionResponse.error(
      developer.ServiceExtensionResponse.extensionError,
      wire.encodeFlutterEvalExtensionError(
        wire.FlutterEvalExtensionError(code: code, message: message),
      ),
    );
  }

  static Future<developer.ServiceExtensionResponse> evaluate(
    String method,
    Map<String, String> parameters,
  ) async {
    final wire.FlutterEvalExtensionParams params;
    try {
      params = wire.decodeFlutterEvalExtensionParams(parameters);
    } on FormatException catch (error) {
      return _error(wire.ErrorCode.invalidArgs, error.message);
    }
    final pinId = params.pinId;
    final timeoutMs = int.tryParse(params.timeoutMs, radix: 10);
    if (pinId.isEmpty ||
        timeoutMs == null ||
        timeoutMs <= 0 ||
        timeoutMs.toString() != params.timeoutMs) {
      return _error(wire.ErrorCode.invalidArgs, 'Invalid Flutter eval request');
    }
    final pin = _pendingPins.remove(pinId);
    final body = pin?._body;
    pin?._dispose();
    if (body == null) {
      return _error(
        wire.ErrorCode.staleRef,
        'Flutter eval pin expired or already used',
      );
    }
    final cancelled = _running[pinId] = Completer<Object?>();
    final timeout = Duration(milliseconds: timeoutMs);
    final clock = Stopwatch()..start();
    try {
      final result = body();
      final expired = Object();
      final value = await Future.any<Object?>([
        result,
        cancelled.future,
      ]).timeout(timeout - clock.elapsed, onTimeout: () => expired);
      if (cancelled.isCompleted) {
        return _error(wire.ErrorCode.disconnected, 'Flutter eval cancelled');
      }
      if (identical(value, expired) || clock.elapsed >= timeout) {
        return _error(wire.ErrorCode.timeout, 'Flutter eval deadline exceeded');
      }
      return developer.ServiceExtensionResponse.result(encodeEvalValue(value));
    } catch (error) {
      String message;
      try {
        message = error.toString();
      } catch (_) {
        message = Error.safeToString(error);
      }
      return _error(wire.ErrorCode.evalFailed, message);
    } finally {
      _running.remove(pinId);
    }
  }

  static wire.EvalReleaseResult release(wire.EvalReleaseParams params) {
    final running = _running.remove(params.pinId);
    running?.complete();
    return wire.EvalReleaseResult(
      released: running != null || _releasePin(params.pinId),
    );
  }

  static wire.EvalReleaseResult close(wire.FlutterEvalCloseParams params) {
    final active = _currentSession == params.session;
    if (active) _syncSession(null);
    return wire.EvalReleaseResult(released: active);
  }

  static void _syncSession(int? session) {
    if (_currentSession == session) return;
    _currentSession = session;
    for (final entry in _pendingPins.values) {
      entry._dispose();
    }
    _pendingPins.clear();
    for (final pending in _running.values) {
      pending.complete();
    }
    _running.clear();
    _sessionObjects.clear();
    _nextPruneAt = _initialPruneThreshold;
  }

  static Future<String> _ensureVmServiceUri() async {
    final info = await developer.Service.getInfo();
    final wsUri =
        info.serverWebSocketUri ??
        (await developer.Service.controlWebServer(
          enable: true,
          silenceOutput: true,
        )).serverWebSocketUri;
    if (wsUri == null) {
      _fail(
        wire.ErrorCode.unsupported,
        'Dart VM Service is unavailable in this Flutter runtime',
      );
    }
    return wsUri.toString();
  }

  static String _randomHex(int byteLength) {
    final sb = StringBuffer();
    for (var i = 0; i < byteLength; i++) {
      sb.write(_random.nextInt(256).toRadixString(16).padLeft(2, '0'));
    }
    return sb.toString();
  }

  static String? registerSessionObject(Object obj) {
    final WeakReference<Object> weakRef;
    try {
      final existing = _objectToId[obj];
      if (existing != null &&
          identical(_sessionObjects[existing]?.target, obj)) {
        return existing;
      }
      weakRef = WeakReference<Object>(obj);
    } on ArgumentError {
      return null;
    }
    _pruneDeadSessionObjects();
    final id = 'obj_${_randomHex(16)}';
    _objectToId[obj] = id;
    _sessionObjects[id] = weakRef;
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
    required Object? self,
    State? state,
    Widget? widget,
    RenderObject? renderObject,
    required Duration ttl,
  }) {
    final pinId = 'pin_${_randomHex(8)}';
    final timer = Timer(ttl, () => _releasePin(pinId));
    _pendingPins[pinId] = MobileUsePinEntry(
      self: self,
      state: state,
      widget: widget,
      renderObject: renderObject,
      timer: timer,
    );
    return pinId;
  }

  static bool _releasePin(String pinId) {
    final entry = _pendingPins.remove(pinId);
    if (entry == null) return false;
    entry._dispose();
    return true;
  }
}
