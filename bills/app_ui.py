"""
Web UI to run bill generation and automation in the background.
Upload files, set options, and stream logs.
"""

from __future__ import annotations

import json
import logging
import os
import subprocess
import sys
import threading
from datetime import datetime, timezone
from pathlib import Path

from flask import Flask, request, jsonify, send_from_directory

APP_DIR = Path(__file__).resolve().parent
os.chdir(APP_DIR)

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 10 * 1024 * 1024  # 10 MB

logging.basicConfig(level=logging.INFO)


def _safe_subpath(base: Path, untrusted: str) -> Path | None:
    """Return resolved path only if it stays within base; else None."""
    try:
        resolved = (base / untrusted).resolve()
        resolved.relative_to(base.resolve())
        return resolved
    except (ValueError, RuntimeError):
        return None


def _validate_csv_upload(file_storage) -> str | None:
    """Return error string if the upload is not a safe plaintext CSV, else None."""
    filename = file_storage.filename or ""
    if not filename.lower().endswith(".csv"):
        return "Need a CSV file"
    # Read first 512 bytes to confirm plaintext content
    chunk = file_storage.stream.read(512)
    file_storage.stream.seek(0)
    if not chunk:
        return "File is empty"
    try:
        chunk.decode("utf-8")
    except UnicodeDecodeError:
        return "File is not valid UTF-8 text"
    if b"\x00" in chunk:
        return "File contains null bytes"
    return None

# Background job state: lines are [iso_ts, kind, message]; kind in ("out", "err", "sys")
job = {
    "running": False,
    "script": None,
    "lines": [],
    "process": None,
}

LOCK = threading.Lock()
MAX_LOG_LINES = 2000


def _ts() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _log(kind: str, message: str) -> None:
    with LOCK:
        job["lines"].append([_ts(), kind, message])
        job["lines"] = job["lines"][-MAX_LOG_LINES:]


def run_script(cmd: list[str], label: str) -> None:
    global job
    with LOCK:
        job["running"] = True
        job["script"] = label
        job["lines"] = []

    _log("sys", f"Job started: {label} | cmd: {' '.join(cmd)}")

    def read_stream(stream, prefix: str):
        try:
            for line in iter(stream.readline, ""):
                s = line.rstrip()
                if s:
                    _log(prefix, s)
        except Exception as e:
            _log("err", f"Stream read error: {e}")

    try:
        proc = subprocess.Popen(
            cmd,
            cwd=str(APP_DIR),
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
        )
        with LOCK:
            job["process"] = proc
        t = threading.Thread(target=read_stream, args=(proc.stdout, "out"))
        t.daemon = True
        t.start()
        ret = proc.wait()
        _log("sys", f"Job finished: {label} | exit_code={ret}")
    except Exception as e:
        _log("err", str(e))
    finally:
        with LOCK:
            job["running"] = False
            job["script"] = None
            job["process"] = None


@app.route("/")
def index():
    with LOCK:
        job["lines"] = []
    return send_from_directory(APP_DIR / "templates", "index.html")


@app.route("/api/log/clear", methods=["POST"])
def api_log_clear():
    with LOCK:
        job["lines"] = []
    return jsonify({"ok": True})


@app.route("/api/upload/bill_input", methods=["POST"])
def upload_bill_input():
    """Accept CSV with columns: date, output_filename (restaurant column optional)."""
    if "file" not in request.files:
        return jsonify({"ok": False, "error": "No file"}), 400
    f = request.files["file"]
    err = _validate_csv_upload(f)
    if err:
        return jsonify({"ok": False, "error": err}), 400
    path = APP_DIR / "bill_input.csv"
    f.save(str(path))
    return jsonify({"ok": True, "path": str(path.name)})


# --- Menu storage (critical) ---
# All menu CSVs live in APP_DIR (same folder as this script, e.g. bills/).
# Naming: exactly "{Restaurant Name} Restaurant Menu.csv" (see MENU_SUFFIX).
# - Add/Update: save uploaded file to APP_DIR / menu_filename.
# - List: scan APP_DIR for *.csv whose name ends with MENU_SUFFIX.
# - Delete: remove that file from APP_DIR.
# - Generate/automation: resolve menu path as APP_DIR / menu_filename.
MENU_SUFFIX = " Restaurant Menu.csv"
MENU_DIR = APP_DIR  # menus stored alongside app_ui.py; do not change without updating list/upload/delete
RESTAURANT_DETAILS_JSON = APP_DIR / "restaurant_details.json"


def _load_restaurant_details() -> dict:
    """Load { restaurant_name: { "address": str, "phone": str } } from JSON."""
    if not RESTAURANT_DETAILS_JSON.is_file():
        return {}
    try:
        with open(RESTAURANT_DETAILS_JSON, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def _save_restaurant_details(details: dict) -> None:
    with open(RESTAURANT_DETAILS_JSON, "w", encoding="utf-8") as f:
        json.dump(details, f, indent=2)


def _menu_filename(restaurant: str) -> str:
    return f"{restaurant.strip()}{MENU_SUFFIX}"


def _list_menus():
    """List menu files: every CSV in MENU_DIR whose name ends with MENU_SUFFIX. Merges address/phone from restaurant_details."""
    menus = []
    try:
        for p in Path(MENU_DIR).resolve().iterdir():
            if p.is_file() and p.suffix.lower() == ".csv" and p.name.endswith(MENU_SUFFIX):
                restaurant = p.name[: -len(MENU_SUFFIX)]
                menus.append({"filename": p.name, "restaurant": restaurant})
    except Exception:
        pass
    menus = sorted(menus, key=lambda x: x["restaurant"].lower())
    details = _load_restaurant_details()
    for m in menus:
        d = details.get(m["restaurant"], {})
        m["address"] = d.get("address", "")
        m["phone"] = d.get("phone", "")
        m["template"] = d.get("template", "4")
    return menus


@app.route("/api/menus")
def api_menus():
    try:
        menus = _list_menus()
        return jsonify({"menus": menus})
    except Exception:
        return jsonify({"menus": []})


@app.route("/api/restaurant_details", methods=["POST"])
def api_restaurant_details():
    """Set address, phone, template, and optionally rename. Body: { "restaurant": str, "name": str?, "address": str, "phone": str, "template": str }."""
    data = request.get_json() or {}
    restaurant = (data.get("restaurant") or "").strip()
    if not restaurant:
        return jsonify({"ok": False, "error": "restaurant is required"}), 400
    new_name = (data.get("name") or "").strip() or restaurant
    address = (data.get("address") or "").strip()
    phone = (data.get("phone") or "").strip()
    template = (data.get("template") or "4").strip() or "4"
    if template not in ("1", "2", "3", "4"):
        template = "4"
    details = _load_restaurant_details()

    if new_name != restaurant:
        menu_old = _menu_filename(restaurant)
        menu_new = _menu_filename(new_name)
        path_old = MENU_DIR / menu_old
        path_new = MENU_DIR / menu_new
        if path_new.exists() and path_new != path_old:
            return jsonify({"ok": False, "error": "A menu with that name already exists"}), 400
        if path_old.is_file():
            path_old.rename(path_new)
        details[new_name] = {"address": address, "phone": phone, "template": template}
        if restaurant in details:
            del details[restaurant]
    else:
        details[restaurant] = {"address": address, "phone": phone, "template": template}

    _save_restaurant_details(details)
    return jsonify({"ok": True})


@app.route("/api/bill_input_info")
def api_bill_input_info():
    """Row count and columns of bill_input.csv (for display only)."""
    path = APP_DIR / "bill_input.csv"
    if not path.exists():
        return jsonify({"ok": True, "rows": 0, "columns": []})
    try:
        import pandas as pd
        df = pd.read_csv(path)
        return jsonify({"ok": True, "rows": len(df), "columns": list(df.columns)})
    except Exception:
        app.logger.exception("Failed to read bill_input.csv")
        return jsonify({"ok": False, "rows": 0, "columns": [], "error": "Failed to read CSV"})


@app.route("/api/upload/menu", methods=["POST"])
def upload_menu():
    if "file" not in request.files:
        return jsonify({"ok": False, "error": "No file"}), 400
    f = request.files["file"]
    err = _validate_csv_upload(f)
    if err:
        return jsonify({"ok": False, "error": err}), 400
    restaurant = (request.form.get("restaurant") or "").strip()
    if not restaurant:
        return jsonify({"ok": False, "error": "Restaurant name is required"}), 400
    menu_filename = _menu_filename(restaurant)
    path = _safe_subpath(MENU_DIR, menu_filename)
    if path is None:
        return jsonify({"ok": False, "error": "Invalid filename"}), 400
    f.save(str(path))
    return jsonify({"ok": True, "path": menu_filename, "restaurant": restaurant})


@app.route("/api/menus/<path:filename>", methods=["DELETE"])
def delete_menu(filename):
    """DELETE /api/menus/<filename>; list is GET /api/menus (no path)."""
    if not filename.endswith(MENU_SUFFIX):
        return jsonify({"ok": False, "error": "Invalid filename"}), 400
    path = _safe_subpath(MENU_DIR, filename)
    if path is None:
        return jsonify({"ok": False, "error": "Invalid filename"}), 400
    if not path.is_file():
        return jsonify({"ok": False, "error": "File not found"}), 404
    try:
        path.unlink()
        return jsonify({"ok": True})
    except Exception:
        app.logger.exception("Failed to delete menu file: %s", filename)
        return jsonify({"ok": False, "error": "Failed to delete file"}), 500


@app.route("/api/generate_bills", methods=["POST"])
def api_generate_bills():
    with LOCK:
        if job["running"]:
            return jsonify({"ok": False, "error": "A job is already running"}), 409
    data = request.get_json() or {}
    restaurant = (data.get("restaurant") or "").strip()
    if not restaurant:
        return jsonify({"ok": False, "error": "Select a restaurant (used for menu and bill generation)."}), 400
    path = APP_DIR / "bill_input.csv"
    if not path.exists():
        return jsonify({"ok": False, "error": "bill_input.csv not found. Upload it first (date, output_filename)."}), 400
    try:
        import pandas as pd
        df = pd.read_csv(path)
        if df.empty:
            return jsonify({"ok": False, "error": "bill_input.csv is empty."}), 400
        if "restaurant" not in df.columns:
            df["restaurant"] = restaurant
        else:
            df["restaurant"] = restaurant
        df.to_csv(path, index=False)
        menu_filename = _menu_filename(restaurant)
        menu_path = MENU_DIR / menu_filename
        if not menu_path.exists():
            return jsonify({"ok": False, "error": f"Menu for '{restaurant}' not found. Add it in Restaurant Management."}), 400
    except Exception:
        app.logger.exception("Failed to prepare bill generation for restaurant: %s", restaurant)
        return jsonify({"ok": False, "error": "Failed to prepare bill generation"}), 400
    python = sys.executable
    cmd = [python, str(APP_DIR / "generate_bills.py"), "--menu", menu_filename]
    threading.Thread(target=run_script, args=(cmd, "generate_bills"), daemon=True).start()
    return jsonify({"ok": True, "message": "Generate bills started in background"})


@app.route("/api/run_automation", methods=["POST"])
def api_run_automation():
    with LOCK:
        if job["running"]:
            return jsonify({"ok": False, "error": "A job is already running"}), 409
    data = request.get_json() or {}
    start = data.get("start")
    end = data.get("end")
    session_id = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    python = sys.executable
    cmd = [python, str(APP_DIR / "automate_bills.py"), "--session", session_id]
    if start is not None:
        cmd.extend(["--start", str(int(start))])
    if end is not None:
        cmd.extend(["--end", str(int(end))])
    threading.Thread(target=run_script, args=(cmd, "automate_bills"), daemon=True).start()
    return jsonify({"ok": True, "message": "Automation started in background", "session": session_id})


@app.route("/api/save_session", methods=["POST"], strict_slashes=False)
def api_save_session():
    """Run save_session.py in background: opens browser for login, saves auth.json when redirect to app."""
    with LOCK:
        if job["running"]:
            return jsonify({"ok": False, "error": "A job is already running"}), 409
    python = sys.executable
    cmd = [python, str(APP_DIR / "save_session.py")]
    threading.Thread(target=run_script, args=(cmd, "save_session"), daemon=True).start()
    return jsonify({"ok": True, "message": "Save session started — a browser will open; log in there; session saves when redirect completes."})


@app.route("/api/status")
def api_status():
    with LOCK:
        return jsonify({
            "running": job["running"],
            "script": job["script"],
            "lines": job["lines"][-MAX_LOG_LINES:],
        })


def _list_sessions():
    """List session folders under output/ (each run has output/<session_id>/ with PDFs and bills.csv)."""
    out = APP_DIR / "output"
    if not out.exists():
        return []
    sessions = []
    for d in sorted(out.iterdir(), key=lambda p: p.name, reverse=True):
        if d.is_dir() and not d.name.startswith("."):
            pdfs = sorted(f.name for f in d.glob("*.pdf"))
            sessions.append({"id": d.name, "pdfs": pdfs})
    return sessions


@app.route("/api/files")
def api_files():
    """List key files and sessions (each session = output/<id>/ with PDFs and optional bills.csv)."""
    files = {}
    for name in ["bill_input.csv", "bills.csv"]:
        p = APP_DIR / name
        files[name] = p.exists() and p.stat().st_size
    sessions = _list_sessions()
    return jsonify({"files": files, "sessions": sessions})


@app.route("/api/download/bills.csv")
def download_bills_csv():
    """Download main bills.csv (current project) as attachment."""
    path = APP_DIR / "bills.csv"
    if not path.is_file():
        return jsonify({"ok": False, "error": "bills.csv not found. Generate bills first."}), 404
    return send_from_directory(
        APP_DIR,
        "bills.csv",
        as_attachment=True,
        download_name="bills.csv",
        mimetype="text/csv",
    )


@app.route("/api/download/session/<session_id>/bills.csv")
def download_session_bills_csv(session_id: str):
    """Download bills.csv from a session folder (output/<session_id>/bills.csv)."""
    session_dir = _safe_subpath(APP_DIR / "output", session_id)
    if session_dir is None:
        return jsonify({"ok": False, "error": "Invalid session"}), 400
    path = session_dir / "bills.csv"
    if not path.is_file():
        return jsonify({"ok": False, "error": "Session bills.csv not found."}), 404
    return send_from_directory(
        path.parent,
        path.name,
        as_attachment=True,
        download_name=f"bills_{session_id}.csv",
        mimetype="text/csv",
    )


if __name__ == "__main__":
    (APP_DIR / "templates").mkdir(exist_ok=True)
    app.run(host="127.0.0.1", port=5050, threaded=True, debug=False)
