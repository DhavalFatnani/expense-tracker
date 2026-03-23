# expense-tracker

Personal workspace with two related pieces:

1. **Restaurant POS (root)** – static web UI for POS-style billing (restaurants, bills, line items).
2. **Bills toolkit (`bills/`)** – generate realistic restaurant bills as CSV and automate PDF creation on [billgenerator.org](https://billgenerator.org/restaurant-bill).

---

## Restaurant POS (project root)

A client-side app (no backend in this repo):

| File | Role |
|------|------|
| `index.html` | Main layout (sidebar, bill workspace, templates) |
| `script.js` | App logic |
| `styles.css`, `templates.css` | Styling |

**Run locally:** open `index.html` in a browser, or serve the folder:

```bash
cd /path/to/expense-tracker
python3 -m http.server 8080
# Open http://127.0.0.1:8080
```

---

## Bills toolkit (`bills/`)

Generates `bills.csv` from a small input file and a menu, then (optionally) drives the browser to download matching PDFs.

### Features

- **`generate_bills.py`** – Reads `bill_input.csv` + a menu CSV, outputs `bills.csv` with dates, times, restaurant metadata, and randomized realistic line items (totals roughly in a target range; time-of-day affects meal mix).
- **`automate_bills.py`** – Playwright script: loads `bills.csv`, fills the bill generator form per row, saves PDFs under `output/` (or `output/<session>/`).
- **`app_ui.py`** – Flask UI to upload inputs, run generate/automation, stream logs, list PDFs. See **[bills/README_UI.md](bills/README_UI.md)** for setup and usage.

### Quick setup (CLI, new machine)

```bash
cd bills
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
pip install -r requirements_ui.txt   # Flask, pandas, playwright
python -m playwright install chromium # once, for automation
```

Run UI:

```bash
cd bills
source .venv/bin/activate
python app_ui.py
```

Docker option:

```bash
cd bills
docker compose up --build
# Open http://127.0.0.1:5050
```

### Workflow

1. **Menus** – Place menu CSVs in `bills/` (e.g. `Hare Rama Hare Krishna Restaurant Menu.csv`). Configure **`restaurant_details.json`**: `address`, `phone`, and `template` (`"1"`–`"4"`) per restaurant name (must match `bill_input.csv`).
2. **`bill_input.csv`** – At least `date` and `output_filename`; optional `restaurant`, `time`. Dates are normalized; missing/invalid `time` is filled randomly (default lunch window **12:00–17:30**, with optional morning/evening bias).
3. **Generate** – `python3 generate_bills.py --menu "Your Menu.csv"` → writes **`bills.csv`**.
4. **Login once** – Use `test_login.py` / `save_session.py` so **`auth.json`** exists (automation reuses this storage state). Do not commit secrets; add `auth.json` to `.gitignore` if you track the repo publicly.
5. **Automate** – `python3 automate_bills.py --session YYYYMMDD_HHMMSS --start 0`  
   - **`--session`** – PDFs go to `output/<session>/` and session metadata is copied there.  
   - **`--start` / `--end`** – 0-based row slice (same semantics as the web UI).

### Important files (bills)

| Path | Purpose |
|------|---------|
| `bill_input.csv` | Input rows for generation |
| `bills.csv` | Generated rows consumed by automation |
| `restaurant_details.json` | Per-restaurant address, phone, bill template |
| `auth.json` | Playwright storage state after manual login |
| `output/` | Downloaded PDFs (often `output/<session>/`) |

### Template quirks

Some bill templates hide fields (e.g. KOT number, mobile, service charge). The automation script skips filling controls that are not visible so runs do not hang on template **3** and similar layouts.

---

## Documentation

- **Web UI (Flask):** [bills/README_UI.md](bills/README_UI.md)

---

## License

Private / personal use unless you add a license.
