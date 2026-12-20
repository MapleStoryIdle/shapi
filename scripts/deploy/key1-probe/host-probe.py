#!/usr/bin/env python3
"""Bounded host samples for correlating stalls with SHAPI query timings."""
import http.client
import json
import logging
from logging.handlers import RotatingFileHandler
import os
import sys
import time
from datetime import datetime
from typing import Dict, List, NamedTuple, Optional, Tuple

INTERVAL = 15
CLOCK_TICKS = os.sysconf("SC_CLK_TCK")


class Process(NamedTuple):
    name: str
    state: str
    start: int
    ticks: int
    read: int
    written: int


def read(path: str) -> str:
    with open(path, encoding="utf-8", errors="replace") as file:
        return file.read()


def counters(path: str) -> Dict[str, int]:
    return {key.rstrip(":"): int(value.split()[0]) for key, value in
            (line.split(None, 1) for line in read(path).splitlines())}


def processes() -> Dict[int, Process]:
    result = {}
    for name in os.listdir("/proc"):
        if not name.isdigit():
            continue
        try:
            stat = read("/proc/{}/stat".format(name))
            end = stat.rindex(")")
            fields = stat[end + 2:].split()
        except (FileNotFoundError, ProcessLookupError):
            continue
        try:
            io = counters("/proc/{}/io".format(name))
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            io = {}
        result[int(name)] = Process(
            stat[stat.index("(") + 1:end], fields[0], int(fields[19]),
            int(fields[11]) + int(fields[12]), io.get("read_bytes", -1),
            io.get("write_bytes", -1))
    return result


def top_processes(
    before: Dict[int, Process], after: Dict[int, Process], elapsed: float,
) -> Dict[str, List[list]]:
    cpu, reads, writes, blocked = [], [], [], []
    for pid, current in after.items():
        if current.state == "D":
            blocked.append([pid, current.name])
        last = before.get(pid)
        if last is None or current.start != last.start:
            continue
        for group, value in (
            (cpu, (current.ticks - last.ticks) * 100 / CLOCK_TICKS / elapsed),
            (reads, (current.read - last.read) / 1024 / elapsed if last.read >= 0 else 0),
            (writes, (current.written - last.written) / 1024 / elapsed if last.written >= 0 else 0),
        ):
            value = round(value, 1)
            if value > 0:
                group.append([value, pid, current.name])
    return {
        "cpu_top": sorted(cpu, reverse=True)[:5],
        "read_top": sorted(reads, reverse=True)[:5],
        "write_top": sorted(writes, reverse=True)[:5],
        "blocked": blocked[:8],
    }


def host(disk: str) -> Tuple[List[int], List[int]]:
    cpu = [int(n) for n in read("/proc/stat").splitlines()[0].split()[1:9]]
    for line in read("/proc/diskstats").splitlines():
        row = line.split()
        if row[2] == disk:
            return cpu, [int(n) for n in row[3:14]]
    raise ValueError("disk not visible in /proc/diskstats: " + disk)


def health() -> dict:
    start = time.monotonic()
    connection = http.client.HTTPConnection("127.0.0.1", 18887, timeout=2)
    try:
        connection.request("GET", "/health")
        response = connection.getresponse()
        result = {"status": response.status}
    except (OSError, http.client.HTTPException) as error:
        result = {"error": type(error).__name__}
    finally:
        connection.close()
    result["ms"] = round((time.monotonic() - start) * 1000, 1)
    return result


def run(disk: str, path: str, samples: Optional[int] = None) -> None:
    logger = logging.getLogger("key1-probe")
    logger.setLevel(logging.INFO)
    logger.addHandler(RotatingFileHandler(path, maxBytes=4 * 1024 * 1024, backupCount=7))
    now = time.monotonic()
    cpu, io = host(disk)
    pids = processes()
    boot_id = read("/proc/sys/kernel/random/boot_id").strip()
    next_health = now
    while samples is None or samples > 0:
        time.sleep(max(0, now + INTERVAL - time.monotonic()))
        tick = time.monotonic()
        elapsed = tick - now
        new_cpu, new_io = host(disk)
        new_pids = processes()
        cpu_delta = [max(0, new - old) for old, new in zip(cpu, new_cpu)]
        io_delta = [new - old for old, new in zip(io, new_io)]
        total = max(sum(cpu_delta), 1)
        mem = counters("/proc/meminfo")
        requests = io_delta[0] + io_delta[4]
        sample = {
            "ts": datetime.now().astimezone().isoformat(timespec="seconds"),
            "boot": boot_id, "sample_s": round(elapsed, 1),
            "cpu_busy_pct": round(100 * (total - sum(cpu_delta[3:6])) / total, 1),
            "iowait_pct": round(100 * cpu_delta[4] / total, 1),
            "steal_pct": round(100 * cpu_delta[7] / total, 1),
            "load1": os.getloadavg()[0], "mem_avail_mib": mem["MemAvailable"] // 1024,
            "swap_free_mib": mem["SwapFree"] // 1024,
            "disk_read_kib_s": round(io_delta[2] / 2 / elapsed, 1),
            "disk_write_kib_s": round(io_delta[6] / 2 / elapsed, 1),
            "disk_util_pct": round(io_delta[9] / 10 / elapsed, 1),
            "disk_await_ms": round((io_delta[3] + io_delta[7]) / requests, 1) if requests > 0 else 0,
            "disk_inflight": new_io[8], "pids": len(new_pids),
            "io_visible_pids": sum(p.read >= 0 for p in new_pids.values()),
        }
        sample.update(top_processes(pids, new_pids, elapsed))
        if tick >= next_health:
            sample["hub_health"] = health()
            next_health = tick + 60
        logger.info(json.dumps(sample, separators=(",", ":")))
        now, cpu, io, pids = tick, new_cpu, new_io, new_pids
        if samples is not None:
            samples -= 1


if __name__ == "__main__":
    run(sys.argv[1], sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else None)
