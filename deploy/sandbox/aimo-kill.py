#!/usr/bin/python3
"""aimo-kill <token>: SIGKILL everything started by `aimo-exec <token>`. Exit 1 when the record is unusable.

Kills the wrapper (setsid -w) and every process in the session(s) it created: the command, its children, and
background/double-forked descendants that did not start yet another session.
"""
import os
import signal
import sys

RECORDS = '/tmp/.aimo-exec'


def processes():
    for name in os.listdir('/proc'):
        if not name.isdigit():
            continue
        try:
            with open(f'/proc/{name}/stat') as handle:
                text = handle.read()
        except OSError:
            continue
        fields = text[text.rindex(')') + 2:].split()
        yield int(name), int(fields[1]), int(fields[3])  # pid, ppid, session


def main():
    if len(sys.argv) != 2:
        return 2
    path = os.path.join(RECORDS, os.path.basename(sys.argv[1]))
    try:
        with open(path) as handle:
            root = int(handle.read().strip())
    except (OSError, ValueError):
        return 1  # record removed or corrupt (it is agent-writable): the caller stops the container instead
    me = os.getpid()
    sessions = {root}
    for _ in range(10):
        victims = []
        for pid, ppid, sid in processes():
            if pid == me or pid == 1:
                continue
            if ppid == root:
                sessions.add(pid)
            if pid == root or sid in sessions:
                victims.append(pid)
        if not victims:
            break
        for pid in victims:
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass
    try:
        os.unlink(path)
    except OSError:
        pass
    return 0


sys.exit(main())
