Map<String, Object?> _asMap(Object? value, String label) {
  if (value is Map<String, Object?>) return value;
  throw FormatException('Expected object for $label');
}

Object? _require(Map<String, Object?> map, String key, String owner) {
  if (!map.containsKey(key)) throw FormatException('Missing $key in $owner');
  return map[key];
}

String _asString(Object? value, String label) {
  if (value is String) return value;
  throw FormatException('Expected string for $label');
}

int _asInt(Object? value, String label) {
  if (value is int) return value;
  throw FormatException('Expected int for $label');
}
