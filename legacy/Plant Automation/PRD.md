# PRD: Lab Report → Excel Filler (port to new system)

| | |
|---|---|
| **Source app** | Plant Automation (Python / Flask), `Downloads/Plant Automation` |
| **Target** | New system (tool stack to be chosen) |
| **Status** | Draft for review |
| **Date** | 25 Sep 2026 |

---

## 1. Summary

Every day the lab issues a one-page PDF with water-quality readings for two plants, **Old Jabal** and **New Jabal**. Someone then retypes six readings per plant into a monthly summary workbook. The current tool automates that step. It reads a folder of daily PDFs, finds each report's date, and writes the readings into the matching date row of the workbook.

This PRD defines that behaviour precisely, without depending on any specific tools, so it can be rebuilt as a module of a new system. The logic must stay identical. The tools, hosting model and file handling may change.

### Goals

- **Same output as today:** for the same PDFs and workbook, the new module writes identical cell values and reports identical counts.
- **Part of the new system:** the module uses the new system's authentication, permissions, navigation and look.
- **Room for more automations:** keep the extensible *task* pattern, where each automation declares its own input fields and the UI is generated from them.
- **Any browser:** the module can be used from any browser on the network, not only the PC that has Python installed.

### Non-goals (v1)

- Storing lab readings as structured data, such as trends or alerts. This is listed as a follow-up in section 10.
- Supporting other report layouts, other parameters or more than two plants.
- OCR for scanned PDFs. Only PDFs with real text are supported, as today.

---

## 2. Current system

A small local web app, started with `start.bat` and served at `http://127.0.0.1:5151`. It has no login, no database, and only one task.

| Part | File | Role |
|---|---|---|
| Web shell | `app.py` | Flask with 3 routes: task list `GET /`, form `GET /task/<id>`, run `POST /task/<id>/run` |
| Task registry | `tasks/__init__.py` | `TASKS` list and `TASKS_BY_ID` map. Adding a task means adding a class. |
| Task | `tasks/lab_report_filler.py` | All the business logic. Uses `pdfplumber` for PDF tables and `openpyxl` for the workbook. |
| Form memory | `data/history.json` | The last submitted values for each task, pre-filled next time. Shared by everyone. |
| UI | `templates/*.html`, `static/style.css` | Pages generated from the task's `fields`. The result and log appear on the same page. |

### 2.1 Task contract

Each task is an object with this shape. The new system should keep the same contract as an interface.

```
id          : string            "lab_report_filler"
name        : string            "Lab Report -> Excel Filler"
description : string
fields      : list of { key, label, type: "text"|"checkbox", placeholder?, default? }
run(params, log) -> result      log(msg) appends one line; throwing = fatal error
```

### 2.2 Request flow

1. The user opens a task. The form is pre-filled from saved history. Any field without a saved value uses its `default`.
2. On submit, the params are collected. A checkbox is `true` when its value is `"on"`. Text fields are trimmed.
3. **The params are saved to history before the task runs**, so they are kept even if the run fails.
4. `run()` is called. If it throws, an error box shows the message. Otherwise the result counts are shown.
5. The same page re-renders with the submitted values, the result or error, and the log lines.

---

## 3. Business logic

This section is the specification. Where the current code is quirky, the quirk is still the spec. Section 4 lists each one explicitly.

### 3.1 Inputs

| Key | Type | Default | Meaning |
|---|---|---|---|
| `pdf_dir` | text | — | Folder with one PDF per day, for example `Lab Report\2026\08. August-26` |
| `xlsx_path` | text | — | Monthly summary workbook. It is edited **in place**. |
| `sheet_name` | text | `Sheet1` | Worksheet to fill. An empty value means `Sheet1`. |
| `overwrite` | checkbox | off | Replace rows that already have data |

### 3.2 The two documents

**Daily PDF, page 1.** It has a date row and a numbered parameter table. Cell `[3]` holds the Old Jabal value and cell `[4]` the New Jabal value. The numbers below are only examples.

```
Date:  ............................  14.08.2026      <- last cell of the "Date:" row

[0] | [1] Description           | [2] | [3] Old | [4] New
----+---------------------------+-----+---------+--------
 1  | PH                        | ... |  7.41   |  7.38
 2  | TDS (mg/l)                | ... |  212    |  198
 3  | Free Residual Chlorine    | ... |  0.6    |  0.5
 4  | Conductivity              | ... |  331    |  309
 5  | Turbitity                 | ... |  0.42   |  0.37
 6  | Temperature               | ... |  29.1   |  28.7
```

**Monthly workbook.** The `Date` header cell is the anchor. The leftmost `PH` block is Old Jabal and the next `PH` block is New Jabal. Each block has six columns next to each other.

```
     A          B    C    D    E     F      G     H    I    J   ...
3  | Date     | PH | TDS| FRC| Cond| Turb | Temp| PH | TDS| FRC| ...
4  | 01/08/26 |7.40| 210| 0.6| ... |  ... | 29.0|7.36| 199| ...
...
17 | 14/08/26 |    |    |    |     |      |     |    |    |    |      <- filled by the run
             \________ Old Jabal ___________/ \____ New Jabal ____...
```

### 3.3 PDF extraction

- Read **only the first page**, and extract every table on it as rows of cells. A cell may be empty (null).
- **Date:** in any row whose first cell is exactly `Date:`, the date string is the row's **last** cell. If several rows match, the last one wins.
- **Readings:** in any row whose first cell is exactly `"1"`…`"6"`:
  - Trim cell `[1]` and look it up in the table below.
  - On a match, store the pair `(cell[3], cell[4])` as `(Old Jabal, New Jabal)`.
  - Descriptions not in the table are ignored. If a key appears twice, the later row wins.
- If a parameter row has fewer than 5 cells, the whole file counts as a *failed PDF read*.

| PDF description (exact, after trimming) | Key | Excel column offset |
|---|---|---|
| `PH` | PH | +0 |
| `TDS (mg/l)` | TDS | +1 |
| `Free Residual Chlorine` | FRC | +2 |
| `Conductivity` | Conductivity | +3 |
| `Turbitity` (misspelled in the source PDF; match it as-is) | Turbitity | +4 |
| `Temperature` | Temperature | +5 |

**Date format:** `DD.MM.YYYY`, with surrounding whitespace trimmed. Values without leading zeros, such as `1.8.2026`, are also accepted.

### 3.4 Workbook layout detection

1. **Header row and date column.**
   - Scan rows 1–30 in order, cell by cell from left to right.
   - The first text cell whose trimmed, case-insensitive value equals `date` sets `header_row` and `date_col`.
   - If no such cell is found, stop with a fatal error.
2. **Plant blocks.**
   - On `header_row`, collect the text cells whose trimmed, case-insensitive value equals `PH`.
   - If there are fewer than two, stop with a fatal error.
   - Sort them by column and take the first two. The first is where the *Old Jabal* block starts, the second is where the *New Jabal* block starts.
   - Each key's column = block start + its offset from the table in 3.3. The other header labels are **not** checked.
3. **Date index.**
   - For each row from `header_row + 1` to the last used row, read the cell in `date_col`.
   - Only a real date or date-time cell counts. Map its date (the time part is dropped) to that row.
   - Text that looks like a date is ignored. If the same date appears twice, the later row wins.
   - In the file format, dates are stored as serial numbers with a date number format. The chosen library must recognise date-formatted cells as dates, the way openpyxl does.

### 3.5 Per-file pipeline

**Listing the files:**
- List the `*.pdf` files directly in the folder, not in subfolders. Match the extension case-insensitively.
- Sort the files by name.
- If there are none, stop with a fatal error.

**Processing:** handle the files in order. For each file, stop at the first check below that applies and record the outcome shown.

| # | Condition | Outcome |
|---|---|---|
| 1 | The PDF can't be opened or parsed | `ERROR` |
| 2 | No date string found | `SKIPPED` |
| 3 | The date doesn't match `DD.MM.YYYY` | `SKIPPED` |
| 4 | The workbook has no row for that date | `SKIPPED` |
| 5 | The **Old Jabal PH** cell of that row isn't empty, and overwrite is off | `SKIPPED` |
| 6 | Otherwise, write the Old and New values for each of the six keys found in the PDF. Keys missing from the PDF leave their cells unchanged. | `FILLED` |

All files are applied one after another to the same open copy of the workbook. So if two PDFs have the same date and overwrite is off, the second one is *skipped*, because the first one just filled that row. With overwrite on, the second one wins.

### 3.6 Value conversion

Each value is converted before it is written:
- **Null** stays null, which **clears** the cell.
- **Anything else** is trimmed and parsed as a number. If parsing succeeds, a number is written.
- **If parsing fails**, the trimmed text is written, for example `<0.1`, `N.D` or an empty string.

### 3.7 Save and report

- Save the workbook **only if at least one row was filled**.
- Load it with its formulas, not the cached values, so the formulas survive the save.
- The result is the three counts `{ filled, skipped, errors }`.
- Log order: the layout line, then the save line, then every FILLED line, then every SKIPPED line, then every ERROR line.

```
Detected header row 3; Old Jabal columns start at 2, New Jabal columns start at 8.
Saved C:\...\Monthly summry lab report Aug- 26.xlsx      | or: Nothing to save - no rows were filled.
FILLED  14-08.pdf -> row 17 (2026-08-14)
SKIPPED 13-08.pdf: row 16 already has data (enable overwrite to replace)
SKIPPED 31-07.pdf: date 2026-07-31 has no matching row in the sheet
SKIPPED scan.pdf: no date found in PDF
SKIPPED x.pdf: unrecognized date format '14/08/2026'
ERROR   bad.pdf: failed to read PDF (<reason>)
```

### 3.8 Fatal errors

When any of these happens, the run stops and nothing is saved.

| Condition | Message |
|---|---|
| Folder missing | `PDF folder not found: {path}` |
| Workbook missing | `Excel file not found: {path}` |
| Sheet missing | `Sheet "{name}" not found. Available: {comma-separated list}` |
| No Date header | `Could not find a header cell containing "Date" in the first 30 rows.` |
| Fewer than 2 PH headers | `Expected 2 "PH" header columns (Old/New Jabal) on row {r}, found {n}.` |
| No PDFs | `No PDF files found in that folder.` |
| Save fails (for example, the file is open in Excel) | System exception text |

---

## 4. Edge cases the port must keep

Each of these follows from the current code rather than from a written rule. They are easy to "fix" by accident while porting. Changing any of them is a product decision, not a refactor.

| Behaviour | Why it matters |
|---|---|
| The "already has data" check looks only at the **Old Jabal PH** cell. | A row that has only New Jabal data, or only TDS data, gets overwritten without warning. |
| An empty PDF cell for a parameter that is present clears the Excel cell. | This can remove data when overwrite is on. |
| Text dates in the date column are ignored. | Rows where the date is typed as text never match. Users see "no matching row". |
| Old/New are assigned by position: PDF cells [3]/[4] go to the first/second PH block. | If the PDF template swaps columns, data goes to the wrong plant without any warning. |
| Only page 1 is read, and only the first `Date` header in rows 1–30 is used. | Multi-page reports and headers below row 30 are not supported. |
| Form values are saved even when the run fails. | The user doesn't have to retype paths after fixing the problem. |
| A partial run still saves. A fatal error saves nothing. | Nothing is rolled back if some files fail. |
| Number parsing follows Python `float()`, so `" 7 "`, `1e3`, `nan` and `inf` all count as numbers. | The new language's number parser may treat `nan` and `inf` differently. Match Python or document the difference. |

---

## 5. Requirements for the new system

### 5.1 Capabilities the chosen tools must have

| Concern | Today | What the new stack needs |
|---|---|---|
| PDF table extraction | `pdfplumber` `extract_tables()` | Get the cells of each table row from page 1. It must keep multi-word cells together (`TDS (mg/l)`, `Free Residual Chlorine`) and report empty cells as null. **Highest-risk item**, see R1. |
| Workbook read/write | `openpyxl` | Read and write `.xlsx`. It must recognise date-formatted cells as dates, keep formulas and styles when saving, and write numbers as numbers and text as text. |
| Web UI | Flask + Jinja | Forms generated from each task's field list. Multiple file upload, including picking a whole folder. File download. |
| Persistence | `history.json` | Store the last form values per user and task, and a run history. |
| Auth | None (runs only on the local PC) | Use the new system's login and permissions. |

### 5.2 File handling

The current tool reads paths on the same PC, such as the user's OneDrive folders. A shared web system can't see those paths. The default mode therefore changes:

- **Upload mode (default)**
  - The user selects several daily PDFs, or a whole folder, plus the monthly `.xlsx` file.
  - The server processes them in a temporary folder created for that run.
  - It returns the filled workbook as a download with the original file name.
  - If nothing was filled, no download is offered.
  - The user's original file is never changed.
- **Server-path mode (optional, off by default)**
  - This keeps today's behaviour of editing the file in place, for installs where the server can reach the files.
  - It is switched on in configuration.
  - Paths must stay inside an allowed root folder. Resolve each path fully before checking it.
  - Only administrators can use it.

In upload mode the inputs become `pdf_files[]`, `xlsx_file`, `sheet_name` and `overwrite`. Only `sheet_name` and `overwrite` are remembered, because browsers can't pre-fill file inputs. The fatal errors "PDF folder not found" and "Excel file not found" become upload validation errors instead.

### 5.3 Module structure (logical)

```
Automations
  TaskInterface        id, name, description, fields, run(params, log) -> result
  TaskRegistry         all(), find(id)
  RunContext           temp dir, input file paths, mode (upload | server_path)
  LabReport/
    LabReportFillerTask   section 3 logic: layout detection, date index, pipeline, conversion, log
    LabReportParser       interface: parse(pdfPath) -> { date: string|null,
                                                         data: { key: [old|null, new|null] } }
    <Parser implementation(s)>   swappable; see R1
```

`LabReportParser` is kept separate from the task so the PDF library can be replaced without touching the filling logic.

### 5.4 Data model

```
automation_params
  user_id     FK users          (PK part)
  task_id     text              (PK part)
  params      json
  updated_at  timestamp

automation_runs
  id          PK
  user_id     FK users
  task_id     text
  params      json              -- no file contents
  status      'ok' | 'fatal'
  filled      int
  skipped     int
  errors      int
  log         text              -- log lines, or the fatal message
  output_path text | null       -- stored workbook; null if nothing was saved
  created_at  timestamp
```

### 5.5 Permissions

- `run_automations`: open the Automations pages and run tasks. Given to the plant or lab staff roles.
- `automations_server_paths`: use server-path mode. Administrators only.
- Downloading a run's output: only the user who ran it, or an administrator.

---

## 6. UI requirements

- **Navigation:** an "Automations" entry, shown only to users with `run_automations`.
- **Task list:** one card per registered task, with its name and description.
- **Form:**
  - Generated from the task's `fields`, as it is today.
  - The file pickers show how many PDFs were selected.
  - The Run button is disabled while a run is in progress, to prevent double submits.
- **Result:**
  - A summary line, for example "Filled 12 · Skipped 3 · Errors 0".
  - A **Download filled workbook** button when something was saved.
  - The log, with each line tagged as FILLED, SKIPPED or ERROR and colour-coded (green, amber, red).
  - A fatal error shows its message and no download.
- **Recent runs:** a table of the user's last 10 runs, with date, counts and a re-download link.

---

## 7. Non-functional requirements

| Area | Requirement |
|---|---|
| Scale | Up to 31 PDFs (about 1 MB each) and one workbook (up to 10 MB) per run. A run should finish in under 30 seconds. Set the server's request size and upload count limits high enough (at least 40 MB and 35 files). |
| Uploads | Accept only `.pdf` (content type `application/pdf`) and `.xlsx`. Store uploads in a separate folder for each run, with random names and outside any publicly served folder. Delete temporary files when the run ends. Keep output workbooks for 30 days, then delete them. |
| Security | Check permissions on every endpoint. Protect POSTs against CSRF. If the parser runs as an external program, pass it only file paths the server generated, safely escaped. Server-path mode must resolve each path fully and reject anything outside the allowed root. |
| Resilience | One PDF failing never stops the run, as today. A failed save is reported as a fatal error with the exception message. |
| Observability | Record every run in `automation_runs`. Log which PDF parser was used. |

---

## 8. Acceptance criteria

- [ ] **Same output as today:** run the Python tool and the new module on copies of the real `08. August-26` PDFs and `Monthly summry lab report Aug- 26.xlsx`. Every cell in both plant blocks matches in value and type (number vs text), and the filled/skipped/error counts match.
- [ ] **Parser matches pdfplumber:** for every August PDF, the new parser's `{date, data}` output equals what pdfplumber produces. Save the pdfplumber output from the Python version as JSON files and compare against them.
- [ ] Each fatal error in section 3.8 and each skip or error reason in section 3.5 has a test file that reproduces it.
- [ ] With overwrite off, a second run over the same inputs gives `filled = 0`, offers no download, and logs "Nothing to save".
- [ ] A workbook with formulas, merged header cells and conditional formatting keeps all of them after it is saved. Check by opening it in Excel.
- [ ] Users without `run_automations` get a 403. Users without `automations_server_paths` can't see server-path mode.
- [ ] The last `sheet_name` and `overwrite` values are remembered per user, including after a fatal error.

---

## 9. Risks

| # | Risk | Mitigation |
|---|---|---|
| R1 | **PDF table extraction differs between libraries.** Rebuilding cells from positioned text can merge or split cells, especially multi-word descriptions. | 1. Before building anything else, test candidate libraries on the real August PDFs and compare their output with pdfplumber's.<br>2. Keep the parser behind `LabReportParser` so it can be swapped.<br>3. Last resort: a small helper that runs `pdfplumber` and returns JSON. |
| R2 | The workbook library may drop charts, images, data validation or some formatting when it saves. | Test a save of the real monthly template. Upload mode never overwrites the user's original. |
| R3 | The Old/New mapping by column position is only inferred from the code. It isn't written down anywhere. | Confirm with the owner of the lab report. Optionally, check the PDF's column headers and stop with a clear error if they aren't "Old Jabal" / "New Jabal". |
| R4 | Uploading a whole month of PDFs is slower than choosing a local folder. | Offer a folder picker and drag-and-drop. Server-path mode covers setups where the server can reach the files. |

---

## 10. Open questions

1. What tool stack does the new system use (language, database, hosting)? Section 5.1 lists what the stack must be able to do.
2. Which roles get `run_automations`?
3. Should "Old Jabal" and "New Jabal" be set up as sites or plants in the new system, so runs and permissions can be limited per plant?
4. Should any of the section 4 quirks be fixed during the port, for example checking all 12 cells for existing data, or accepting text dates? The default is no, so results stay the same as today.
5. Follow-up: also save each day's readings to a `lab_readings` table, to show trends and out-of-spec alerts.

---

## 11. Delivery plan

| Phase | Scope | Done when |
|---|---|---|
| 1. Parser spike | Save pdfplumber's output from Python as reference files. Test and choose the new stack's PDF library. | Every August PDF matches its reference file (R1 closed, or the helper fallback chosen) |
| 2. Core logic | `LabReportFillerTask`, task registry and interface, plus a command-line tool for comparing results with the Python version | The same-output check in section 8 passes |
| 3. Module | Data model, pages, permissions, navigation, uploads, download, run history | All section 8 criteria pass |
| 4. Cut-over | Run the old and new tools side by side for one month-end close, then retire `start.bat` | A month-end close with no manual corrections |
