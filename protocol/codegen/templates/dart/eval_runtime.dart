final class FlutterEvalBridgeRuntime {
  FlutterEvalBridgeRuntime({
    required void Function(EvalDataWriter, Object?) writeValue,
    required this.consumePin,
  }) : _writeValue = writeValue;

  final void Function(EvalDataWriter, Object?) _writeValue;
  final void Function(String) consumePin;

  String encode(Object? value) {
    final writer = EvalDataWriter._();
    _writeValue(writer, value);
    return writer._finish();
  }
}

enum _Scope { root, done, emptyArray, array, emptyObject, object, afterKey }

final class EvalDataWriter {
  EvalDataWriter._();

  // @generated value buffer
  final _handles = <String>{};
  final _scopes = <_Scope>[_Scope.root];

  void _beforeValue() {
    switch (_scopes.last) {
      case _Scope.root: _scopes.last = _Scope.done;
      case _Scope.emptyArray: _scopes.last = _Scope.array;
      case _Scope.array: _out.write(',');
      case _Scope.afterKey: _scopes.last = _Scope.object;
      default: throw StateError('Unexpected eval value');
    }
  }

  void _write(Object? value) {
    _beforeValue();
    _out.write(jsonEncode(value));
  }

  void writeNull() => _write(null);
  void writeBool(bool value) => _write(value);
  void writeNumber(num value) => _write(value);
  void writeString(String value) => _write(value);

  void beginArray() {
    _beforeValue();
    _out.write('[');
    _scopes.add(_Scope.emptyArray);
  }

  void beginObject() {
    _beforeValue();
    _out.write('{');
    _scopes.add(_Scope.emptyObject);
  }

  void writeKey(String key) {
    if (_scopes.last == _Scope.object) {
      _out.write(',');
    } else if (_scopes.last != _Scope.emptyObject) {
      throw StateError('Unexpected eval key');
    }
    _out.write(jsonEncode(key));
    _out.write(':');
    _scopes.last = _Scope.afterKey;
  }

  void endContainer() {
    _out.write(switch (_scopes.last) {
      _Scope.emptyArray || _Scope.array => ']',
      _Scope.emptyObject || _Scope.object => '}',
      _ => throw StateError('Unexpected end of eval container'),
    });
    _scopes.removeLast();
  }
  // @generated value writers

  String _finish() {
    if (_scopes.last != _Scope.done) throw StateError('Incomplete eval value');
    // @generated handles key
    _out.write(jsonEncode(_handles.toList(growable: false)));
    _out.write('}');
    return _out.toString();
  }
}
