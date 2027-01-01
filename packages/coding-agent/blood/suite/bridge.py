import fcntl, json, os, pty, select, signal, struct, subprocess, sys, termios, time

FRAME_END = b"\x1b[?2026l"
CHUNK_BYTES = 1 << 16
TICK_SECONDS = 0.02
DRAIN_SECONDS = 0.3
START_SECONDS = 10
QUIET_SECONDS = 0.06
TREE_ROUNDS_MAX = 64

spec = json.loads(sys.argv[1])
IGNORED = (signal.SIGINT, signal.SIGHUP, signal.SIGTTOU)
for number in IGNORED:
    signal.signal(number, signal.SIG_IGN)
os.setsid()
main_fd, app_fd = pty.openpty()
fcntl.ioctl(app_fd, termios.TIOCSCTTY, 0)
fcntl.ioctl(app_fd, termios.TIOCSWINSZ, struct.pack("HHHH", spec["rows"], spec["cols"], 0, 0))
terminal_before = termios.tcgetattr(app_fd)
begun = time.perf_counter()
app_pid = os.fork()
if app_pid == 0:
    os.setpgid(0, 0)
    os.tcsetpgrp(app_fd, os.getpid())
    for number in (0, 1, 2):
        os.dup2(app_fd, number)
    os.closerange(3, 256)
    for number in IGNORED:
        signal.signal(number, signal.SIG_DFL)
    os.chdir(spec["cwd"])
    os.execvpe(spec["command"][0], spec["command"], spec["env"])
os.set_blocking(1, False)
os.set_blocking(main_fd, False)
pending, typed, received, jobs = bytearray(), bytearray(), bytearray(), []
status, has_terminal = None, True


def report(event):
    os.write(3, json.dumps(event).encode() + b"\n")


def tree():
    found, kept = [], {app_pid}
    listing = subprocess.run(["ps", "-axo", "pid=,ppid=,command="], capture_output=True, text=True, errors="replace").stdout.splitlines()
    rows = [line.split(None, 2) for line in listing]
    for _ in range(TREE_ROUNDS_MAX):
        more = {int(row[0]) for row in rows if len(row) > 1 and int(row[1]) in kept} - kept
        if not more:
            break
        kept |= more
    for row in rows:
        if int(row[0]) in kept or (len(row) > 2 and spec["root"] in row[2] and int(row[0]) != os.getpid()):
            found.append(int(row[0]))
    return found


def kill(pid, number):
    try:
        os.kill(pid, number)
    except ProcessLookupError:
        pass


def check_status():
    global status
    if status is None:
        ended, code = os.waitpid(app_pid, os.WNOHANG)
        if ended:
            status = code


def finish():
    for pid in tree():
        if pid != os.getppid():
            kill(pid, signal.SIGKILL)
    deadline = time.perf_counter() + 5
    while status is None and time.perf_counter() < deadline:
        check_status()
        time.sleep(TICK_SECONDS)
    sys.exit(0)


signal.signal(signal.SIGTERM, lambda *_: finish())


def obey(line):
    global main_fd, app_fd, has_terminal
    job = json.loads(line)
    if job["do"] == "send":
        typed.extend(job["data"].encode(errors="surrogateescape"))
    elif job["do"] == "resize":
        fcntl.ioctl(main_fd, termios.TIOCSWINSZ, struct.pack("HHHH", job["rows"], job["cols"], 0, 0))
    elif job["do"] == "signal":
        kill(app_pid, getattr(signal, job["name"]))
    elif job["do"] == "hangup":
        has_terminal = False
        os.close(app_fd)
        os.close(main_fd)
        kill(app_pid, signal.SIGHUP)
    elif job["do"] == "finish":
        finish()
    else:
        jobs.append(job)


def pump(limit):
    reads = [0, main_fd] if has_terminal else [0]
    writes = ([1] if pending else []) + ([main_fd] if typed and has_terminal else [])
    ready, open_ends, _ = select.select(reads, writes, [], max(0, limit))
    data = b""
    if has_terminal and main_fd in open_ends:
        try:
            del typed[: os.write(main_fd, typed[:1024])]
        except BlockingIOError:
            pass
    if has_terminal and main_fd in ready:
        try:
            data = os.read(main_fd, CHUNK_BYTES)
        except (BlockingIOError, OSError):
            data = b""
        pending.extend(data)
    if pending:
        try:
            del pending[: os.write(1, pending[:CHUNK_BYTES])]
        except BlockingIOError:
            pass
    if 0 in ready:
        got = os.read(0, CHUNK_BYTES)
        if not got:
            finish()
        received.extend(got)
        while b"\n" in received:
            line, _, rest = received.partition(b"\n")
            received[:] = rest
            obey(line)
    check_status()
    return data


def wait_for(mark, sent, limit):
    out, wanted = bytearray(), mark.encode()
    while time.perf_counter() - sent < limit and status is None:
        out.extend(pump(TICK_SECONDS))
        at = out.find(wanted)
        if at >= 0 and out.find(FRAME_END, at) >= 0:
            return (time.perf_counter() - sent) * 1000
    return None


def press(job):
    times = []
    for key in job["keys"]:
        rest = time.perf_counter() + key.get("rest", 0) / 1000
        while time.perf_counter() < rest and status is None:
            pump(rest - time.perf_counter())
        sent = time.perf_counter()
        if has_terminal and status is None:
            typed.extend(key["data"].encode(errors="surrogateescape"))
            pump(0)
        if "mark" in key:
            times.append(wait_for(key["mark"], sent, job.get("limit", 2000) / 1000))
    report({"id": job["id"], "times": times})


report({"pid": app_pid})
report({"first": wait_for(spec["first"], begun, START_SECONDS)})
while status is None:
    pump(TICK_SECONDS)
    if jobs:
        press(jobs.pop(0))
deadline = time.perf_counter() + DRAIN_SECONDS
quiet_since = time.perf_counter()
while pending or time.perf_counter() < min(deadline, quiet_since + QUIET_SECONDS):
    if pump(TICK_SECONDS):
        quiet_since = time.perf_counter()
is_restored = has_terminal and termios.tcgetattr(app_fd) == terminal_before
report({"ended": os.waitstatus_to_exitcode(status), "restored": is_restored})
while True:
    pump(1)
