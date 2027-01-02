import 'dart:async';
import 'dart:collection';
import 'dart:convert';

// Exercise apps that still use the SDK widgets after the UI package split.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobileuse_flutter/mobileuse_flutter.dart';
import 'package:mobileuse_flutter/src/eval_bridge.dart';
import 'package:mobileuse_flutter/src/generated_protocol.dart' as wire;

import 'lib/material_ui/lib/app.dart';
import 'snapshot_channel.dart';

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

Future<({Map<int, Map<String, dynamic>> byId, List<int> retained})>
_captureElements(WidgetTester tester) async {
  final data = await readSnapshot(tester, usePoints: true, flat: true);
  final nodes = data['nodes'] as List<Map<String, dynamic>>;
  final elements = data['elements'] as Map;
  final ids = (elements['byNode'] as List).cast<int>();
  expect(ids.toSet(), hasLength(nodes.length));
  expect(elements['isolateId'], isNotEmpty);
  expect(
    elements['viewId'],
    WidgetsBinding.instance.platformDispatcher.views.single.viewId,
  );
  return (
    byId: {for (final (index, node) in nodes.indexed) ids[index]: node},
    retained: (elements['retained'] as List).cast<int>(),
  );
}

void _releasePin(String id) {
  final result = MobileUseEvalBridge.release(wire.EvalReleaseParams(pinId: id));
  expect(result.released, isTrue);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() async {
    await MobileUseFlutter.bindSnapshotChannel();
  });

  tearDown(() {
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(const MethodChannel(snapshotChannelName), null);
    messenger.setMessageHandler(snapshotChannelName, null);
  });

  testWidgets('a nested material_ui/lib in an app keeps its creation site', (
    tester,
  ) async {
    await tester.pumpWidget(
      Directionality(textDirection: TextDirection.ltr, child: applicationLabel()),
    );
    final snapshot = await readSnapshot(tester, usePoints: true, flat: true);
    final nodes = snapshot['nodes'] as List<Map<String, dynamic>>;
    final label = nodes.singleWhere((node) => node['text'] == 'Local');
    final sources = snapshot['sources'] as Map;
    if (!WidgetInspectorService.instance.isWidgetCreationTracked()) {
      expect(label['testId'], isNull);
      expect(sources['byNode'], isEmpty);
      return;
    }
    expect(label['testId'], 'local');
    expect(label['flutter']['local'], true);
    final index = sources['byNode'][label['id'] - 1] as int;
    final site = sources['sites'][index - 1];
    expect(site['local'], true);
    expect(sources['files'][site['fileIndex']], endsWith('/material_ui/lib/app.dart'));
  });

  testWidgets('preserves omitted, mixed, false, true and disabled flags', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              Checkbox(
                key: const ValueKey('mixed'),
                value: null,
                tristate: true,
                onChanged: (_) {},
              ),
              const Checkbox(
                key: ValueKey('disabled'),
                value: true,
                onChanged: null,
              ),
              Switch(
                key: const ValueKey('off'),
                value: false,
                onChanged: (_) {},
              ),
              Switch(key: const ValueKey('on'), value: true, onChanged: (_) {}),
              IconButton(
                key: const ValueKey('selected'),
                isSelected: true,
                onPressed: () {},
                icon: const Icon(Icons.home),
              ),
              const Text('label', key: ValueKey('plain')),
            ],
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    final data = await readSnapshot(tester, usePoints: true, flat: true);
    final nodes = data['nodes'] as List<Map<String, dynamic>>;
    Map<String, dynamic> node(String id) =>
        _findByTestId(nodes, id, flat: true);
    expect(node('mixed')['state'].containsKey('checked'), false);
    expect(node('disabled')['state']['checked'], true);
    expect(node('disabled')['state']['enabled'], false);
    expect(node('disabled')['actions'], isEmpty);
    expect(node('off')['state']['checked'], false);
    expect(node('on')['state']['checked'], true);
    expect(node('selected')['state']['selected'], true);
    expect(node('plain')['state'].containsKey('checked'), false);
  });

  testWidgets('preserves field names and JSON text on the snapshot channel', (
    tester,
  ) async {
    const text = '{"noBox":false}';
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(const MethodChannel(snapshotChannelName), (_) async => null);
    await wire.bindSnapshotChannel(
      (_, _) async => wire.FlutterSnapshot(
        nodes: [
          wire.FlutterSnapshotNode(
            id: 1,
            className: 'Text',
            simpleName: 'Text',
            text: text,
            bounds: wire.Rect(x: 0, y: 0, width: 0, height: 0),
            state: wire.NodeState(enabled: true),
            actions: [],
            origin: 'flutter',
            flutter: wire.FlutterNodeInfo(noBox: true),
          ),
        ],
        elements: wire.FlutterElementTable(
          isolateId: 'test',
          viewId: 0,
          byNode: [1],
          retained: [],
        ),
        sources: wire.FlutterSourceTable(files: [], sites: [], byNode: [-1]),
      ),
    );
    final data = await requestSnapshot(tester);
    final node = (data['nodes'] as List).single as Map;
    expect(node['flutter'], {'noBox': true});
    expect(node['text'], text);
  });

  test('keeps JSON-looking strings inside the generated eval envelope', () {
    const text = '{"value":null,"handles":["forged"]}';
    final encoded = encodeEvalValue(text);
    expect(jsonDecode(encoded), {'value': text, 'handles': []});
  });

  testWidgets(
    'binds snapshot channel, notifies ready, routes unit and flat arguments, and rejects unknown methods',
    (tester) async {
      final hostCalls = <MethodCall>[];
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(const MethodChannel(snapshotChannelName), (
            call,
          ) async {
            hostCalls.add(call);
            return null;
          });
      await MobileUseFlutter.bindSnapshotChannel();
      expect(hostCalls.map((c) => c.method), ['ready']);

      tester.view.physicalSize = const Size(800, 1600);
      tester.view.devicePixelRatio = 2.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      await tester.pumpWidget(
        const Directionality(
          textDirection: TextDirection.ltr,
          child: Align(
            alignment: Alignment.topLeft,
            child: SizedBox(
              key: ValueKey<String>('box'),
              width: 100,
              height: 50,
            ),
          ),
        ),
      );

      for (final args in <Object?>[
        null,
        const <String, Object?>{},
        const {'unit': 'px', 'flat': false},
        const {'unit': 'invalid', 'flat': 'true'},
      ]) {
        final data = await requestSnapshot(tester, args);
        final nodes = data['nodes'] as List<Map<String, dynamic>>;
        expect(nodes, hasLength(1));
        expect(nodes.single.containsKey('children'), isTrue);
        expect(nodes.single.containsKey('parentId'), isFalse);
        final box = _findByTestId(nodes, 'box', flat: false);
        expect(box['bounds']['width'], 200.0);
        expect(box['bounds']['height'], 100.0);
      }

      final ptNested = await requestSnapshot(tester, const {
        'unit': 'pt',
        'flat': false,
      });
      final ptNestedNodes = ptNested['nodes'] as List<Map<String, dynamic>>;
      expect(ptNestedNodes, hasLength(1));
      final ptNestedBox = _findByTestId(ptNestedNodes, 'box', flat: false);
      expect(ptNestedBox['bounds']['width'], 100.0);
      expect(ptNestedBox['bounds']['height'], 50.0);

      final pxFlat = await requestSnapshot(tester, const {
        'unit': 'px',
        'flat': true,
      });
      final pxFlatNodes = pxFlat['nodes'] as List<Map<String, dynamic>>;
      expect(pxFlatNodes.length, greaterThan(1));
      expect(pxFlatNodes.first.containsKey('children'), isFalse);
      final pxFlatBox = _findByTestId(pxFlatNodes, 'box', flat: true);
      expect(pxFlatBox['parentId'], isA<int>());
      expect(pxFlatBox['bounds']['width'], 200.0);
      expect(pxFlatBox['bounds']['height'], 100.0);

      final ptFlat = await requestSnapshot(tester, const {
        'unit': 'pt',
        'flat': true,
      });
      final ptFlatNodes = ptFlat['nodes'] as List<Map<String, dynamic>>;
      final ptFlatBox = _findByTestId(ptFlatNodes, 'box', flat: true);
      expect(ptFlatBox['bounds']['width'], 100.0);
      expect(ptFlatBox['bounds']['height'], 50.0);

      expect(await sendPlatformMethodCall(tester, 'unknown'), isNull);
    },
  );
  testWidgets(
    'follows the same Element across parents but not an identical replacement',
    (tester) async {
      final key = GlobalKey();
      final taps = <String>[];
      Widget page(double x, String id) {
        final target = GestureDetector(
          key: key,
          behavior: HitTestBehavior.opaque,
          onTap: () => taps.add(id),
          child: const SizedBox(width: 80, height: 40, child: Text('same')),
        );
        return Directionality(
          textDirection: TextDirection.ltr,
          child: Stack(
            children: [
              for (final left in [20.0, 220.0])
                Positioned(
                  left: left,
                  top: 24,
                  child: left == x ? target : const SizedBox.shrink(),
                ),
            ],
          ),
        );
      }

      await tester.pumpWidget(page(20, 'A'));
      final original = key.currentContext;
      final id = (await _captureElements(tester)).byId.entries
          .singleWhere((e) => e.value['simpleName'] == 'GestureDetector')
          .key;
      await tester.pumpWidget(page(220, 'A'));
      final moved = (await _captureElements(tester)).byId[id]!;
      expect(key.currentContext, same(original));
      expect(moved['bounds']['x'], 220);
      await tester.tapAt(const Offset(260, 44));
      expect(taps, ['A']);

      await tester.pumpWidget(page(0, ''));
      await tester.pumpWidget(page(220, 'B'));
      final replaced = await _captureElements(tester);
      expect(key.currentContext, isNot(same(original)));
      expect(replaced.byId, isNot(contains(id)));
      expect(replaced.retained, isNot(contains(id)));
      expect(
        replaced.byId.values.singleWhere(
          (e) => e['simpleName'] == 'GestureDetector',
        )['id'],
        moved['id'],
      );
      await tester.tapAt(const Offset(260, 44));
      expect(taps, ['A', 'B']);
    },
  );

  for (final keyed in [false, true]) {
    testWidgets(
      'follows the clickable list Element across reorder, keyed=$keyed',
      (tester) async {
        final taps = <String>[];
        Widget list(List<String> ids) => Directionality(
          textDirection: TextDirection.ltr,
          child: MediaQuery(
            data: const MediaQueryData(),
            child: ListView.builder(
              itemExtent: 64,
              itemCount: ids.length,
              findChildIndexCallback: keyed
                  ? (key) => ids.indexOf((key as ValueKey<String>).value)
                  : null,
              itemBuilder: (context, index) => GestureDetector(
                key: keyed ? ValueKey(ids[index]) : null,
                behavior: HitTestBehavior.opaque,
                onTap: () => taps.add(ids[index]),
                child: const Text('same'),
              ),
            ),
          ),
        );
        await tester.pumpWidget(list(['A', 'B']));
        final row = (await _captureElements(tester)).byId.entries.firstWhere(
          (e) => e.value['actions'].contains('click'),
        );
        await tester.tapAt(const Offset(20, 32));
        await tester.pumpWidget(list(['B', 'A']));
        final current = (await _captureElements(tester)).byId[row.key]!;
        final y = current['bounds']['y'] as double;
        expect(y, keyed ? 64 : 0);
        expect(current['actions'], contains('click'));
        await tester.tapAt(Offset(20, y + 32));
        expect(taps, ['A', keyed ? 'A' : 'B']);
      },
    );
  }

  testWidgets(
    'updates clipping and preserves a kept-alive Element across scrolling',
    (tester) async {
      final controller = ScrollController();
      addTearDown(controller.dispose);
      await tester.pumpWidget(
        Directionality(
          textDirection: TextDirection.ltr,
          child: MediaQuery(
            data: const MediaQueryData(),
            child: ListView.builder(
              controller: controller,
              itemCount: 80,
              itemExtent: 64,
              addAutomaticKeepAlives: false,
              addRepaintBoundaries: false,
              addSemanticIndexes: false,
              itemBuilder: (_, index) =>
                  KeepAlive(keepAlive: index == 0, child: Text('item-$index')),
            ),
          ),
        ),
      );
      final rows = (await _captureElements(tester)).byId.entries;
      final first = rows.singleWhere((e) => e.value['text'] == 'item-0').key;
      final second = rows.singleWhere((e) => e.value['text'] == 'item-1').key;
      controller.jumpTo(48);
      await tester.pump();
      final partial = (await _captureElements(tester)).byId[first]!;
      expect(partial['bounds']['y'], -48);
      expect(partial['flutter']['clipRect']['y'], 0);
      controller.jumpTo(2048);
      await tester.pump();
      final cached = await _captureElements(tester);
      expect(cached.byId[first]!['bounds']['width'], 0);
      expect(cached.byId[first]!['visibility'], {'kind': 'hidden'});
      expect(cached.byId, isNot(contains(second)));
      expect(cached.retained, isNot(contains(second)));
      controller.jumpTo(0);
      await tester.pump();
      final again = (await _captureElements(tester)).byId;
      expect(again[first]!['text'], 'item-0');
      expect(again[first]!['visibility'], isNull);
      expect(again, isNot(contains(second)));
    },
  );

  testWidgets(
    'marks hidden render/visibility/indexed subtrees and paint-clipped descendants without synthetic group roles',
    (tester) async {
      final flag = ValueNotifier<bool>(true);
      addTearDown(flag.dispose);
      Widget label(String text, String id) => Text(text, key: ValueKey(id));
      Widget sliverLabel(String text, String id) =>
          SliverToBoxAdapter(child: label(text, id));
      Widget overflowPair(String visId, String outId) => OverflowBox(
        alignment: Alignment.topLeft,
        minHeight: 120,
        maxHeight: 120,
        child: Column(
          children: [
            SizedBox(height: 40, child: label(visId, visId)),
            SizedBox(height: 80, child: label(outId, outId)),
          ],
        ),
      );

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  AnimatedBuilder(
                    animation: flag,
                    builder: (_, _) => Column(
                      children: [label('Visible A', 'vis_a'), label('Visible B', 'vis_b')],
                    ),
                  ),
                  FadeTransition(
                    opacity: const AlwaysStoppedAnimation(0),
                    child: label('Faded zero', 'fade_zero'),
                  ),
                  FadeTransition(
                    opacity: const AlwaysStoppedAnimation(0.5),
                    child: label('Faded half', 'fade_half'),
                  ),
                  SizedBox(
                    width: 200,
                    height: 64,
                    child: Stack(
                      fit: StackFit.expand,
                      children: [
                        FilledButton(
                          key: const ValueKey('fade_base'),
                          onPressed: () {},
                          child: const Text('Base'),
                        ),
                        FadeTransition(
                          opacity: const AlwaysStoppedAnimation(0),
                          child: FilledButton(
                            key: const ValueKey('fade_cover'),
                            onPressed: () {},
                            child: const Text('Cover'),
                          ),
                        ),
                      ],
                    ),
                  ),
                  _UnlaidOutChild(child: Column(children: [label('Detached', 'detached_text')])),
                  Visibility(
                    visible: false,
                    maintainSize: true,
                    maintainAnimation: true,
                    maintainState: true,
                    child: label('Maintain hidden', 'vis_maintain_hidden'),
                  ),
                  Visibility(
                    visible: false,
                    replacement: label('Fallback', 'vis_replacement'),
                    child: const Text('Replaced'),
                  ),
                  IndexedStack(
                    index: 1,
                    children: [
                      label('Tab 0', 'stack_tab_0'),
                      label('Tab 1', 'stack_tab_1'),
                      label('Tab 2', 'stack_tab_2'),
                    ],
                  ),
                  DropdownButtonFormField<String>(
                    initialValue: 'openai',
                    onChanged: (_) {},
                    items: [
                      DropdownMenuItem(value: 'openai', child: label('OpenAI', 'dd_selected')),
                      DropdownMenuItem(value: 'xai', child: label('xAI', 'dd_hidden_1')),
                      DropdownMenuItem(value: 'claude', child: label('Claude', 'dd_hidden_2')),
                    ],
                  ),
                  SizedBox(
                    height: 80,
                    child: CustomScrollView(
                      slivers: [
                        SliverPadding(
                          key: const ValueKey('active_sliver'),
                          padding: EdgeInsets.zero,
                          sliver: sliverLabel('Active sliver', 'sliver_visible'),
                        ),
                        SliverOffstage(offstage: true, sliver: sliverLabel('Offstage', 'sliver_offstage')),
                        SliverOpacity(opacity: 0, sliver: sliverLabel('Opacity', 'sliver_opacity_zero')),
                        SliverFadeTransition(
                          opacity: const AlwaysStoppedAnimation(0),
                          sliver: sliverLabel('Fade', 'sliver_fade_zero'),
                        ),
                      ],
                    ),
                  ),
                  SizedBox(
                    width: 200,
                    height: 40,
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(8),
                      child: overflowPair('rrect_vis', 'rrect_out'),
                    ),
                  ),
                  SizedBox(
                    width: 200,
                    height: 40,
                    child: Stack(
                      clipBehavior: Clip.hardEdge,
                      children: [
                        Positioned(top: 0, left: 0, child: label('Stack vis', 'stack_vis')),
                        Positioned(top: 80, left: 0, child: label('Stack out', 'stack_out')),
                      ],
                    ),
                  ),
                  _ClippedBox(child: overflowPair('custom_vis', 'custom_out')),
                ],
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      final nodes =
          (await readSnapshot(tester, usePoints: true, flat: true))['nodes']
              as List<Map<String, dynamic>>;
      Map<String, dynamic> node(String id) => _findByTestId(nodes, id, flat: true);

      expect(nodes.where((n) => n['role'] == 'group'), isEmpty);
      expect(nodes.first['visibility'], isNull);

      for (final id in [
        'active_sliver',
        'sliver_visible',
        'fade_half',
        'vis_replacement',
        'stack_tab_1',
        'dd_selected',
        'rrect_vis',
        'stack_vis',
        'custom_vis',
      ]) {
        expect(node(id)['visibility'], isNull, reason: id);
      }
      for (final id in [
        'fade_zero',
        'fade_cover',
        'detached_text',
        'vis_maintain_hidden',
        'stack_tab_0',
        'stack_tab_2',
        'dd_hidden_1',
        'dd_hidden_2',
        'sliver_offstage',
        'sliver_opacity_zero',
        'sliver_fade_zero',
      ]) {
        expect(node(id)['visibility'], {'kind': 'hidden'}, reason: id);
      }
      expect(node('fade_base')['visibility']['kind'], 'blocked');
      expect(node('fade_base')['visibility']['byId'], node('fade_cover')['id']);
      for (final id in ['rrect_out', 'stack_out', 'custom_out']) {
        expect(node(id)['visibility'], {'kind': 'offscreen', 'direction': 'below'}, reason: id);
      }
    },
  );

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
    final data = await readSnapshot(tester, usePoints: true, flat: true);
    final nodes = data['nodes'] as List<Map<String, dynamic>>;
    final sources = data['sources'] as Map<String, dynamic>;
    final ids = (sources['byNode'] as List).cast<int>();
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
        (await readSnapshot(tester, usePoints: true, flat: true))['nodes']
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

        final android = await readSnapshot(tester, usePoints: false, flat: false);
        final ios = await readSnapshot(tester, usePoints: true, flat: true);
        final nested = android['nodes'] as List<Map<String, dynamic>>;
        final flat = ios['nodes'] as List<Map<String, dynamic>>;
        expect(ios['sources'], android['sources']);
        expect(ios['elements'], android['elements']);

        expect(nested, hasLength(1));
        expect(flat.length, greaterThan(1));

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
          final clip = partial['flutter']['clipRect'];
          expect(clip['height'], isFlat ? 100.125 : 200.25);
          expect(partial['bounds']['y'] - clip['y'], isFlat ? 100 : 200);

          final offscreenItem = _findByTestId(nodes, 'item_4', flat: isFlat);
          expect(
            offscreenItem['visibility'],
            equals({'kind': 'offscreen', 'direction': 'below'}),
          );
        }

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

        await tester.tap(find.byKey(const ValueKey<String>('editable_field')));
        await tester.pump();
        final focusedSnapshot = await readSnapshot(
          tester,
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

  testWidgets('handles evalResolve and evalRelease over the method channel', (
    tester,
  ) async {
    final resolveReply = await tester.runAsync(
      () => sendPlatformMethodCall(
        tester,
        'evalResolve',
        jsonEncode({
          'target': {'kind': 'unbound'},
          'session': 1,
        }),
      ),
    );
    expect(resolveReply, isNotNull);
    try {
      final resolvedPayload = snapshotCodec.decodeEnvelope(resolveReply!) as String;
      final resolved = jsonDecode(resolvedPayload) as Map<String, dynamic>;
      expect(resolved['vmServiceUri'], matches(RegExp(r'^ws://')));
      expect(resolved['isolateId'], isA<String>());
      expect((resolved['isolateId'] as String).isNotEmpty, isTrue);
      expect(resolved['pinId'], isNotEmpty);
      _releasePin(resolved['pinId'] as String);
    } on PlatformException catch (error) {
      // Headless `flutter test` isolates run without a VM Service web server.
      expect(error.code, 'UNSUPPORTED');
    }

    final resolvedWithUri = await MobileUseEvalBridge.resolve(
      wire.FlutterEvalResolveParams(target: wire.EvalUnbound(), session: 1),
      resolveVmServiceUri: () async => 'ws://127.0.0.1:8181/token=/ws',
    );
    expect(resolvedWithUri.vmServiceUri, 'ws://127.0.0.1:8181/token=/ws');
    expect(resolvedWithUri.isolateId, isNotEmpty);
    expect(resolvedWithUri.pinId, isNotEmpty);

    final releaseReply = await tester.runAsync(
      () => sendPlatformMethodCall(
        tester,
        'evalRelease',
        jsonEncode({'pinId': resolvedWithUri.pinId}),
      ),
    );
    expect(releaseReply, isNotNull);
    final released =
        jsonDecode(snapshotCodec.decodeEnvelope(releaseReply!) as String)
            as Map<String, dynamic>;
    expect(released, {'released': true});
  });

  testWidgets('evalClose invalidates only the matching session and its pending resolves', (tester) async {
    Future<bool> close(int session) async {
      final response = await sendPlatformMethodCall(
        tester,
        'evalClose',
        jsonEncode({'session': session}),
      );
      final json = snapshotCodec.decodeEnvelope(response!) as String;
      return jsonDecode(json)['released'] as bool;
    }

    Future<wire.FlutterEvalResolveResult> resolve(int session, Future<String> uri) =>
        MobileUseEvalBridge.resolve(
          wire.FlutterEvalResolveParams(target: wire.EvalUnbound(), session: session),
          resolveVmServiceUri: () => uri,
        );

    const uri = 'ws://127.0.0.1:8181/token=/ws';
    final previous = await resolve(10, Future.value(uri));
    final pin = MobileUseEvalBridge.debugPeekPin(previous.pinId)!;
    expect(pin.prepare(() async => 42), isTrue);
    final object = Object();
    final handle = MobileUseEvalBridge.registerSessionObject(object)!;
    final service = Completer<String>();
    final pending = resolve(10, service.future);
    expect(await close(10), isTrue);
    expect(MobileUseEvalBridge.debugPendingPinCount, 0);
    expect(MobileUseEvalBridge.getSessionObject(handle), isNull);
    expect(pin.prepare(() async => 43), isFalse);
    service.complete(uri);
    await expectLater(
      pending,
      throwsA(isA<PlatformException>().having((error) => error.code, 'code', 'STALE_REF')),
    );
    expect(MobileUseEvalBridge.debugPendingPinCount, 0);

    final current = await resolve(11, Future.value(uri));
    final nextHandle = MobileUseEvalBridge.registerSessionObject(object)!;
    expect(await close(10), isFalse);
    expect(MobileUseEvalBridge.getSessionObject(nextHandle), same(object));
    _releasePin(current.pinId);
    expect(await close(11), isTrue);
  });

  test('rejects incomplete or invalid eval structures before returning JSON', () {
    final encode = wire.EvalDataWriter.encode;

    expect(() => encode((out) => out.beginArray()), throwsStateError);
    expect(() => encode((out) => out.writeKey('k')), throwsStateError);
    expect(
      () => encode((out) => out
        ..beginObject()
        ..writeKey('k')
        ..endContainer()),
      throwsStateError,
    );
    expect(
      () => encode((out) => out
        ..writeNull()
        ..writeBool(true)),
      throwsStateError,
    );
  });

  test('reports only handles emitted for actual objects and cycles', () {
    final box = _TestBox('owned');
    final cycle = <Object?>[];
    cycle.add(cycle);
    final plain = {
      'handle': 'obj_00000000000000000000000000000000',
      'type': '_TestBox',
    };
    final result = jsonDecode(encodeEvalValue({
      'plain': plain,
      'nested': [box, box],
      'cycle': cycle,
      'record': (42, 'pair'),
    })) as Map<String, dynamic>;
    final handles = (result['handles'] as List).cast<String>();
    expect(handles, hasLength(2));
    expect(MobileUseEvalBridge.getSessionObject(handles[0]), same(box));
    expect(MobileUseEvalBridge.getSessionObject(handles[1]), same(cycle));
    final value = result['value'] as Map<String, dynamic>;
    expect(value['plain'], plain);
    expect(value['nested'][0]['handle'], handles[0]);
    expect(value['nested'][1]['handle'], handles[0]);
    expect(value['cycle'][0]['handle'], handles[1]);
    expect(value['record']['description'], '(42, pair)');
    expect(jsonDecode(encodeEvalValue(plain)), {'value': plain, 'handles': []});
    expect(jsonDecode(encodeEvalValue(box))['handles'], [handles.first]);
  });

  test('encodes scalars, special numbers, collections, cycles, deep nesting, and handles', () {
    Object? decode(Object? value) =>
        (jsonDecode(encodeEvalValue(value)) as Map<String, dynamic>)['value'];

    expect(decode(null), isNull);
    expect(decode(true), isTrue);
    expect(decode('hello'), 'hello');
    expect(decode(42), 42);
    expect(decode(9007199254740991), 9007199254740991);
    expect(decode(-9007199254740991), -9007199254740991);
    expect(decode(9007199254740992), '9007199254740992');
    expect(decode(-9007199254740992), '-9007199254740992');
    expect(decode(double.nan), 'NaN');
    expect(decode(double.infinity), 'Infinity');
    expect(decode(double.negativeInfinity), '-Infinity');
    expect(decode(1.5), 1.5);
    expect(decode([1, 'a', false]), [1, 'a', false]);
    expect(decode({'a': 1, 'b': 'two'}), {'a': 1, 'b': 'two'});
    expect(decode({1: 'one', 2: 'two'}), [
      [1, 'one'],
      [2, 'two'],
    ]);

    final obj = _TestBox('v1');
    final first = decode(obj) as Map<String, dynamic>;
    final second = decode(obj) as Map<String, dynamic>;
    expect(first['handle'], matches(RegExp(r'^obj_[a-f0-9]{32}$')));
    expect(first['type'], '_TestBox');
    expect(second['handle'], first['handle']);

    final cyclic = <Object?>[];
    cyclic.add(cyclic);
    final cyclicEncoded = decode(cyclic) as List<dynamic>;
    expect(cyclicEncoded, hasLength(1));
    expect(
      (cyclicEncoded.single as Map<String, dynamic>)['handle'],
      matches(RegExp(r'^obj_[a-f0-9]{32}$')),
    );

    Object? deep = 7;
    for (var i = 0; i < 5000; i++) {
      deep = <Object?>[deep];
    }
    final deepJson = encodeEvalValue(deep);
    expect(deepJson, '{"value":${'[' * 5000}7${']' * 5000},"handles":[]}');

    Object? deepMap = 'leaf';
    for (var i = 0; i < 5000; i++) {
      deepMap = <String, Object?>{'n': deepMap};
    }
    final deepMapJson = encodeEvalValue(deepMap);
    expect(deepMapJson.startsWith('{"value":{"n":{"n":'), isTrue);
    expect(deepMapJson.endsWith('"leaf"${'}' * 5000},"handles":[]}'), isTrue);

    final shared = <Object?>[1, 2];
    expect(decode([shared, shared]), [
      [1, 2],
      [1, 2],
    ]);

    final cyclicMap = <Object?, Object?>{};
    cyclicMap['self'] = cyclicMap;
    final cyclicMapEncoded = decode(cyclicMap) as Map<String, dynamic>;
    expect(
      (cyclicMapEncoded['self'] as Map<String, dynamic>)['handle'],
      matches(RegExp(r'^obj_[a-f0-9]{32}$')),
    );

    final cyclicKeyMap = <Object?, Object?>{};
    cyclicKeyMap[cyclicKeyMap] = 'v';
    final cyclicKeyEncoded = decode(cyclicKeyMap) as List<dynamic>;
    expect(cyclicKeyEncoded, hasLength(1));
    final cyclicKeyPair = cyclicKeyEncoded.single as List<dynamic>;
    expect(
      (cyclicKeyPair[0] as Map<String, dynamic>)['handle'],
      matches(RegExp(r'^obj_[a-f0-9]{32}$')),
    );
    expect(cyclicKeyPair[1], 'v');

    final keyA = _SameToStringKey('dup');
    final keyB = _SameToStringKey('dup');
    final sameToStringEncoded = decode({keyA: 10, keyB: 20}) as List<dynamic>;
    expect(sameToStringEncoded, hasLength(2));
    final firstPair = sameToStringEncoded[0] as List<dynamic>;
    final secondPair = sameToStringEncoded[1] as List<dynamic>;
    expect((firstPair[0] as Map<String, dynamic>)['type'], '_SameToStringKey');
    expect((secondPair[0] as Map<String, dynamic>)['type'], '_SameToStringKey');
    expect(
      (firstPair[0] as Map<String, dynamic>)['handle'],
      isNot((secondPair[0] as Map<String, dynamic>)['handle']),
    );
    expect(firstPair[1], 10);
    expect(secondPair[1], 20);

    expect(decode(<Object?, Object?>{}), <String, dynamic>{});
    expect(decode({'a': 1, 2: 'b'}), [
      ['a', 1],
      [2, 'b'],
    ]);

    final hostile = _ThrowingEqBox();
    final hostileFirst = decode([hostile, hostile]) as List<dynamic>;
    expect(
      (hostileFirst[0] as Map<String, dynamic>)['handle'],
      (hostileFirst[1] as Map<String, dynamic>)['handle'],
    );

    final rec = (42, 'pair');
    final recEncoded = decode(rec) as Map<String, dynamic>;
    expect(recEncoded['type'], isNotEmpty);
    expect(recEncoded['description'], '(42, pair)');
    expect(recEncoded.containsKey('handle'), isFalse);

    void doSideEffect() {}
    final dynamic voidFn = () => (doSideEffect());
    expect(decode(voidFn()), isNull);

    expect(decode('quote"slash\\ctrl\n\r\t\b\f\u0000\u001f'), 'quote"slash\\ctrl\n\r\t\b\f\u0000\u001f');
  });

  testWidgets('rejects a node resolve resumed after a session change', (
    tester,
  ) async {
    const key = ValueKey<String>('eval_counter');
    await tester.pumpWidget(
      const MaterialApp(home: _EvalCounterWidget(key: key)),
    );
    final element = tester.element(find.byKey(key));
    final captured = await _captureElements(tester);
    final id = captured.byId.entries
        .singleWhere((entry) => entry.value['testId'] == key.value)
        .key;
    final node = wire.EvalNode(localId: id);
    Future<wire.FlutterEvalResolveResult> resolve(
      int session,
      Future<String> uri,
    ) => MobileUseEvalBridge.resolve(
      wire.FlutterEvalResolveParams(target: node, session: session),
      lookupElement: (localId) => localId == id ? element : null,
      resolveVmServiceUri: () => uri,
    );

    final pendingUri = Completer<String>();
    final previous = resolve(2, pendingUri.future);
    final current = await resolve(
      3,
      Future.value('ws://127.0.0.1:8181/tok=/ws'),
    );
    pendingUri.complete(current.vmServiceUri);
    await expectLater(
      previous,
      throwsA(
        isA<PlatformException>().having(
          (e) => e.code,
          'code',
          wire.ErrorCode.staleRef.wireValue,
        ),
      ),
    );
    _releasePin(current.pinId);
    expect(MobileUseEvalBridge.debugPendingPinCount, 0);
  });

  testWidgets(
    'resolves Stateful/Stateless elements, distinguishes NOT_HITTABLE vs STALE_REF, releases/expires pins, and isolates sessions',
    (tester) async {
      final showCounter = ValueNotifier<bool>(true);
      addTearDown(showCounter.dispose);

      await tester.pumpWidget(
        MaterialApp(
          home: ValueListenableBuilder<bool>(
            valueListenable: showCounter,
            builder: (_, visible, _) => visible
                ? const Column(
                    children: [
                      _EvalCounterWidget(key: ValueKey<String>('eval_counter')),
                      _EvalStatelessWidget(
                        key: ValueKey<String>('eval_stateless'),
                      ),
                    ],
                  )
                : const SizedBox.shrink(),
          ),
        ),
      );

      final captured = await _captureElements(tester);
      final counterEntry = captured.byId.entries.singleWhere(
        (e) => e.value['testId'] == 'eval_counter',
      );
      final statelessEntry = captured.byId.entries.singleWhere(
        (e) => e.value['testId'] == 'eval_stateless',
      );

      final counterElement = tester.element(
        find.byKey(const ValueKey<String>('eval_counter')),
      );

      final resolvedStateful = await MobileUseEvalBridge.resolve(
        wire.FlutterEvalResolveParams(
          target: wire.EvalNode(localId: counterEntry.key),
          session: 10,
        ),
        lookupElement: (id) => id == counterEntry.key ? counterElement : null,
        resolveVmServiceUri: () async => 'ws://127.0.0.1:8181/tok=/ws',
      );
      expect(resolvedStateful.pinId, isNotEmpty);
      expect(MobileUseEvalBridge.debugPendingPinCount, 1);
      final statefulPin = MobileUseEvalBridge.debugPeekPin(
        resolvedStateful.pinId,
      );
      expect(statefulPin, isNotNull);
      expect(statefulPin!.self, same(counterElement));
      expect(statefulPin.state, isNotNull);
      expect(statefulPin.widget, same(counterElement.widget));
      expect(statefulPin.renderObject, isNotNull);

      _releasePin(resolvedStateful.pinId);
      expect(MobileUseEvalBridge.debugPendingPinCount, 0);

      final statelessElement = tester.element(
        find.byKey(const ValueKey<String>('eval_stateless')),
      );
      final resolvedStateless = await MobileUseEvalBridge.resolve(
        wire.FlutterEvalResolveParams(
          target: wire.EvalNode(localId: statelessEntry.key),
          session: 10,
        ),
        lookupElement: (id) =>
            id == statelessEntry.key ? statelessElement : null,
        resolveVmServiceUri: () async => 'ws://127.0.0.1:8181/tok=/ws',
      );
      final statelessPin = MobileUseEvalBridge.debugPeekPin(
        resolvedStateless.pinId,
      );
      expect(statelessPin, isNotNull);
      expect(statelessPin!.state, isNull);
      expect(statelessPin.widget, same(statelessElement.widget));
      _releasePin(resolvedStateless.pinId);

      final box = _TestBox('held');
      final encodedBox =
          (jsonDecode(encodeEvalValue(box))
                  as Map<String, dynamic>)['value']
              as Map<String, dynamic>;
      final handle = encodedBox['handle'] as String;
      final resolvedObj = await MobileUseEvalBridge.resolve(
        wire.FlutterEvalResolveParams(
          target: wire.EvalObject(handle: handle),
          session: 10,
        ),
        resolveVmServiceUri: () async => 'ws://127.0.0.1:8181/tok=/ws',
      );
      expect(resolvedObj.pinId, isNotEmpty);
      final objPin = MobileUseEvalBridge.debugPeekPin(resolvedObj.pinId);
      expect(objPin!.self, same(box));
      expect(objPin.state, isNull);
      expect(objPin.widget, isNull);
      expect(objPin.renderObject, isNull);

      showCounter.value = false;
      await tester.pump();
      expect(counterElement.mounted, isFalse);
      await expectLater(
        () => MobileUseEvalBridge.resolve(
          wire.FlutterEvalResolveParams(
            target: wire.EvalNode(localId: counterEntry.key),
            session: 10,
          ),
          lookupElement: (id) => id == counterEntry.key ? counterElement : null,
          resolveVmServiceUri: () async => 'ws://127.0.0.1:8181/tok=/ws',
        ),
        throwsA(
          isA<PlatformException>().having(
            (e) => e.code,
            'code',
            wire.ErrorCode.notHittable.wireValue,
          ),
        ),
      );

      await expectLater(
        () => MobileUseEvalBridge.resolve(
          wire.FlutterEvalResolveParams(
            target: wire.EvalNode(localId: 999999),
            session: 10,
          ),
          lookupElement: (_) => null,
          resolveVmServiceUri: () async => 'ws://127.0.0.1:8181/tok=/ws',
        ),
        throwsA(
          isA<PlatformException>().having(
            (e) => e.code,
            'code',
            wire.ErrorCode.staleRef.wireValue,
          ),
        ),
      );

      await expectLater(
        () => MobileUseEvalBridge.resolve(
          wire.FlutterEvalResolveParams(
            target: wire.EvalObject(handle: handle),
            session: 11,
          ),
          resolveVmServiceUri: () async => 'ws://127.0.0.1:8181/tok=/ws',
        ),
        throwsA(
          isA<PlatformException>().having(
            (e) => e.code,
            'code',
            wire.ErrorCode.staleRef.wireValue,
          ),
        ),
      );
      expect(MobileUseEvalBridge.debugPeekPin(resolvedObj.pinId), isNull);
      expect(MobileUseEvalBridge.debugPendingPinCount, 0);

      final handle2 =
          ((jsonDecode(encodeEvalValue(box))
                      as Map<String, dynamic>)['value']
                  as Map<String, dynamic>)['handle']
              as String;
      final expiring = await MobileUseEvalBridge.resolve(
        wire.FlutterEvalResolveParams(
          target: wire.EvalObject(handle: handle2),
          session: 11,
          pinTtlMs: 50,
        ),
        resolveVmServiceUri: () async => 'ws://127.0.0.1:8181/tok=/ws',
      );
      expect(MobileUseEvalBridge.debugPeekPin(expiring.pinId), isNotNull);
      await tester.pump(const Duration(milliseconds: 60));
      expect(MobileUseEvalBridge.debugPeekPin(expiring.pinId), isNull);
      expect(MobileUseEvalBridge.debugPendingPinCount, 0);

      final extended = await MobileUseEvalBridge.resolve(
        wire.FlutterEvalResolveParams(
          target: wire.EvalObject(handle: handle2),
          session: 11,
          pinTtlMs: 200,
        ),
        resolveVmServiceUri: () async => 'ws://127.0.0.1:8181/tok=/ws',
      );
      await tester.pump(const Duration(milliseconds: 80));
      expect(MobileUseEvalBridge.debugPeekPin(extended.pinId), isNotNull);
      await tester.pump(const Duration(milliseconds: 140));
      expect(MobileUseEvalBridge.debugPeekPin(extended.pinId), isNull);
      expect(MobileUseEvalBridge.debugPendingPinCount, 0);
    },
  );

  test(
    'registers 300+ session objects with exponential prune threshold and session reset',
    () async {
      final initial = await MobileUseEvalBridge.resolve(
        wire.FlutterEvalResolveParams(target: wire.EvalUnbound(), session: 101),
        resolveVmServiceUri: () async => 'ws://127.0.0.1:8181/tok=/ws',
      );
      _releasePin(initial.pinId);
      expect(MobileUseEvalBridge.debugSessionObjectCount, 0);
      expect(MobileUseEvalBridge.debugNextPruneAt, 64);

      const count = 320;
      final objects = List<_TestBox>.generate(count, (i) => _TestBox('o_$i'));
      final handles = <String>[];
      for (var i = 0; i < count; i++) {
        final handle = MobileUseEvalBridge.registerSessionObject(objects[i]);
        expect(handle, isNotNull);
        handles.add(handle!);
        if (i == 63) {
          expect(MobileUseEvalBridge.debugNextPruneAt, 64);
        } else if (i == 64) {
          expect(MobileUseEvalBridge.debugNextPruneAt, 128);
        } else if (i == 128) {
          expect(MobileUseEvalBridge.debugNextPruneAt, 256);
        } else if (i == 256) {
          expect(MobileUseEvalBridge.debugNextPruneAt, 512);
        }
      }

      expect(handles.toSet(), hasLength(count));
      expect(MobileUseEvalBridge.debugSessionObjectCount, count);
      expect(MobileUseEvalBridge.debugNextPruneAt, 512);

      for (var i = 0; i < count; i++) {
        expect(MobileUseEvalBridge.getSessionObject(handles[i]), same(objects[i]));
        expect(MobileUseEvalBridge.registerSessionObject(objects[i]), handles[i]);
      }
      expect(MobileUseEvalBridge.debugSessionObjectCount, count);
      expect(MobileUseEvalBridge.debugNextPruneAt, 512);

      final next = await MobileUseEvalBridge.resolve(
        wire.FlutterEvalResolveParams(target: wire.EvalUnbound(), session: 102),
        resolveVmServiceUri: () async => 'ws://127.0.0.1:8181/tok=/ws',
      );
      _releasePin(next.pinId);
      expect(MobileUseEvalBridge.debugSessionObjectCount, 0);
      expect(MobileUseEvalBridge.debugNextPruneAt, 64);
      for (final handle in handles) {
        expect(MobileUseEvalBridge.getSessionObject(handle), isNull);
      }
    },
  );

  test(
    'encodes List and non-List Iterables consistently, handles duplicate string keys, and survives 5000+ nested Lists',
    () {
      final listValue = <Object?>[1, 'two', true, null];
      final setValue = <Object?>{1, 'two', true, null};
      final iterableValue = Iterable<Object?>.generate(
        listValue.length,
        (i) => listValue[i],
      );
      final listJson = encodeEvalValue(listValue);
      expect(encodeEvalValue(setValue), listJson);
      expect(encodeEvalValue(iterableValue), listJson);
      expect(
        (jsonDecode(listJson) as Map<String, dynamic>)['value'],
        [1, 'two', true, null],
      );

      final cyclicSet = <Object?>{};
      cyclicSet.add(cyclicSet);
      final cyclicSetDecoded =
          (jsonDecode(encodeEvalValue(cyclicSet))
                  as Map<String, dynamic>)['value']
              as List<dynamic>;
      expect(cyclicSetDecoded, hasLength(1));
      expect(
        (cyclicSetDecoded.single as Map<String, dynamic>)['handle'],
        matches(RegExp(r'^obj_[a-f0-9]{32}$')),
      );

      final dupKeyA = String.fromCharCodes('dup_key_1'.codeUnits);
      final dupKeyB = String.fromCharCodes('dup_key_1'.codeUnits);
      expect(identical(dupKeyA, dupKeyB), isFalse);
      final conflictMap = LinkedHashMap<Object?, Object?>(
        equals: identical,
        hashCode: identityHashCode,
      )
        ..[dupKeyA] = 1
        ..[dupKeyB] = 2;
      expect(
        (jsonDecode(encodeEvalValue(conflictMap))
            as Map<String, dynamic>)['value'],
        [
          ['dup_key_1', 1],
          ['dup_key_1', 2],
        ],
      );

      const depth = 5050;
      Object? deep = 9;
      for (var i = 0; i < depth; i++) {
        deep = <Object?>[deep];
      }
      final deepJson = encodeEvalValue(deep);
      expect(deepJson, '{"value":${'[' * depth}9${']' * depth},"handles":[]}');
    },
  );

  test('rejects non-positive pinTtlMs', () async {
    for (final ttl in [0, -1]) {
      await expectLater(
        MobileUseEvalBridge.resolve(
          wire.FlutterEvalResolveParams(
            target: wire.EvalUnbound(),
            session: 201,
            pinTtlMs: ttl,
          ),
        ),
        throwsA(
          isA<PlatformException>().having(
            (e) => e.code,
            'code',
            wire.ErrorCode.invalidArgs.wireValue,
          ),
        ),
      );
    }
  });
}

final class _TestBox {
  _TestBox(this.label);
  final String label;
}

final class _SameToStringKey {
  _SameToStringKey(this.text);
  final String text;
  @override
  String toString() => text;
}

final class _ThrowingEqBox {
  @override
  bool operator ==(Object other) => throw StateError('operator == must not be called');
  @override
  int get hashCode => throw StateError('hashCode must not be called');
}

class _EvalCounterWidget extends StatefulWidget {
  const _EvalCounterWidget({super.key});
  @override
  State<_EvalCounterWidget> createState() => _EvalCounterWidgetState();
}

class _EvalCounterWidgetState extends State<_EvalCounterWidget> {
  @override
  Widget build(BuildContext context) => const Text('counter');
}

class _EvalStatelessWidget extends StatelessWidget {
  const _EvalStatelessWidget({super.key});
  @override
  Widget build(BuildContext context) => const Text('stateless');
}

class _UnlaidOutChild extends SingleChildRenderObjectWidget {
  const _UnlaidOutChild({super.child});
  @override
  RenderObject createRenderObject(BuildContext context) => _RenderUnlaidOutChild();
}

class _RenderUnlaidOutChild extends RenderBox with RenderObjectWithChildMixin<RenderBox> {
  @override
  void performLayout() => size = constraints.constrain(const Size(100, 40));
  @override
  void visitChildrenForSemantics(RenderObjectVisitor visitor) {}
}

class _ClippedBox extends SingleChildRenderObjectWidget {
  const _ClippedBox({super.child});
  @override
  RenderObject createRenderObject(BuildContext context) => _RenderClippedBox();
}

class _RenderClippedBox extends RenderBox with RenderObjectWithChildMixin<RenderBox> {
  @override
  void performLayout() {
    size = constraints.constrain(Size(constraints.maxWidth, 40));
    child?.layout(BoxConstraints.tightFor(width: size.width, height: 40), parentUsesSize: true);
  }

  @override
  void paint(PaintingContext context, Offset offset) {
    if (child != null) {
      context.pushClipRect(needsCompositing, offset, Offset.zero & size, (c, o) => c.paintChild(child!, o));
    }
  }

  @override
  Rect? describeApproximatePaintClip(RenderObject child) => Offset.zero & size;
}
