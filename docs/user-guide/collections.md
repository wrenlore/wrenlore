# Collections

Collections add structured records to a WrenLore space without turning the product into a spreadsheet or project-management suite. Every record is still a WrenLore page. The Table gives people a compact place to inspect and correct structured values; agents can query and update the same records through scoped MCP access.

## Enable Collections

A workspace owner opens **Settings → General** and enables **Collections**. The switch is off by default after upgrade.

After enablement, open a space and use the small **Create Collection** table icon beside the page controls. Name the Collection and create it. The Collection appears in that space's page tree.

## Add properties and records

Use **Property** to add a column. The first release supports:

- Text
- Number, with optional display precision
- Select
- Status
- Date
- Person, limited to one person

A new property is added to the active Table immediately. Select and Status options are managed by opening the property's column menu and editing the property.

Use **New record** to add a row. Its Title is the record page title. Open the page from the Title cell when the record needs normal document content as well as structured values.

## Work directly in the Table

The common actions stay on the surface:

- click a column heading to cycle ascending, descending and unsorted;
- drag a heading to reorder the visible columns;
- drag the divider at the right edge of a heading to resize the column;
- edit a cell in place;
- press **Escape** to leave the active cell without leaving clear-value controls behind.

Rows remain records. Collections deliberately does not implement spreadsheet drag-fill, manual row heights or manual row ordering.

## Configure a view

Open **View** to rename the Table, choose visible columns, add filters and group records. Grouping is available for Select and Status properties. Each group is rendered as its own section and can show summaries over the complete permission-filtered group.

A view controls presentation. It never grants access. WrenLore applies the current user's permissions before it filters, sorts, groups, paginates or calculates summaries.

## Add summaries

Use **+ Summary** at the bottom of a column, or right-click a column heading.

Every field supports Empty, Filled and Unique. Number properties also support Sum, Average, Minimum, Maximum, Median, Range and Standard deviation. Date properties support Earliest, Latest and Range.

Summaries use the full filtered result, including records outside the current rendered window. Group summaries use the full authorized group.

## Import and export

Open the **…** Collection menu and choose **Import and export**.

- **CSV** is convenient for flat data. Preview runs before commit and reports every known conversion or loss.
- **Canonical archive** preserves Collection identity, schema, views, values, clears and revisions for a round trip.

Nothing is written during preview. Commit is available only after the preview is valid.

## History and agent access

**History** shows structured changes and distinguishes human actions from named agent actions.

Scoped MCP connections can inspect Collections, run permission-aware queries and make revision-safe structured writes. The owning user's live workspace, space and page permissions remain authoritative. A stale expected revision is rejected instead of silently overwriting a newer edit.

## Current boundary

The first release is intentionally Table-only. It does not include relations, formulas, rollups, forms, calendar or Kanban layouts, workflow automation, multi-person fields or offline sync.

A v1 query supports up to 25,000 authorized active records and 1,000,000 populated cells. Larger Collections fail explicitly rather than consuming unbounded server memory.
