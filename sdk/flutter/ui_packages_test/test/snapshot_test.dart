import 'package:cupertino_ui/cupertino_ui.dart' as cupertino;
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart' hide TextField;
import 'package:material_ui/material_ui.dart' as material show TextField;
import 'package:mobileuse_flutter/mobileuse_flutter.dart';

import '../../mobileuse_flutter/test/snapshot_channel.dart';

class TextField extends StatelessWidget {
  const TextField({super.key});

  Never get decoration => throw StateError('Unrelated app widget');

  @override
  Widget build(BuildContext context) => const SizedBox.shrink();
}

class _SearchField extends material.TextField {
  const _SearchField({super.key, super.controller})
    : super(
        autofillHints: null,
        decoration: const InputDecoration(hintText: 'Search'),
      );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(MobileUseFlutter.bindSnapshotChannel);
  testWidgets('independent UI packages keep actions and values on app widgets', (
    tester,
  ) async {
    final query = TextEditingController(text: 'alice');
    final password = TextEditingController(text: 's3cr3t');
    addTearDown(query.dispose);
    addTearDown(password.dispose);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              _SearchField(key: const ValueKey('search'), controller: query),
              material.TextField(
                key: const ValueKey('password'),
                controller: password,
                autofillHints: null,
                obscureText: true,
                decoration: const InputDecoration(hintText: 'Password'),
              ),
              const TextField(key: ValueKey('unrelated')),
              const material.TextField(
                key: ValueKey('readonly'),
                readOnly: true,
                decoration: InputDecoration(hintText: 'Name'),
              ),
              const cupertino.CupertinoTextField(key: ValueKey('address')),
              Switch(key: const ValueKey('on'), value: true, onChanged: (_) {}),
              cupertino.CupertinoSwitch(
                key: const ValueKey('off'),
                value: false,
                onChanged: (_) {},
              ),
              Checkbox(
                key: const ValueKey('check'),
                value: false,
                onChanged: (_) {},
              ),
            ],
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    final snapshot = await readSnapshot(tester, usePoints: true, flat: true);
    final nodes = snapshot['nodes'] as List<Map<String, dynamic>>;
    Map<String, dynamic> field(String name) =>
        nodes.singleWhere((n) => n['testId'] == name);
    expect(field('unrelated').containsKey('hint'), isFalse);
    expect(field('search')['value'], 'alice');
    expect(field('search')['hint'], 'Search');
    expect(field('password').containsKey('value'), isFalse);
    expect(field('password')['hint'], 'Password');
    expect(field('readonly').containsKey('value'), isFalse);
    expect(field('readonly')['hint'], 'Name');
    expect(field('readonly')['actions'], isNot(contains('setText')));
    for (final id in ['search', 'password', 'address']) {
      expect(field(id)['actions'], contains('setText'), reason: id);
      expect(field(id)['state']['focused'], isFalse, reason: id);
    }
    // Every actionable node in these controls must be the public widget.
    final byId = {for (final node in nodes) node['id']: node};
    for (final node in nodes.where((n) => (n['actions'] as List).isNotEmpty)) {
      var parent = byId[node['parentId']];
      while (parent != null) {
        expect(
          parent['testId'],
          isNull,
          reason:
              "${node['simpleName']} duplicates actions under ${parent['testId']}",
        );
        parent = byId[parent['parentId']];
      }
    }
    for (final id in ['on', 'off', 'check']) {
      expect(field(id)['actions'], ['click'], reason: id);
      expect(field(id)['state']['checked'], id == 'on', reason: id);
    }
  });
}
