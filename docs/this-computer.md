# This computer

In the local connector, choose **This computer** → **Read this computer**. If a saved cloud map is open, choose **Connector** first. **Refresh** takes a new sample. No cloud sign-in is needed.

![Example system map with fictional Windows processes](this-computer.png)

## Explore the map

- **System map** groups processes by application. Expand a group or browser, then select a process ID (PID) to see its children or inspect a single process. Use the canvas controls to pan, zoom or fit the map. Grouping by executable or app bundle is approximate.
- **CPU activity** groups busy processes by parent. A reading of 100% corresponds to one logical core.
- **Processes** lets you search by name, app, PID or local TCP port. Resident memory (RSS) includes shared memory.

## Optional agent activity

Select **Include Codex activity from the last five minutes** before reading, or enable it and choose **Refresh**. **Agent activity** shows recent turn and tool timings. An open turn may be waiting. Helper process counts do not measure agents or model requests. The reader limits file sizes and read time and flags partial coverage.

## What stays local

The sample stays in browser memory until you return to **Connector**. CloudTwin does not save it as a cloud snapshot or offer it for publishing. The report omits command arguments, executable paths, agent messages and tool arguments. Demo mode cannot read your computer.

## Platform notes

On Windows and Windows Server, run the connector with Windows Python to see the host. Running inside WSL shows the Linux environment. Windows reports thread counts and uses the working set for RSS. A dash marks unavailable readings for protected processes. CloudTwin does not request elevation.

When available, the map shows local TCP listeners using the Windows TCP table or `lsof` on macOS and Linux. Docker counts come from a local socket or, on Windows, the installed Docker CLI and local engine pipe. A missing count means the count is unknown.
