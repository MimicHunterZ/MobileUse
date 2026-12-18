import json
import os
import plistlib
import re
import shutil
import subprocess

from session import muse_cli, parse_snapshot, wait_app, walk
from startup import BUILD, HERE, build, output

SCENES = ("overlay", "layers", "regions", "shapes", "gestures")


def collect(device, folder, verify_taps=None):
    app, bundle = build("Interactions", "debug", check_startup=False)
    sim = ("xcrun", "simctl")
    output(*sim, "install", device, app)
    env = os.environ.copy()
    env.pop("SIMCTL_CHILD_SWIFTUI_VIEW_DEBUG", None)
    with muse_cli() as muse:
        devices = muse("devices")["devices"]
        current, = [d for d in devices if d["id"] == device]
        (folder / "environment.json").write_text(json.dumps(dict(
            device=current, xcode=output("xcodebuild", "-version"), minOS="15.0",
            command=f"MUSE_IOS_SIMULATOR={device} python3 -B e2e/ios/interactions.py"
        ), indent=2))
        lock = muse("lock", "-d", device)["lockId"]
        target = ("--app", bundle, "--lock", lock)
        try:
            for scene in (*SCENES, "transforms"):
                launch = subprocess.check_output([*sim, "launch", "--terminate-running-process",
                                                  device, bundle, "-scenario", scene], env=env, text=True)
                pid = int(launch.rsplit(": ", 1)[1])
                try:
                    wait_app(muse, device, bundle, pid)
                    yaml = muse("tree", "--format", "yaml", *target)
                    (folder / f"{scene}.yaml").write_text(yaml)
                    view = parse_snapshot(yaml)
                    saved = folder / f"{scene}.json"
                    shutil.copyfile(view["snapshotPath"], saved)
                    full = json.loads(saved.read_text())
                    assert full["snapshotId"] == view["snapshotId"] and "truncated" not in full
                    assert full["screen"]["unit"] == "px" and full["screen"]["scale"] > 1
                    assert not any(key in yaml for key in ("bounds", "hitPath", "gesture=", "occlusion"))
                    assert any(n.get("text") == "等待操作" for n in walk(full["tree"]))
                    output(*sim, "io", device, "screenshot", folder / f"{scene}.png")
                    if scene == "overlay":
                        bindings = [n for n in walk(full["tree"]) if "gesture" in n.get("ext", {})]
                        assert len(bindings) == 2
                        for node in bindings:
                            assert node["ext"]["gesture"]["tree"] == {"kind": "physicalButtonPress"}
                            assert not node["actions"] and not re.search(rf" @{node['id']}\b", yaml)
                    if scene == "transforms":
                        verify_transforms(full, yaml, int(current["osVersion"].split(".")[0]))
                    if scene in ("shapes", "gestures"):
                        key = "菱形-base" if scene == "shapes" else "sequence"
                        found = muse("find", "--id", key, *target)
                        match, = found["matches"]
                        nodes = {n["id"]: n for n in walk(full["tree"])}
                        selected = nodes[int(match["ref"][1:])]
                        assert selected["testId"] == key
                        blockers = selected["ext"].get("occlusion", {}).get("blockers", [])
                        for node in [selected, *(nodes[b["byId"]] for b in blockers)]:
                            expanded = muse("tree", f'@{node["id"]}', "--full", "--format", "json", *target)
                            assert expanded["tree"] == [node]
                            for attr in ("snapshotId", "snapshotPath"):
                                assert expanded[attr] == found[attr] == view[attr]
                    if verify_taps and scene in SCENES:
                        verify_taps(muse, device, bundle, pid, target, full, scene)
                    print(device, scene, full["snapshotId"], flush=True)
                finally:
                    output(*sim, "terminate", device, bundle)
                wait_app(muse, device, bundle, None)
        finally:
            muse("unlock", "--lock", lock)


def project(folder):
    objects = {}

    def key(i):
        return f"{i:024X}"

    def add(i, isa, **attributes):
        objects[key(i)] = dict(isa=isa, **attributes)

    def config(i, **settings):
        add(i, "XCConfigurationList", buildConfigurations=[key(i+1)], defaultConfigurationName="Debug")
        add(i+1, "XCBuildConfiguration", name="Debug", buildSettings=settings)

    config(4, SDKROOT="iphoneos", IPHONEOS_DEPLOYMENT_TARGET="15.0", SWIFT_VERSION="6.0",
           PRODUCT_NAME="$(TARGET_NAME)", CLANG_ENABLE_MODULES="YES", SWIFT_OPTIMIZATION_LEVEL="-Onone",
           TARGETED_DEVICE_FAMILY="1,2")
    add(1, "PBXProject", buildConfigurationList=key(4), compatibilityVersion="Xcode 14.0",
        mainGroup=key(2), productRefGroup=key(3), targets=[key(10), key(20)], projectDirPath="",
        projectRoot="", knownRegions=["en"], developmentRegion="en")
    add(2, "PBXGroup", sourceTree="<group>", children=list(map(key, [12, 22, 32, 3])))
    add(3, "PBXGroup", name="Products", sourceTree="<group>", children=list(map(key, [11, 21])))
    for i, name, source, product, ext, filetype, settings in [
        (10, "Demo", "Sources/Host/Interactions.swift", "application", "app", "wrapper.application",
         dict(INFOPLIST_FILE="Base.plist", SWIFT_ACTIVE_COMPILATION_CONDITIONS="INTERACTIONS")),
        (20, "TouchTests", "TouchTests/TouchTests.swift", "bundle.ui-testing", "xctest", "wrapper.cfbundle",
         dict(TEST_TARGET_NAME="Demo", GENERATE_INFOPLIST_FILE="YES"))
    ]:
        config(i+5, PRODUCT_BUNDLE_IDENTIFIER=f"io.github.mimichunterz.mobileuse.touch.{name}", **settings)
        add(i, "PBXNativeTarget", buildConfigurationList=key(i+5),
            buildPhases=[key(i+4)] + ([key(34)] if i == 20 else []), name=name, productName=name,
            productReference=key(i+1), productType="com.apple.product-type."+product,
            buildRules=[], dependencies=[key(30)] if i == 20 else [])
        add(i+1, "PBXFileReference", explicitFileType=filetype, path=name+"."+ext, sourceTree="BUILT_PRODUCTS_DIR")
        add(i+2, "PBXFileReference", lastKnownFileType="sourcecode.swift", path=str(HERE / source), sourceTree="<absolute>")
        add(i+3, "PBXBuildFile", fileRef=key(i+2))
        add(i+4, "PBXSourcesBuildPhase", files=[key(i+3)], buildActionMask="2147483647", runOnlyForDeploymentPostprocessing="0")
    add(30, "PBXTargetDependency", target=key(10), targetProxy=key(31))
    add(31, "PBXContainerItemProxy", containerPortal=key(1), proxyType="1", remoteGlobalIDString=key(10), remoteInfo="Demo")
    add(32, "PBXFileReference", lastKnownFileType="text.json", path="points.json", sourceTree="<group>")
    add(33, "PBXBuildFile", fileRef=key(32))
    add(34, "PBXResourcesBuildPhase", files=[key(33)], buildActionMask="2147483647", runOnlyForDeploymentPostprocessing="0")
    path = folder / "Touch.xcodeproj"
    schemes = path / "xcshareddata/xcschemes"
    schemes.mkdir(parents=True, exist_ok=True)
    info = plistlib.loads((BUILD / "interactions/Interactions.app/Info.plist").read_bytes())
    del info["UIDeviceFamily"]
    info["CFBundleExecutable"] = "$(EXECUTABLE_NAME)"
    info["CFBundleIdentifier"] = "$(PRODUCT_BUNDLE_IDENTIFIER)"
    (folder / "Base.plist").write_bytes(plistlib.dumps(info))
    (path / "project.pbxproj").write_bytes(plistlib.dumps(
        dict(archiveVersion="1", classes={}, objectVersion="56", objects=objects, rootObject=key(1))))

    def reference(i, name, suffix):
        return (f'<BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="{key(i)}" '
                f'BuildableName="{name}.{suffix}" BlueprintName="{name}" ReferencedContainer="container:Touch.xcodeproj"/>')

    app = reference(10, "Demo", "app")
    tests = reference(20, "TouchTests", "xctest")
    (schemes / "Touch.xcscheme").write_text(f'''<Scheme version="1.7">
    <BuildAction parallelizeBuildables="YES" buildImplicitDependencies="YES"><BuildActionEntries>
    <BuildActionEntry buildForTesting="YES" buildForRunning="YES">{app}</BuildActionEntry>
    <BuildActionEntry buildForTesting="YES">{tests}</BuildActionEntry></BuildActionEntries></BuildAction>
    <TestAction buildConfiguration="Debug" selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB"
    selectedLauncherIdentifier="Xcode.DebuggerFoundation.Launcher.LLDB" shouldUseLaunchSchemeArgsEnv="YES">
    <Testables><TestableReference skipped="NO">{tests}</TestableReference></Testables>
    <MacroExpansion>{app}</MacroExpansion></TestAction></Scheme>''')


def verify_transforms(snapshot, yaml, version):
    expected = {
        "缩放": (dict(kind="pinch", minimumScaleDelta=.25), ["pinch"]),
        "旋转": (dict(kind="rotate", minimumAngleDelta=.5), ["rotate"]),
        "擦除": (dict(kind="unknown"), []),
    }
    if version >= 16:
        expected["空间"] = (dict(kind="tap", count=2), ["doubleClick"])
    if version >= 17:
        expected.update({"缩放2": expected["缩放"], "旋转2": expected["旋转"]})
    found = {}
    physical = set()
    blockers = set()
    for node in walk(snapshot["tree"]):
        ext = node.get("ext", {})
        blockers.update(item["byId"] for item in ext.get("occlusion", {}).get("blockers", []))
        if gesture := node.get("ext", {}).get("gesture"):
            tree = gesture["tree"]
            if tree["kind"] == "physicalButtonPress":
                assert not node["actions"] and "occlusion" not in ext
                assert not re.search(rf" @{node['id']}\b", yaml)
                physical.add(node["id"])
                continue
            title, = [n["text"] for n in walk([node]) if n.get("text")]
            assert re.search(rf" @{node['id']}\b", yaml)
            if title == "组合":
                assert [child["kind"] for child in tree["children"]] == ["pinch", "rotate"]
                tree = {"kind": tree["kind"]}
            found[title] = (tree, node["actions"])
    expected["组合"] = (dict(kind="simultaneous"), [])
    assert len(physical) == 2 and not physical.intersection(blockers), (physical, blockers)
    assert found == expected, found


def gesture_points(snapshot):
    scale = snapshot["screen"]["scale"]
    nodes = list(walk(snapshot["tree"]))
    targets = {n["testId"]: n for n in nodes if "testId" in n}
    points = []

    def add(key, operation, expected):
        box = targets[key]["bounds"]
        points.append(dict(x=(box["x"] + box["width"] / 2) / scale, y=(box["y"] + box["height"] / 2) / scale,
                           expected=expected, operation=operation))

    def bindings(key):
        return [n["ext"]["gesture"] for n in walk([targets[key]]) if "gesture" in n.get("ext", {})]

    def check(key, actions, params):
        binding, = [n for n in walk([targets[key]]) if "gesture" in n.get("ext", {})]
        assert binding["actions"] == actions and binding["ext"].get("actionParams") == params, binding

    check("exclusive", ["doubleClick", "click"], None)
    check("press", ["longClick", "click"], {"longClick": {"minimumDurationMs": 400}})
    check("drag", ["drag", "click"], {"drag": {"minimumDistance": 15 * scale}})
    check("sequence", ["longPressDrag"], {"longPressDrag": {"minimumDurationMs": 350, "minimumDistance": 12 * scale}})
    check("scroll-drag", ["drag"], {"drag": {"minimumDistance": 12 * scale}})
    tap = dict(kind="tap", count=1)
    for key, priority, expected in [("priority", "high", "父优先"), ("simultaneous", "simultaneous", "子点击+父同时")]:
        parent, child = bindings(key)
        assert parent == dict(priority=priority, mask=3, tree=tap)
        assert child == dict(priority="default", mask=3, tree=tap)
        add(key, "tap", expected)
    for key, first, second, operation, gesture in [
        ("exclusive", "双击", "单击", "double", dict(kind="tap", count=2)),
        ("press", "长按", "轻点", "hold", dict(kind="longPress", seconds=.4, maximumDistance=10 * scale)),
        ("drag", "拖动", "点击", "drag", dict(kind="drag", minimumDistance=15 * scale))
    ]:
        tree = dict(kind="exclusive", children=[gesture, tap])
        assert bindings(key) == [dict(priority="default", mask=3, tree=tree)]
        add(key, "tap", second)
        add(key, operation, first)
    drag = dict(kind="drag", minimumDistance=12 * scale)
    sequence = dict(kind="sequence", children=[dict(kind="longPress", seconds=.35, maximumDistance=10 * scale), drag])
    assert bindings("sequence") == [dict(priority="default", mask=3, tree=sequence)]
    add("sequence", "drag", "无回调")
    add("sequence", "holdDrag", "长按拖动")
    assert bindings("scroll-drag") == [dict(priority="simultaneous", mask=3, tree=drag)]
    add("scroll-drag", "drag", "横拖")
    add("scroll-drag", "vertical", "纵拖+滚动")
    viewport, = [n["bounds"] for n in nodes if "scroll" in n["actions"]]
    points.append(dict(x=(viewport["x"] + viewport["width"] / 2) / scale,
                       y=(viewport["y"] + viewport["height"]) / scale - 4, expected="滚动", operation="control"))
    return points


def swiftui_click_targets(roots):
    return [node for node in walk(roots) if node["origin"] == "swiftui" and "click" in node["actions"]]


def predictions(folder):
    def read(scene):
        return json.loads((folder / f"{scene}.json").read_text())

    plan = {
        "overlay": [("底层按钮", .5)],
        "layers": [
            ("后声明", .5), ("穿透底层", .5), ("左侧按钮", .1), ("右侧按钮", .5), ("装饰下方", .5)
        ],
        "regions": [
            ("中央下方", .5), ("中央下方", .15), ("边缘下方", .9), ("中央下方", .85),
            ("边缘下方", .5), ("联合下方", .25), ("联合下方", .75),
            ("孔洞下方", .5), ("孔洞下方", .125), ("孔洞下方", .875),
            ("圆形下方", .5), ("圆形下方", .22, .05),
            ("窄条下方", .5), ("窄条下方", 3/240), ("窄条下方", .5), ("窄条下方", 237/240)
        ],
        "shapes": [
            ("菱形", .5), ("菱形", .1, .1), ("菱形", .68),
            ("奇偶环", .5), ("奇偶环", .85), ("奇偶环", .04, .06),
            ("非零环", .5), ("非零环", .04, .06), ("非零环", .85),
            ("曲线", .2, .44), ("曲线", .8, .44), ("曲线", .8, .9)
        ]
    }
    requests = {"gestures": gesture_points(read("gestures"))}
    samples = []
    choices = []
    for scene, entries in plan.items():
        snapshot = read(scene)
        scale = snapshot["screen"]["scale"]
        controls = {n["id"]: n for n in swiftui_click_targets(snapshot["tree"])}
        labels = {}
        for key, node in controls.items():
            if scene == "shapes":
                title, layer = node["testId"].split("-")
                labels[key] = title + {"base": "底层", "shape": "上层"}[layer]
            else:
                labels[key], = [n["text"] for n in walk([node]) if n.get("text")]
        targets = {labels[k]: n for k, n in controls.items()}
        assert len(targets) == len(controls)
        requests[scene] = []
        for title, dx, *dy in entries:
            target = targets[title + "底层" if scene == "shapes" else title]
            info = target["ext"]
            evidence = info.get("occlusion")
            rect = evidence["tested"] if evidence else target["bounds"]
            if title == "左侧按钮":
                rect, = [n["bounds"] for n in walk([target]) if n.get("text") == title]
            x = rect["x"] + dx * rect["width"]
            y = rect["y"] + (dy[0] if dy else .5) * rect["height"]
            point = dict(x=x / scale, y=y / scale, operation="tap", expected=labels[target["id"]])
            requests[scene].append(point)
            if not evidence:
                assert scene == "layers"
                if title == "穿透底层":
                    assert targets["穿透上层"]["ext"]["allowsHitTesting"] is False
                continue
            if evidence["coverage"] == "path":
                blocker, = evidence["blockers"]
                upper = controls[blocker["byId"]]
                path = upper["ext"]["hitPath"]
                assert path["clip"] == rect and path["evenOdd"] == (title == "奇偶环")
                assert evidence["remaining"] == [rect] and "visibility" not in target
                if scene == "shapes":
                    assert rect["width"] == 240 * scale and rect["height"] == 80 * scale
                    assert labels[upper["id"]] == title + "上层"
                samples.append(dict(path, x=x, y=y))
                choices.append((point, labels[upper["id"]]))
                continue

            def contains(box):
                return box["x"] <= x < box["x"] + box["width"] and box["y"] <= y < box["y"] + box["height"]

            if not any(contains(box) for box in evidence["remaining"]):
                point["expected"], = [labels[b["byId"]] for b in evidence["blockers"]
                                     if contains(controls[b["byId"]]["bounds"])]
        if scene == "shapes":
            clipped = targets["裁剪上层"]
            path = clipped["ext"]["hitPath"]
            clip = path["clip"]
            assert clip == targets["裁剪底层"]["ext"]["occlusion"]["tested"]
            assert clip["width"] == 120 * scale and clipped["bounds"]["width"] == 240 * scale
            assert abs(path["elements"][1]["coords"][0] - clip["x"] - 240 * scale) <= 1
            for dx in (60, 180):
                samples.append(dict(path, x=clip["x"] + dx * scale, y=clip["y"] + clip["height"] / 2))

    hits = json.loads(subprocess.check_output(["xcrun", "swift", HERE / "TouchTests/PathCheck.swift"],
                                               input=json.dumps(samples), text=True))
    assert hits[-2:] == [True, False] and len(hits) == len(choices) + 2
    for hit, (point, upper) in zip(hits, choices):
        if hit:
            point["expected"] = upper
    assert sum(map(len, requests.values())) == 47
    (folder / "points.json").write_text(json.dumps(requests, ensure_ascii=False, indent=2))
    return requests


def compare(device, folder, requests):
    project(folder)
    log = folder / "run.log"
    with log.open("w") as stream:
        subprocess.run(["xcodebuild", "-project", "Touch.xcodeproj", "-scheme", "Touch", "-destination",
                        f"platform=iOS Simulator,id={device}", "-derivedDataPath", "derived",
                        "-parallel-testing-enabled", "NO", "test"], cwd=folder, stdout=stream,
                       stderr=subprocess.STDOUT, check=True)
    verify(folder, requests)


def verify(folder, requests):
    app = folder / "derived/Build/Products/Debug-iphonesimulator/Demo.app"
    for binary in [app / "Demo", *app.glob("*.dylib")]:
        assert "MobileUse" not in output("xcrun", "nm", binary)
        assert b"SWIFTUI_VIEW_DEBUG" not in binary.read_bytes()
    log = folder / "run.log"
    hits = re.findall(r"HIT\|(.+?)\|(.+?)\|(.+?)\|(.+?)\|(.+?)\|(.+?)\|END", log.read_text())
    result = [dict(scene=s, x=float(x), y=float(y), operation=op, expected=e, actual=a) for s, x, y, op, e, a in hits]
    scrolls = re.findall(r"SCROLL\|(.+?)\|(.+?)\|(.+?)\|(.+?)\|(.+?)\|END", log.read_text())
    for operation, before, after, hit_before, hit_after in scrolls:
        trial = next(t for t in result if t["operation"] == operation)
        trial["scroll"] = {"before": float(before), "after": None if after == "nil" else float(after[9:-1]),
                           "hittableBefore": hit_before == "true", "hittableAfter": hit_after == "true"}
    (folder / "touch.json").write_text(json.dumps(result, ensure_ascii=False, indent=2))
    planned = [dict(p, scene=scene) for scene in sorted(requests) for p in requests[scene]]
    assert [{k: v for k, v in t.items() if k not in ("actual", "scroll")} for t in result] == planned
    assert {item[0] for item in scrolls} == {"vertical", "control"}
    assert all(t["scroll"]["hittableBefore"] for t in result if "scroll" in t)
    differences = [t for t in result if t["actual"] != t["expected"]]
    print(folder.name, f"{len(result) - len(differences)}/{len(result)}", differences, flush=True)
    version = json.loads((folder / "environment.json").read_text())["device"]["osVersion"]
    known = {
        "16.0": [("轻点", "无回调"), ("纵拖+滚动", "滚动"), ("窄条下方", "无回调"), ("窄条下方", "无回调")],
        "26.5": [("纵拖+滚动", "纵拖")],
    }
    if version in known:
        assert [(t["expected"], t["actual"]) for t in differences] == known[version], differences


def main():
    device = os.environ["MUSE_IOS_SIMULATOR"]
    folder = BUILD / "interactions" / device
    folder.mkdir(parents=True, exist_ok=True)
    collect(device, folder)
    compare(device, folder, predictions(folder))


if __name__ == "__main__":
    main()
