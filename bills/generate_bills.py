"""
Generate bills.csv from bill_input.csv using the restaurant menu and realistic ordering rules.
- Loads full menu from Hare Rama Hare Krishna Restaurant Menu.csv
- Picks orders that look real: main + bread/rice + drink, or breakfast/snack combos
- Time-of-day bias: morning -> dosa/idli/tea; lunch/dinner -> sabzi, rice, bread, drinks
"""

from __future__ import annotations

import pandas as pd
import random
from datetime import datetime, timedelta
from pathlib import Path

# Paths
BILL_INPUT_CSV = "bill_input.csv"
MENU_CSV = "Hare Rama Hare Krishna Restaurant Menu.csv"
BILLS_CSV = "bills.csv"
CUSTOMER_NAME = "Dhaval"
MAX_ITEMS_PER_BILL = 6
MIN_ORDER_TOTAL = 300
MAX_ORDER_TOTAL = 700

# Load menu and group by category
def load_menu(menu_path: str) -> dict[str, list[tuple[str, int]]]:
    """Returns { item_type: [(item_name, price), ...] }."""
    df = pd.read_csv(menu_path)
    menu = {}
    for _, r in df.iterrows():
        itype = str(r["Item Type"]).strip()
        item = str(r["Item"]).strip()
        price = int(r["Price"]) if pd.notna(r["Price"]) else 0
        if itype not in menu:
            menu[itype] = []
        menu[itype].append((item, price))
    return menu

# Category groups for realistic ordering (match menu Item Type exactly)
BEVERAGES = ["HotSpot", "Cool Coolers", "Juice Milkshakes", "Milkshakes", "Dry Fruit Milk Shakes", "Falooda's"]
DESSERTS = ["Desserts", "Sweets", "Mithai", "Ice Cream"]  # use categories that exist in menu
MAINS_SABZI = ["Sabzziyan", "Paneer Delicacies", "Krishna Ki Kashiyat", "Dal Specialities"]
MAINS_RICE = ["Basmati"]  # includes rice, biryani, khichdi, pulav
BREADS = ["Roti ki Tokri"]
BREAKFAST_MAIN = ["Dosa", "Southern Treat"]  # idli, dosa, vada, puri bhaji
SNACKS = ["Mumbai Favourites", "Chaat", "Sandwich", "Lite Bites", "Soup", "Starters"]
EXTRAS = ["Extras"]
RAITA_PAPAD = ["Raita & Papad"]
THALI = ["Thali"]
FASTING = ["Fasting"]
PIZZA = ["Pizza"]

# Items people order often (substring match). These get higher weight so orders feel habitual.
FREQUENT_ITEM_HINTS = frozenset({
    "Tea", "Coffee", "Filter Coffee", "Milk", "Lassi", "Curd", "Raitha", "Papad",
    "Butter Naan", "Naan", "Roti", "Chapati", "Paratha", "Kulcha",
    "Dal Fry", "Dal ", "Dal Palak", "Dal Khichidi",
    "Masala Dosa", "Sada Dosa", "Dosa", "Idli", "Vada", "Puri", "Bhaji",
    "Rice", "Jeera Rice", "Plain Rice", "Biryani", "Pulav", "Khichidi",
    "Pav Bhaji", "Pav", "Sandwich", "Toast",
    "Paneer Butter", "Paneer Kurma", "Paneer Tikka", "Veg. Biryani",
    "Alu", "Chole", "Palak", "Mutter",
})

# Personas: people stick to a narrow type of food per order. (main_categories, weight)
# Weight = how often this persona appears. Ties to "certain types regularly, explore some".
LUNCH_PERSONAS = [
    (["Paneer Delicacies", "Krishna Ki Kashiyat"], 45),  # paneer (frequent)
    (["Sabzziyan", "Dal Specialities"], 20),   # sabzi/dal + bread person
    (["Basmati"], 18),                          # rice/biryani person
    (["Mumbai Favourites"], 8),                 # pav bhaji / pulav person
    (["Sabzziyan", "Dal Specialities", "Basmati"], 9),  # slightly more variety
]

def _is_frequent(item_name: str) -> bool:
    """True if this item is in the 'often ordered' set."""
    return any(hint in item_name for hint in FREQUENT_ITEM_HINTS)

def _pick(menu: dict, types: list[str], exclude: set[str] | None = None) -> tuple[str, int] | None:
    """Pick one random item from any of the given menu types. exclude = set of item names to avoid."""
    exclude = exclude or set()
    pool = []
    for t in types:
        for name, price in menu.get(t, []):
            if name not in exclude:
                pool.append((name, price))
    return random.choice(pool) if pool else None

def _pick_weighted(menu: dict, types: list[str], exclude: set[str] | None = None, favor_frequent: float = 2.0) -> tuple[str, int] | None:
    """Pick one item; items matching FREQUENT_ITEM_HINTS are more likely (people order familiar things)."""
    exclude = exclude or set()
    pool = []
    for t in types:
        for name, price in menu.get(t, []):
            if name not in exclude:
                pool.append((name, price))
    if not pool:
        return None
    weights = [favor_frequent if _is_frequent(name) else 1.0 for name, _ in pool]
    chosen = random.choices(pool, weights=weights, k=1)[0]
    return chosen

def _all_items(menu: dict, types: list[str], exclude: set[str] | None = None) -> list[tuple[str, int]]:
    """All items from given types for filtering by price."""
    exclude = exclude or set()
    out = []
    for t in types:
        for name, price in menu.get(t, []):
            if name not in exclude:
                out.append((name, price))
    return out

def _category_for(menu: dict, item_name: str) -> str | None:
    for itype, lst in menu.items():
        if any(n == item_name for n, _ in lst):
            return itype
    return None

def _is_main(menu: dict, item_name: str) -> bool:
    """True if item is a meal main (sabzi, rice, dosa, thali, pav bhaji, etc.), not just beverage/bread/extra."""
    cat = _category_for(menu, item_name)
    if not cat:
        return False
    main_cats = set(MAINS_SABZI + MAINS_RICE + BREAKFAST_MAIN + THALI + SNACKS)
    return cat in main_cats

def _count_mains(order: list[tuple[str, int]], menu: dict) -> int:
    return sum(1 for name, _ in order if _is_main(menu, name))

def adjust_order_total(
    order: list[tuple[str, int]],
    menu: dict,
    min_total: int = MIN_ORDER_TOTAL,
    max_total: int = MAX_ORDER_TOTAL,
) -> list[tuple[str, int]]:
    """
    Adjust order so total is in [min_total, max_total] with natural spread.
    - Pick a random target in range so we don't cluster at 300.
    - Never leave order with zero mains (no beverage-only bills).
    - When adding: prefer mains first if none, then breads/raita/extras; vary item sizes.
    - When removing (over max): remove extras, then beverages, then raita, then breads; never remove last main.
    """
    total = sum(p for _, p in order)
    used = {name for name, _ in order}
    n_mains = _count_mains(order, menu)

    # Random target in [320, 680] so totals spread naturally (avoid clustering at 300)
    target = random.randint(320, 680)
    # Slight variance: sometimes aim higher or lower
    target = max(min_total, min(max_total, target + random.randint(-80, 80)))

    # --- If under target: add items (ensure we always have at least one main) ---
    if n_mains == 0:
        # Order has no main: add one main first
        main_pool = _all_items(menu, MAINS_SABZI + MAINS_RICE + BREAKFAST_MAIN + THALI + SNACKS, used)
        if main_pool:
            main = random.choice(main_pool)
            order.insert(0, main)
            used.add(main[0])
            total += main[1]
            n_mains = 1

    while total < target and len(order) < MAX_ITEMS_PER_BILL:
        gap = target - total
        headroom = max_total - total
        add_pool = []

        # Prefer substantial items (mains, breads) over tiny extras when we need to add a lot
        if gap > 80 and n_mains < 2 and random.random() < 0.5:
            add_pool = _all_items(menu, MAINS_SABZI + MAINS_RICE + BREADS, used)
        if not add_pool:
            add_pool = _all_items(menu, BREADS + RAITA_PAPAD + EXTRAS + SNACKS, used)
        if not add_pool:
            add_pool = _all_items(menu, BEVERAGES, used)
        if not add_pool:
            add_pool = _all_items(menu, list(menu.keys()), used)
        if not add_pool:
            break

        # Filter to items that don't blow us past max_total
        candidates = [(n, p) for n, p in add_pool if p <= headroom]
        if not candidates:
            candidates = [(n, p) for n, p in add_pool if p <= headroom + 50]
        if not candidates:
            break

        # Pick an item that gets us toward target (vary: sometimes bigger, sometimes smaller)
        if gap > 150:
            preferred = [c for c in candidates if 80 <= c[1] <= min(gap, headroom)]
            pool = preferred if preferred else candidates
        else:
            pool = candidates
        chosen = random.choice(pool)
        order.append(chosen)
        used.add(chosen[0])
        total += chosen[1]
        if _is_main(menu, chosen[0]):
            n_mains += 1

    total = sum(p for _, p in order)

    # --- If over max: remove non-mains first (extras → beverages → raita → breads), never remove last main ---
    REMOVE_PRIORITY = EXTRAS + BEVERAGES + RAITA_PAPAD + BREADS  # remove in this order

    while total > max_total and len(order) > 1 and n_mains >= 1:
        removed = None
        for cat in REMOVE_PRIORITY:
            for i, (name, price) in enumerate(order):
                if _category_for(menu, name) == cat:
                    # Don't remove if it's our only main
                    if _is_main(menu, name) and n_mains <= 1:
                        continue
                    order.pop(i)
                    total -= price
                    used.discard(name)
                    if _is_main(menu, name):
                        n_mains -= 1
                    removed = True
                    break
            if removed:
                break
        if not removed:
            # Remove cheapest non-main to get under
            non_mains = [(i, name, p) for i, (name, p) in enumerate(order) if not _is_main(menu, name)]
            if not non_mains or (len(non_mains) == len(order) and n_mains <= 1):
                break
            i, name, p = max(non_mains, key=lambda x: x[2])  # remove most expensive non-main
            order.pop(i)
            total -= p
            used.discard(name)

    total = sum(p for _, p in order)

    # If still over: replace expensive item with cheaper same-category option
    if total > max_total and len(order) >= 2:
        indexed = sorted(enumerate(order), key=lambda x: -x[1][1])
        for i, (name, price) in indexed:
            if total <= max_total:
                break
            if _is_main(menu, name) and n_mains <= 1:
                continue
            need_reduce = total - max_total
            if price < need_reduce:
                continue
            cat = _category_for(menu, name)
            if not cat or cat not in menu:
                continue
            used_here = used - {name}
            pool = [
                (n, p) for n, p in menu.get(cat, [])
                if n not in used_here and p < price and (total - price + p) <= max_total
            ]
            if pool:
                replacement = random.choice(pool)
                order[i] = replacement
                used.discard(name)
                used.add(replacement[0])
                total = total - price + replacement[1]
                if _is_main(menu, name) and not _is_main(menu, replacement[0]):
                    n_mains -= 1
                elif not _is_main(menu, name) and _is_main(menu, replacement[0]):
                    n_mains += 1

    return order


def _desserts_and_beverages_at_end(order: list[tuple[str, int]], menu: dict) -> list[tuple[str, int]]:
    """
    When present, put desserts and beverages at the end of the bill (desserts then beverages).
    Beverages and desserts are optional: sometimes added, sometimes not (target already
    covered by mains/breads/extras from adjust_order_total).
    """
    beverage_cats = [c for c in BEVERAGES if c in menu]
    dessert_cats = [c for c in DESSERTS if c in menu]

    def is_beverage(name: str) -> bool:
        return _category_for(menu, name) in beverage_cats

    def is_dessert(name: str) -> bool:
        return _category_for(menu, name) in dessert_cats

    others = []
    desserts = []
    beverages = []
    for item in order:
        name = item[0]
        if is_beverage(name):
            beverages.append(item)
        elif is_dessert(name):
            desserts.append(item)
        else:
            others.append(item)

    used = {name for name, _ in others + desserts + beverages}
    n = len(others) + len(desserts) + len(beverages)
    # Optionally add a beverage (less frequent: ~55% of bills have one)
    if not beverages and n < MAX_ITEMS_PER_BILL and beverage_cats and random.random() < 0.55:
        bev = _pick(menu, beverage_cats, used)
        if bev:
            beverages.append(bev)
            used.add(bev[0])
            n += 1
    # Optionally add a dessert if menu has category (less frequent: ~35%)
    if dessert_cats and not desserts and n < MAX_ITEMS_PER_BILL and random.random() < 0.35:
        d = _pick(menu, dessert_cats, used)
        if d:
            desserts.append(d)
            used.add(d[0])
            n += 1

    result = others + desserts + beverages
    return result[:MAX_ITEMS_PER_BILL]


def normalize_date(val) -> str:
    """
    Normalize date from bill_input to a consistent string (DD/MM/YYYY).
    Handles NaN, empty, Excel serial numbers, and common string formats.
    """
    if pd.isna(val):
        raise ValueError("date is missing")
    s = str(val).strip()
    if not s or s.lower() == "nan":
        raise ValueError("date is empty")
    # Excel serial date (integer or float)
    try:
        n = float(s)
        if 1 <= n <= 50000:  # rough range for Excel dates
            from datetime import datetime as dt, timedelta as td
            base = dt(1899, 12, 30)  # Excel epoch
            d = base + td(days=int(n))
            return d.strftime("%d/%m/%Y")
    except (ValueError, OverflowError):
        pass
    # String formats
    for fmt in ("%d/%m/%Y", "%m/%d/%Y", "%Y-%m-%d", "%d-%m-%Y", "%Y/%m/%d", "%d/%m/%y", "%m/%d/%y"):
        try:
            return datetime.strptime(s, fmt).strftime("%d/%m/%Y")
        except ValueError:
            continue
    # Return as-is if it looks like a date (has slashes/dashes and digits)
    if "/" in s or "-" in s:
        return s
    raise ValueError(f"could not parse date: {s!r}")


def normalize_time(val) -> str | None:
    """
    Return time as HH:MM if val is present and valid; else None.
    Handles NaN, empty, and HH:MM / HH:MM:SS formats.
    """
    if pd.isna(val):
        return None
    s = str(val).strip()
    if not s or s.lower() == "nan":
        return None
    for fmt in ("%H:%M:%S", "%H:%M"):
        try:
            t = datetime.strptime(s, fmt)
            return t.strftime("%H:%M")
        except ValueError:
            continue
    return None


def random_time(morning_bias: bool = False, evening_bias: bool = False) -> str:
    """Return time as HH:MM. Optional bias for morning (8–11) or evening (17–21). Default: 12:00–17:30."""
    if morning_bias:
        start, end = datetime.strptime("08:00", "%H:%M"), datetime.strptime("11:00", "%H:%M")
    elif evening_bias:
        start, end = datetime.strptime("17:00", "%H:%M"), datetime.strptime("21:00", "%H:%M")
    else:
        start, end = datetime.strptime("12:00", "%H:%M"), datetime.strptime("17:30", "%H:%M")
    delta = end - start
    minutes = random.randint(0, max(0, int(delta.total_seconds() / 60)))
    return (start + timedelta(minutes=minutes)).strftime("%H:%M")

def build_order(menu: dict, time_str: str) -> list[tuple[str, int]]:
    """
    Build a realistic order (list of (item_name, price)).
    - Lunch/dinner: main (sabzi/dal/paneer or rice/biryani) + bread or rice + often drink; maybe raita or starter.
    - Breakfast: dosa/idli/puri + beverage.
    - Snack: chaat/sandwich/lite bite + drink.
    """
    hour = int(time_str.split(":")[0])
    items = []
    used = set()

    # 1) Breakfast: narrow focus (dosa person vs idli/puri person) + familiar drinks
    if hour < 11:
        # Persona: mostly one breakfast category (people stick to dosa OR idli/vada/puri)
        if random.random() < 0.55:
            main_types = ["Dosa"]
        else:
            main_types = ["Southern Treat"]
        main = _pick_weighted(menu, main_types, used)
        if main:
            items.append(main)
            used.add(main[0])
        bev = _pick_weighted(menu, BEVERAGES, used)
        if bev:
            items.append(bev)
            used.add(bev[0])
        if random.random() < 0.3:
            ex = _pick(menu, EXTRAS, used)
            if ex:
                items.append(ex)
        mains = [x for x in items if _is_main(menu, x[0])]
        rest = [x for x in items if not _is_main(menu, x[0])]
        if mains:
            n_upper = max(2, min(4, len(items)))  # avoid randint(2, 1) when len(items)==1
            n = random.randint(2, n_upper)
            chosen = [random.choice(mains)] + random.sample(rest, min(n - 1, len(rest)))
            random.shuffle(chosen)
            return chosen[:n]
        return items[: min(4, len(items))]

    if hour >= 17:
        pass
    # Lunch or dinner: pick one persona so we don't spread across whole menu (sabzi person vs rice person vs paneer person)
    use_thali = random.random() < 0.08
    if use_thali:
        th = _pick_weighted(menu, THALI, used)
        if th:
            items.append(th)
            used.add(th[0])
    else:
        # Persona: narrow main categories for this order (weighted random)
        personas, wts = zip(*LUNCH_PERSONAS)
        chosen_persona = random.choices(personas, weights=wts, k=1)[0]
        main = _pick_weighted(menu, chosen_persona, used)
        main_type = None
        if main:
            items.append(main)
            used.add(main[0])
            for t in MAINS_RICE:
                for name, _ in menu.get(t, []):
                    if name == main[0]:
                        main_type = "rice"
                        break
        if main and main_type != "rice" and random.random() < 0.88:
            bread = _pick_weighted(menu, BREADS, used)
            if bread:
                items.append(bread)
                used.add(bread[0])
        elif main_type == "rice" and random.random() < 0.45:
            bread = _pick_weighted(menu, BREADS, used)
            if bread:
                items.append(bread)
                used.add(bread[0])
        if random.random() < 0.4:
            rp = _pick_weighted(menu, RAITA_PAPAD, used)
            if rp:
                items.append(rp)
                used.add(rp[0])
    if random.random() < 0.65:
        bev = _pick_weighted(menu, BEVERAGES, used)
        if bev:
            items.append(bev)
            used.add(bev[0])
    if random.random() < 0.2:
        st = _pick_weighted(menu, SNACKS, used)
        if st:
            items.append(st)
            used.add(st[0])
    if random.random() < 0.18:
        ex = _pick(menu, EXTRAS, used)
        if ex:
            items.append(ex)

    # Ensure at least 2 items; prefer adding bread/drink, not only beverages
    while len(items) < 2:
        extra = _pick(menu, BREADS + BEVERAGES, used)
        if extra:
            items.append(extra)
            used.add(extra[0])
        else:
            break
    # Ensure at least one main in final selection (lunch/dinner must have main)
    mains = [x for x in items if _is_main(menu, x[0])]
    rest = [x for x in items if not _is_main(menu, x[0])]
    if mains:
        n = random.randint(2, min(MAX_ITEMS_PER_BILL, max(2, len(items))))
        chosen = [random.choice(mains)] + random.sample(rest, min(n - 1, len(rest)))
        random.shuffle(chosen)
        return chosen[:n]
    return items[: min(MAX_ITEMS_PER_BILL, len(items))]

def main():
    import argparse
    script_dir = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser()
    parser.add_argument("--menu", type=str, default=None, help="Menu CSV filename (e.g. 'Hare Rama Hare Krishna Restaurant Menu.csv')")
    args = parser.parse_args()
    menu_filename = args.menu or MENU_CSV
    menu_path = (script_dir / menu_filename).resolve()
    bill_input_path = script_dir / BILL_INPUT_CSV
    bills_path = script_dir / BILLS_CSV

    if not menu_path.exists():
        raise FileNotFoundError(f"Menu not found: {menu_path}")
    if not bill_input_path.exists():
        raise FileNotFoundError(f"Bill input not found: {bill_input_path}")

    restaurant_details_path = script_dir / "restaurant_details.json"
    restaurant_details = {}
    if restaurant_details_path.is_file():
        try:
            import json
            with open(restaurant_details_path, encoding="utf-8") as f:
                restaurant_details = json.load(f)
        except Exception:
            pass

    menu = load_menu(str(menu_path))
    df_in = pd.read_csv(bill_input_path)

    rows = []
    for idx, r in df_in.iterrows():
        try:
            date = normalize_date(r["date"])
        except (ValueError, KeyError) as e:
            print(f"Row {idx}: skipping, {e}")
            continue
        restaurant = r.get("restaurant", "")
        output_filename = r.get("output_filename", "")

        # Time: use bill_input time if present and valid, else random with bias
        time_str = normalize_time(r.get("time"))
        if time_str is None:
            if random.random() < 0.25:
                time_str = random_time(morning_bias=True)
            elif random.random() < 0.35:
                time_str = random_time(evening_bias=True)
            else:
                time_str = random_time()

        order = build_order(menu, time_str)
        if not order:
            fallback = _pick(menu, BEVERAGES) or _pick(menu, BREAKFAST_MAIN)
            if fallback:
                order = [fallback]
            else:
                first_type = next(iter(menu))
                order = [random.choice(menu[first_type])]

        order = adjust_order_total(order, menu)
        order = _desserts_and_beverages_at_end(order, menu)

        details = restaurant_details.get(restaurant, {})
        address = details.get("address", "")
        phone = details.get("phone", "")

        row = {
            "date": date,
            "time": time_str,
            "restaurant": restaurant,
            "customer": CUSTOMER_NAME,
            "output_filename": output_filename,
            "address": address,
            "phone": phone,
        }
        for i in range(1, MAX_ITEMS_PER_BILL + 1):
            if i <= len(order):
                row[f"item{i}"] = order[i - 1][0]
                row[f"price{i}"] = order[i - 1][1]
            else:
                row[f"item{i}"] = ""
                row[f"price{i}"] = ""
        rows.append(row)

    out = pd.DataFrame(rows)
    cols = ["date", "time", "restaurant", "customer", "output_filename", "address", "phone"]
    for i in range(1, MAX_ITEMS_PER_BILL + 1):
        cols.extend([f"item{i}", f"price{i}"])
    out = out[[c for c in cols if c in out.columns]]
    out.to_csv(bills_path, index=False)
    print(f"Generated {len(rows)} bills -> {bills_path}")

if __name__ == "__main__":
    main()
