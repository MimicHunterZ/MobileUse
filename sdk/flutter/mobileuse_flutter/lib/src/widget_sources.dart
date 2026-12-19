import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';

class WidgetSources with WidgetInspectorService {
  Map<String, Object> collect(List<Widget> widgets) {
    final files = <String, int>{};
    final sites = <(int, int, int, String, bool), int>{};
    final byNode = <int>[];
    if (isWidgetCreationTracked()) {
      final batch = _Batch((delegate) {
        for (final widget in widgets) {
          final node = DiagnosticsProperty<Widget>(null, widget);
          final location = delegate.additionalNodeProperties(
            node,
          )['creationLocation'];
          if (location case {
            'file': final String file,
            'line': final int line,
            'column': final int column,
          }) {
            final fileIndex = files.putIfAbsent(file, () => files.length);
            final call =
                location['name'] as String? ?? widget.runtimeType.toString();
            final key = (
              fileIndex,
              line,
              column,
              call,
              debugIsWidgetLocalCreation(widget),
            );
            byNode.add(sites.putIfAbsent(key, () => sites.length + 1));
          } else {
            byNode.add(0);
          }
        }
      });
      const group = 'mobileuse';
      try {
        getDetailsSubtree(toId(batch, group)!, group, subtreeDepth: 0);
      } finally {
        disposeGroup(group);
      }
    }
    return {
      'files': files.keys.toList(),
      'sites': [
        for (final (fileIndex, line, column, call, local) in sites.keys)
          {
            'fileIndex': fileIndex,
            'line': line,
            'column': column,
            'call': call,
            'local': local,
          },
      ],
      'byNode': byNode,
    };
  }
}

// Request the Inspector's delegate once, without serializing each widget's properties.
class _Batch with Diagnosticable {
  _Batch(this.read);
  final void Function(DiagnosticsSerializationDelegate) read;

  @override
  DiagnosticsNode toDiagnosticsNode({
    String? name,
    DiagnosticsTreeStyle? style,
  }) => _BatchNode(value: this, name: name, style: style);
}

class _BatchNode extends DiagnosticableNode<_Batch> {
  _BatchNode({required super.value, super.name, required super.style});

  @override
  Map<String, Object?> toJsonMap(DiagnosticsSerializationDelegate delegate) {
    final result = super.toJsonMap(delegate);
    value.read(delegate);
    return result;
  }
}
