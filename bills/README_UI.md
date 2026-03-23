# Bills Tool - Web UI

Run bill generation and browser automation from a local web app.

## Shareable setup (new laptop)

Run these commands from the project root:

```bash
cd bills
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
pip install -r requirements_ui.txt
python -m playwright install chromium
```

Notes:
- `playwright install chromium` is required once per machine.
- Keep `bills/auth.json` private (already gitignored).

## Run the UI

```bash
cd bills
source .venv/bin/activate
python app_ui.py
```

Open [http://127.0.0.1:5050](http://127.0.0.1:5050).

## Run with Docker

From `bills/`:

```bash
docker compose up --build
```

Then open [http://127.0.0.1:5050](http://127.0.0.1:5050).

Notes:
- Container uses `PLAYWRIGHT_HEADLESS=true` by default.
- Data files are mounted, so outputs and auth/session persist on host:
  - `output/`
  - `auth.json`
  - `restaurant_details.json`
  - `bill_input.csv`
  - `bills.csv`
- Stop with `docker compose down`.

## What you can do

1. **Menu management**
   - Add/update one menu CSV per restaurant.
   - Set `address`, `phone`, and bill `template` (1 to 4) per restaurant.
   - Edit restaurant name (renames menu file and saved restaurant details).

2. **Upload input**
   - Upload `bill_input.csv` (required columns: `date`, `output_filename`; optional `restaurant`, `time`).

3. **Generate `bills.csv`**
   - Runs `generate_bills.py` in background from uploaded input + selected restaurant menu.

4. **Run automation**
   - Runs `automate_bills.py` in background and saves PDFs to `output/<session>/`.
   - Optional row slice with `start` and `end` (end is exclusive).

5. **Save login session**
   - Use **Save session** once to create/update `auth.json` so automation can run without manual login each time.

## Troubleshooting

- `requirements_ui.txt not found` or `app_ui.py not found`:
  - You are likely in the wrong folder. Run from `.../expense-tracker/bills`.
- Browser automation fails before opening pages:
  - Re-run `python -m playwright install chromium` in the same virtual environment.
- Session/auth issues:
  - Delete `bills/auth.json`, click **Save session**, and log in again.

## Notes

- Only one background job runs at a time.
- Logs are shown live in the UI.
