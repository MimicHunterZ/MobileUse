import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

const snapshotChannelName = 'io.github.mimichunterz.mobileuse/tree';
const snapshotCodec = StandardMethodCodec();

Future<ByteData?> sendPlatformMethodCall(
  WidgetTester tester,
  String method, [
  Object? arguments,
]) async {
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  final completer = Completer<ByteData?>();
  final delivery = messenger.handlePlatformMessage(
    snapshotChannelName,
    snapshotCodec.encodeMethodCall(MethodCall(method, arguments)),
    completer.complete,
  );
  while (!completer.isCompleted && tester.binding.hasScheduledFrame) {
    await tester.pump();
  }
  await delivery;
  return completer.future;
}

Future<Map<String, dynamic>> requestSnapshot(
  WidgetTester tester, [
  Object? arguments,
]) async {
  final reply = await sendPlatformMethodCall(tester, 'snapshot', arguments);
  expect(reply, isNotNull);
  final payload = snapshotCodec.decodeEnvelope(reply!) as String;
  final data = jsonDecode(payload) as Map<String, dynamic>;
  data['nodes'] = (data['nodes'] as List).cast<Map<String, dynamic>>();
  return data;
}

Future<Map<String, dynamic>> readSnapshot(
  WidgetTester tester, {
  required bool usePoints,
  required bool flat,
}) => requestSnapshot(tester, {'unit': usePoints ? 'pt' : 'px', 'flat': flat});
