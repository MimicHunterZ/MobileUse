export function flutterCases(samples, platform) {
  const ios = platform === "ios";
  function scene(group, id, title, expected, after, beforeName, afterName) {
    const states = [{ key: id, label: beforeName, ...samples[id] }];
    if (after) states.push({ key: after, label: afterName, ...samples[after] });
    return { group, id, title, expected, states };
  }

  return [
    scene(
      "节点与内容",
      "groups",
      "商品卡片与动作",
      "两张 ProductCard 分别保留加入购物车、详情和收藏。可在完整树中搜索 YAML 折叠的 InkWell。",
    ),
    {
      group: "节点与内容",
      id: "form",
      title: "表单与焦点",
      expected:
        "邮箱与姓名始终标记 setText。焦点从邮箱切换到姓名时，focused 随之移动。只读和停用输入框无 setText。",
      states: [
        { key: "form", label: "未聚焦", ...samples.form },
        { key: "focused", label: "聚焦邮箱", ...samples.focused },
        { key: "explicit", label: "聚焦姓名", ...samples.explicit },
      ],
    },
    scene(
      "节点与内容",
      "capabilities",
      "标准控件与自定义语义",
      "对照 Material、Cupertino、自绘控件和自定义开关。合并的勾选框只有一个点击动作，详情区与收藏按钮可独立定位。",
    ),
    scene(
      "节点与内容",
      "axes",
      "横纵滚动与边界",
      "横向列表和纵向网格在首尾都保留 scroll。短内容和空列表在完整 JSON 中保留 scrollable，未提供滚动动作。",
      "ends",
      "起点",
      "末尾",
    ),
    scene(
      "遮挡与弹层",
      "touch",
      "无动作的触摸拦截",
      "前三个按钮分别被透明的 AbsorbPointer、禁用按钮和 Listener 遮挡。AbsorbPointer 自身不加入命中路径，遮挡者标为推断。指针分发仅 IgnorePointer 允许命中底层。",
      "tapped",
      "点击前",
      "依次点击后",
    ),
    scene(
      "节点与内容",
      "list",
      "长列表与视口",
      "ListView 提供 scroll，列表项各自保留 click。已构建的视口外项在 YAML 中按方向汇总。查找 Item 0 可见屏外标记，Item 499 尚未构建。",
    ),
    scene(
      "遮挡与弹层",
      "stack",
      "透明遮挡",
      "底层按钮可见，但点击由透明 FilledButton 接收。点击 blocked by 后的编号可以查看隐藏节点。",
    ),
    scene(
      "遮挡与弹层",
      "dialog",
      "模态弹窗",
      "底层五个编辑按钮和悬浮按钮被遮挡。弹窗中的取消和保存保持可用。",
    ),
    scene(
      "遮挡与弹层",
      "sheet",
      "底部面板",
      "ModalBarrier 阻挡底层五个编辑按钮，面板中的应用筛选按钮可用。",
    ),
    scene(
      "遮挡与弹层",
      "overlay",
      "局部浮层",
      "浮层只遮挡命中区域内的按钮。对照各编辑按钮的 blocked 状态。",
    ),
    scene(
      "跨框架与引擎",
      "hybrid",
      "原生与 Flutter 混排",
      ios
        ? "顶部是 UIKit 宿主，Flutter 页内再嵌入原生 UiKitView（UILabel）。对照快照边界与截图上的黄色区域（允许误差 2 px）。"
        : "顶部是 Android 宿主，Flutter 页内再嵌入原生 TextView。对照快照边界与截图上的黄色区域。",
    ),
    scene(
      "跨框架与引擎",
      "native-clip",
      "滚动视口裁剪原生控件",
      ios
        ? "第一组完整可见，第二组只有上行可见，第三组滑出视口后脱离窗口层级（window == nil）。搜索第二组下行和第三组两行，检查 offscreen(below) 标记与外框映射。"
        : "第一组完整可见，第二组只有上行可见。搜索第二组下行和第三组两行，检查完整树中的 offscreen(below) 标记和未裁剪的布局坐标。",
    ),
    ...(ios
      ? [
          scene(
            "跨框架与引擎",
            "native-overlay",
            "原生浮层遮挡 Flutter",
            "UIKit 兄弟遮罩覆盖 FlutterView，经 windowHitTest 检出提交按钮为 full occlusion 且 blocked by 原生遮罩。",
          ),
        ]
      : []),
    scene(
      "跨框架与引擎",
      "dual",
      "双引擎坐标",
      "两个引擎的 PlatformView ID 同为 0。检查各自的原生文本和缩放色块，允许误差为 2 px。",
    ),
    scene(
      "跨框架与引擎",
      "rebuild",
      "引擎重建",
      "保留引擎 A，销毁 B。新引擎 C 延迟 11 秒创建自定义 Binding 与 Zone，期间返回 NOT_FOUND，首帧就绪后恢复采集且进程未重启。",
      "rebuilt",
      "重建前",
      "重建后",
    ),
    scene(
      "快照生命周期",
      "transition",
      "切页与引用",
      "切页后仍可展开旧快照。重新采集新页面后，原引用返回 STALE_REF，原 JSON 内容保持不变。",
      "navigated",
      "切页前",
      "切页后",
    ),
    scene(
      "快照生命周期",
      "timeout-2s",
      "超时恢复 · 2 s",
      "CLI 预算为 2 秒。示例暂停 3 秒，触发采集超时。旧引用失效且迟到响应不会恢复旧引用，重新采集后可搜索暂停按钮。",
      "recovered-2s",
      "暂停前",
      "恢复后",
    ),
    scene(
      "快照生命周期",
      "timeout-700ms",
      "超时恢复 · 700 ms",
      "CLI 预算为 700 毫秒。请求提前超时，迟到的响应不会恢复旧引用。重新采集后可搜索暂停按钮。",
      "recovered-700ms",
      "暂停前",
      "恢复后",
    ),
  ];
}
