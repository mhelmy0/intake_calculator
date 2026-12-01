from .lab_report_filler import LabReportFillerTask

TASKS = [
    LabReportFillerTask(),
]

TASKS_BY_ID = {t.id: t for t in TASKS}
