# Plant Automation — ported

Merged into RO Workbench as **Tools › Automations** (`modules/automate/`), running in the browser (no Python, nothing uploaded).
The task pattern is kept (`id, name, description, fields, run(params, log)`); the first task is **Lab report → Excel filler**.

- `lab_filler.js` follows `tasks/lab_report_filler.py` line for line, including the quirks listed in `PRD.md` §4.
- PDF tables: pdfplumber's default ruled-table finder re-implemented on pdf.js. Workbook: patched in place (JSZip) with openpyxl's
  reading rules, so formulas, merges, charts and conditional formatting are kept. The user's file is never changed — the filled copy is downloaded.
- Known differences: the text of the "failed to read PDF (…)" reason comes from pdf.js instead of pdfminer; `nan` / `inf` values are
  written as text (Excel cannot store them); overwriting a cell that holds a shared formula stops with a message.

Verification: `tests/lab_test.html` compares against this Python code (`tests/fixtures/lab/make_fixtures.py` runs it).
Real files: put the daily PDFs and the monthly .xlsx in `samples/` (git-ignored), then
`python tests/fixtures/lab/make_fixtures.py --samples "legacy/Plant Automation/samples"` and open
`/tests/lab_test.html?dir=../legacy/Plant%20Automation/samples`.
