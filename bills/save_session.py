"""
Open the bill generator login page; after you log in and get redirected to the app,
the session is saved to auth.json for use by automate_bills.py.
Can be run from the UI (no input needed) or from CLI (optional --wait for Enter).
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

LOGIN_URL = "https://billgenerator.org/Auth"
# After login you are redirected to https://billgenerator.org/restaurant-bill
AUTH_SUCCESS_URL_RE = re.compile(r"billgenerator\.org/restaurant-bill")
AUTH_JSON = Path(__file__).resolve().parent / "auth.json"
WAIT_TIMEOUT_MS = 5 * 60 * 1000  # 5 minutes


def main() -> None:
    parser = argparse.ArgumentParser(description="Log in to bill generator and save session to auth.json")
    parser.add_argument("--wait", action="store_true", help="Wait for ENTER after login (CLI mode); default is to wait for redirect")
    args = parser.parse_args()

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=False)
        context = browser.new_context()
        page = context.new_page()

        print("Opening login page...")
        page.goto(LOGIN_URL, wait_until="domcontentloaded")
        print("Log in manually and complete OTP verification.")
        if args.wait:
            input("Press ENTER after login succeeds...")
        else:
            print("Waiting for redirect to https://billgenerator.org/restaurant-bill (up to 5 min)...")
            try:
                page.wait_for_url(AUTH_SUCCESS_URL_RE, timeout=WAIT_TIMEOUT_MS)
            except Exception as e:
                print(f"Timeout or error: {e}", file=sys.stderr)
                browser.close()
                sys.exit(1)

        context.storage_state(path=str(AUTH_JSON))
        print("Session saved to auth.json")
        browser.close()


if __name__ == "__main__":
    main()