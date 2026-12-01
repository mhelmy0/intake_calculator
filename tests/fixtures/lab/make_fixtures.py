"""
Synthetic fixtures for the Lab Report -> Excel filler port (Tools > Automations).

Writes daily lab-report PDFs (ruled tables like the real report, see legacy PRD section 3.2),
a monthly workbook, and REFERENCE results produced by the ORIGINAL Python task
(legacy/Plant Automation/tasks/lab_report_filler.py: pdfplumber + openpyxl):

  pdf/*.pdf              daily reports (incl. odd cases)
  monthly.xlsx           workbook before the run
  reference/parse.json   {file: {date, data} | {error}} from the original _parse_pdf
  reference/run.json     {result, log} from the original run() (paths normalised)
  reference/filled.xlsx  workbook written by the original run()

Run:  python tests/fixtures/lab/make_fixtures.py
Real files: python tests/fixtures/lab/make_fixtures.py --samples "legacy/Plant Automation/samples"
  (reads samples/*.pdf + samples/*.xlsx and writes samples/reference/ the same way; not committed)
"""
import json
import shutil
import sys
import tempfile
from datetime import date, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(ROOT / "legacy" / "Plant Automation"))
from tasks.lab_report_filler import LabReportFillerTask  # noqa: E402  (the original code)

import openpyxl  # noqa: E402
from openpyxl.formatting.rule import CellIsRule  # noqa: E402
from openpyxl.styles import Font, PatternFill, Alignment  # noqa: E402


# ---------------------------------------------------------------- minimal PDF writer
def pdf_escape(s):
    return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def make_pdf(path, date_text, rows, extra_title="Water Quality Daily Report"):
    """rows: list of 5-tuples (no, description, unit, old, new); None = empty cell text."""
    W, H = 595, 842
    ops = ["0.5 w"]
    txt = []

    def text(x, y, s, size=10):
        if s is None or s == "":
            return
        txt.append(f"BT /F1 {size} Tf {x:.2f} {y:.2f} Td ({pdf_escape(s)}) Tj ET")

    text(150, 790, extra_title, 14)
    # Date table: 3 cells  [Date:] [ ... ] [date]
    if date_text is not False:
        x0, y0, h = 40, 730, 22
        cols = [40, 140, 400, 555]
        ops.append(f"{cols[0]} {y0} {cols[-1]-cols[0]} {h} re S")
        for c in cols[1:-1]:
            ops.append(f"{c} {y0} m {c} {y0+h} l S")
        text(46, y0 + 7, "Date:")
        text(146, y0 + 7, "Sampling date")
        text(406, y0 + 7, date_text)
    # Parameter table: header + rows, 5 columns
    cols = [40, 80, 300, 380, 470, 555]
    top, rh = 690, 22
    allrows = [("S.No", "Description", "Unit", "Old Jabal", "New Jabal")] + rows
    bottom = top - rh * len(allrows)
    ops.append(f"{cols[0]} {bottom} {cols[-1]-cols[0]} {top-bottom} re S")
    for c in cols[1:-1]:
        ops.append(f"{c} {bottom} m {c} {top} l S")
    for i in range(1, len(allrows)):
        y = top - rh * i
        ops.append(f"{cols[0]} {y} m {cols[-1]} {y} l S")
    for i, r in enumerate(allrows):
        y = top - rh * (i + 1) + 7
        for j, cell in enumerate(r):
            text(cols[j] + 6, y, cell)
    content = "\n".join(ops + txt).encode("latin-1")
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {W} {H}] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>".encode(),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
        b"<< /Length " + str(len(content)).encode() + b" >>\nstream\n" + content + b"\nendstream",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offs = []
    for i, o in enumerate(objs, 1):
        offs.append(len(out))
        out += f"{i} 0 obj\n".encode() + o + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs)+1}\n0000000000 65535 f \n".encode()
    for o in offs:
        out += f"{o:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objs)+1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    path.write_bytes(bytes(out))


def rows_for(ph=("7.41", "7.38"), tds=("212", "198"), frc=("0.6", "0.5"), cond=("331", "309"), turb=("0.42", "0.37"), temp=("29.1", "28.7")):
    return [("1", "PH", "-", *ph), ("2", "TDS (mg/l)", "mg/l", *tds), ("3", "Free Residual Chlorine", "mg/l", *frc),
            ("4", "Conductivity", "uS/cm", *cond), ("5", "Turbitity", "NTU", *turb), ("6", "Temperature", "C", *temp)]


def make_synthetic():
    pdf_dir = HERE / "pdf"
    if pdf_dir.exists():
        shutil.rmtree(pdf_dir)
    pdf_dir.mkdir()
    make_pdf(pdf_dir / "14-08.pdf", "14.08.2026", rows_for())
    make_pdf(pdf_dir / "13-08.pdf", "13.08.2026", rows_for(ph=("7.50", "7.44")))            # row already has data
    make_pdf(pdf_dir / "01-08.pdf", "1.8.2026", rows_for(tds=("205", "201"), turb=("<0.1", "N.D")))  # no leading zeros, text values
    make_pdf(pdf_dir / "02-08.pdf", "02.08.2026", rows_for(turb=("", "0.3"), temp=(" 30 ", "1e1")))  # empty cell clears, spaces, exponent
    make_pdf(pdf_dir / "02-08b.pdf", "02.08.2026", rows_for(ph=("8.0", "8.1")))              # same date again -> skipped
    make_pdf(pdf_dir / "31-07.pdf", "31.07.2026", rows_for())                                  # no row in the sheet
    make_pdf(pdf_dir / "x.pdf", "14/08/2026", rows_for())                                      # wrong date format
    make_pdf(pdf_dir / "scan.pdf", False, rows_for())                                          # no Date row
    make_pdf(pdf_dir / "20-08.pdf", "20.08.2026", rows_for())                                  # date cell is a formula -> no match (quirk)
    make_pdf(pdf_dir / "15-08.pdf", "15.08.2026", rows_for())                                  # date typed as text -> no match (quirk)
    make_pdf(pdf_dir / "05-08.pdf", "05.08.2026", rows_for()[:3] + [("4", "Conductivity ", "uS/cm", "340", "320")])  # partial, trailing space
    (pdf_dir / "bad.pdf").write_bytes(b"%PDF-1.4\nthis is not really a pdf\n")                # corrupt -> ERROR
    (pdf_dir / "notes.txt").write_text("not a pdf")

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Sheet1"
    ws["A1"] = "Monthly summary lab report — August 2026"
    ws.merge_cells("A1:M1")
    ws["A1"].font = Font(bold=True, size=14)
    ws["B2"] = "Old Jabal"; ws.merge_cells("B2:G2")
    ws["H2"] = "New Jabal"; ws.merge_cells("H2:M2")
    heads = ["Date", "PH", "TDS", "FRC", "Conductivity", "Turbitity", "Temperature", "PH", "TDS", "FRC", "Conductivity", "Turbitity", "Temperature"]
    for i, h in enumerate(heads, 1):
        c = ws.cell(row=3, column=i, value=h)
        c.font = Font(bold=True); c.fill = PatternFill("solid", fgColor="DDEBF7"); c.alignment = Alignment(horizontal="center")
    d0 = date(2026, 8, 1)
    for k in range(31):
        r = 4 + k
        c = ws.cell(row=r, column=1, value=d0 + timedelta(days=k))
        c.number_format = "dd/mm/yy"
    ws["A18"] = "15/08/2026"                       # text date (row of 15 Aug)
    ws["A23"] = "=A22+1"                           # formula date (row of 20 Aug)
    ws["B16"] = 7.40                               # 13 Aug already has Old Jabal PH
    ws["H16"] = 7.35
    ws["B36"] = "=AVERAGE(B4:B34)"                 # summary formula
    ws["A36"] = "Average"
    ws.conditional_formatting.add("B4:B34", CellIsRule(operator="greaterThan", formula=["8.5"], fill=PatternFill("solid", fgColor="FFC7CE")))
    wb.create_sheet("Notes")["A1"] = "Second sheet"
    wb.save(HERE / "monthly.xlsx")
    return pdf_dir, HERE / "monthly.xlsx", HERE / "reference"


def make_reference(pdf_dir, xlsx, ref_dir, sheet="Sheet1"):
    task = LabReportFillerTask()
    ref_dir.mkdir(exist_ok=True)
    parse = {}
    for p in sorted(pdf_dir.glob("*.pdf")):
        try:
            d, data = task._parse_pdf(p)
            parse[p.name] = {"date": d, "data": {k: list(v) for k, v in data.items()}}
        except Exception as e:  # noqa: BLE001
            parse[p.name] = {"error": str(e)}
    (ref_dir / "parse.json").write_text(json.dumps(parse, indent=1, ensure_ascii=False), encoding="utf-8")
    files = [p.name for p in sorted(pdf_dir.glob("*.pdf"))]
    for overwrite, suffix in ((False, ""), (True, "_overwrite")):
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp) / xlsx.name
            shutil.copy(xlsx, work)
            log = []
            result = task.run({"pdf_dir": str(pdf_dir), "xlsx_path": str(work), "sheet_name": sheet, "overwrite": overwrite}, log.append)
            log = [line.replace(str(work), "<xlsx>") for line in log]
            (ref_dir / f"run{suffix}.json").write_text(json.dumps({"result": result, "log": log, "xlsx": xlsx.name, "pdfs": files, "sheet": sheet},
                                                                 indent=1, ensure_ascii=False), encoding="utf-8")
            if result["filled"]:
                shutil.copy(work, ref_dir / f"filled{suffix}.xlsx")
        print(f"reference{suffix} written to {ref_dir}: {result}")
    samples = [" 7.4 ", "7", "-0.5", "+3", ".5", "5.", "1e3", "1E-2", "1_000", "٧٫٤", "٧.٤", "<0.1", "N.D", "", "  ", "nan", "inf", "-Infinity", "0x10", "1,5", "7.4 mg", "١٢"]
    (ref_dir / "tonum.json").write_text(json.dumps([[s, (lambda v: v if isinstance(v, str) else (None if v != v or v in (float("inf"), float("-inf")) else v))(task._to_num(s))] for s in samples],
                                                   ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    if len(sys.argv) > 2 and sys.argv[1] == "--samples":
        s = Path(sys.argv[2]).resolve()
        xl = sorted(s.glob("*.xlsx"))
        if not xl:
            sys.exit("put the monthly .xlsx and the daily PDFs into " + str(s))
        make_reference(s, xl[0], s / "reference")
    else:
        make_reference(*make_synthetic())
