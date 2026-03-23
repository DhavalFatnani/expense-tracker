import argparse
import json
import os
import shutil
import pandas as pd
import random
from pathlib import Path
from datetime import datetime
from playwright.sync_api import sync_playwright

URL = "https://billgenerator.org/restaurant-bill"
RESTAURANT_DETAILS_JSON = Path(__file__).resolve().parent / "restaurant_details.json"
HEADLESS = os.getenv("PLAYWRIGHT_HEADLESS", "false").lower() in ("1", "true", "yes")

parser = argparse.ArgumentParser(description="Generate bill PDFs from bills.csv")
parser.add_argument("--session", type=str, default=None, help="Session ID: PDFs and bills.csv are stored under output/<session>/")
parser.add_argument("--start", type=int, default=0, help="Start from this row index (0-based).")
parser.add_argument("--end", type=int, default=None, help="End before this row index (exclusive). E.g. --start 5 --end 7 runs rows 5 and 6 only.")
args = parser.parse_args()


def _load_restaurant_details() -> dict:
    """Load { restaurant_name: { "address", "phone", "template" } } from JSON."""
    if not RESTAURANT_DETAILS_JSON.is_file():
        return {}
    try:
        with open(RESTAURANT_DETAILS_JSON, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


df = pd.read_csv("bills.csv")
if args.end is not None:
    df = df.iloc[args.start : args.end].reset_index(drop=True)
    print(f"Processing rows {args.start} to {args.end - 1} ({len(df)} bills)")
elif args.start > 0:
    df = df.iloc[args.start:].reset_index(drop=True)
    print(f"Resuming from row {args.start} ({len(df)} bills remaining)")

# Each run is a session: output/<session_id>/ or output/ (legacy)
output_dir = Path("output")
if args.session:
    output_dir = output_dir / args.session
    output_dir.mkdir(parents=True, exist_ok=True)
    print(f"Session: {args.session} -> {output_dir}/")
else:
    output_dir.mkdir(parents=True, exist_ok=True)

def _str(val, default: str) -> str:
    """Return str(val).strip() if val is present and non-empty, else default."""
    if pd.isna(val):
        return default
    s = str(val).strip()
    return s if s and s.lower() != "nan" else default


def random_table():
    return random.choice([13]*4 + list(range(1,21)))

def random_kot():
    return random.randint(60,130)

def random_variant():
    return random.choice(["normal","crumpled"])

def date_for_input(date_str):
    """Convert CSV date to YYYY-MM-DD for <input type="date">. Handles 2- and 4-digit years, Excel serial, nan."""
    if pd.isna(date_str):
        return None
    s = str(date_str).strip()
    if not s or s.lower() == "nan":
        return None
    # Excel serial (pandas sometimes reads dates as float)
    try:
        n = float(s)
        if 1 <= n <= 50000:
            from datetime import timedelta
            base = datetime(1899, 12, 30)
            d = base + timedelta(days=int(n))
            return d.strftime("%Y-%m-%d")
    except (ValueError, OverflowError):
        pass
    for fmt in (
        "%d/%m/%Y", "%m/%d/%Y", "%Y-%m-%d",
        "%d/%m/%y", "%m/%d/%y",
    ):
        try:
            return datetime.strptime(s, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return None


def time_for_input(time_val):
    """Return HH:MM for <input type="time">. Handles NaN and invalid values so form never gets 'now'."""
    if pd.isna(time_val):
        return "12:00"
    s = str(time_val).strip()
    if not s or s.lower() == "nan":
        return "12:00"
    for fmt in ("%H:%M:%S", "%H:%M"):
        try:
            t = datetime.strptime(s, fmt)
            return t.strftime("%H:%M")
        except ValueError:
            continue
    return "12:00"


def _fill_date_time(page, date_ymd: str, time_hhmm: str):
    """Fill bill date and time inputs and fire input/change so site JS does not overwrite with today/now."""
    page.fill("#bill_date_input", date_ymd)
    page.fill("#bill_time_input", time_hhmm)
    # Force the form to recognize the values (many sites reset date/time to today/now on blur or other events)
    page.evaluate(
        """() => {
            const dateEl = document.querySelector('#bill_date_input');
            const timeEl = document.querySelector('#bill_time_input');
            if (dateEl) {
                dateEl.dispatchEvent(new Event('input', { bubbles: true }));
                dateEl.dispatchEvent(new Event('change', { bubbles: true }));
            }
            if (timeEl) {
                timeEl.dispatchEvent(new Event('input', { bubbles: true }));
                timeEl.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }"""
    )
    page.wait_for_timeout(100)


def _safe_fill(page, selector: str, value: str, timeout: int = 5000) -> None:
    """Fill selector when visible; skip on timeout (e.g. template hides field)."""
    try:
        page.fill(selector, value, timeout=timeout)
    except Exception:
        pass


def _safe_select_option(page, selector: str, value: str, timeout: int = 5000) -> None:
    """Select option when visible; skip on timeout."""
    try:
        page.select_option(selector, value, timeout=timeout)
    except Exception:
        pass


def _safe_check(page, selector: str, timeout: int = 5000) -> None:
    """Check checkbox/radio when visible; skip on timeout."""
    try:
        page.check(selector, timeout=timeout)
    except Exception:
        pass


with sync_playwright() as p:

    browser = p.chromium.launch(headless=HEADLESS)

    context = browser.new_context(
        storage_state="auth.json",
        accept_downloads=True
    )

    page = context.new_page()

    print("Opening page...")

    page.goto(URL, wait_until="domcontentloaded")

    page.wait_for_selector("#restaurant_name_input", timeout=60000)

    print("Form ready")

    # Invoice number jumps randomly (100s to 1000s) between bills
    invoice_counter = random.randint(800, 1200)

    restaurant_details = _load_restaurant_details()

    for i, row in df.iterrows():

        print("Processing bill", i)

        restaurant_name = _str(row.get("restaurant"), "HARE RAMA HARE KRISHNA RESTAURANT")
        key = restaurant_name.strip()
        details = restaurant_details.get(key, {}) if isinstance(restaurant_details, dict) else {}
        if not details and isinstance(restaurant_details, dict):
            key_lower = key.lower()
            for k, v in restaurant_details.items():
                if isinstance(k, str) and k.lower() == key_lower:
                    details = v if isinstance(v, dict) else {}
                    break
        template = str(details.get("template", "4")).strip() or "4"
        if template not in ("1", "2", "3", "4"):
            template = "4"
        page.check(f"#Templatebtn{template}", force=True)

        variant = random_variant()
        page.check(f"input[name='crampled_paper'][value='{variant}']", force=True)

        if variant == "crumpled":
            # force=True so this works when browser is in background (element may not be "visible")
            try:
                page.select_option(
                    "#backgroundOption",
                    index=random.randint(0, 10),
                    timeout=5000,
                    force=True,
                )
            except Exception:
                pass  # skip if dropdown not visible (e.g. window in background)

        # RESTAURANT DETAILS (restaurant_name already set above for template lookup)
        page.fill("#restaurant_name_input", "")
        page.type("#restaurant_name_input", restaurant_name.upper())

        restaurant_address = _str(row.get("address"), "CHAKALA, ANDHERI EAST, MUMBAI")
        page.fill("#restaurant_address_input", "")
        page.type("#restaurant_address_input", restaurant_address)

        page.fill("#table_no_input","")
        page.type("#table_no_input",str(random_table()))

        # Random jump: sometimes 100s (e.g. 100–400), sometimes 1000s (e.g. 500–2500)
        if random.random() < 0.4:
            jump = random.randint(100, 450)
        else:
            jump = random.randint(500, 2500)
        invoice_counter += jump
        page.fill("#invoice_number_input", "")
        page.type("#invoice_number_input", str(invoice_counter))

        # Template 3 has no KOT number field; only fill when present/visible
        if template != "3":
            try:
                page.fill("#kot_number_input", "", timeout=5000)
                page.type("#kot_number_input", str(random_kot()))
            except Exception:
                pass  # skip if element not visible for this template

        # Some templates (e.g. 3) hide mobile number; fill only when visible
        restaurant_phone = _str(row.get("phone") or row.get("mobile"), "8630116269")
        try:
            page.fill("#mobile_number_input", "", timeout=5000)
            page.type("#mobile_number_input", restaurant_phone)
        except Exception:
            pass  # skip if element not visible for this template

        _safe_select_option(page, "#currency_input", "₹")

        # -------------------------
        # ITEM INSERTION (from HTML: .tbody_item tr, textarea[name=description], input[name=item_price], input[name=quantity], button.add_item)
        # -------------------------
        # First row exists; click Add (in first row – new rows may not have the button) to create each extra row.

        item_index = 1

        while True:

            item_key = f"item{item_index}"
            price_key = f"price{item_index}"

            if item_key not in row or pd.isna(row[item_key]):
                break

            # Single-line description so PDF doesn't split mid-phrase; use fill so full text is set at once
            description = str(row[item_key]).strip().replace("\n", " ").replace("\r", " ").strip()
            price = str(row[price_key]).strip()

            # Add a new row before filling (except for the first item). Add button is in the first row only.
            if item_index > 1:
                page.locator(".tbody_item tr").first.locator("button.add_item").click(timeout=5000)
                page.wait_for_timeout(400)

            rows = page.locator(".tbody_item tr")
            row_count = rows.count()
            current_row = rows.nth(row_count - 1)

            # fill() in one go so item text isn't split/truncated by character-by-character typing
            current_row.locator("textarea[name='description']").fill(description)
            current_row.locator("input[name='item_price']").fill(price)
            current_row.locator("input[name='quantity']").fill("1")

            item_index += 1

        # -------------------------
        # Optional fields (some templates hide these; use safe helpers)
        _safe_fill(page, "#service_charge_input", "0")
        _safe_select_option(page, "#pay_method_input", "Online")
        _safe_check(page, "#tax_mode_tax")
        _safe_fill(page, "#tax_input", "18")

        if template == "4":
            _safe_fill(page, "#template4message_input", "THANKS FOR YOUR KIND VISIT")

        _safe_check(page, "#none")
        _safe_check(page, "#stamp_none")
        _safe_check(page, "#term_check_box")

        # Fill date and time LAST from bills.csv so site JS does not overwrite with today/now
        date_ymd = date_for_input(row["date"])
        if date_ymd is None:
            print(f"Warning: row {i} has invalid/missing date {row['date']!r}, using today")
            date_ymd = datetime.now().strftime("%Y-%m-%d")
        _fill_date_time(page, date_ymd, time_for_input(row.get("time")))

        print("Submitting form")

        page.click("#generateButton")

        # Wait for success dialog button (more reliable than exact text when site is slow)
        page.wait_for_selector(".swal2-confirm", timeout=45000)

        print("PDF generated")

        with page.expect_download(timeout=15000) as download_info:
            page.click(".swal2-confirm")

        download = download_info.value

        out_name = row.get("output_filename") or f"bill_{i}"
        out_name = str(out_name).strip() or f"bill_{i}"
        path = output_dir / f"{out_name}.pdf"

        download.save_as(str(path))

        print("Saved", path)

        page.click("#clearButton")

    browser.close()

# Store bills.csv (and bill_input.csv) in session folder for reference
if args.session:
    for name in ["bills.csv", "bill_input.csv"]:
        src = Path(name)
        if src.is_file():
            dst = output_dir / name
            shutil.copy2(src, dst)
            print(f"Copied {name} -> {output_dir}/")

print("Automation finished")