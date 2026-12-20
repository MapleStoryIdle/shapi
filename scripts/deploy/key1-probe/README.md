# key1 incident probe

Independent of the Hub binary and Runner release. The systemd service samples
Linux counters every 15 seconds and measures the loopback Hub health endpoint
once per minute (2-second timeout). Nginx records real query timings without
additional authenticated requests or query workload.

## Install on key1

- Install `host-probe.py` as `/usr/local/libexec/key1-host-probe.py` and the unit
  as `/etc/systemd/system/key1-probe.service`. The unit monitors the `vda`
  system disk and Hub port `18887`. Run `systemctl daemon-reload` and
  `systemctl enable --now key1-probe.service`.
- Copy `00-shapi-query-probe.conf` into `/etc/nginx/conf.d/` and
  `shapi-query-probe.access.conf` into `/etc/nginx/snippets/`. Include the
  snippet only in the SHAPI HTTPS server block. Keep a copy of the original
  vhost; run `nginx -t` before `systemctl reload nginx`.
- To disable, run `systemctl disable --now key1-probe.service`, remove the
  vhost include and the two new Nginx files, then check and reload Nginx.
  Keep historical logs for later incident analysis.

## After a stall

- `/var/log/key1-probe/host.jsonl*`: eight 4 MiB files at most. Use `ts`
  (local time with offset) and `boot` to find the samples before the reboot.
  `cpu_top` is percent of one core; `read_top` and `write_top` are storage
  KiB/s. Each entry is `[rate, pid, name]`. `blocked` lists selected tasks
  stuck in uninterruptible sleep. Compare with device utilization, wait time,
  and free memory. Process counters can miss short-lived tasks and cannot
  attribute every kernel I/O operation. The last few seconds can be lost in
  an abrupt reset.
- `/var/log/nginx/shapi-query-probe.log*`: Nginx's existing daily rotation
  keeps up to ten rotations. Fields: Unix timestamp, fixed route label, HTTP
  status, total request seconds, upstream connect/first-header/response
  seconds, response bytes. No URL parameters, IDs, IPs, headers, or payloads.
  No streams or write requests. Large total time with small upstream time
  can reflect network/client transfer rather than slow Hub processing.
  Use `awk '$3 >= 500 || $4 >= 0.5' /var/log/nginx/shapi-query-probe.log | tail -30`
  for recent failed or slow requests. Analyze successes and failures separately.
