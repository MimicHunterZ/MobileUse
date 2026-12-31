import 'dart:async';
import 'dart:convert';
import 'dart:developer' show ServiceExtensionResponse;

import 'package:flutter_test/flutter_test.dart';
import 'package:mobileuse_flutter/src/eval_bridge.dart';
import 'package:mobileuse_flutter/src/generated_protocol.dart' as wire;

Future<String> resolve(int session) async {
  final result = await MobileUseEvalBridge.resolve(
    wire.FlutterEvalResolveParams(
      target: wire.EvalUnbound(),
      session: session,
      pinTtlMs: 100,
    ),
    resolveVmServiceUri: () async => 'ws://127.0.0.1:8181/token=/ws',
  );
  return result.pinId;
}

Future<ServiceExtensionResponse> run(String id) => MobileUseEvalBridge.evaluate(
  wire.flutterEvalExtension,
  {'pinId': id, 'timeoutMs': '500'},
);

bool release(String id) =>
    MobileUseEvalBridge.release(wire.EvalReleaseParams(pinId: id)).released;

void main() {
  test('captures siblings before a nested lazy value mutates its parent', () {
    final list = <Object?>[];
    final map = <Object?, Object?>{};
    var reads = 0;
    Iterable<Object?> changeParents() sync* {
      reads++;
      list.clear();
      map.clear();
      yield null;
    }

    list.addAll([changeParents(), 2]);
    map.addAll({1: list, 'next': 3});
    expect(jsonDecode(encodeEvalValue(map)), {
      'value': [
        [
          1,
          [
            [null],
            2,
          ],
        ],
        ['next', 3],
      ],
      'handles': [],
    });
    expect(reads, 1);
    expect(list, isEmpty);
    expect(map, isEmpty);
  });

  test('map key and value can recurse without consuming sibling entries', () {
    final root = <Object?, Object?>{};
    final shared = <Object?>[1, 2];
    root[shared] = [root];
    root['again'] = shared;
    root[root] = {'leaf': false};
    final result = jsonDecode(encodeEvalValue(root));
    final handle = result['handles'].single;
    final entries = result['value'];
    expect(MobileUseEvalBridge.getSessionObject(handle), same(root));
    expect(entries[0][0], [1, 2]);
    expect(entries[0][1][0]['handle'], handle);
    expect(entries[1], [
      'again',
      [1, 2],
    ]);
    expect(entries[2][0]['handle'], handle);
    expect(entries[2][1], {'leaf': false});
  });

  test(
    'rejects malformed extension params without consuming the prepared body',
    () async {
      final id = await resolve(1);
      final pin = MobileUseEvalBridge.debugPeekPin(id)!;
      expect(pin.prepare(() async => 42), isTrue);
      for (final params in [
        {'timeoutMs': '500'},
        {'pinId': '', 'timeoutMs': '500'},
        {'pinId': id},
        for (final timeout in ['', '0', '-1', '1.5', '01', '+1', ' 10', '0x10'])
          {'pinId': id, 'timeoutMs': timeout},
      ]) {
        final response = await MobileUseEvalBridge.evaluate(
          wire.flutterEvalExtension,
          params,
        );
        expect(jsonDecode(response.errorDetail!)['code'], 'INVALID_ARGS');
      }
      final response = await MobileUseEvalBridge.evaluate(
        wire.flutterEvalExtension,
        {'isolateId': 'isolates/1', 'pinId': id, 'timeoutMs': '500'},
      );
      expect(jsonDecode(response.result!)['value'], 42);
    },
  );

  test('executes a prepared body once and awaits its result', () async {
    final id = await resolve(1);
    final pin = MobileUseEvalBridge.debugPeekPin(id)!;
    var calls = 0;
    expect(pin.prepare(() async => Future.value(++calls)), isTrue);
    expect(pin.prepare(() async => 0), isFalse);
    expect(calls, 0);
    final result = await run(id);
    expect(jsonDecode(result.result!), {'value': 1, 'handles': []});
    expect(jsonDecode((await run(id)).errorDetail!)['code'], 'STALE_REF');
    expect(pin.prepare(() async => 2), isFalse);
    expect(calls, 1);
    expect(release(id), isFalse);
  });

  testWidgets(
    'release, expiry and session replacement invalidate preparations',
    (tester) async {
      final released = await resolve(2);
      final late = MobileUseEvalBridge.debugPeekPin(released)!;
      expect(release(released), isTrue);
      expect(late.prepare(() async => 1), isFalse);

      final expired = await resolve(2);
      final pin = MobileUseEvalBridge.debugPeekPin(expired)!;
      expect(pin.prepare(() async => 2), isTrue);
      await tester.pump(const Duration(milliseconds: 101));
      expect(
        jsonDecode((await run(expired)).errorDetail!)['code'],
        'STALE_REF',
      );

      final stale = await resolve(2);
      final old = MobileUseEvalBridge.debugPeekPin(stale)!;
      final next = await resolve(3);
      expect(old.prepare(() async => 3), isFalse);
      expect(release(next), isTrue);
      expect(MobileUseEvalBridge.debugPendingPinCount, 0);
    },
  );

  testWidgets(
    'late objects after timeout, release or session change are never registered',
    (tester) async {
      for (final reason in ['timeout', 'release', 'close', 'session']) {
        final id = await resolve(4);
        final pending = Completer<Object>();
        final pin = MobileUseEvalBridge.debugPeekPin(id)!;
        expect(pin.prepare(() => pending.future), isTrue);
        final result = run(id);
        expect(MobileUseEvalBridge.debugPendingPinCount, 0);
        switch (reason) {
          case 'timeout':
            await tester.pump(const Duration(milliseconds: 501));
          case 'release':
            expect(release(id), isTrue);
          case 'close':
            expect(
              MobileUseEvalBridge.close(
                wire.FlutterEvalCloseParams(session: 4),
              ).released,
              isTrue,
            );
          case 'session':
            expect(release(await resolve(5)), isTrue);
        }
        expect(
          jsonDecode((await result).errorDetail!)['code'],
          reason == 'timeout' ? 'TIMEOUT' : 'DISCONNECTED',
        );
        var encoded = false;
        pending.complete(
          Iterable<Object>.generate(1, (_) {
            encoded = true;
            return Object();
          }),
        );
        await tester.pump();
        expect(encoded, isFalse);
        expect(MobileUseEvalBridge.debugSessionObjectCount, 0);
        expect(release(id), isFalse);
      }
    },
  );

  test('propagates application timeouts as execution failures', () async {
    final id = await resolve(6);
    final pin = MobileUseEvalBridge.debugPeekPin(id)!;
    expect(
      pin.prepare(() async {
        await Future<void>.value();
        throw TimeoutException('business');
      }),
      isTrue,
    );
    expect(jsonDecode((await run(id)).errorDetail!), {
      'code': 'EVAL_FAILED',
      'message': 'TimeoutException: business',
    });
  });
}
