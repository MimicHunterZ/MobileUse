import 'package:flutter/widgets.dart';

// The application owns this library even though its path looks like a UI package.
Widget applicationLabel() => const Text('Local', key: ValueKey('local'));
