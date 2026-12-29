"""Inspect the shipped bytes and probe the real AndroidX Startup socket."""
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
import sys
import time
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent
SERIAL = os.environ.get("ANDROID_SERIAL")
VERSION = sys.argv[1]
PROVIDER = "META-INF/services/io.github.mimichunterz.mobileuse.core.NodeProvider"


def contains(data, text):
    return text.encode() in data or text.encode("utf-16le") in data


def inspect(host, variant):
    directory = ROOT / host / "build/outputs/apk" / variant
    apk, = directory.glob("*.apk")
    with ZipFile(apk) as archive:
        manifest = archive.read("AndroidManifest.xml")
        dex = [archive.read(name) for name in archive.namelist() if name.endswith(".dex")]
        assert dex
        if variant == "release":
            for name in archive.namelist():
                data = archive.read(name)
                for marker in ("mobileuse", "MobileUse", "MOBILEUSE_XML_2", "hiddenapibypass"):
                    assert marker not in name and not contains(data, marker), (apk, name, marker)
        else:
            assert any(contains(data, "Lkotlin/KotlinVersion;") for data in dex), apk
            assert not any(contains(data, "Lio/flutter/") or contains(data, "Lio/github/mimichunterz/mobileuse/flutter/")
                           for data in dex), apk
            assert contains(manifest, "io.github.mimichunterz.mobileuse.sdk.MobileUseInitializer")
            assert any(contains(data, "Lio/github/mimichunterz/mobileuse/sdk/MobileUseSdk;") for data in dex)
            if host == "compose":
                assert b"mobileuse.compose.ComposeProvider" in archive.read(PROVIDER)
            elif host == "view" and variant == "debug":
                assert contains(archive.read("resources.arsc"), "mobileuse_locate_xml_source")
                assert any(contains(archive.read(n), "MOBILEUSE_XML_2|") for n in archive.namelist()
                           if n.startswith("res/") and n.endswith(".xml"))
    print(f"{host} {variant}: manifest, {len(dex)} DEX, services and resources OK", flush=True)
    return apk


def adb(*args):
    return subprocess.check_output(["adb", "-s", SERIAL, *args], text=True, timeout=90).strip()


def receive(stream):
    size, = struct.unpack(">I", stream.read(4))
    return json.loads(stream.read(size))


def send(conn, **message):
    body = json.dumps(message).encode()
    conn.sendall(struct.pack(">I", len(body)) + body)


def nodes(roots):
    for node in roots:
        yield node
        yield from nodes(node.get("children", []))


def query(port, package, host):
    label = host.title() + " fixture"
    origin = "view" if host == "kotlin" else host
    with socket.create_connection(("127.0.0.1", port), timeout=15) as conn, conn.makefile("rb") as stream:
        event = receive(stream)
        assert event["method"] == "session.hello"
        hello = event["params"]
        assert hello["app"]["id"] == package and hello["sdk"]["version"] == VERSION
        modules = {m["name"]: m["methods"] for m in hello["modules"]}
        assert "getTree" in modules["ui"] and "eval" in modules["runtime"]
        send(conn, method="session.welcome", params=dict(protocol=hello["protocol"],
                                                        daemonVersion=VERSION, sessionId="fixture"))
        for i in range(10):
            send(conn, id=str(i), method="ui.getTree", params={})
            response = receive(stream)
            while response.get("method") == "session.foreground":
                response = receive(stream)
            assert response["id"] == str(i) and "result" in response, response
            if any(n["origin"] == origin and label in (n.get("text"), n.get("label"))
                   for n in nodes(response["result"]["roots"])):
                print(f"{package}: automatic hello {VERSION}, ui.getTree found {label}, runtime.eval registered")
                return
            time.sleep(0.5)
        raise AssertionError(f"Missing {label}: {response}")


def probe(host, variant, apk):
    misuse = variant == "misuse"
    package = f"fixture.{host}host" + (".misuse" if misuse else "")
    if "package:" + package in adb("shell", "pm", "list", "packages", package).splitlines():
        raise RuntimeError(f"Refusing to replace existing {package}")
    adb("install", str(apk))
    try:
        adb("shell", "am", "start", "-W", "-n", package + "/fixture.MainActivity")
        pid = adb("shell", "pidof", package)
        assert pid.isdigit()
        name = f"mobileuse_{pid}"
        if misuse:
            logs = adb("logcat", "-d", "--pid=" + pid, "-s", "FixtureProbe:I")
            assert "Non-debug init skipped" in logs, logs
            assert f"@{name}" not in adb("shell", "cat", "/proc/net/unix").split()
            print(f"{package}: no tracker, socket or Eval cache deletion")
        else:
            port = adb("forward", "tcp:0", "localabstract:" + name)
            try:
                query(int(port), package, host)
            finally:
                adb("forward", "--remove", "tcp:" + port)
    finally:
        adb("uninstall", package)


if not __debug__:
    raise RuntimeError("Python assertions must be enabled")
for app in ("view", "kotlin", "compose"):
    inspect(app, "release")
    for build in (("debug", "misuse") if app == "view" else ("debug",)):
        path = inspect(app, build)
        if SERIAL:
            probe(app, build, path)
if not SERIAL:
    print("Device tests skipped (set ANDROID_SERIAL to run them)")
