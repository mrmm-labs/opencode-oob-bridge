## ADDED Requirements

### Requirement: Tables in a reply are readable on a phone

The bridge SHALL recognise a GFM table in a reply. A table whose columns fit in 26 monospace characters, and that holds no link and no bold, SHALL be shown as preformatted text with aligned columns. Any other table SHALL be shown as one block per row, the first column in bold and then one `header: value` line for each other column (only the value when the header is empty), with inline markdown kept. No cell SHALL be lost. With `transport: "sb"` the bridge SHALL publish the table in that form, as Markdown, and SHALL hold a table back while it is still being written. A table it cannot rewrite safely SHALL be sent as it is. A table too long for one message SHALL be split between rows, each message with its header row.

#### Scenario: Narrow

- **WHEN** a reply holds a table of two short columns
- **THEN** it is posted as an aligned preformatted grid

#### Scenario: Wide

- **WHEN** a reply holds a table with long cells
- **THEN** each row is a block with the first column bold and a line per other column

#### Scenario: Under `sb`

- **WHEN** a turn whose text holds a table is published
- **THEN** the text has the blocks or the grid and no table, and a partial shows nothing of a table that is not whole. Test: `sb-turn.test.ts`, "rewrites tables for a phone, and holds one back until it is whole"

#### Scenario: Any table

- **WHEN** a table has any mix of markup, pipes, ragged rows and alignment
- **THEN** every cell is in the output and every message stays within the limit. Test: `telegram-markdown.test.ts`, "loses no cell and keeps every limit, for any table"

#### Scenario: Pipe in code

- **WHEN** a cell holds a pipe inside a code span
- **THEN** the pipe stays in that cell

#### Scenario: Long table

- **WHEN** a table exceeds one message
- **THEN** it is split between rows and every message stays within the limit
