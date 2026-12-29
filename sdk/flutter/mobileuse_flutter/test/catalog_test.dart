import 'dart:async';

// Also exercise the SDK widgets on Flutter versions with separate UI packages.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobileuse_flutter/mobileuse_flutter.dart';

import 'snapshot_channel.dart';

typedef Node = Map<String, dynamic>;

Future<List<Node>> capture(WidgetTester tester) async {
  final data = await readSnapshot(tester, usePoints: true, flat: true);
  return data['nodes'] as List<Node>;
}

Node tagged(List<Node> nodes, String id) =>
    nodes.singleWhere((node) => node['testId'] == id);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() async {
    await MobileUseFlutter.bindSnapshotChannel();
  });

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMessageHandler(snapshotChannelName, null);
  });

  testWidgets('refreshes checkbox semantics without losing the element', (
    tester,
  ) async {
    var checked = false;
    var changes = 0;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: StatefulBuilder(
            builder: (context, update) => Checkbox(
              key: const ValueKey('archive'),
              value: checked,
              onChanged: changes == 2
                  ? null
                  : (value) => update(() {
                      checked = value!;
                      changes++;
                    }),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    int? original;
    for (var step = 0; step <= 2; step++) {
      if (step > 0) {
        await tester.tap(find.byKey(const ValueKey('archive')));
        await tester.pumpAndSettle();
      }
      final snapshot = await readSnapshot(tester, usePoints: true, flat: true);
      final box = tagged(snapshot['nodes'] as List<Node>, 'archive');
      final id = snapshot['elements']['byNode'][box['id'] - 1] as int;
      original ??= id;
      expect(id, original);
      expect(changes, step);
      expect(checked, step == 1);
      expect(box['state']['checked'], checked);
      expect(box['state']['enabled'], step < 2);
      expect(box['actions'], step == 2 ? isEmpty : equals(['click']));
    }
  });

  testWidgets('only a slider publishes its value and disabled actions clear', (
    tester,
  ) async {
    await tester.pumpWidget(
      Directionality(
        textDirection: TextDirection.ltr,
        child: Column(
          children: [
            for (final id in ['slider', 'button', 'disabled'])
              Semantics(
                key: ValueKey(id),
                container: true,
                slider: id == 'slider',
                button: id != 'slider',
                enabled: id != 'disabled',
                value: '75%',
                onTap: () => fail('capturing must not tap'),
                onLongPress: () => fail('capturing must not hold'),
                child: const SizedBox(width: 80, height: 44),
              ),
          ],
        ),
      ),
    );
    final nodes = await capture(tester);
    expect(tagged(nodes, 'slider')['value'], '75%');
    expect(tagged(nodes, 'button').containsKey('value'), isFalse);
    expect(tagged(nodes, 'button')['actions'], ['click', 'longClick']);
    expect(tagged(nodes, 'disabled')['state']['enabled'], isFalse);
    expect(tagged(nodes, 'disabled')['actions'], isEmpty);
  });

  testWidgets(
    'only lists with a nonzero extent own a scroll action at either edge',
    (tester) async {
      final vertical = ScrollController();
      final horizontal = ScrollController();
      addTearDown(vertical.dispose);
      addTearDown(horizontal.dispose);

      Widget list(String id, int count, [ScrollController? controller]) =>
          SizedBox(
            height: 100,
            child: ListView.builder(
              primary: false,
              key: ValueKey(id),
              scrollDirection: id == 'horizontal'
                  ? Axis.horizontal
                  : Axis.vertical,
              controller: controller,
              itemCount: count,
              itemExtent: 50,
              itemBuilder: (_, index) => Text('$id $index'),
            ),
          );

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Column(
              children: [
                list('horizontal', 500, horizontal),
                list('vertical', 500, vertical),
                list('short', 1),
                list('empty', 0),
              ],
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      Future<List<Node>> check() async {
        final nodes = await capture(tester);
        for (final id in ['horizontal', 'vertical', 'empty', 'short']) {
          final host = tagged(nodes, id);
          expect(host['state']['scrollable'], isTrue, reason: id);
          expect(
            host['actions'],
            id == 'horizontal' || id == 'vertical' ? ['scroll'] : [],
            reason: id,
          );
        }
        expect(
          nodes.where((n) => (n['actions'] as List).contains('scroll')),
          hasLength(2),
        );
        return nodes;
      }

      final first = await check();
      expect(first.any((node) => node['text'] == 'vertical 0'), isTrue);
      expect(first.any((node) => node['text'] == 'vertical 499'), isFalse);
      vertical.jumpTo(110);
      await tester.pumpAndSettle();
      final cached = (await check()).singleWhere(
        (n) => n['text'] == 'vertical 0',
      );
      expect(cached['visibility'], {'kind': 'offscreen', 'direction': 'above'});
      for (final controller in [vertical, horizontal]) {
        controller.jumpTo(controller.position.maxScrollExtent);
      }
      await tester.pumpAndSettle();
      final last = await check();
      expect(last.any((node) => node['text'] == 'vertical 499'), isTrue);
      expect(last.any((node) => node['text'] == 'horizontal 499'), isTrue);
    },
  );

  for (final dialog in [true, false]) {
    testWidgets(
      '${dialog ? 'dialog' : 'sheet'} blocks the page until its own action dismisses it',
      (tester) async {
        var calls = 0;
        const actionKey = ValueKey('confirm');
        const editKey = ValueKey('edit');
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: Builder(
                builder: (context) => Align(
                  alignment: Alignment.topLeft,
                  child: ElevatedButton(
                    key: editKey,
                    onPressed: () {
                      calls++;
                      Widget confirm(BuildContext context) => FilledButton(
                        key: actionKey,
                        onPressed: () => Navigator.of(context).pop(),
                        child: const Text('Save'),
                      );
                      if (dialog) {
                        unawaited(
                          showDialog<void>(
                            context: context,
                            builder: (ctx) =>
                                AlertDialog(actions: [confirm(ctx)]),
                          ),
                        );
                      } else {
                        unawaited(
                          showModalBottomSheet<void>(
                            context: context,
                            builder: confirm,
                          ),
                        );
                      }
                    },
                    child: const Text('Edit'),
                  ),
                ),
              ),
            ),
          ),
        );
        await tester.tap(find.byKey(editKey));
        await tester.pumpAndSettle();
        final open = await capture(tester);
        final barrierIds = open
            .where((n) => n['simpleName'] == 'ModalBarrier')
            .map((n) => n['id']);
        final edit = tagged(open, 'edit');
        expect(edit['visibility']['kind'], 'blocked');
        expect(barrierIds, contains(edit['visibility']['byId']));
        final confirm = tagged(open, 'confirm');
        expect(confirm['actions'], contains('click'));
        expect(confirm['visibility'], isNull);
        await tester.tap(find.byKey(actionKey));
        await tester.pumpAndSettle();
        final closed = await capture(tester);
        expect(tagged(closed, 'edit')['visibility'], isNull);
        expect(closed.any((n) => n['testId'] == 'confirm'), isFalse);
        expect(calls, 1);
      },
    );
  }

  testWidgets(
    'a transparent hit target blocks its sibling until it ignores pointers',
    (tester) async {
      final taps = <String>[];
      Widget button(String id) => FilledButton(
        key: ValueKey(id),
        onPressed: () => taps.add(id),
        child: Text(id),
      );
      for (final ignore in [false, true]) {
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: Center(
                child: SizedBox(
                  width: 200,
                  height: 64,
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      button('base'),
                      IgnorePointer(
                        ignoring: ignore,
                        child: Opacity(opacity: 0, child: button('cover')),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        final nodes = await capture(tester);
        final base = tagged(nodes, 'base');
        final cover = tagged(nodes, 'cover');
        expect(cover['visibility'], {'kind': 'hidden'});
        if (ignore) {
          expect(base['visibility'], isNull);
        } else {
          expect(base['visibility']['kind'], 'blocked');
          expect(base['visibility']['byId'], cover['id']);
        }
        await tester.tapAt(
          tester.getCenter(find.byKey(const ValueKey('base'))),
        );
        await tester.pumpAndSettle();
      }
      expect(taps, ['cover', 'base']);
    },
  );
}
