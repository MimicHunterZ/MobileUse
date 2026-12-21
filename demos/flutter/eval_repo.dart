class EvalRepo {
  EvalRepo._();

  static final EvalRepo instance = EvalRepo._();

  int _secretCount = 7;
  String tag = 'repo-v1';

  int get secretCount => _secretCount;

  int bump(int delta) {
    _secretCount += delta;
    return _secretCount;
  }
}
