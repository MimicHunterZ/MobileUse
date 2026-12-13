import 'dart:async';
import 'dart:io';
import 'dart:isolate';
import 'dart:ui' show DartPluginRegistrant;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

const channel = MethodChannel('probe');
final nav = GlobalKey<NavigatorState>();
final explicitFocus = FocusNode();

class DemoBinding extends WidgetsFlutterBinding {}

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
  WidgetsFlutterBinding.ensureInitialized();
  await start();
}

Future<void> start() async {
  final scene = await channel.invokeMethod<String>('scene');
  runApp(
    MaterialApp(
      debugShowCheckedModeBanner: false,
      navigatorKey: nav,
      home: Scaffold(
        appBar: AppBar(
          title: Text('Snapshot / $scene'),
          backgroundColor: Colors.teal.shade100,
        ),
        body: page(scene!),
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

Widget page(String scene) {
  switch (scene) {
    case 'transition':
      return Center(
        child: ElevatedButton(
          onPressed: () => nav.currentState!.pushReplacement(
            MaterialPageRoute<void>(
              builder: (_) => const Scaffold(body: Center(child: Text('新页面'))),
            ),
          ),
          child: const Text('旧页面'),
        ),
      );
    case 'timeout':
      return Center(
        child: ElevatedButton(
          onPressed: () => sleep(const Duration(seconds: 3)),
          child: const Text('暂停'),
        ),
      );
    case 'dual-A':
    case 'dual-B':
    case 'dual-C':
      return Column(
        children: [
          const SizedBox(height: 72, child: AndroidView(viewType: 'native')),
          const SizedBox(height: 36),
          Transform.scale(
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
          ElevatedButton(
            onPressed: () {
              if (scene == 'dual-A') channel.invokeMethod<void>('restart');
            },
            child: Text(scene),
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
    case 'form':
      return SingleChildScrollView(
        padding: const EdgeInsets.all(20),
        child: Column(
          children: [
            const TextField(decoration: InputDecoration(hintText: '邮箱')),
            TextField(
              focusNode: explicitFocus,
              decoration: const InputDecoration(hintText: '姓名'),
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
    case 'hybrid':
      return Column(
        children: [
          const Header(),
          const SizedBox(height: 86, child: AndroidView(viewType: 'native')),
          Transform.scale(
            scale: 1.35,
            child: FilledButton(onPressed: () {}, child: const Text('缩放按钮')),
          ),
        ],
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
