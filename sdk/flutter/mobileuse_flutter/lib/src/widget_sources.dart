import 'package:cupertino_ui/cupertino_ui.dart' show CupertinoSearchTextField;
import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:material_ui/material_ui.dart' show TextButton;

import 'generated_protocol.dart' as wire;

Object? _creationLocation(
  DiagnosticsSerializationDelegate delegate,
  Widget widget,
) {
  final node = DiagnosticsProperty<Widget>(null, widget);
  final properties = delegate.additionalNodeProperties(node);
  return properties['creationLocation'];
}

// Flutter isolates don't expose package resolution. Read the creation sites of
// two never-mounted children constructed inside the UI libraries themselves.
// The Inspector uses the same URI space for these and the captured widgets.
Set<String> _libraryRoots(DiagnosticsSerializationDelegate delegate) {
  const icon = SizedBox();
  const label = SizedBox.shrink();
  final button = TextButton.icon(onPressed: null, icon: icon, label: label);
  final roots = <String>{};
  for (final child in [
    button.child,
    const CupertinoSearchTextField().prefixIcon,
  ]) {
    if (child == null || identical(child, icon) || identical(child, label)) {
      continue;
    }
    if (_creationLocation(delegate, child) case {'file': final String file}) {
      final uri = Uri.tryParse(file);
      if (uri != null && uri.pathSegments.length >= 2) {
        roots.add(uri.resolve('.').toString());
      }
    }
  }
  return roots;
}

final class WidgetSources with WidgetInspectorService, Diagnosticable {
  static Set<String>? _designRoots;
  DiagnosticsSerializationDelegate? _delegate;
  final _files = <String, (int, bool)>{};
  final _sites = <(int, int, int, String, bool), int>{};
  final _byNode = <int>[];

  bool add(Widget widget, String name) {
    final delegate = _delegate;
    if (delegate == null) return false;
    final location = _creationLocation(delegate, widget);
    if (location case {
      'file': final String file,
      'line': final int line,
      'column': final int column,
    }) {
      final roots = _designRoots ??= _libraryRoots(delegate);
      final (index, local) = _files.putIfAbsent(
        file,
        () => (
          _files.length,
          debugIsWidgetLocalCreation(widget) && !roots.any(file.startsWith),
        ),
      );
      final call = location['name'] as String? ?? name;
      final key = (index, line, column, call, local);
      _byNode.add(_sites.putIfAbsent(key, () => _sites.length + 1));
      return local;
    }
    _byNode.add(0);
    return false;
  }

  wire.FlutterSourceTable collect(int Function() traverse) {
    const group = 'mobileuse';
    final tracked = isWidgetCreationTracked();
    try {
      if (tracked) {
        getDetailsSubtree(toId(this, group)!, group, subtreeDepth: 0);
      }
      final count = traverse();
      if (tracked && _byNode.length != count) {
        throw StateError('Incomplete Flutter Inspector source table');
      }
    } finally {
      _delegate = null;
      if (tracked) disposeGroup(group);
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
    value._delegate = delegate;
    return result;
  }
}
