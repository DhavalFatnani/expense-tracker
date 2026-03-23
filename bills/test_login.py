from playwright.sync_api import sync_playwright

URL = "https://billgenerator.org/restaurant-bill"

with sync_playwright() as p:

    browser = p.chromium.launch(headless=False)

    context = browser.new_context(storage_state="auth.json")

    page = context.new_page()

    # Don't wait for full "load" (site can hang on ads/analytics). Wait for response then DOM.
    page.goto(URL, wait_until="commit", timeout=60000)
    page.wait_for_load_state("domcontentloaded", timeout=30000)
    page.wait_for_selector("#restaurant_name_input", timeout=20000)

    print("Successfully logged in and form loaded")

    input("Press ENTER to close")

    browser.close()