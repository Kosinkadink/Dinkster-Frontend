"""Build the native workflow companion wheel on its target platform."""

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

from build_release import release_version, write_wheel


def node_distribution(root: Path) -> tuple[str, str, str, Path]:
    node, runtime, target = json.loads(subprocess.check_output([
        "node", "-p", "JSON.stringify([process.execPath,process.versions.node,process.platform+'-'+process.arch])"
    ]))
    if runtime != (root / ".nvmrc").read_text().strip():
        raise ValueError("Use the Node version in .nvmrc")
    platform = {
        "linux-x64": "manylinux_2_28_x86_64",
        "linux-arm64": "manylinux_2_28_aarch64",
        "win32-x64": "win_amd64",
        "win32-arm64": "win_arm64",
        "darwin-arm64": "macosx_13_0_arm64",
    }[target]
    windows = target.startswith("win32-")
    name = "workflow.exe" if windows else "workflow"
    license_dir = Path(node).parent if windows else Path(node).parent.parent
    license_file = license_dir / "LICENSE"
    if not license_file.exists() and windows:
        license_file = license_dir / "LICENSE.txt"
    return node, platform, name, license_file


def bundle(root: Path, node: str, main: Path) -> None:
    subprocess.run([node, "-e", "require('esbuild').buildSync(JSON.parse(process.argv[1]))",
                    json.dumps({"entryPoints": ["packages/app/src/workflow-cli.ts"], "bundle": True,
                                "platform": "node", "minify": True, "outfile": str(main)})], cwd=root, check=True)


def sea(node: str, main: Path, binary: Path) -> None:
    config = binary.parent / "sea.json"
    config.write_text(json.dumps({"main": str(main), "output": str(binary),
                                  "execArgvExtension": "none", "disableExperimentalSEAWarning": True}))
    subprocess.run([node, "--build-sea", str(config)], check=True)
    if sys.platform == "darwin":
        subprocess.run(["codesign", "--force", "--sign", "-", str(binary)], check=True)
        subprocess.run(["codesign", "--verify", "--strict", str(binary)], check=True)


def build(output: Path, dev: bool) -> Path:
    root = Path(__file__).resolve().parents[1]
    version = release_version(root, None, dev)
    node, platform, name, license_file = node_distribution(root)
    tag = f"py3-none-{platform}"
    wheel = output / f"dinkster_workflow-{version}-{tag}.whl"
    metadata = f"dinkster_workflow-{version}.dist-info"
    with tempfile.TemporaryDirectory() as scratch:
        main = Path(scratch) / "workflow.cjs"
        binary = Path(scratch) / name
        bundle(root, node, main)
        sea(node, main, binary)
        executable = f"dinkster_workflow/{name}"
        write_wheel(wheel, metadata, {
            executable: binary.read_bytes(),
            f"{metadata}/licenses/Node.txt": license_file.read_bytes(),
            f"{metadata}/licenses/Dinkster.txt": (root / "LICENSE").read_bytes(),
            f"{metadata}/METADATA": (f"Metadata-Version: 2.1\nName: dinkster-workflow\nVersion: {version}\n").encode(),
            f"{metadata}/WHEEL": (f"Wheel-Version: 1.0\nGenerator: dinkster-frontend\nRoot-Is-Purelib: false\nTag: {tag}\n").encode(),
        }, executable)
    return wheel


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("dist"))
    parser.add_argument("--dev", action="store_true")
    args = parser.parse_args()
    print(build(args.output, args.dev))
