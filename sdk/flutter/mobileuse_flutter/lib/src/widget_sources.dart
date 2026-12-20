import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';

import 'generated_protocol.dart' as wire;

final class WidgetSources with WidgetInspectorService, Diagnosticable {
  final _widgets = <(Widget, String, bool)>[];
  final _files = <String, int>{};
  final _sites = <(int, int, int, String, bool), int>{};
  final _byNode = <int>[];

  void add(Widget widget, String name, bool local) {
    if (isWidgetCreationTracked()) _widgets.add((widget, name, local));
  }

  wire.FlutterSourceTable collect() {
    if (_widgets.isNotEmpty) {
      const group = 'mobileuse';
      try {
        // Inspector IDs are weak. Register the collector itself, which owns the result.
        getDetailsSubtree(toId(this, group)!, group, subtreeDepth: 0);
      } finally {
        disposeGroup(group);
      }
      if (_byNode.length != _widgets.length) {
        throw StateError('Incomplete Flutter Inspector source table');
      }
    }
    return wire.FlutterSourceTable(
      files: _files.keys.toList(),
      sites: [
        for (final (fileIndex, line, column, call, local) in _sites.keys)
          wire.FlutterSourceSite(
            fileIndex: fileIndex,
            line: line,
            column: column,
            call: call,
            local: local,
          ),
      ],
      byNode: _byNode,
    );
  }

  void _read(DiagnosticsSerializationDelegate delegate) {
    for (final (widget, name, local) in _widgets) {
      final node = DiagnosticsProperty<Widget>(null, widget);
      final properties = delegate.additionalNodeProperties(node);
      final location = properties['creationLocation'];
      if (location case {
        'file': final String file,
        'line': final int line,
        'column': final int column,
      }) {
        final fileIndex = _files.putIfAbsent(file, () => _files.length);
        final call = location['name'] as String? ?? name;
        final key = (fileIndex, line, column, call, local);
        _byNode.add(_sites.putIfAbsent(key, () => _sites.length + 1));
      } else {
        _byNode.add(0);
      }
    }
  }

  @override
  DiagnosticsNode toDiagnosticsNode({
    String? name,
    DiagnosticsTreeStyle? style,
  }) => _BatchNode(value: this, name: name, style: style);
}

// Request the Inspector's delegate once, without serializing each widget's properties.
class _BatchNode extends DiagnosticableNode<WidgetSources> {
  _BatchNode({required super.value, super.name, required super.style});

  @override
  Map<String, Object?> toJsonMap(DiagnosticsSerializationDelegate delegate) {
    final result = super.toJsonMap(delegate);
    value._read(delegate);
    return result;
  }
}
