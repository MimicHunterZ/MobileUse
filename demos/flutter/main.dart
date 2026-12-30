import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:isolate';
import 'dart:ui' show DartPluginRegistrant;

import 'package:flutter/cupertino.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'eval_scene.dart';

const channel = MethodChannel('probe');
final nav = GlobalKey<NavigatorState>();
final email = TextEditingController(text: 'contact@example.test');
final password = TextEditingController(text: 'hidden-password-42');
final defaultFocus = FocusNode();
final explicitFocus = FocusNode();

void record(String event) {
  File('${Directory.systemTemp.path}/taps-$pid').writeAsStringSync(
    '$event\n',
    mode: FileMode.append,
  );
}

class DemoBinding extends WidgetsFlutterBinding {
  bool remount = false;

  @override
  void hitTestInView(HitTestResult result, Offset position, int viewId) {
    super.hitTestInView(result, position, viewId);
    if (remount) {
      remount = false;
      unawaited(channel.invokeMethod<void>('remount'));
    }
  }
}

class LeftQuarter extends CustomClipper<Rect> {
  @override
  Rect getClip(Size size) => Offset.zero & Size(size.width / 4, size.height);

  @override
  bool shouldReclip(LeftQuarter oldClipper) => false;
}

Future<void> main(List<String> args) async {
  if (args.contains('dual-C')) {
    await Future<void>.delayed(const Duration(seconds: 11));
    BindingBase.debugZoneErrorsAreFatal = true;
    await runZoned(() async {
      DemoBinding();
      await Isolate.run(() {
        DartPluginRegistrant.ensureInitialized();
        assert(BindingBase.debugBindingType() == null);
      });
      await start();
    });
    return;
  }
  if (args.contains('remount')) DemoBinding();
  WidgetsFlutterBinding.ensureInitialized();
  await start();
}

Future<Widget> menu() async {
  final source = await rootBundle.loadString('scenarios.json');
  final entries = (jsonDecode(source) as List).cast<Map<String, dynamic>>();
  final tiles = <Widget>[];
  for (final entry in entries) {
    final platform = entry['platform'];
    if (platform != null && platform != Platform.operatingSystem) continue;
    if (entry['menu'] == false) continue;
    final id = entry['id'] as String;
    final page = entry['page'] as String? ?? id;
    tiles.add(
      ListTile(
        title: Text(entry['title'] as String),
        subtitle: Text(id),
        onTap: () => channel.invokeMethod<void>('open', page),
      ),
    );
  }
  return ListView(children: tiles);
}

Future<void> start() async {
  final scene = await channel.invokeMethod<String>('scene');
  if (scene == 'regression') {
    Future<UiKitViewController> create(int id) =>
        PlatformViewsService.initUiKitView(
          id: id,
          viewType: 'native',
          layoutDirection: TextDirection.ltr,
        );
    final first = await create(42);
    if (await channel.invokeMethod<bool>('missingView') != true) {
      throw StateError('Platform view lookup failed');
    }
    final second = await create(43);
    await first.dispose();
    await second.dispose();
    if (await channel.invokeMethod<bool>('disposedViews') != true) {
      throw StateError('Disposed platform view lookup was not cleared');
    }
  }
  if (scene!.startsWith('dual-')) {
    GestureBinding.instance.pointerRouter.addGlobalRoute((event) {
      if (event is PointerDownEvent) {
        record('$scene ${event.viewId} ${event.pointer} ${event.position.dx} ${event.position.dy}');
      }
    });
  }
  final directory = scene == 'menu' ? await menu() : null;
  runApp(
    MaterialApp(
      debugShowCheckedModeBanner: false,
      navigatorKey: nav,
      home: Scaffold(
        appBar: scene.startsWith('mixed-') ? null : AppBar(
          title: Text(scene == 'menu' ? 'Flutter 场景目录' : 'Snapshot / $scene'),
          backgroundColor: Colors.teal.shade100,
        ),
        body: directory ?? (scene.startsWith('mixed-') ? mixedPage(scene) : page(scene)),
        floatingActionButton: scene == 'dialog'
            ? FloatingActionButton(
                onPressed: () {},
                child: const Icon(Icons.add),
              )
            : null,
      ),
    ),
  );
  await WidgetsBinding.instance.endOfFrame;
  final context = nav.currentContext!;
  if (!context.mounted) return;
  if (scene == 'dialog') {
    showDialog<void>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('保存修改？'),
        actions: [
          TextButton(onPressed: () {}, child: const Text('取消')),
          FilledButton(onPressed: () {}, child: const Text('保存')),
        ],
      ),
    );
  }
  if (scene == 'sheet') {
    showModalBottomSheet<void>(
      context: context,
      builder: (c) => SizedBox(
        height: 220,
        child: Center(
          child: FilledButton(onPressed: () {}, child: const Text('应用筛选')),
        ),
      ),
    );
  }
  if (scene == 'overlay') {
    nav.currentState!.overlay!.insert(
      OverlayEntry(
        builder: (c) => Center(
          child: FilledButton(onPressed: () {}, child: const Text('浮层操作')),
        ),
      ),
    );
  }
}

class Header extends StatelessWidget {
  const Header({super.key});
  @override
  Widget build(BuildContext context) => const Text('Flutter header');
}

class ProductCard extends StatelessWidget {
  const ProductCard(this.title, {super.key});
  final String title;
  @override
  Widget build(BuildContext context) => Column(
    children: [
      Text(title),
      const Text('¥299'),
      ElevatedButton(onPressed: () {}, child: const Text('加入购物车')),
      GestureDetector(
        onTap: () {},
        child: Row(
          children: [
            const Text('详情'),
            TextButton(onPressed: () {}, child: const Text('收藏')),
          ],
        ),
      ),
    ],
  );
}

class PaintedAction extends StatelessWidget {
  const PaintedAction({super.key});

  @override
  Widget build(BuildContext context) => Semantics(
    container: true,
    button: true,
    label: '自绘',
    onTap: () {},
    onLongPress: () {},
    child: CustomPaint(size: const Size(54, 40), painter: ActionPainter()),
  );
}

class ActionPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawCircle(
      size.center(Offset.zero),
      18,
      Paint()..color = Colors.teal,
    );
  }

  @override
  bool shouldRepaint(ActionPainter oldDelegate) => false;
}

Widget nativeView(String viewType, {Object? creationParams}) {
  if (Platform.isIOS) {
    return UiKitView(
      viewType: viewType,
      creationParams: creationParams,
      creationParamsCodec: creationParams == null
          ? null
          : const StandardMessageCodec(),
    );
  }
  return AndroidView(
    viewType: viewType,
    creationParams: creationParams,
    creationParamsCodec: creationParams == null
        ? null
        : const StandardMessageCodec(),
  );
}


Widget mixedPage(String scene) {
  if (scene == 'mixed-reverse') {
    return Center(
      child: GestureDetector(
        key: const ValueKey('target'),
        behavior: HitTestBehavior.opaque,
        onTap: () => record('D'),
        child: const SizedBox(width: 300, height: 80, child: Center(child: Text('D'))),
      ),
    );
  }
  final full = scene == 'mixed-full';
  final layered = scene == 'mixed-layers';
  final controller = ScrollController();
  final content = Column(
    mainAxisAlignment: MainAxisAlignment.center,
    children: [
      SizedBox(
        width: 360,
        height: 360,
        child: SingleChildScrollView(
          controller: controller,
          child: SizedBox(
            height: 420,
            child: Stack(children: [
              Positioned(left: 0, right: 0, top: 0, height: 360, child: nativeView('native')),
              Positioned(
                top: scene == 'mixed-A' ? 0 : 120,
                left: layered ? 40 : (full ? 0 : 130),
                right: layered ? 40 : (full ? 0 : 30),
                height: 120,
                child: IgnorePointer(
                  ignoring: scene == 'mixed-pass',
                  child: GestureDetector(
                    key: const ValueKey('cover'),
                    behavior: HitTestBehavior.opaque,
                    onTap: () => record('cover'),
                    child: const ColoredBox(color: Colors.red),
                  ),
                ),
              ),
              if (layered)
                Positioned(
                  top: 120, left: 160, right: 160, height: 120,
                  child: GestureDetector(
                    key: const ValueKey('top'),
                    behavior: HitTestBehavior.opaque,
                    onTap: () => record('top'),
                    child: const ColoredBox(color: Colors.blue),
                  ),
                ),
              if (layered)
                Positioned.fill(
                  child: Listener(
                    behavior: HitTestBehavior.translucent,
                    onPointerDown: (_) {},
                    child: GestureDetector(
                      behavior: HitTestBehavior.translucent,
                      child: const SizedBox.expand(),
                    ),
                  ),
                ),
            ]),
          ),
        ),
      ),
      TextButton(onPressed: () => controller.jumpTo(60), child: const Text('Shift')),
    ],
  );
  return scene == 'mixed-A' ? Transform.scale(scale: 0.8, child: content) : content;
}

Widget page(String scene) {
  switch (scene) {
    case 'doubletap':
      return GestureDetector(
        key: const ValueKey('double'),
        behavior: HitTestBehavior.opaque,
        onTap: () => record('single'),
        onDoubleTap: () => record('double'),
        child: const Center(child: Text('Double tap')),
      );
    case 'drag':
      void trace(String kind, PointerEvent event) {
        final position = event.position;
        record('$kind ${event.timeStamp.inMilliseconds} ${position.dx} ${position.dy}');
      }
      return Listener(
        onPointerDown: (event) => trace('down', event),
        onPointerMove: (event) => trace('move', event),
        onPointerUp: (event) => trace('up', event),
        onPointerCancel: (event) => trace('cancel', event),
        child: Column(
          children: [
            GestureDetector(
              key: const ValueKey('source'),
              behavior: HitTestBehavior.opaque,
              onPanEnd: (_) => record('dragged'),
              onLongPressEnd: (_) => record('held'),
              child: const SizedBox(height: 120, child: Center(child: Text('Source'))),
            ),
            const SizedBox(height: 120),
            const SizedBox(
              key: ValueKey('destination'),
              height: 100,
              child: Center(child: Text('Destination')),
            ),
          ],
        ),
      );
    case 'swipe':
      return NotificationListener<ScrollEndNotification>(
        onNotification: (event) {
          record('offset ${event.metrics.pixels}');
          return false;
        },
        child: ListView.builder(
          itemCount: 20,
          itemExtent: 160,
          itemBuilder: (_, index) => GestureDetector(
            key: ValueKey('item-$index'),
            behavior: HitTestBehavior.opaque,
            onTap: () => record('tap $index'),
            onLongPress: () => record('long $index'),
            onHorizontalDragEnd: (_) => record('horizontal $index'),
            child: Center(child: Text('Item $index')),
          ),
        ),
      );
    case 'longpress':
      var count = 0;
      return Column(
        children: [
          Listener(
            onPointerDown: (e) => record('down ${e.timeStamp.inMilliseconds}'),
            onPointerUp: (e) => record('up ${e.timeStamp.inMilliseconds}'),
            onPointerCancel: (_) => record('cancel'),
            child: StatefulBuilder(
              builder: (context, update) => GestureDetector(
                key: const ValueKey('press'),
                behavior: HitTestBehavior.opaque,
                onTap: () => record('tap'),
                onLongPress: () {
                  record('long');
                  update(() => count++);
                },
                child: SizedBox(
                  height: 120,
                  child: Center(child: Text('Holds $count')),
                ),
              ),
            ),
          ),
          TextButton(onPressed: () => record('next'), child: const Text('Next')),
        ],
      );
    case 'transition':
      void navigate() {
        nav.currentState!.pushReplacement(
          MaterialPageRoute<void>(
            builder: (_) => const Scaffold(body: Center(child: Text('新页面'))),
          ),
        );
      }
      return Center(
        child: ElevatedButton(
          onPressed: navigate,
          child: const Text('旧页面'),
        ),
      );
    case 'timeout':
      return Center(
        child: ElevatedButton(
          // Let synchronous Android touch dispatch return before blocking the UI.
          onPressed: () => Timer.run(() {
            record('paused');
            sleep(const Duration(seconds: 3));
            record('resumed');
          }),
          child: const Text('暂停'),
        ),
      );
    case 'dual-A':
    case 'dual-B':
    case 'dual-C':
      return Column(
        children: [
          SizedBox(
            height: 72,
            child: Stack(children: [
              Positioned.fill(child: nativeView('native')),
              Positioned(
                top: 10, left: 16, width: 24, height: 24,
                child: GestureDetector(
                  key: const ValueKey('dual-cover'),
                  behavior: HitTestBehavior.opaque,
                  onTap: () => record('cover'),
                  child: const ColoredBox(color: Colors.red),
                ),
              ),
            ]),
          ),
          const SizedBox(height: 36),
          GestureDetector(
            onTap: () => record(scene),
            child: Transform.scale(
              scale: 1.25,
              child: SizedBox(
                width: 96,
                height: 40,
                child: ColoredBox(
                  key: const ValueKey('marker'),
                  color: scene == 'dual-A'
                      ? const Color(0xffe81358)
                      : const Color(0xff0073cb),
                ),
              ),
            ),
          ),
          ElevatedButton(
            onPressed: () async {
              if (scene != 'dual-A') return;
              await channel.invokeMethod<void>('restart');
              record('restarted');
            },
            child: switch (scene) {
              'dual-A' => const Text('dual-A'),
              'dual-B' => const Text('dual-B'),
              _ => const Text('dual-C'),
            },
          ),
        ],
      );
    case 'groups':
      return const Column(
        children: [
          ProductCard('键盘'),
          ProductCard('鼠标'),
          Offstage(child: Text('保留隐藏内容')),
        ],
      );
    case 'capabilities':
      return Column(
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceEvenly,
            children: [
              FilledButton(onPressed: () {}, child: const Text('标准')),
              CupertinoButton(onPressed: () {}, child: const Text('系统')),
              const PaintedAction(),
            ],
          ),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceEvenly,
            children: [
              Switch(value: false, onChanged: (_) {}),
              CupertinoSwitch(value: false, onChanged: (_) {}),
              Semantics(
                container: true,
                toggled: false,
                onTap: () {},
                child: const Text('自定义开关'),
              ),
            ],
          ),
          const CupertinoTextField(placeholder: '地址'),
          Row(
            children: [
              Checkbox(value: false, onChanged: (_) {}),
              Checkbox(value: null, tristate: true, onChanged: (_) {}),
              const Checkbox(value: true, onChanged: null),
            ],
          ),
          Slider(value: 0.5, onChanged: (_) {}),
          MergeSemantics(
            child: Row(
              children: [
                const Text('合并勾选框'),
                Checkbox(key: const ValueKey('merged'), value: true, onChanged: (_) => record('merged')),
              ],
            ),
          ),
          ExcludeSemantics(
            child: GestureDetector(onTap: () {}, child: const Text('排除语义')),
          ),
          GestureDetector(
            key: const ValueKey('card'),
            behavior: HitTestBehavior.opaque,
            onTap: () => record('detail'),
            onLongPress: () {},
            child: Row(
              children: [
                const Text('外层详情'),
                TextButton(onPressed: () => record('favorite'), child: const Text('独立收藏')),
              ],
            ),
          ),
        ],
      );
    case 'remount':
      return Center(
        child: TextButton(
          onPressed: () => (WidgetsBinding.instance as DemoBinding).remount = true,
          child: const Text('Remount'),
        ),
      );
    case 'scaled':
      final dpr = WidgetsBinding.instance.platformDispatcher.views.single.devicePixelRatio;
      return Stack(
        children: [
          Positioned(
            left: 40.1 / dpr,
            width: 0.8 / dpr,
            height: 60,
            child: GestureDetector(
              key: const ValueKey('thin'),
              behavior: HitTestBehavior.opaque,
              onTap: () => record('thin'),
            ),
          ),
        ],
      );
    case 'rotate':
      return Center(
        child: FilledButton(
          key: const ValueKey('rotate'),
          onPressed: () {
            final landscape = MediaQuery.orientationOf(nav.currentContext!) == Orientation.landscape;
            record(landscape ? 'landscape' : 'portrait');
            SystemChrome.setPreferredOrientations([
              landscape ? DeviceOrientation.portraitUp : DeviceOrientation.landscapeLeft,
            ]);
          },
          child: const Text('Rotate'),
        ),
      );
    case 'tap':
      Widget button(String name, double width) => GestureDetector(
        key: ValueKey(name),
        behavior: HitTestBehavior.opaque,
        onTap: () => record(name),
        child: SizedBox(width: width, height: 60, child: Center(child: Text(name))),
      );
      final row = ValueNotifier(0);
      final rows = [GlobalKey(), GlobalKey()];
      void observe(PointerEvent event) {
        final hit = HitTestResult();
        GestureBinding.instance.hitTestInView(hit, event.position, event.viewId);
        final box = rows[row.value].currentContext!.findRenderObject()!;
        if (!hit.path.any((entry) => entry.target == box)) throw StateError('Wrong row');
        record('row-${row.value} ${box.debugSemantics!.id}');
      }
      return Column(
        children: [
          ClipRect(clipper: LeftQuarter(), child: button('quarter', 240)),
          for (final cover in ['partial', 'navigation', 'loading'])
            Stack(
              alignment: Alignment.center,
              children: [
                button('under-$cover', 240),
                Opacity(opacity: 0, child: button(cover, cover == 'partial' ? 120 : 240)),
              ],
            ),
          SizedBox(
            height: 68,
            child: ListView(
              padding: EdgeInsets.zero,
              children: [const SizedBox(height: 54), button('clipped', 240)],
            ),
          ),
          Listener(
            onPointerDown: (event) {
              observe(event);
              row.value = 1;
              // Android input tap can deliver down and up before the next vsync.
              WidgetsBinding.instance.scheduleWarmUpFrame();
            },
            onPointerUp: observe,
            child: ValueListenableBuilder(
              valueListenable: row,
              builder: (_, index, _) => Semantics(
                key: rows[index],
                container: true,
                child: button('row-$index', 240),
              ),
            ),
          ),
        ],
      );
    case 'touch':
      final hits = ValueNotifier<List<String>>([]);
      final blockers = <Widget>[
        const AbsorbPointer(child: SizedBox.expand()),
        const FilledButton(onPressed: null, child: Text('禁用')),
        Listener(
          behavior: HitTestBehavior.opaque,
          onPointerDown: (_) {},
          child: const SizedBox.expand(),
        ),
        const IgnorePointer(child: SizedBox.expand()),
      ];
      return Column(
        children: [
          for (final blocker in blockers)
            SizedBox(
              height: 100,
              child: Stack(
                alignment: Alignment.center,
                children: [
                  FilledButton(
                    onPressed: () => hits.value = [
                      ...hits.value,
                      blocker.runtimeType.toString(),
                    ],
                    child: Text('底层 ${blocker.runtimeType}'),
                  ),
                  Opacity(opacity: 0, child: blocker),
                ],
              ),
            ),
          ValueListenableBuilder(
            valueListenable: hits,
            builder: (_, targets, _) => Text('已触发 ${targets.join(", ")}'),
          ),
        ],
      );
    case 'axes':
      final horizontal = ScrollController();
      final vertical = ScrollController();
      void jumpToEnd() {
        for (final c in [horizontal, vertical]) {
          c.jumpTo(c.position.maxScrollExtent);
        }
      }
      return Column(
        children: [
          SizedBox(
            height: 100,
            child: ListView(
              key: const ValueKey('horizontal'),
              controller: horizontal,
              scrollDirection: Axis.horizontal,
              children: List.generate(
                8,
                (i) => SizedBox(width: 160, child: Text('横 $i')),
              ),
            ),
          ),
          SizedBox(
            height: 136,
            child: GridView.count(
              key: const ValueKey('vertical'),
              controller: vertical,
              crossAxisCount: 3,
              children: List.generate(18, (i) => Text('格 $i')),
            ),
          ),
          const SizedBox(
            height: 60,
            child: CustomScrollView(
              key: ValueKey('short'),
              slivers: [SliverToBoxAdapter(child: Text('不足一屏'))],
            ),
          ),
          SizedBox(height: 60, child: ListView(key: const ValueKey('empty'))),
          FilledButton(
            onPressed: jumpToEnd,
            child: const Text('滚至末尾'),
          ),
        ],
      );
    case 'form':
      return SingleChildScrollView(
        padding: const EdgeInsets.all(20),
        child: Column(
          children: [
            TextField(
              controller: email,
              autofillHints: null,
              focusNode: defaultFocus,
              decoration: const InputDecoration(hintText: '邮箱'),
            ),
            TextField(
              focusNode: explicitFocus,
              decoration: const InputDecoration(hintText: '姓名'),
            ),
            TextField(
              controller: password,
              autofillHints: null,
              obscureText: true,
              decoration: const InputDecoration(hintText: '密码'),
            ),
            const TextField(
              readOnly: true,
              decoration: InputDecoration(hintText: '只读'),
            ),
            const TextField(
              enabled: false,
              decoration: InputDecoration(hintText: '停用'),
            ),
            IconButton(
              isSelected: true,
              onPressed: () {},
              icon: const Icon(Icons.star),
            ),
            Switch(value: true, onChanged: (v) {}),
            FilledButton(onPressed: () {}, child: const Text('提交')),
            const OutlinedButton(onPressed: null, child: Text('禁用')),
          ],
        ),
      );
    case 'list':
      return ListView.builder(
        controller: ScrollController(initialScrollOffset: 235),
        itemExtent: 92,
        itemCount: 500,
        itemBuilder: (c, i) =>
            ElevatedButton(onPressed: () {}, child: Text('Item $i')),
      );
    case 'regression':
      Widget deep = page('stack');
      for (var i = 0; i < 300; i++) {
        final child = deep;
        deep = Builder(builder: (_) => child);
      }
      return deep;
    case 'stack':
      return Center(
        child: Stack(
          alignment: Alignment.center,
          children: [
            ElevatedButton(onPressed: () {}, child: const Text('底层按钮')),
            Opacity(
              opacity: 0,
              child: FilledButton(onPressed: () {}, child: const Text('透明拦截')),
            ),
          ],
        ),
      );
    case 'native-clip':
      return Column(
        children: [
          const Text('原生控件 · 滚动视口'),
          SizedBox(
            key: const ValueKey('native-viewport'),
            height: 178,
            child: ListView(
              padding: EdgeInsets.zero,
              children: [
                for (final name in ['第一组', '第二组', '第三组'])
                  SizedBox(
                    height: 120,
                    child: nativeView('native', creationParams: name),
                  ),
              ],
            ),
          ),
          const Divider(),
          const Text('视口结束'),
        ],
      );
    case 'hybrid':
      return Column(
        children: [
          const Header(),
          SizedBox(height: 86, child: nativeView('native')),
          Transform.scale(
            scale: 1.35,
            child: FilledButton(onPressed: () {}, child: const Text('缩放按钮')),
          ),
        ],
      );
    case 'eval':
      return const EvalProbePanel(key: ValueKey('eval-panel'));
    case 'gesture':
      void trace(String phase, PointerEvent event) {
        final position = event.position;
        record('$phase ${event.pointer} ${event.timeStamp.inMilliseconds} ${position.dx} ${position.dy}');
      }
      return Listener(
        onPointerDown: (event) => trace('down', event),
        onPointerMove: (event) => trace('move', event),
        onPointerUp: (event) => trace('up', event),
        onPointerCancel: (event) => trace('cancel', event),
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: () => record('tap'),
          onScaleUpdate: (event) => record('scale ${event.pointerCount} ${event.scale} ${event.rotation}'),
          child: const Center(
            child: SizedBox(
              key: ValueKey('canvas'),
              width: 200,
              height: 140,
              child: ColoredBox(color: Colors.teal),
            ),
          ),
        ),
      );
    case 'editor':
      final search = TextEditingController();
      void observe(String event) =>
          record('${DateTime.now().millisecondsSinceEpoch} $event');
      Widget field(String name, TextInputAction action) {
        final focus = FocusNode();
        focus.addListener(() {
          observe(focus.hasFocus ? 'focus $name' : 'blur $name');
        });
        return TextField(
          key: ValueKey(name),
          controller: action == TextInputAction.search ? search : TextEditingController(),
          focusNode: focus,
          decoration: InputDecoration(hintText: name),
          maxLines: action == TextInputAction.newline ? 2 : 1,
          textInputAction: action,
          inputFormatters: action == TextInputAction.done
              ? [FilteringTextInputFormatter.deny('删')]
              : null,
          onChanged: (text) => observe('change $name ${jsonEncode(text)}'),
          onSubmitted: (text) => observe('submit $name ${action.name} ${jsonEncode(text)}'),
        );
      }
      return SingleChildScrollView(
        child: Column(
          children: [
            field('Search', TextInputAction.search),
            TextFieldTapRegion(
              child: Row(
                children: [
                  for (final label in ['A|', 'A🙂', '中A🙂'])
                    TextButton(
                      onPressed: () {
                        final start = search.text.indexOf(label.replaceAll('|', ''));
                        if (start < 0) return;
                        search.selection = label == 'A|'
                            ? TextSelection.collapsed(offset: start + 1)
                            : TextSelection(baseOffset: start, extentOffset: start + label.length);
                        observe('selection ${search.selection.start} ${search.selection.end}');
                      },
                      child: Text(label),
                    ),
                  TextButton(
                    onPressed: () => FocusManager.instance.primaryFocus?.unfocus(),
                    child: const Text('Blur'),
                  ),
                ],
              ),
            ),
            field('Next', TextInputAction.next),
            field('Done', TextInputAction.done),
            field('Multiline', TextInputAction.newline),
          ],
        ),
      );
    default:
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: List.generate(
            5,
            (i) => ElevatedButton(onPressed: () {}, child: Text('编辑 $i')),
          ),
        ),
      );
  }
}
