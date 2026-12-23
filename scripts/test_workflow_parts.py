"""Exercise the installed companion before and after a split-wheel upgrade."""

import json
import os
import subprocess
import sys
import tempfile
from importlib.metadata import distribution
from pathlib import Path

from build_workflow_parts import build


def invoke(command: list[str], action: str, directory: Path) -> dict:
    result = subprocess.run(
        [*command, action, "invalid.json", "http://127.0.0.1", "project with spaces", "n0.n1"],
        cwd=directory,
        env={**os.environ, "PATH": "", "NODE_OPTIONS": "--require=./workflow.cjs"},
        capture_output=True,
    )
    assert result.returncode == 1, result
    response = json.loads(result.stdout)
    response.pop("clientId", None)
    return response


def check_upgrade(directory: Path) -> None:
    name = "workflow.exe" if os.name == "nt" else "workflow"
    old = distribution("dinkster-workflow").locate_file(f"dinkster_workflow/{name}")
    (directory / "invalid.json").write_text("{}")
    (directory / "workflow.cjs").write_text("process.exit(42)")
    expected = {action: invoke([str(old)], action, directory) for action in ("check", "run")}
    build(directory, runtime=True, dev=False)
    wheel = build(directory, runtime=False, dev=True)
    subprocess.run(
        [sys.executable, "-m", "pip", "install", "--no-index", "--find-links", str(directory), str(wheel)],
        check=True,
    )
    assert not old.exists()
    runtime = distribution("dinkster-workflow-runtime")
    executable = runtime.locate_file(f"dinkster_workflow_runtime/{name}")
    if sys.platform == "darwin":
        subprocess.run(["codesign", "--verify", "--strict", executable], check=True)
    package = distribution("dinkster-workflow")
    assert package.requires == [f"dinkster-workflow-runtime=={runtime.version}"]
    [entry] = [file for file in package.files if file.as_posix() == "dinkster_workflow/workflow.cjs"]
    command = [str(executable), entry.hash.value]
    for action, response in expected.items():
        assert response["diagnostics"][0]["code"] == "workflow.format"
        assert invoke(command, action, directory) == response
    rejected = invoke([str(executable), "wrong-digest"], "check", directory)
    assert rejected["diagnostics"][0]["code"] == "workflow.runtimeUnavailable"


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as scratch:
        check_upgrade(Path(scratch))
