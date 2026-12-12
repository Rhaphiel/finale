#!/usr/bin/env python3
"""Build and verify the offline preview APK using the Android SDK and JDK 17."""

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile


PROJECT = Path(__file__).resolve().parent.parent
SOURCE = PROJECT / "app" / "src" / "main"
BUILD_TOOLS = "34.0.0"
PLATFORM = "android-34"
MIN_API = "24"
DEBUG_ALIAS = "androiddebugkey"
DEBUG_PASSWORD = "android"


def run(*command):
    subprocess.run([str(arg) for arg in command], check=True)


def cmd_executable(folder, name):
    candidate = folder / (f"{name}.exe" if os.name == "nt" else name)
    if not candidate.is_file():
        raise FileNotFoundError(f"Required tool not found: {candidate}")
    return candidate


def java_bin(jdk, name):
    if jdk is not None:
        return cmd_executable(jdk / "bin", name)
    executable = shutil.which(name)
    if executable is None:
        raise FileNotFoundError(f"Set JAVA_HOME or add JDK 17's {name} to PATH.")
    return executable


def ensure_debug_key(keytool, keystore, staging):
    """Reuse the local build's debug key across updates from the same checkout."""
    if keystore.is_file():
        return
    candidate = staging / "debug.keystore"
    run(keytool, "-genkeypair", "-noprompt", "-keystore", candidate, "-storetype", "PKCS12",
        "-storepass", DEBUG_PASSWORD, "-keypass", DEBUG_PASSWORD, "-alias", DEBUG_ALIAS,
        "-dname", "CN=Android Debug,O=Android,C=US", "-keyalg", "RSA", "-keysize", "2048",
        "-validity", "10000")
    try:
        if os.name == "nt":
            candidate.rename(keystore)  # Windows rename fails if the destination already exists.
        else:
            os.link(candidate, keystore)
    except FileExistsError:
        pass  # A concurrent build finished creating the same checkout's key first.


def sync_quiz_bank(assets):
    """Sync editable D:\\finale\\题库.txt into app/src/main/assets/quiz_bank.js when present.

    Supported format per line:
      （提示）发言者 | 言论内容 | 干扰选项1 干扰选项2 干扰选项3
    """
    src = PROJECT.parent / "题库.txt"
    if not src.is_file():
        return
    entries = []
    for raw in src.read_text(encoding="utf-8-sig").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parts = [p.strip() for p in line.split("|")]
        if len(parts) < 2 or not parts[0] or not parts[1]:
            continue
        col1, quote = parts[0], parts[1]
        m = re.match(r"^[（(]([^）)]+)[）)]\s*(.+)$", col1)
        prompt = m.group(1).strip() if m else ""
        speaker = m.group(2).strip() if m else col1
        if quote.startswith("-"):
            quote = re.sub(r"\s+-(?=\S)", "\n-", quote)
        item = {"speaker": speaker, "line": quote}
        if prompt:
            item["prompt"] = prompt
        if len(parts) >= 3 and parts[2]:
            distractors = [d for d in parts[2].split() if d and d != speaker]
            if distractors:
                item["distractors"] = distractors
        entries.append(item)
    if not entries:
        return
    out = assets / "quiz_bank.js"
    body = ",\n".join("  " + json.dumps(e, ensure_ascii=False) for e in entries)
    out.write_text(
        "// 自动同步自 D:\\finale\\题库.txt\nwindow.QUIZ_BANK = [\n" + body + "\n];\n",
        encoding="utf-8",
    )
    print(f"Synced {len(entries)} quiz entries from {src} -> {out}")


def build(sdk, jdk, output):
    assets = SOURCE / "assets"
    if not (assets / "index.html").is_file():
        raise FileNotFoundError("Missing game entry point app/src/main/assets/index.html.")
    sync_quiz_bank(assets)
    tools = sdk / "build-tools" / BUILD_TOOLS
    platform = sdk / "platforms" / PLATFORM / "android.jar"
    aapt = cmd_executable(tools, "aapt2")
    zipalign = cmd_executable(tools, "zipalign")
    d8 = tools / "lib" / "d8.jar"
    apksigner = tools / "lib" / "apksigner.jar"
    for dependency in (platform, d8, apksigner):
        if not dependency.is_file():
            raise FileNotFoundError(f"Install {PLATFORM} and build-tools {BUILD_TOOLS}: {dependency}")
    java = java_bin(jdk, "java")
    javac = java_bin(jdk, "javac")
    keytool = java_bin(jdk, "keytool")
    sources = sorted((SOURCE / "java").rglob("*.java"))

    output.parent.mkdir(parents=True, exist_ok=True)
    keystore = output.parent / "debug.keystore"
    with TemporaryDirectory(prefix="apk-", dir=output.parent) as work:
        staging = Path(work)
        resources = staging / "resources.zip"
        unaligned = staging / "unaligned.apk"
        aligned = staging / "aligned.apk"
        signed = staging / "signed.apk"
        classes = staging / "classes"
        dex = staging / "dex"
        classes.mkdir()
        dex.mkdir()

        run(aapt, "compile", "--dir", SOURCE / "res", "-o", resources)
        run(aapt, "link", "-I", platform, "--manifest", SOURCE / "AndroidManifest.xml",
            "--debug-mode", "-o", unaligned, resources)
        run(javac, "--release", "8", "-encoding", "UTF-8", "-classpath", platform,
            "-d", classes, *sources)
        run(java, "-cp", d8, "com.android.tools.r8.D8", "--lib", platform,
            "--min-api", MIN_API, "--output", dex, *sorted(classes.rglob("*.class")))
        with ZipFile(unaligned, "a", compression=ZIP_DEFLATED) as apk:
            for chunk in sorted(dex.glob("classes*.dex")):
                apk.write(chunk, chunk.name, compress_type=ZIP_STORED)
            # APK asset names must use forward slashes even when the SDK runs on Windows.
            no_compress = {".mp4", ".mp3", ".ogg", ".wav", ".png", ".jpg", ".jpeg", ".webp"}
            for asset in sorted(assets.rglob("*")):
                if asset.is_file():
                    ctype = ZIP_STORED if asset.suffix.lower() in no_compress else ZIP_DEFLATED
                    apk.write(asset, f"assets/{asset.relative_to(assets).as_posix()}", compress_type=ctype)
            if not {"classes.dex", "assets/index.html", "AndroidManifest.xml"} <= set(apk.namelist()):
                raise ValueError("The APK is missing its manifest, native shell or game entry point.")

        run(zipalign, "-f", "4", unaligned, aligned)
        ensure_debug_key(keytool, keystore, staging)
        run(java, "-jar", apksigner, "sign", "--ks", keystore, "--ks-pass", f"pass:{DEBUG_PASSWORD}",
            "--ks-key-alias", DEBUG_ALIAS, "--key-pass", f"pass:{DEBUG_PASSWORD}",
            "--v4-signing-enabled", "false", "--out", signed, aligned)
        run(zipalign, "-c", "4", signed)
        run(java, "-jar", apksigner, "verify", "--verbose", signed)
        signed.replace(output)
    print(f"Built {output} ({output.stat().st_size:,} bytes)")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sdk", default=os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT"), type=Path)
    parser.add_argument("--jdk", default=os.environ.get("JAVA_HOME"), type=Path)
    parser.add_argument("--output", default=PROJECT / "build" / "rank-finale-debug.apk", type=Path)
    args = parser.parse_args()
    if args.sdk is None:
        parser.error("Set ANDROID_HOME or pass --sdk to point to the Android SDK directory.")
    try:
        build(args.sdk.resolve(), args.jdk.resolve() if args.jdk else None, args.output.resolve())
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"APK build failed: {error}\n")


if __name__ == "__main__":
    main()
