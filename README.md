# Task Overview

Review Items from selected Orca bots in one sidebar panel or workspace tab.

## Screenshots

All three examples use fictional bots and Items.

### Home

![Items from Avery, Morgan, and Riley grouped by status](docs/task-overview-example.png)

### Expanded Item

![An expanded Item with a question, two suggested replies, and the original chat title](docs/task-overview-detail.png)

### Selected sources

![Settings with three fictional bot sources](docs/task-overview-sources.png)

## Get started

1. Open **Task Overview** from the Orca sidebar. The **+** menu also opens a Task Overview workspace tab.
2. In the sidebar, open **Settings** and add the local or paired bots you want to follow.
3. Return to **Home**. Expand an Item to see its status details, any current decision prompts, and its original chat title when Orca supplies one.
4. Open **Active Sessions** to see direct bot chats and worker records whose authoritative Orca state is `working`. Its **Cakupan** selector defaults to **Bot di Settings**; choose **Semua bot** to include every bot visible through the current Orca access without changing the Settings selection. Each row is labeled **Bot** or **Worker** and keeps the task title plus workspace or server when Orca reports them. Activate a Worker row whose workspace is available (click, double-click, or keyboard activation) to open that exact workspace through Orca's native workspace navigation.

Home and Active Sessions use separate requests and refresh only while their own tab is visible. Opening or returning to either tab fetches current data; switching away or closing the panel stops its polling. Home and Active Sessions show their last refresh with live seconds (`42s ago`, then `1m 0s ago`) while the respective tab is visible without fetching again. Settings offers Active Sessions refresh intervals of Off, 1, 2, 5, or 10 minutes; each change is saved directly, Off keeps only the manual **Refresh** action, and an existing installation without that setting uses 2 minutes. Select **Refresh** to fetch current data immediately. **Warnings** shows problems from the latest Home refresh. Active Sessions keeps results from reachable sources visible when another runtime is unavailable, and distinguishes that partial result from a successful refresh with no active sessions. Done or idle bot chats and completed, failed, or idle worker records are excluded. The Home Chat composer sends only when you press **Send** with a selected recipient. Selecting a decision option prepares a draft for the selected Item owner. Review the draft and press **Send** when ready. Home, Active Sessions, Warnings, and Settings stay visible in one row as the sidebar narrows. Settings waits for source discovery to finish before marking a saved pairing unavailable.

## Group a child Item under its parent

Task Overview reads the parent reference from the **child Item's description** in Orca. Add exactly one line in this format, replacing the example UUID with the parent Item's UID from Orca:

```text
Parent item UID: 00000000-0000-4000-8000-000000000042
```

Keep the rest of the description. Each child gets its own line pointing to the same parent UID. For Items on different bots, select both bots in **Settings**. Refresh Home and expand the parent. The child appears underneath when both Items are in the refreshed results. Without a matching parent in those results, the child appears on its own.

### Prompt for your Orca agent

```text
In Orca, check whether <child bot, Item # and runtime> belongs under
<parent bot, Item # and runtime>. Verify both Items and confirm the relationship
from their scope or handoff. If it is unclear, ask me before editing.

Read the parent's item.uid and the child's current description and version with
orca bot item show --json on the correct runtime. If the relationship is confirmed,
add or correct exactly one line in the child's description:
Parent item UID: <the parent's item.uid>

Preserve the rest of the description. Use the child's latest version with
--expected-version and write the full updated description. Read the child back
and report the parent and child you verified.
```

## Local installation

Requires Orca 1.4.316 or later. Install from the plugin folder using Orca's plugin installer. Orca asks for approval because Task Overview uses a trusted worker to run the Orca CLI and keeps settings in its own storage. The CLI must be installed and available to Orca. On Windows, the standard per-user Orca installation is also detected automatically. If the plugin cannot find the CLI, register the bundled CLI in Orca's General settings and relaunch Orca.

## Data and access

- The initial bot selection is empty. Discovery reads the local and paired bot roster through Orca. Refresh reads Items and official work records only for the sources you select. Task Overview keeps the bot selected when its runtime UUID changes on the same Orca pairing.
- The plugin stores selection, display preferences, the last Home Chat selection, the last Home refresh, and the last active-session refresh locally. The workspace tab file contains no Item data.
- The worker uses fixed Orca CLI commands. It checks the selected bot and runtime before sending and verifies the destination is that bot's owner Home Chat. It never retries an ambiguous send automatically.
- The plugin has no analytics, telemetry, or external service of its own.

## Development

```text
orca plugin validate .
orca plugin test .
orca plugin check .
```

On Linux, use `orca-ide` in place of `orca`. The integration test needs a running Orca desktop and reads one discoverable local bot if available. The functional tests use synthetic Items and mock all sends.
