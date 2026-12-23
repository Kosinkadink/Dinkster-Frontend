"""Build one private runtime or editor payload outside the publication directory."""

import argparse
import tempfile
from pathlib import Path

from build_release import release_version, write_wheel
from build_workflow import bundle, node_distribution, sea

ROOT = Path(__file__).resolve().parents[1]
# Bump the post release when the fixed entry changes without a Node update.
RUNTIME_VERSION = "26.15.1.post1"


def build(output: Path, runtime: bool, dev: bool, *, revision: int | None = None) -> Path:
    node, platform, name, license_file = node_distribution(ROOT)
    if RUNTIME_VERSION.partition(".post")[0] != (ROOT / ".nvmrc").read_text().strip():
        raise ValueError("The private runtime pin must match the exact Node build")
    project = "dinkster_workflow_runtime" if runtime else "dinkster_workflow"
    version = RUNTIME_VERSION if runtime else release_version(ROOT, None, dev, revision=revision)
    tag = f"py3-none-{platform if runtime else 'any'}"
    wheel = output / f"{project}-{version}-{tag}.whl"
    metadata = f"{project}-{version}.dist-info"
    info = f"Metadata-Version: 2.1\nName: {project.replace('_', '-')}\nVersion: {version}\n"
    # Both distributions must land in platlib even when purelib is elsewhere.
    files = {
        f"{metadata}/WHEEL": (
            f"Wheel-Version: 1.0\nGenerator: dinkster-frontend\nRoot-Is-Purelib: false\nTag: {tag}\n"
        ).encode(),
        f"{metadata}/licenses/Dinkster.txt": (ROOT / "LICENSE").read_bytes(),
    }
    executable = None
    with tempfile.TemporaryDirectory() as scratch:
        if runtime:
            binary = Path(scratch) / name
            sea(node, ROOT / "scripts/workflow-runtime.cjs", binary)
            executable = f"{project}/{name}"
            files[executable] = binary.read_bytes()
            files[f"{metadata}/licenses/Node.txt"] = license_file.read_bytes()
        else:
            main = Path(scratch) / "workflow.cjs"
            bundle(ROOT, node, main)
            files[f"{project}/workflow.cjs"] = main.read_bytes()
            info += f"Requires-Dist: dinkster-workflow-runtime=={RUNTIME_VERSION}\n"
    files[f"{metadata}/METADATA"] = info.encode()
    write_wheel(wheel, metadata, files, executable)
    return wheel


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("part", choices=("runtime", "payload"))
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--dev", action="store_true")
    args = parser.parse_args()
    print(build(args.output, args.part == "runtime", args.dev))
