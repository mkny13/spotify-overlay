#!/usr/bin/env python3
"""PostToolUse hook: run `node --check` on an edited .js file. Never wedges on infra problems."""
import json
import os
import subprocess
import sys

def main():
    try:
        data = json.load(sys.stdin)
        path = (data.get("tool_input") or {}).get("file_path") or ""
    except Exception:
        return 0
    if not isinstance(path, str) or not path.endswith(".js") or not os.path.isfile(path):
        return 0
    try:
        r = subprocess.run(["node", "--check", path], capture_output=True, text=True, timeout=20)
    except Exception:
        return 0
    if r.returncode != 0:
        sys.stderr.write(f"node --check failed for {path}:\n{r.stderr or r.stdout}")
        return 2
    return 0

if __name__ == "__main__":
    sys.exit(main())
