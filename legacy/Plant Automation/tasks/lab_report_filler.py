from pathlib import Path
from datetime import datetime, date

import openpyxl
import pdfplumber

FIELD_KEYS = ["PH", "TDS", "FRC", "Conductivity", "Turbitity", "Temperature"]

DESC_TO_KEY = {
    "PH": "PH",
    "TDS (mg/l)": "TDS",
    "Free Residual Chlorine": "FRC",
    "Conductivity": "Conductivity",
    "Turbitity": "Turbitity",
    "Temperature": "Temperature",
}


class LabReportFillerTask:
    id = "lab_report_filler"
    name = "Lab Report -> Excel Filler"
    description = (
        "Reads daily PDF lab reports (Old Jabal / New Jabal water quality) from a folder "
        "and fills the matching date row in a monthly summary Excel sheet."
    )
    fields = [
        {"key": "pdf_dir", "label": "PDF folder (one PDF per day)", "type": "text",
         "placeholder": r"C:\Users\moham\OneDrive\jiko\Lab Report\2026\08. August-26"},
        {"key": "xlsx_path", "label": "Excel file to fill", "type": "text",
         "placeholder": r"C:\Users\...\Monthly summary lab report.xlsx"},
        {"key": "sheet_name", "label": "Sheet name", "type": "text", "default": "Sheet1"},
        {"key": "overwrite", "label": "Overwrite rows that already have data", "type": "checkbox", "default": False},
    ]

    def _parse_pdf(self, path):
        with pdfplumber.open(path) as pdf:
            page = pdf.pages[0]
            tables = page.extract_tables()
            data = {}
            date_str = None
            for t in tables:
                for row in t:
                    if row and row[0] == "Date:":
                        date_str = row[-1]
                    if row and row[0] in ("1", "2", "3", "4", "5", "6"):
                        desc = (row[1] or "").strip()
                        key = DESC_TO_KEY.get(desc)
                        if key:
                            data[key] = (row[3], row[4])
            return date_str, data

    @staticmethod
    def _to_num(v):
        if v is None:
            return None
        v = str(v).strip()
        try:
            return float(v)
        except ValueError:
            return v

    def _find_layout(self, ws):
        """Locate the header row (a cell literally 'Date'), the date column,
        and the two PH/TDS/.../Temperature column blocks (Old Jabal, New Jabal)."""
        header_row = None
        date_col = None
        for row in ws.iter_rows(min_row=1, max_row=30):
            for cell in row:
                if isinstance(cell.value, str) and cell.value.strip().lower() == "date":
                    header_row = cell.row
                    date_col = cell.column
                    break
            if header_row:
                break
        if header_row is None:
            raise ValueError('Could not find a header cell containing "Date" in the first 30 rows.')

        ph_cols = []
        for cell in ws[header_row]:
            if isinstance(cell.value, str) and cell.value.strip().upper() == "PH":
                ph_cols.append(cell.column)
        if len(ph_cols) < 2:
            raise ValueError(
                f'Expected 2 "PH" header columns (Old/New Jabal) on row {header_row}, found {len(ph_cols)}.'
            )
        ph_cols = sorted(ph_cols)[:2]
        blocks = [{key: start_col + i for i, key in enumerate(FIELD_KEYS)} for start_col in ph_cols]
        return header_row, date_col, blocks  # blocks[0]=Old Jabal (leftmost), blocks[1]=New Jabal

    def run(self, params, log):
        pdf_dir = Path(params["pdf_dir"])
        xlsx_path = Path(params["xlsx_path"])
        sheet_name = params.get("sheet_name") or "Sheet1"
        overwrite = bool(params.get("overwrite"))

        if not pdf_dir.is_dir():
            raise ValueError(f"PDF folder not found: {pdf_dir}")
        if not xlsx_path.is_file():
            raise ValueError(f"Excel file not found: {xlsx_path}")

        wb = openpyxl.load_workbook(xlsx_path, data_only=False)
        if sheet_name not in wb.sheetnames:
            raise ValueError(f'Sheet "{sheet_name}" not found. Available: {", ".join(wb.sheetnames)}')
        ws = wb[sheet_name]

        header_row, date_col, blocks = self._find_layout(ws)
        old_cols, new_cols = blocks[0], blocks[1]
        log(f"Detected header row {header_row}; Old Jabal columns start at {old_cols['PH']}, "
            f"New Jabal columns start at {new_cols['PH']}.")

        date_to_row = {}
        for row in range(header_row + 1, ws.max_row + 1):
            v = ws.cell(row=row, column=date_col).value
            if isinstance(v, datetime):
                date_to_row[v.date()] = row
            elif isinstance(v, date):
                date_to_row[v] = row

        pdf_files = sorted(pdf_dir.glob("*.pdf"))
        if not pdf_files:
            raise ValueError("No PDF files found in that folder.")

        filled, skipped, errors = [], [], []
        for pdf_file in pdf_files:
            try:
                date_str, data = self._parse_pdf(pdf_file)
            except Exception as e:
                errors.append(f"{pdf_file.name}: failed to read PDF ({e})")
                continue
            if not date_str:
                skipped.append(f"{pdf_file.name}: no date found in PDF")
                continue
            try:
                dt = datetime.strptime(date_str.strip(), "%d.%m.%Y").date()
            except ValueError:
                skipped.append(f"{pdf_file.name}: unrecognized date format '{date_str}'")
                continue

            row = date_to_row.get(dt)
            if row is None:
                skipped.append(f"{pdf_file.name}: date {dt} has no matching row in the sheet")
                continue

            existing = ws.cell(row=row, column=old_cols["PH"]).value
            if existing not in (None, "") and not overwrite:
                skipped.append(f"{pdf_file.name}: row {row} already has data (enable overwrite to replace)")
                continue

            for key in FIELD_KEYS:
                if key not in data:
                    continue
                old_val, new_val = data[key]
                ws.cell(row=row, column=old_cols[key]).value = self._to_num(old_val)
                ws.cell(row=row, column=new_cols[key]).value = self._to_num(new_val)
            filled.append(f"{pdf_file.name} -> row {row} ({dt})")

        if filled:
            wb.save(xlsx_path)
            log(f"Saved {xlsx_path}")
        else:
            log("Nothing to save - no rows were filled.")

        for line in filled:
            log("FILLED  " + line)
        for line in skipped:
            log("SKIPPED " + line)
        for line in errors:
            log("ERROR   " + line)

        return {"filled": len(filled), "skipped": len(skipped), "errors": len(errors)}
