"""Expose the hosted native engine through a real, isolated Home selection."""

import os
import sys
from pathlib import Path

from aiohttp import web
from dinkster_supervisor.home import Home, OpenTarget, create_home_app

port, backend, origin = sys.argv[1:]
root = Path(os.environ["DINKSTER_HOME"])
root.mkdir(exist_ok=True)
home = Home(installations=lambda: frozenset({root}))
home.target = OpenTarget(root, "main")
home.link.base_url = backend
home.link.state = "ready"
app = create_home_app(home, frontend=None, allow_origins=[origin])
web.run_app(app, host="127.0.0.1", port=int(port))
