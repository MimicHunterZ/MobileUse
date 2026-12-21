import 'package:flutter/material.dart';

import 'eval_repo.dart';

class EvalProbePanel extends StatefulWidget {
  const EvalProbePanel({super.key});

  @override
  State<EvalProbePanel> createState() => _EvalProbePanelState();
}

class _EvalProbePanelState extends State<EvalProbePanel> {
  int _counter = 3;
  String _label = 'count=3';
  bool _showTransient = true;
  Element? _heldDetached;

  // Keep eval_repo.dart reachable in debug kernel without importing it from main.dart.
  int get _repoSeed => EvalRepo.instance.tag.length;

  void holdDetached(Element element) {
    _heldDetached = element;
  }

  void clearDetached() {
    _heldDetached = null;
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(_label, key: const ValueKey('eval-label')),
          Text('seed=$_repoSeed', key: const ValueKey('eval-seed')),
          const EvalStatelessBadge(
            key: ValueKey('eval-badge'),
            title: 'badge-ready',
          ),
          if (_showTransient)
            const _EvalTransientCard(key: ValueKey('eval-transient')),
        ],
      ),
    );
  }
}

class EvalStatelessBadge extends StatelessWidget {
  const EvalStatelessBadge({super.key, required this.title});

  final String title;

  @override
  Widget build(BuildContext context) => Text(title);
}

class _EvalTransientCard extends StatelessWidget {
  const _EvalTransientCard({super.key});

  @override
  Widget build(BuildContext context) => const Text('transient-visible');
}
