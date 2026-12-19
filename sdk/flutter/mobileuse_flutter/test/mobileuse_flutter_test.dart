import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobileuse_flutter/mobileuse_flutter.dart';

const _requiredKeys = <String>[
  'id',
  'simpleName',
  'className',
  'origin',
  'bounds',
  'actions',
  'state',
];

const _allowedActions = <String>{'click', 'longClick', 'setText', 'scroll'};

void _walkNested(
  List<Map<String, dynamic>> nodes,
  void Function(Map<String, dynamic> node) visitor,
) {
  for (final node in nodes) {
    visitor(node);
    final children = node['children'] as List<dynamic>;
    _walkNested(children.cast<Map<String, dynamic>>(), visitor);
  }
}

Map<String, dynamic> _findByTestId(
  List<Map<String, dynamic>> nodes,
  String testId, {
  required bool flat,
}) {
  if (flat) {
    return nodes.firstWhere((n) => n['testId'] == testId);
  }
  Map<String, dynamic>? match;
  _walkNested(nodes, (node) {
    if (node['testId'] == testId) match ??= node;
  });
  expect(match, isNotNull, reason: 'Expected node with testId=$testId');
  return match!;
}

class _EmptyClip extends CustomClipper<Rect> {
  @override
  Rect getClip(Size size) => Rect.fromLTWH(size.width / 2, 0, 0, size.height);

  @override
  bool shouldReclip(_EmptyClip oldClipper) => false;
}

void main() {
  testWidgets('tracks widget sites by local id only when tracking is enabled', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              for (final label in ['first', 'second'])
                ElevatedButton(onPressed: () {}, child: Text(label)),
            ],
          ),
        ),
      ),
    );
    final data = captureSnapshotForTest(usePoints: true, flat: true);
    final nodes = data['nodes'] as List<Map<String, dynamic>>;
    final sources = data['sources'] as Map<String, Object>;
    final ids = sources['byNode'] as List<int>;
    if (!WidgetInspectorService.instance.isWidgetCreationTracked()) {
      expect(ids, isEmpty);
      expect(sources['sites'], isEmpty);
      return;
    }
    expect(ids.length, nodes.length);
    final buttons = nodes.where((n) => n['simpleName'] == 'ElevatedButton');
    final sites = sources['sites'] as List;
    final buttonIds = buttons.map((node) => ids[node['id'] - 1]).toList();
    expect(buttonIds, hasLength(2));
    expect(buttonIds.first, buttonIds.last);
    final site = sites[buttonIds.first - 1];
    expect(site['call'], 'ElevatedButton');
    expect(site['local'], true);
    expect(
      (sources['files'] as List)[site['fileIndex']],
      endsWith('/mobileuse_flutter_test.dart'),
    );
    final ink = nodes.firstWhere((n) => n['simpleName'] == 'InkWell');
    expect(sites[ids[ink['id'] - 1] - 1]['local'], false);
  });

  testWidgets('a rotated empty clip remains empty', (tester) async {
    await tester.pumpWidget(
      Center(
        child: Transform.rotate(
          angle: 0.785398,
          child: ClipRect(
            clipper: _EmptyClip(),
            child: const SizedBox.square(
              key: ValueKey('empty'),
              dimension: 100,
            ),
          ),
        ),
      ),
    );
    final nodes =
        captureSnapshotForTest(usePoints: true, flat: true)['nodes']
            as List<Map<String, dynamic>>;
    final node = _findByTestId(nodes, 'empty', flat: true);
    expect(node['visibility']['kind'], 'offscreen');
  });

  testWidgets(
    'captures nested (px) and flat (pt) snapshots with semantics, visibility, and invariants',
    (tester) async {
      final semantics = tester.ensureSemantics();
      try {
        tester.view.physicalSize = const Size(800, 1600);
        tester.view.devicePixelRatio = 2.0;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);

        final editableController = TextEditingController(text: 'alice');
        final readOnlyController = TextEditingController(text: 'locked');
        final secretController = TextEditingController(text: 's3cr3t');
        addTearDown(editableController.dispose);
        addTearDown(readOnlyController.dispose);
        addTearDown(secretController.dispose);

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Text('Welcome', key: ValueKey<String>('welcome_text')),
                  TextField(
                    key: const ValueKey<String>('editable_field'),
                    controller: editableController,
                    decoration: const InputDecoration(hintText: 'Enter name'),
                  ),
                  TextField(
                    key: const ValueKey<String>('readonly_field'),
                    controller: readOnlyController,
                    readOnly: true,
                    decoration: const InputDecoration(hintText: 'Read only'),
                  ),
                  TextField(
                    key: const ValueKey<String>('secret_field'),
                    controller: secretController,
                    obscureText: true,
                    decoration: const InputDecoration(hintText: 'Password'),
                  ),
                  ElevatedButton(
                    key: const ValueKey<String>('enabled_btn'),
                    onPressed: () {},
                    child: const Text('Enabled'),
                  ),
                  const ElevatedButton(
                    key: ValueKey<String>('disabled_btn'),
                    onPressed: null,
                    child: Text('Disabled'),
                  ),
                  const Offstage(
                    offstage: true,
                    child: Text(
                      'Hidden offstage',
                      key: ValueKey<String>('offstage_text'),
                    ),
                  ),
                  const Opacity(
                    opacity: 0,
                    child: Text(
                      'Hidden opacity',
                      key: ValueKey<String>('opacity_text'),
                    ),
                  ),
                  SizedBox(
                    height: 60,
                    child: Stack(
                      children: [
                        Positioned.fill(
                          child: ElevatedButton(
                            key: const ValueKey<String>('covered_btn'),
                            onPressed: () {},
                            child: const Text('Covered'),
                          ),
                        ),
                        const Positioned.fill(
                          child: AbsorbPointer(
                            child: SizedBox.expand(
                              key: ValueKey<String>('absorb_overlay'),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  SizedBox(
                    height: 100.125,
                    child: ListView.builder(
                      key: const ValueKey<String>('items_list'),
                      itemExtent: 50,
                      itemCount: 12,
                      itemBuilder: (_, index) => Text(
                        'Item $index',
                        key: ValueKey<String>('item_$index'),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();

        final android = captureSnapshotForTest(usePoints: false, flat: false);
        final ios = captureSnapshotForTest(usePoints: true, flat: true);
        final nested = android['nodes'] as List<Map<String, dynamic>>;
        final flat = ios['nodes'] as List<Map<String, dynamic>>;
        expect(ios['sources'], android['sources']);

        expect(nested, hasLength(1));
        expect(flat.length, greaterThan(1));

        // Verify required RawNode fields on nested tree and collect preorder IDs.
        final preorder = <Map<String, dynamic>>[];
        final parents = <int, int>{};
        _walkNested(nested, (node) {
          for (final key in _requiredKeys) {
            expect(node.containsKey(key), isTrue, reason: 'Missing $key');
          }
          expect(node['origin'], equals('flutter'));
          expect(node['className'], equals('flutter.${node['simpleName']}'));
          expect(node['children'], isA<List<dynamic>>());
          expect(node.containsKey('parentId'), isFalse);

          final bounds = node['bounds'] as Map<String, dynamic>;
          expect(
            bounds.keys,
            containsAll(<String>['x', 'y', 'width', 'height']),
          );
          expect(bounds['x'], isA<double>());
          expect(bounds['y'], isA<double>());
          expect(bounds['width'], isA<double>());
          expect(bounds['height'], isA<double>());

          final actions = node['actions'] as List<dynamic>;
          expect(actions.every(_allowedActions.contains), isTrue);

          final state = node['state'] as Map<String, dynamic>;
          expect(state['enabled'], isA<bool>());

          preorder.add(node);
          for (final child in node['children']) {
            parents[child['id'] as int] = node['id'] as int;
          }
        });
        expect(
          preorder.map((node) => node['id']),
          equals(List<int>.generate(preorder.length, (i) => i + 1)),
        );

        expect(flat, hasLength(preorder.length));
        for (final (index, row) in flat.indexed) {
          for (final key in _requiredKeys) {
            expect(row.containsKey(key), isTrue, reason: 'Missing $key');
          }
          expect(row.containsKey('children'), isFalse);
          final nestedNode = preorder[index];
          final id = nestedNode['id'] as int;
          expect(row.containsKey('parentId'), parents.containsKey(id));
          expect(row['parentId'], parents[id], reason: 'Parent of @$id');
          for (final key in [
            'id',
            'className',
            'testId',
            'text',
            'visibility',
          ]) {
            expect(row[key], nestedNode[key], reason: '$key of @$id');
          }
          final visibility = row['visibility'];
          if (visibility?['kind'] == 'blocked') {
            final blocker = visibility['byId'] as int;
            expect(blocker, inInclusiveRange(1, flat.length));
            expect(flat[blocker - 1]['simpleName'], visibility['byName']);
          }
        }

        // Verify widget semantics, text/value/hint, and visibility in both modes.
        for (final mode in [
          (nodes: nested, flat: false),
          (nodes: flat, flat: true),
        ]) {
          final nodes = mode.nodes;
          final isFlat = mode.flat;

          final textNode = _findByTestId(nodes, 'welcome_text', flat: isFlat);
          expect(textNode['text'], equals('Welcome'));
          expect(textNode['actions'], isEmpty);

          final editable = _findByTestId(nodes, 'editable_field', flat: isFlat);
          expect(editable['value'], equals('alice'));
          expect(editable['hint'], equals('Enter name'));
          expect(
            editable['actions'],
            containsAll(<String>['click', 'setText']),
          );
          expect(editable['state']['enabled'], isTrue);
          expect(editable['state']['focused'], isFalse);

          final readOnly = _findByTestId(nodes, 'readonly_field', flat: isFlat);
          expect(readOnly['value'], equals('locked'));
          expect(readOnly['hint'], equals('Read only'));
          expect(readOnly['actions'], isNot(contains('setText')));

          final secret = _findByTestId(nodes, 'secret_field', flat: isFlat);
          expect(secret.containsKey('value'), isFalse);
          expect(secret['hint'], equals('Password'));
          expect(secret['actions'], contains('setText'));

          final enabledBtn = _findByTestId(nodes, 'enabled_btn', flat: isFlat);
          expect(enabledBtn['state']['enabled'], isTrue);
          expect(enabledBtn['actions'], contains('click'));

          final disabledBtn = _findByTestId(
            nodes,
            'disabled_btn',
            flat: isFlat,
          );
          expect(disabledBtn['state']['enabled'], isFalse);
          expect(disabledBtn['actions'], isEmpty);

          final offstageText = _findByTestId(
            nodes,
            'offstage_text',
            flat: isFlat,
          );
          expect(offstageText['visibility'], equals({'kind': 'hidden'}));

          final opacityText = _findByTestId(
            nodes,
            'opacity_text',
            flat: isFlat,
          );
          expect(opacityText['visibility'], equals({'kind': 'hidden'}));

          final coveredBtn = _findByTestId(nodes, 'covered_btn', flat: isFlat);
          final blockedVis = coveredBtn['visibility'] as Map<String, dynamic>?;
          expect(blockedVis, isNotNull);
          expect(blockedVis!['kind'], equals('blocked'));
          expect(blockedVis['inferred'], isTrue);
          expect(blockedVis['byId'], isA<int>());
          expect(blockedVis['byName'], isA<String>());

          final listView = _findByTestId(nodes, 'items_list', flat: isFlat);
          expect(listView['state']['scrollable'], isTrue);
          expect(listView['actions'], contains('scroll'));

          final partial = _findByTestId(nodes, 'item_2', flat: isFlat);
          final clip = partial['ext']['clipRect'];
          expect(clip['height'], isFlat ? 100.125 : 200.25);
          expect(partial['bounds']['y'] - clip['y'], isFlat ? 100 : 200);

          final offscreenItem = _findByTestId(nodes, 'item_4', flat: isFlat);
          expect(
            offscreenItem['visibility'],
            equals({'kind': 'offscreen', 'direction': 'below'}),
          );
        }

        // Verify usePoints coordinate scaling vs devicePixelRatio (2.0).
        final pxBounds =
            _findByTestId(nested, 'enabled_btn', flat: false)['bounds']
                as Map<String, dynamic>;
        final ptBounds =
            _findByTestId(flat, 'enabled_btn', flat: true)['bounds']
                as Map<String, dynamic>;
        final dpr = tester.view.devicePixelRatio;
        for (final key in ['x', 'y', 'width', 'height']) {
          expect(pxBounds[key], ptBounds[key] * dpr);
        }

        // Verify focused state updates when tapping the editable TextField.
        await tester.tap(find.byKey(const ValueKey<String>('editable_field')));
        await tester.pump();
        final focusedSnapshot = captureSnapshotForTest(
          usePoints: false,
          flat: false,
        );
        final focusedField = _findByTestId(
          focusedSnapshot['nodes'] as List<Map<String, dynamic>>,
          'editable_field',
          flat: false,
        );
        expect(focusedField['state']['focused'], isTrue);
      } finally {
        semantics.dispose();
      }
    },
  );
}
