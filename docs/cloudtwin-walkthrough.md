# Walking a CloudTwin snapshot

## Explore the main diagram

Point at a group and zoom in with the mouse wheel or a trackpad. A closed group opens one level at a time. If a group is already open, zooming into it brings its children into view. Zoom over empty canvas to change the scale without opening a card.

| Cloud | Organization grouping | Owner | Network |
| --- | --- | --- | --- |
| Azure | Management group | Subscription | VNet |
| AWS | Organizational unit | Account | VPC |
| Google Cloud | Folder | Project | VPC network |

1. Start with the organization map. Open the relevant group, environment and application where present. The outlines show the visible hierarchy.
2. Zoom into an owner card, double-click it or choose **Explore**. Select a network, a subnet and then a resource. You can zoom into each card instead of clicking it. **Network level** groups resources without a recorded subnet. **No network recorded** keeps resources without a network ID accessible.
3. In the inventory view, expand the available groups and zoom into a resource card. The levels depend on the grouping and the fields in the snapshot.
4. The selected resource appears inside its recorded owner, network and subnet boundaries. The lines lead to its directly connected resources. Select a connected card to follow it across scopes. The diagram redraws the boundaries around that resource. Choose **Show IDs** to distinguish resources with similar names.
5. Zoom out to step back through the walk. **Back** and the breadcrumb buttons do the same. **Escape** or the close button returns to the overview. The table stays available below the map.

## Search the whole snapshot

Choose **Search** on the main diagram or press **Ctrl+K** or **⌘K**. Search covers the selected capture across all branches, even when the current scope filter hides every resource. It leaves your filters in place. Switch cloud sources or snapshots to search a different capture.

- Enter a resource ID, an IP address, a network, a tag value, a region or a phrase from a finding. Combine up to 16 words in any order. Every word must occur in the same record or its linked names. For example, `medium platform walkthrough` finds the example review by its rating, account name and evidence.
- Choose **Resources**, **Connections**, **Findings** or **Review** to narrow the results. Review covers the other recorded review tables, including coverage. Activity events and snapshot comparisons remain in their own tables.
- Open **Fields** to inspect the recorded values. Select a resource or a linked finding to open its exact ID. Select a connection to visit its source or choose **Open target**. Rows without a resource reference can be inspected in place.
- Use **Previous** and **Next** to see more results. The search uses literal text, so characters such as `%` and `_` do not act as wildcards.

## Keep the diagram current

In the local connector, choose **Live sync** beside Search. Check the AWS profile and region, Azure subscription or tenant, or Google Cloud project or organization. Pick the inventory scope and **Read frequency**, then select **Start live sync**. For a new connection you can set the frequency during setup. A single read remains the default.

![AWS live sync showing Orders changing from Running to Paused](cloudtwin-live-sync.png)

- Choose 1, 5 or 15 minutes. The next interval starts after the previous read finishes. **Sync now** checks sooner. The status bar shows the last check. The date bar shows when CloudTwin recorded the snapshot.
- Each tab follows one approved source. Keep the tab and connector running. Closing or reloading the tab, switching snapshots in the dropdown or selecting **Stop sync** ends the schedule. A read already in progress can still finish.
- CloudTwin holds the current view while you inspect a resource or manually step through history. A waiting capture appears when you return to the map or leave the comparison.
- If a read fails, the last saved diagram stays available. Check the CLI session, account and read permissions before restarting. A different resolved source stops the scheduled read before it can replace the diagram.
- Repeated reads use provider APIs and can incur charges. Background tabs, long collections and provider reporting delays can slow updates. A change that occurs and reverses between reads may go unseen.

### How updates reach the diagram

The connector repeats the approved read using the local CLI session. It compares the result with the previous successful read from that session. An identical result reuses the saved snapshot. A changed result is saved to local SQLite before the diagram updates. The diagram compares the two most recent loaded captures for that source. Select the change count to inspect the recorded differences.

In hosted ORBIQ, **Follow uploads** checks every 30 seconds for snapshots published to your workspace for the selected source. It does not start a CLI read or authorize uploads. Use the local diagram for automatic collection. Publishing remains a separate action.

## Compare saved snapshots

Choose **Snapshot** and **Compare with** to inspect two captures from the same provider, account and scope. Use **Load earlier** when available to extend the loaded history.

![AWS comparison showing ShippingWorker changing from Paused to Running and LabelArchive appearing](cloudtwin-timeline.png)

For a quick comparison, hover over the date bar, drag the slider or use the step buttons. Each step compares the selected capture with its immediate predecessor. With the slider focused you can also use the arrow keys. **Latest** jumps to the newest loaded capture. **Return to original snapshot** leaves the date bar comparison.

Click the change count to open the comparison below the diagram. The inventory count includes individual fields and link changes. The organization view counts drift records. One resource can contribute several records.

| Marker | Meaning |
| --- | --- |
| Green + | Newly visible in the comparison |
| Amber Δ | A recorded field, connection or group changed |
| Dashed red − | Visible only in the previous frame. A disappearance alone cannot confirm deletion. |

### How comparisons work

CloudTwin sorts the loaded captures by time and compares each one with its immediate predecessor, even when you skip frames or move backward. The oldest capture provides the starting view. The inventory diagram matches resources by ID and declared links by endpoints and kind. The organization diagram compares the visible grouped maps and uses the existing drift results. Grouping and filters affect which cards appear. Earlier-only cards provide visual context and stay out of the current inventory.

When either capture indicates incomplete coverage or collection depth or version differs, the date bar warns you and suppresses appearance and disappearance markers. Check **Coverage** before drawing conclusions. The timestamps show when CloudTwin observed a state. Changes between observations can go unseen.

## Follow a finding

Select a linked row in **Findings** or in the selection preview. Keyboard users can focus the finding title and press Enter. The same canvas centers on the resource ID recorded by the finding. The card includes the finding title and available severity. The original evidence stays in the table.

You can also open a row in the organization map's **Resources** table or choose **Walk connections** from a single-resource selection or the resource drawer in the inventory view.

## Example walkthrough

![AWS example showing the Orders service, its Inventory dependency and two worker attachments](cloudtwin-resource-walk.png)

Two accounts each have a service called Orders. The finding references the Platform service by ID. Its recorded dependency belongs to Retail. The other Orders service stays out of the walk. The simplified diagram below follows just the database dependency.

```mermaid
flowchart LR
  F["Finding · resource ID service-2"] -->|select| S
  subgraph Platform
    S["Orders · service-2"]
  end
  subgraph Retail
    D["Inventory · store"]
  end
  S -->|dependency| D
  style S fill:#37308d,color:#fff,stroke:#675de6
```

A relationship can cross the current table filter because the walk uses the selected snapshot. Following a link leaves the original filters intact. The walk shows six direct links at a time. Use **Next** and **Previous** to see more.

| Diagram label | Meaning |
| --- | --- |
| Contains | The card belongs to the current inventory group. |
| Attachment | The snapshot records an association between two resources. |
| Dependency | The source references the target as a dependency. |
| Peering | The network pair has a recorded peering relationship. |
| Arrow | The stored direction of a reference. Peering uses a two-headed arrow. |

A line does not establish traffic or effective access. Owner, network and subnet labels give placement context. Sharing a name or subnet never creates a dependency.

## Processing flow

```mermaid
flowchart TD
  A["Approved Azure, AWS or Google Cloud scope"] --> B["Read available inventory and configuration"]
  B --> C["Normalize resource IDs, placement and declared links"]
  B --> G["Record collection gaps in Coverage"]
  C --> D["Apply provider rules where supported"]
  D --> E["Record findings, severity and evidence"]
  D --> W["Calculate exposure ratings from scoring inputs"]
  C --> S["Save snapshot locally"]
  E --> S
  W --> S
  G --> S
  S --> L["Local viewer"]
  S -->|Optional publish| H["ORBIQ viewer"]
  L --> M["Map and tables"]
  H --> M
  M -->|Zoom into an owner| N["Group by recorded network ID within that owner"]
  N --> B1["Select subnet or network-level placement"]
  N -->|No network recorded| B2["Unplaced resources"]
  B1 -->|Select resource| X
  B2 -->|Select resource| X
  M -->|Select a finding| R{"Recorded resource ID?"}
  R -->|Yes| X["Match the exact ID in this snapshot"]
  R -->|No| U["Keep the grouped finding in the table"]
  X --> V["Display the resource and its direct recorded links"]
  V -->|Select adjacent resource| X
```

The viewer uses the snapshot in memory for compact views. Larger maps request a page of links from the snapshot index in SQLite locally or PostgreSQL in ORBIQ. Walking a snapshot does not contact a cloud provider or run new assessments.

## When something is missing

- **No resource ID** means the finding lacks an exact inventory reference. Some imports contain only grouped counts. CloudTwin does not guess which resource a name refers to.
- **No direct connections recorded** means the selected resource exists but the snapshot contains no matching direct links. This can happen with partial collection or inventory-only data.
- **A dash in a table** means the field was unavailable or inapplicable. A recorded zero stays visible. A fully empty column can be omitted when all rows are available together.
- **Coverage** explains missing or unsupported reads. Check it before interpreting an empty table or comparing snapshots.
