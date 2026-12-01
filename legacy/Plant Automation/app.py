import json
from pathlib import Path

from flask import Flask, render_template, request

from tasks import TASKS, TASKS_BY_ID

BASE_DIR = Path(__file__).resolve().parent
HISTORY_FILE = BASE_DIR / "data" / "history.json"

app = Flask(__name__)


def load_history():
    if HISTORY_FILE.exists():
        return json.loads(HISTORY_FILE.read_text())
    return {}


def save_history(history):
    HISTORY_FILE.write_text(json.dumps(history, indent=2))


@app.route("/")
def index():
    return render_template("index.html", tasks=TASKS)


@app.route("/task/<task_id>", methods=["GET"])
def task_form(task_id):
    task = TASKS_BY_ID.get(task_id)
    if not task:
        return "Task not found", 404
    values = load_history().get(task_id, {})
    return render_template("task.html", task=task, values=values, result=None, log=None, error=None)


@app.route("/task/<task_id>/run", methods=["POST"])
def task_run(task_id):
    task = TASKS_BY_ID.get(task_id)
    if not task:
        return "Task not found", 404

    params = {}
    for field in task.fields:
        if field["type"] == "checkbox":
            params[field["key"]] = request.form.get(field["key"]) == "on"
        else:
            params[field["key"]] = request.form.get(field["key"], "").strip()

    history = load_history()
    history[task_id] = params
    save_history(history)

    log_lines = []

    def log(msg):
        log_lines.append(msg)

    result, error = None, None
    try:
        result = task.run(params, log)
    except Exception as e:
        error = str(e)

    return render_template("task.html", task=task, values=params, result=result, log=log_lines, error=error)


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5151, debug=False)
