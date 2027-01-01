import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobileuse_flutter/mobileuse_flutter.dart';

import 'snapshot_channel.dart';

class _Controller extends Fake implements UiKitViewController {
  @override
  int get id => 44;
}

class _Mount extends LeafRenderObjectWidget {
  const _Mount();

  @override
  RenderUiKitView createRenderObject(BuildContext context) => RenderUiKitView(
    viewController: _Controller(),
    hitTestBehavior: PlatformViewHitTestBehavior.opaque,
    gestureRecognizers: const {},
  );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(MobileUseFlutter.bindSnapshotChannel);
  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMessageHandler(snapshotChannelName, null);
  });

  testWidgets(
    'a narrow absorber at the center leaves a second blocker on both sides',
    (tester) async {
      await tester.pumpWidget(
        Directionality(
          textDirection: TextDirection.ltr,
          child: Stack(
            fit: StackFit.expand,
            children: [
              const _Mount(),
              Listener(behavior: HitTestBehavior.opaque),
              const Positioned(
                left: 380,
                top: 0,
                bottom: 0,
                width: 40,
                child: AbsorbPointer(child: SizedBox.expand()),
              ),
            ],
          ),
        ),
      );

      final snapshot = await readSnapshot(tester, usePoints: true, flat: true);
      final nodes = snapshot['nodes'] as List<Map<String, dynamic>>;
      final mount = nodes.singleWhere(
        (n) => n['flutter']['platformViewId'] == 44,
      );
      final blockers = (mount['touch']['blockerIds'] as List).cast<int>();
      expect(mount['visibility']['inferred'], isTrue);
      expect(mount['visibility']['byId'], blockers.first);
      expect(blockers.map((id) => nodes[id - 1]['simpleName']), [
        'AbsorbPointer',
        'Listener',
      ]);
    },
  );
}
