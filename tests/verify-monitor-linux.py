"""Run the bundled read-only protocol on an explicitly supplied installed WSL distro.

Outputs live in ignored test-results for the Rust parser's actual_linux_protocol
test. Only section names, quality, and counts appear in the console.
"""
import argparse
from pathlib import Path
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument("distro", help="Installed WSL distribution used for local verification")
arguments = parser.parse_args()
root = Path(__file__).resolve().parents[1]
results = root / "test-results"
results.mkdir(exist_ok=True)
command = ["wsl.exe", "-d", arguments.distro, "--exec"]
for part in ("base", "details"):
    script = root / "src-tauri" / "src" / ("monitor_" + part + ".sh")
    translated = subprocess.run(
        command + ["wslpath", "-a", "-u", str(script)], capture_output=True, check=True, timeout=30
    ).stdout.decode("utf-8").strip()
    subprocess.run(command + ["sh", "-n", translated], capture_output=True, check=True, timeout=30)
    # Match the native SSH exec command, including POSIX single-quote escaping.
    body = script.read_text(encoding="utf-8")
    remote_command = "/bin/sh -c '" + body.replace("'", "'\\''") + "'"
    output = subprocess.run(command + ["sh", "-c", remote_command], capture_output=True, check=True, timeout=45).stdout
    lines = output.splitlines()
    assert lines[0] == ("TIDETERM_MONITOR_" + part.upper() + "\t1").encode()
    assert lines[-1] == b"end"
    sections = {
        fields[1].decode(): fields[2].decode()
        for fields in (row.split(b"\t") for row in lines)
        if len(fields) == 3 and fields[0] == b"section"
    }
    expected = {"net", "io", "partitions"} if part == "base" else {
        "processes", "ports", "containers", "containerStats", "services"
    }
    assert set(sections) == expected
    (results / ("phase110-linux-" + part + ".tsv")).write_bytes(output)
    print(part, "actual Linux protocol:", len(lines), "lines; sections", sections)
