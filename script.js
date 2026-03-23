/**
 * Restaurant POS Billing - Main application script.
 * Modular structure: Constants, Restaurant, Menu, Cart, Billing, Receipt, Bills, App.
 */

(function () {
  'use strict';

  // ==================== CONSTANTS (single source of truth) ====================
  const POS_KEYS = {
    RESTAURANTS: 'pos_restaurants',
    ACTIVE_RESTAURANT_ID: 'pos_active_restaurant_id',
    MENU_PREFIX: 'pos_menu_',
    BILLS: 'pos_bills',
    BILL_COUNTER_PREFIX: 'pos_bill_counter_',
    SETTINGS: 'pos_settings',
    TEMPLATES: 'pos_templates',
    BULK_PRESETS: 'pos_bulk_presets',
    BULK_SESSIONS: 'pos_bulk_sessions',
  };

  const MENU_PAGE_SIZE = 24;
  let currentMenuPage = 1;

  /** pdf-lib UMD exposes PDFLib.PDFDocument, not global PDFDocument */
  function getPdfLibDocument() {
    if (typeof PDFLib !== 'undefined' && PDFLib.PDFDocument) return PDFLib.PDFDocument;
    if (typeof PDFDocument !== 'undefined') return PDFDocument;
    return null;
  }

  /** Our logical keys and default PDF form field names for mapping */
  const PDF_FIELD_STANDARD = {
    restaurantName: 'RestaurantName',
    address: 'Address',
    phone: 'Phone',
    gstNumber: 'GSTNumber',
    billNumber: 'BillNumber',
    date: 'Date',
    time: 'Time',
    tableNumber: 'TableNumber',
    waiterName: 'WaiterName',
    paymentMode: 'PaymentMode',
    items: 'Items',
    subtotal: 'Subtotal',
    discount: 'Discount',
    cgst: 'CGST',
    sgst: 'SGST',
    serviceCharge: 'ServiceCharge',
    grandTotal: 'GrandTotal',
  };

  const DEFAULT_CATEGORIES = ['Starters', 'Main Course', 'Desserts', 'Beverages'];

  const TEMPLATE_IDS = {
    CLASSIC: 'classic',
    MODERN: 'modern',
    CRUMBLE: 'crumble',
    THERMAL: 'thermal',
  };

  const PAYMENT_MODES = ['Cash', 'Card', 'UPI', 'Other'];

  const BILL_VERSION = 1;

  /** Optional paper crumble effects (1–30); applicable to any template */

  /** What triggers receipt refresh: cart change, template change, restaurant change (immediate); billing field change (debounced 300ms) */
  const RECEIPT_REFRESH_DEBOUNCE_MS = 300;

  // ==================== HELPERS: formatCurrency, formatDateTime ====================
  function formatCurrency(amount) {
    const n = Number(amount);
    if (isNaN(n)) return '₹0.00';
    return '₹' + n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function formatDateTime(date) {
    const d = date instanceof Date ? date : new Date(date);
    if (isNaN(d.getTime())) return '--';
    const dateStr = d.toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' });
    const timeStr = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    return dateStr + ' ' + timeStr;
  }

  function sanitizeFilename(str) {
    return String(str).replace(/[^a-zA-Z0-9-_]/g, '_').slice(0, 50);
  }

  // ==================== RESTAURANT MODULE ====================
  const Restaurant = {
    getAll() {
      try {
        const raw = localStorage.getItem(POS_KEYS.RESTAURANTS);
        return raw ? JSON.parse(raw) : [];
      } catch {
        return [];
      }
    },

    getActiveId() {
      return localStorage.getItem(POS_KEYS.ACTIVE_RESTAURANT_ID) || '';
    },

    getActive() {
      const id = this.getActiveId();
      if (!id) return null;
      const list = this.getAll();
      return list.find((r) => r.id === id) || null;
    },

    setActive(id) {
      if (id) localStorage.setItem(POS_KEYS.ACTIVE_RESTAURANT_ID, id);
      else localStorage.removeItem(POS_KEYS.ACTIVE_RESTAURANT_ID);
    },

    save(profile) {
      const list = this.getAll();
      const idx = list.findIndex((r) => r.id === profile.id);
      const toSave = {
        id: profile.id || 'restaurant_' + Date.now(),
        name: profile.name || '',
        address: profile.address || '',
        phone: profile.phone || '',
        gstNumber: profile.gstNumber || '',
        logo: profile.logo || null,
      };
      if (idx >= 0) list[idx] = toSave;
      else list.push(toSave);
      try {
        localStorage.setItem(POS_KEYS.RESTAURANTS, JSON.stringify(list));
        return toSave.id;
      } catch (e) {
        if (e.name === 'QuotaExceededError') throw e;
        return null;
      }
    },

    delete(id) {
      const list = this.getAll().filter((r) => r.id !== id);
      localStorage.setItem(POS_KEYS.RESTAURANTS, JSON.stringify(list));
      if (this.getActiveId() === id) this.setActive(list[0] ? list[0].id : '');
    },
  };

  // ==================== MENU MODULE ====================
  const Menu = {
    _key(restaurantId) {
      return POS_KEYS.MENU_PREFIX + restaurantId;
    },

    getItems(restaurantId, category) {
      const key = this._key(restaurantId);
      try {
        const raw = localStorage.getItem(key);
        const items = raw ? JSON.parse(raw) : [];
        let dirty = false;
        items.forEach((i) => {
          if (i.id == null || i.id === '') {
            i.id = 'item_' + Date.now() + '_' + Math.random().toString(36).slice(2, 11);
            dirty = true;
          }
        });
        if (dirty) localStorage.setItem(key, JSON.stringify(items));
        if (category && category !== 'all') return items.filter((i) => i.category === category);
        return items;
      } catch {
        return [];
      }
    },

    getCategories(restaurantId) {
      const items = this.getItems(restaurantId);
      const cats = new Set(DEFAULT_CATEGORIES);
      items.forEach((i) => i.category && cats.add(i.category));
      return Array.from(cats);
    },

    /** Categories that actually appear in menu items (for filter tabs). Sorted. */
    getCategoriesFromItems(restaurantId) {
      const items = this.getItems(restaurantId);
      const cats = [...new Set(items.map((i) => i.category).filter(Boolean))];
      return cats.sort((a, b) => a.localeCompare(b));
    },

    addItem(restaurantId, item) {
      const key = this._key(restaurantId);
      const items = this.getItems(restaurantId);
      const newItem = {
        id: item.id || ('item_' + Date.now() + '_' + Math.random().toString(36).slice(2, 11)),
        name: item.name || '',
        category: item.category || DEFAULT_CATEGORIES[0],
        price: Number(item.price) || 0,
      };
      items.push(newItem);
      try {
        localStorage.setItem(key, JSON.stringify(items));
        return newItem.id;
      } catch (e) {
        if (e.name === 'QuotaExceededError') throw e;
        return null;
      }
    },

    updateItem(restaurantId, itemId, data) {
      const key = this._key(restaurantId);
      const items = this.getItems(restaurantId);
      const idx = items.findIndex((i) => i.id === itemId);
      if (idx < 0) return false;
      items[idx] = { ...items[idx], ...data };
      try {
        localStorage.setItem(key, JSON.stringify(items));
        return true;
      } catch (e) {
        if (e.name === 'QuotaExceededError') throw e;
        return false;
      }
    },

    deleteItem(restaurantId, itemId) {
      const key = this._key(restaurantId);
      const items = this.getItems(restaurantId).filter((i) => i.id !== itemId);
      localStorage.setItem(key, JSON.stringify(items));
    },
  };

  // ==================== CART MODULE ====================
  const Cart = {
    _items: [],

    getItems() {
      return this._items.slice();
    },

    addItem(id, name, price) {
      const effectiveId = (id != null && id !== '') ? String(id) : ('cart_' + Date.now() + '_' + Math.random().toString(36).slice(2, 11));
      const existing = this._items.find((i) => i.id === effectiveId);
      if (existing) {
        existing.quantity += 1;
      } else {
        this._items.push({ id: effectiveId, name, price: Number(price) || 0, quantity: 1 });
      }
      this._onChange();
    },

    updateQty(id, delta) {
      const item = this._items.find((i) => i.id === id);
      if (!item) return;
      item.quantity = Math.max(0, item.quantity + delta);
      if (item.quantity <= 0) this._items = this._items.filter((i) => i.id !== id);
      this._onChange();
    },

    removeItem(id) {
      this._items = this._items.filter((i) => i.id !== id);
      this._onChange();
    },

    clear() {
      this._items = [];
      this._onChange();
    },

    getSubtotal() {
      return this._items.reduce((sum, i) => sum + i.price * i.quantity, 0);
    },

    _onChange() {
      if (typeof window.POS !== 'undefined' && window.POS.onCartChange) window.POS.onCartChange();
    },
  };

  // ==================== BILLING MODULE ====================
  const Billing = {
    getFields() {
      return {
        billDate: (document.getElementById('billDate') && document.getElementById('billDate').value) || '',
        billTime: (document.getElementById('billTime') && document.getElementById('billTime').value) || '',
        billNumberOverride: (document.getElementById('billNumberInput') && document.getElementById('billNumberInput').value.trim()) || '',
        tableNumber: (document.getElementById('tableNumber') && document.getElementById('tableNumber').value) || '',
        kotNumber: (document.getElementById('kotNumber') && document.getElementById('kotNumber').value.trim()) || '',
        waiterName: (document.getElementById('waiterName') && document.getElementById('waiterName').value) || '',
        phone: (document.getElementById('orderPhone') && document.getElementById('orderPhone').value.trim()) || '',
        paymentMode: (document.getElementById('paymentMode') && document.getElementById('paymentMode').value) || 'Cash',
        discountValue: parseFloat(document.getElementById('discountValue')?.value) || 0,
        discountType: (document.getElementById('discountType') && document.getElementById('discountType').value) || 'amount',
        cgstPercent: parseFloat(document.getElementById('cgstPercent')?.value) || 0,
        sgstPercent: parseFloat(document.getElementById('sgstPercent')?.value) || 0,
        serviceCharge: parseFloat(document.getElementById('serviceCharge')?.value) || 0,
      };
    },

    setFields(fields) {
      const set = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.value = val != null ? val : '';
      };
      if (fields.billDate !== undefined) set('billDate', fields.billDate);
      if (fields.billTime !== undefined) set('billTime', fields.billTime);
      if (fields.billNumberOverride !== undefined) set('billNumberInput', fields.billNumberOverride);
      set('tableNumber', fields.tableNumber);
      if (fields.kotNumber !== undefined) set('kotNumber', fields.kotNumber);
      set('waiterName', fields.waiterName);
      if (fields.phone !== undefined) set('orderPhone', fields.phone);
      set('paymentMode', fields.paymentMode);
      set('discountValue', fields.discountValue);
      set('discountType', fields.discountType);
      set('cgstPercent', fields.cgstPercent);
      set('sgstPercent', fields.sgstPercent);
      set('serviceCharge', fields.serviceCharge);
    },

    compute(subtotal) {
      const f = this.getFields();
      let afterDiscount = subtotal;
      if (f.discountType === 'percent') {
        afterDiscount = subtotal - (subtotal * Math.min(100, Math.max(0, f.discountValue)) / 100);
      } else {
        afterDiscount = Math.max(0, subtotal - f.discountValue);
      }
      const cgstAmount = (afterDiscount * Math.max(0, f.cgstPercent)) / 100;
      const sgstAmount = (afterDiscount * Math.max(0, f.sgstPercent)) / 100;
      const serviceCharge = Math.max(0, f.serviceCharge);
      const grandTotal = Math.max(0, afterDiscount + cgstAmount + sgstAmount + serviceCharge);
      const discountAmount = subtotal - afterDiscount;
      return {
        subtotal,
        discountAmount,
        discountValue: f.discountValue,
        discountType: f.discountType,
        cgstPercent: f.cgstPercent,
        sgstPercent: f.sgstPercent,
        cgstAmount,
        sgstAmount,
        serviceCharge,
        grandTotal,
        afterDiscount,
      };
    },

    reset() {
      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10);
      const timeStr = now.toTimeString().slice(0, 8);
      this.setFields({
        billDate: dateStr,
        billTime: timeStr,
        billNumberOverride: '',
        tableNumber: '',
        kotNumber: '',
        waiterName: '',
        phone: '',
        paymentMode: 'Cash',
        discountValue: 0,
        discountType: 'amount',
        cgstPercent: 0,
        sgstPercent: 0,
        serviceCharge: 0,
      });
    },
  };

  // ==================== BILL STORAGE MODULE ====================
  const Bills = {
    getCounterKey(restaurantId) {
      return POS_KEYS.BILL_COUNTER_PREFIX + restaurantId;
    },

    getNextBillNumber(restaurantId) {
      if (!restaurantId) return 1;
      const key = this.getCounterKey(restaurantId);
      const val = localStorage.getItem(key);
      const num = parseInt(val, 10);
      return isNaN(num) ? 1 : num;
    },

    incrementBillNumber(restaurantId) {
      if (!restaurantId) return;
      const key = this.getCounterKey(restaurantId);
      const next = this.getNextBillNumber(restaurantId) + 1;
      localStorage.setItem(key, String(next));
    },

    getAll() {
      try {
        const raw = localStorage.getItem(POS_KEYS.BILLS);
        return raw ? JSON.parse(raw) : [];
      } catch {
        return [];
      }
    },

    searchByBillNumber(query) {
      const q = String(query).trim().toLowerCase();
      if (!q) return this.getAll();
      return this.getAll().filter((b) => String(b.billNumber).toLowerCase().includes(q));
    },

    getBill(idOrNumber) {
      const list = this.getAll();
      return list.find((b) => b.id === idOrNumber || b.billNumber === idOrNumber) || null;
    },

    saveBill(billObject) {
      const list = this.getAll();
      const withId = { ...billObject, id: billObject.id || 'bill_' + Date.now() };
      list.push(withId);
      try {
        localStorage.setItem(POS_KEYS.BILLS, JSON.stringify(list));
        this.incrementBillNumber(billObject.restaurantId);
        return withId.id;
      } catch (e) {
        if (e.name === 'QuotaExceededError') throw e;
        return null;
      }
    },

    getLastBill(restaurantId) {
      const list = this.getAll().filter((b) => b.restaurantId === restaurantId);
      return list.length ? list[list.length - 1] : null;
    },

    exportBillsAsJSON(bills) {
      const data = bills || this.getAll();
      const str = JSON.stringify(data, null, 2);
      const blob = new Blob([str], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'pos_bills_' + new Date().toISOString().slice(0, 10) + '.json';
      a.click();
      URL.revokeObjectURL(a.href);
    },

    exportBillsAsCSV(bills) {
      const list = bills || this.getAll();
      const headers = ['billNumber', 'date', 'restaurantName', 'tableNumber', 'waiterName', 'paymentMode', 'grandTotal'];
      const rows = list.map((b) => headers.map((h) => (b[h] != null ? String(b[h]) : '')));
      const csv = [headers.join(','), ...rows.map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(','))].join('\n');
      const blob = new Blob([csv], { type: 'text/csv' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'pos_bills_' + new Date().toISOString().slice(0, 10) + '.csv';
      a.click();
      URL.revokeObjectURL(a.href);
    },

    exportFullData() {
      const restaurants = Restaurant.getAll();
      const menus = {};
      restaurants.forEach((r) => {
        menus[r.id] = Menu.getItems(r.id);
      });
      const bills = this.getAll();
      const counters = {};
      restaurants.forEach((r) => {
        counters[r.id] = this.getNextBillNumber(r.id);
      });
      const data = { version: 1, restaurants, menus, bills, counters, exportedAt: new Date().toISOString() };
      const str = JSON.stringify(data, null, 2);
      const blob = new Blob([str], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'pos_backup_' + new Date().toISOString().slice(0, 10) + '.json';
      a.click();
      URL.revokeObjectURL(a.href);
    },

    importFullData(jsonString, mode) {
      let data;
      try {
        data = JSON.parse(jsonString);
      } catch {
        return { ok: false, error: 'Invalid JSON' };
      }
      if (mode === 'replace') {
        if (data.restaurants) localStorage.setItem(POS_KEYS.RESTAURANTS, JSON.stringify(data.restaurants));
        if (data.bills) localStorage.setItem(POS_KEYS.BILLS, JSON.stringify(data.bills));
        if (data.menus && typeof data.menus === 'object') {
          Object.keys(data.menus).forEach((rid) => {
            localStorage.setItem(POS_KEYS.MENU_PREFIX + rid, JSON.stringify(data.menus[rid]));
          });
        }
        if (data.counters && typeof data.counters === 'object') {
          Object.keys(data.counters).forEach((rid) => {
            localStorage.setItem(POS_KEYS.BILL_COUNTER_PREFIX + rid, String(data.counters[rid]));
          });
        }
      } else {
        const existingR = Restaurant.getAll();
        const mergedR = [...existingR];
        (data.restaurants || []).forEach((r) => {
          if (!mergedR.some((e) => e.id === r.id)) mergedR.push(r);
        });
        localStorage.setItem(POS_KEYS.RESTAURANTS, JSON.stringify(mergedR));
        const existingB = this.getAll();
        const mergedB = [...existingB, ...(data.bills || [])];
        localStorage.setItem(POS_KEYS.BILLS, JSON.stringify(mergedB));
        const menus = data.menus || {};
        Object.keys(menus).forEach((rid) => {
          const existing = Menu.getItems(rid);
          const combined = [...existing];
          (menus[rid] || []).forEach((m) => {
            if (!combined.some((e) => e.id === m.id)) combined.push(m);
          });
          localStorage.setItem(POS_KEYS.MENU_PREFIX + rid, JSON.stringify(combined));
        });
      }
      return { ok: true };
    },
  };

  // ==================== BULK BILLS PRESETS ====================
  const BulkBillsPresets = {
    _key() {
      return POS_KEYS.BULK_PRESETS;
    },

    getBuiltIns() {
      return [
        {
          id: 'builtin_spread_evenly',
          name: 'Spread evenly',
          builtIn: true,
          distribution: {
            dateWeights: [1, 1, 1],
            timeWeights: [1, 1, 1],
            priceWeights: [1, 1, 1],
          },
        },
        {
          id: 'builtin_more_at_dinner',
          name: 'More at dinner',
          builtIn: true,
          distribution: {
            dateWeights: [1, 1, 1],
            timeWeights: [1, 2, 4],
            priceWeights: [1, 1, 1],
          },
        },
        {
          id: 'builtin_more_high_value',
          name: 'More high-value bills',
          builtIn: true,
          distribution: {
            dateWeights: [1, 1, 1],
            timeWeights: [1, 1, 1],
            priceWeights: [1, 2, 3],
          },
        },
      ];
    },

    getAll() {
      const builtIns = this.getBuiltIns();
      try {
        const raw = localStorage.getItem(this._key());
        const user = raw ? JSON.parse(raw) : [];
        return [...builtIns, ...user];
      } catch {
        return builtIns;
      }
    },

    get(id) {
      const builtIn = this.getBuiltIns().find((p) => p.id === id);
      if (builtIn) return builtIn;
      const user = this.getUserPresets();
      return user.find((p) => p.id === id) || null;
    },

    getUserPresets() {
      try {
        const raw = localStorage.getItem(this._key());
        return raw ? JSON.parse(raw) : [];
      } catch {
        return [];
      }
    },

    save(preset) {
      const list = this.getUserPresets();
      const p = {
        id: preset.id || 'preset_' + Date.now(),
        name: preset.name || 'Unnamed',
        createdAt: preset.createdAt || new Date().toISOString(),
        distribution: preset.distribution || {},
        options: preset.options || {},
      };
      const idx = list.findIndex((x) => x.id === p.id);
      if (idx >= 0) list[idx] = p;
      else list.push(p);
      try {
        localStorage.setItem(this._key(), JSON.stringify(list));
        return p.id;
      } catch (e) {
        if (e.name === 'QuotaExceededError') throw e;
        return null;
      }
    },

    delete(id) {
      const list = this.getUserPresets().filter((p) => p.id !== id);
      localStorage.setItem(this._key(), JSON.stringify(list));
    },
  };

  // ==================== BULK BILLS GENERATOR ====================
  /** Item name/category substrings that indicate add-on/supplementary items (e.g. extra pav only makes sense with pav bhaji). */
  const ADDON_PATTERNS = [
    'extra pav', 'extra rice', 'add on', 'addon', 'additional pav', 'additional roti', 'extra roti', 'extra naan',
    'extra paratha', 'extra chapati', 'extra kulcha', '1 pc.', 'one pc', 'with butter 1 pc',
  ];

  function isAddonItem(item) {
    const text = (String(item.name || '') + ' ' + String(item.category || '')).toLowerCase();
    return ADDON_PATTERNS.some((p) => text.indexOf(p) !== -1);
  }

  // ==================== BULK BILLS SESSIONS ====================
  const BulkSessions = {
    getAll() {
      try {
        const raw = localStorage.getItem(POS_KEYS.BULK_SESSIONS);
        return raw ? JSON.parse(raw) : [];
      } catch {
        return [];
      }
    },
    get(id) {
      return this.getAll().find((s) => s.id === id) || null;
    },
    save(session) {
      const list = this.getAll();
      list.unshift(session);
      const max = 200;
      const trimmed = list.slice(0, max);
      try {
        localStorage.setItem(POS_KEYS.BULK_SESSIONS, JSON.stringify(trimmed));
      } catch (e) {
        if (e.name === 'QuotaExceededError') {
          localStorage.setItem(POS_KEYS.BULK_SESSIONS, JSON.stringify(trimmed.slice(0, 50)));
        } else throw e;
      }
    },
  };

  /** Keywords (category or name) mapping to Indian meal roles for realistic bill generation */
  const INDIAN_MEAL_ROLES = {
    staple_rice: [
      'rice', 'biryani', 'pulao', 'jeera rice', 'steamed rice', 'fried rice', 'chinese rice', 'continental rice',
      'dal khichdi', 'khichdi', 'bisi bele', 'pongal',
    ],
    staple_bread: [
      'roti', 'naan', 'paratha', 'parota', 'kulcha', 'bread', 'bhakri', 'phulka', 'chapati', 'chapati', 'pav',
      'bhartiya breads', 'indian bread', 'tandoori roti', 'lachha paratha', 'butter naan', 'plain naan',
    ],
    dal: ['dal', 'daal', 'lentil', 'sambar', 'kadhi', 'rasam', 'dal delicious', 'dal fry', 'dal tadka', 'dal makhani'],
    curry: [
      'curry', 'sabzi', 'sabji', 'vegetable', 'paneer', 'chicken', 'mutton', 'fish', 'prawn', 'egg', 'kofta',
      'kadai', 'butter', 'masala', 'gravy', 'bhaji', 'palak', 'mix veg', 'aloo', 'gobi', 'bhindi', 'chole',
      'rajma', 'korma', 'jalfrezi', 'handi', 'makhani', 'tikka', 'malai', 'chef\'s special', 'chefs special',
      'continental', 'chinese', 'noodles', 'manchurian', 'sizzler', 'pasta', 'pizza', 'burger', 'sandwich',
      'dosa', 'uttpam', 'uttapam', 'idli', 'vada', 'upvasam', 'upvas', 'south indian', 'light snacks',
      'pav bhaji', 'thali', 'combo', 'meal',
    ],
    starter: [
      'starter', 'starters', 'appetizer', 'appetisers', 'chaat', 'pakora', 'pakoda', 'samosa', 'tikka',
      'cutlet', 'finger', 'crispy', 'spring roll', 'soup', 'salad', 'raita', 'cold waves', 'falooda',
    ],
    beverage: [
      'beverage', 'beverages', 'drink', 'drinks', 'juice', 'lassi', 'tea', 'chai', 'coffee', 'cold', 'mocktail',
      'soda', 'sharbat', 'shikanji', 'nimbu', 'water', 'milkshake', 'smoothie', 'thanda', 'cold waves',
    ],
    dessert: [
      'dessert', 'sweet', 'meetha', 'mithai', 'kheer', 'halwa', 'halwa', 'ice cream', 'icecream', 'gulab jamun',
      'rasmalai', 'ras malai', 'jalebi', 'kulfi', 'kuch meetha', 'meetha', 'ladoo', 'barfi', 'sewayan',
    ],
    side: ['raita', 'salad', 'papad', 'pickle', 'chutney'],
  };

  function classifyIndianMealRole(item) {
    if (isAddonItem(item)) return 'addon';
    const cat = String(item.category || '').toLowerCase();
    const name = String(item.name || '').toLowerCase();
    const combined = cat + ' ' + name;
    for (const [role, keywords] of Object.entries(INDIAN_MEAL_ROLES)) {
      for (const kw of keywords) {
        if (combined.indexOf(kw) !== -1) return role;
      }
    }
    return 'curry';
  }

  function groupByIndianMealRole(menuItems) {
    const groups = {
      staple_rice: [],
      staple_bread: [],
      dal: [],
      curry: [],
      starter: [],
      beverage: [],
      dessert: [],
      side: [],
      addon: [],
    };
    menuItems.forEach((i) => {
      const role = classifyIndianMealRole(i);
      if (groups[role]) groups[role].push({ id: i.id, name: i.name, price: Number(i.price) || 0 });
    });
    return groups;
  }

  function isTiffinItem(item) {
    const name = String(item.name || '').toLowerCase();
    return /dosa|idli|uttapam|uttappa|upma|vada/.test(name);
  }

  const BulkBillsGenerator = {
    MAX_BILLS_PER_RUN: 1000,
    NUM_BUCKETS: 3,

    computeWithFields(subtotal, fields) {
      let afterDiscount = subtotal;
      if (fields.discountType === 'percent') {
        afterDiscount = subtotal - (subtotal * Math.min(100, Math.max(0, fields.discountValue)) / 100);
      } else {
        afterDiscount = Math.max(0, subtotal - (fields.discountValue || 0));
      }
      const cgstPercent = Math.max(0, fields.cgstPercent || 0);
      const sgstPercent = Math.max(0, fields.sgstPercent || 0);
      const cgstAmount = (afterDiscount * cgstPercent) / 100;
      const sgstAmount = (afterDiscount * sgstPercent) / 100;
      const serviceCharge = Math.max(0, fields.serviceCharge || 0);
      const grandTotal = Math.max(0, afterDiscount + cgstAmount + sgstAmount + serviceCharge);
      const discountAmount = subtotal - afterDiscount;
      return {
        subtotal,
        discountAmount,
        discountValue: fields.discountValue,
        discountType: fields.discountType,
        cgstPercent,
        sgstPercent,
        cgstAmount,
        sgstAmount,
        serviceCharge,
        grandTotal,
        afterDiscount,
      };
    },

    subtotalFromGrandTotal(grandTotal, fields) {
      let lo = 0;
      let hi = grandTotal * 2;
      for (let i = 0; i < 50; i++) {
        const mid = (lo + hi) / 2;
        const calc = this.computeWithFields(mid, fields);
        if (Math.abs(calc.grandTotal - grandTotal) < 0.01) return mid;
        if (calc.grandTotal < grandTotal) lo = mid;
        else hi = mid;
      }
      return (lo + hi) / 2;
    },

    weightsToCounts(weights, total) {
      const w = weights.map((x) => Math.max(0, Number(x) || 0));
      const sum = w.reduce((a, b) => a + b, 0);
      if (sum <= 0) {
        const n = weights.length;
        return weights.map(() => Math.floor(total / n));
      }
      const counts = w.map((x) => Math.round((total * x) / sum));
      let diff = total - counts.reduce((a, b) => a + b, 0);
      let i = 0;
      while (diff !== 0 && counts.length > 0) {
        if (diff > 0) {
          counts[i % counts.length]++;
          diff--;
        } else {
          if (counts[i % counts.length] > 0) {
            counts[i % counts.length]--;
            diff++;
          }
          i++;
        }
      }
      return counts;
    },

    randomDateInRange(dateFrom, dateTo) {
      const from = new Date(dateFrom).getTime();
      const to = new Date(dateTo).getTime();
      const t = from + Math.random() * (to - from);
      return new Date(t);
    },

    randomTimeInRange(timeFrom, timeTo) {
      const parse = (s) => {
        const parts = String(s).trim().split(':');
        const h = parseInt(parts[0], 10) || 0;
        const m = parseInt(parts[1], 10) || 0;
        const sec = parseInt(parts[2], 10) || 0;
        return h * 3600 + m * 60 + sec;
      };
      const fromSec = parse(timeFrom);
      const toSec = parse(timeTo);
      const range = Math.max(0, toSec - fromSec);
      const sec = fromSec + Math.floor(Math.random() * (range + 1));
      const h = Math.floor(sec / 3600);
      const m = Math.floor((sec % 3600) / 60);
      const s = sec % 60;
      return [h, m, s].map((x) => String(x).padStart(2, '0')).join(':');
    },

    randomInSegment(low, high) {
      return low + Math.random() * (high - low);
    },

    /** Pick one random item from list; optional maxPrice to stay under budget */
    pickOne(items, maxPrice) {
      if (!items.length) return null;
      const pool = maxPrice != null ? items.filter((i) => i.price <= maxPrice) : items;
      const arr = pool.length ? pool : items;
      return arr[Math.floor(Math.random() * arr.length)];
    },

    /**
     * Build line items that resemble a realistic meal for a typical Indian male:
     * staple (rice or bread) + dal + curry/sabzi + optional starter, beverage, dessert.
     * Uses category/name to classify items and allocates budget by meal role.
     */
    buildRealisticIndianMeal(menuItems, targetSubtotal, minItems, maxItems) {
      if (!menuItems.length || targetSubtotal <= 0) return null;
      const items = menuItems.map((i) => ({ id: i.id, name: i.name, price: Number(i.price) || 0, category: i.category || '' }));
      const mainItems = items.filter((i) => !isAddonItem(i));
      const groups = groupByIndianMealRole(menuItems);
      const result = [];
      let spent = 0;
      const maxLine = Math.min(maxItems, 20);

      const add = (item, qty) => {
        if (!item || result.length >= maxLine) return;
        const q = Math.max(1, qty);
        const total = item.price * q;
        result.push({ name: item.name, quantity: q, price: item.price, total });
        spent += total;
      };

      const budget = (pct) => Math.max(0, targetSubtotal * (pct / 100));
      const jitter = (v, frac) => v * (1 + (Math.random() * 2 - 1) * frac);

      const hasRice = groups.staple_rice.length > 0;
      const hasBread = groups.staple_bread.length > 0;
      const hasDal = groups.dal.length > 0;
      const hasCurry = groups.curry.length > 0;
      if (!hasRice && !hasBread) return null;
      if (!hasCurry && !hasDal) return null;

      const staplePct = 28 + Math.random() * 10;
      const dalPct = 15 + Math.random() * 8;
      const curryPct = 30 + Math.random() * 12;
      const starterPct = 5 + Math.random() * 8;
      const beveragePct = 4 + Math.random() * 8;
      const dessertPct = Math.random() * 10;

      if (hasRice && (!hasBread || Math.random() > 0.5)) {
        const b = budget(jitter(staplePct, 0.15));
        const item = this.pickOne(groups.staple_rice, b * 1.2);
        if (item) add(item, 1);
      } else if (hasBread) {
        const b = budget(jitter(staplePct, 0.15));
        const item = this.pickOne(groups.staple_bread, b * 1.5);
        if (item) add(item, item.price <= 0 ? 1 : Math.min(4, Math.max(2, Math.floor(b / item.price))));
      }

      if (hasDal) {
        const b = budget(jitter(dalPct, 0.2));
        const item = this.pickOne(groups.dal, b * 1.3);
        if (item) add(item, 1);
      }

      const curryBudget = budget(jitter(curryPct, 0.2));
      const c1 = this.pickOne(groups.curry, curryBudget * 0.7);
      if (c1) add(c1, 1);
      if (result.length < maxLine && spent < targetSubtotal * 0.85 && groups.curry.length > 1) {
        const remaining = curryBudget - (c1 ? c1.price : 0);
        let c2Pool = groups.curry.filter((i) => i.id !== (c1 && c1.id));
        if (c1 && isTiffinItem(c1)) {
          const nonTiffin = c2Pool.filter((i) => !isTiffinItem(i));
          if (nonTiffin.length > 0) c2Pool = nonTiffin;
        }
        const c2 = this.pickOne(c2Pool, remaining);
        if (c2) add(c2, 1);
      }

      if (groups.starter.length > 0 && result.length < maxLine && spent < targetSubtotal * 0.92) {
        const b = budget(jitter(starterPct, 0.3));
        const item = this.pickOne(groups.starter, b);
        if (item) add(item, 1);
      }

      if (groups.beverage.length > 0 && result.length < maxLine && spent < targetSubtotal * 0.95) {
        const b = budget(jitter(beveragePct, 0.3));
        const item = this.pickOne(groups.beverage, b);
        if (item) add(item, 1);
      }

      if (groups.dessert.length > 0 && result.length < maxLine && Math.random() > 0.4 && spent < targetSubtotal * 0.98) {
        const b = budget(jitter(dessertPct, 0.3));
        const item = this.pickOne(groups.dessert, b);
        if (item) add(item, 1);
      }

      if (groups.side.length > 0 && result.length < maxLine && spent < targetSubtotal * 0.97) {
        const item = this.pickOne(groups.side, budget(3));
        if (item) add(item, 1);
      }

      while (result.length < minItems && mainItems.length > 0) {
        const item = mainItems[Math.floor(Math.random() * mainItems.length)];
        add(item, 1);
      }

      const diff = targetSubtotal - spent;
      if (diff > 10 && result.length < maxLine) {
        const pool = groups.curry.length ? groups.curry : groups.dal.length ? groups.dal : mainItems;
        const item = this.pickOne(pool, diff * 1.2);
        if (item) {
          const qty = Math.min(4, Math.max(1, Math.floor(diff / item.price)));
          if (qty >= 1) add(item, qty);
        }
      }

      if (spent < targetSubtotal * 0.5 || result.length < minItems) return null;
      return { result, spent };
    },

    buildLineItemsForSubtotal(menuItems, targetSubtotal, minItems, maxItems) {
      if (!menuItems.length || targetSubtotal <= 0) return [];
      const meal = this.buildRealisticIndianMeal(menuItems, targetSubtotal, minItems, maxItems);
      if (meal && meal.result.length >= minItems) {
        const result = meal.result;
        let spent = meal.spent;
        const maxLineItems = Math.min(maxItems, 20);
        const groups = groupByIndianMealRole(menuItems);
        const fillPool = [...(groups.curry || []), ...(groups.dal || []), ...(groups.staple_bread || []), ...(groups.staple_rice || [])];
        while (result.length < maxLineItems && spent < targetSubtotal * 0.98 && fillPool.length > 0) {
          const item = this.pickOne(fillPool, (targetSubtotal - spent) * 1.1);
          if (!item) break;
          const qty = Math.min(2, Math.max(1, Math.floor((targetSubtotal - spent) / Math.max(0.01, item.price))));
          if (qty < 1) break;
          result.push({ name: item.name, quantity: qty, price: item.price, total: item.price * qty });
          spent += item.price * qty;
        }
        return result;
      }
      const items = menuItems.map((i) => ({ id: i.id, name: i.name, price: Number(i.price) || 0, category: i.category || '' }));
      const mainItems = items.filter((i) => !isAddonItem(i));
      const pool = mainItems.length > 0 ? mainItems : items;
      const result = [];
      let current = 0;
      const maxLineItems = Math.min(maxItems, 20);
      while (result.length < maxLineItems && current < targetSubtotal * 1.02) {
        const item = pool[Math.floor(Math.random() * pool.length)];
        const qty = Math.min(1 + Math.floor(Math.random() * 4), Math.ceil((targetSubtotal - current) / Math.max(0.01, item.price)) || 1);
        if (qty < 1) break;
        const total = item.price * qty;
        result.push({ name: item.name, quantity: qty, price: item.price, total });
        current += total;
      }
      if (result.length < minItems && pool.length > 0) {
        while (result.length < minItems) {
          const item = pool[Math.floor(Math.random() * pool.length)];
          result.push({ name: item.name, quantity: 1, price: item.price, total: item.price });
          current += item.price;
        }
      }
      return result;
    },

    generateBills(config, saveToStorage, sessionId) {
      const {
        restaurantId,
        restaurantName,
        billsCount,
        dateFrom,
        dateTo,
        timeFrom,
        timeTo,
        priceMin,
        priceMax,
        distributionMode,
        dateBuckets,
        dateWeights,
        timeBuckets,
        timeWeights,
        priceBuckets,
        priceWeights,
        taxFields,
        tableNumbers,
        waiterNames,
        paymentModes,
        minItemsPerBill,
        maxItemsPerBill,
      } = config;

      const menuItems = Menu.getItems(restaurantId);
      if (!menuItems.length) return { ok: false, error: 'Restaurant has no menu items.', saved: 0, bills: [] };

      const totalCount = Math.min(Math.max(1, parseInt(billsCount, 10) || 0), this.MAX_BILLS_PER_RUN);
      const dateFromD = new Date(dateFrom);
      const dateToD = new Date(dateTo);
      if (dateFromD.getTime() > dateToD.getTime()) return { ok: false, error: 'Invalid date range.', saved: 0, bills: [] };
      if (priceMin >= priceMax) return { ok: false, error: 'Price min must be less than max.', saved: 0, bills: [] };

      const fields = taxFields || { discountValue: 0, discountType: 'amount', cgstPercent: 9, sgstPercent: 9, serviceCharge: 0 };
      const tables = Array.isArray(tableNumbers) && tableNumbers.length ? tableNumbers : ['1', '2', '3', '4', '5'];
      const waiters = Array.isArray(waiterNames) && waiterNames.length ? waiterNames : ['Waiter A', 'Waiter B'];
      const payments = Array.isArray(paymentModes) && paymentModes.length ? paymentModes : ['Cash', 'Card', 'UPI'];
      const minItems = Math.max(1, parseInt(minItemsPerBill, 10) || 2);
      const maxItems = Math.min(20, Math.max(minItems, parseInt(maxItemsPerBill, 10) || 8));

      let dateCounts = [];
      let timeCounts = [];
      let priceCounts = [];

      if (distributionMode === 'buckets' && dateBuckets && timeBuckets && priceBuckets) {
        const sum = (arr) => arr.reduce((a, b) => a + (Number(b) || 0), 0);
        if (Math.abs(sum(dateBuckets) - totalCount) > 0.5) return { ok: false, error: 'Date bucket counts must sum to total bill count.', saved: 0, bills: [] };
        if (Math.abs(sum(timeBuckets) - totalCount) > 0.5) return { ok: false, error: 'Time bucket counts must sum to total bill count.', saved: 0, bills: [] };
        if (Math.abs(sum(priceBuckets) - totalCount) > 0.5) return { ok: false, error: 'Price bucket counts must sum to total bill count.', saved: 0, bills: [] };
        dateCounts = dateBuckets.map((x) => Math.max(0, Math.round(Number(x) || 0)));
        timeCounts = timeBuckets.map((x) => Math.max(0, Math.round(Number(x) || 0)));
        priceCounts = priceBuckets.map((x) => Math.max(0, Math.round(Number(x) || 0)));
      } else {
        const dw = (dateWeights || [1, 1, 1]).slice(0, this.NUM_BUCKETS);
        const tw = (timeWeights || [1, 1, 1]).slice(0, this.NUM_BUCKETS);
        const pw = (priceWeights || [1, 1, 1]).slice(0, this.NUM_BUCKETS);
        while (dw.length < this.NUM_BUCKETS) dw.push(1);
        while (tw.length < this.NUM_BUCKETS) tw.push(1);
        while (pw.length < this.NUM_BUCKETS) pw.push(1);
        dateCounts = this.weightsToCounts(dw, totalCount);
        timeCounts = this.weightsToCounts(tw, totalCount);
        priceCounts = this.weightsToCounts(pw, totalCount);
      }

      const dateRangeMs = dateToD.getTime() - dateFromD.getTime();
      const dateBucketWidth = dateRangeMs / this.NUM_BUCKETS;
      const priceRange = priceMax - priceMin;
      const priceBucketWidth = priceRange / this.NUM_BUCKETS;

      const timeParse = (s) => {
        const parts = String(s).trim().split(':');
        const h = parseInt(parts[0], 10) || 0;
        const m = parseInt(parts[1], 10) || 0;
        const sec = parseInt(parts[2], 10) || 0;
        return h * 3600 + m * 60 + sec;
      };
      const timeFromSec = timeParse(timeFrom);
      const timeToSec = timeParse(timeTo);
      const timeRangeSec = Math.max(0, timeToSec - timeFromSec);
      const timeBucketWidth = timeRangeSec / this.NUM_BUCKETS;

      const buildAndShuffle = (counts) => {
        const arr = [];
        counts.forEach((c, i) => {
          for (let k = 0; k < c; k++) arr.push(i);
        });
        for (let i = arr.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [arr[i], arr[j]] = [arr[j], arr[i]];
        }
        return arr;
      };

      const dateBucketAssign = buildAndShuffle(dateCounts);
      const timeBucketAssign = buildAndShuffle(timeCounts);
      const priceBucketAssign = buildAndShuffle(priceCounts);

      const generated = [];

      for (let n = 0; n < totalCount; n++) {
        const dB = dateBucketAssign[n] ?? 0;
        const tB = timeBucketAssign[n] ?? 0;
        const pB = priceBucketAssign[n] ?? 0;

        const dateLow = dateFromD.getTime() + dB * dateBucketWidth;
        const dateHigh = dateLow + dateBucketWidth;
        const billDate = new Date(this.randomInSegment(dateLow, dateHigh));

        const timeLowSec = timeFromSec + tB * timeBucketWidth;
        const timeHighSec = timeLowSec + timeBucketWidth;
        const timeSec = timeLowSec + Math.random() * (timeHighSec - timeLowSec);
        const th = Math.min(23, Math.max(0, Math.floor(Number.isFinite(timeSec) ? timeSec / 3600 : 0)));
        const tm = Math.min(59, Math.max(0, Math.floor(Number.isFinite(timeSec) ? (timeSec % 3600) / 60 : 0)));
        const ts = Math.min(59, Math.max(0, Math.floor(Number.isFinite(timeSec) ? timeSec % 60 : 0)));
        const timeStr = [th, tm, ts].map((x) => String(Number.isFinite(x) ? x : 0).padStart(2, '0')).join(':');
        const dateIso = Number.isFinite(billDate.getTime())
          ? billDate.toISOString().slice(0, 10) + 'T' + timeStr + '.000Z'
          : dateFromD.toISOString().slice(0, 10) + 'T' + timeStr + '.000Z';
        const billDateObj = new Date(dateIso);

        const priceLow = priceMin + pB * priceBucketWidth;
        const priceHigh = priceLow + priceBucketWidth;
        const targetGrandTotal = this.randomInSegment(priceLow, priceHigh);
        const targetSubtotal = this.subtotalFromGrandTotal(targetGrandTotal, fields);
        const lineItems = this.buildLineItemsForSubtotal(menuItems, targetSubtotal, minItems, maxItems);
        const subtotal = lineItems.reduce((s, i) => s + i.total, 0);
        const calc = this.computeWithFields(subtotal, fields);

        const table = tables[Math.floor(Math.random() * tables.length)];
        const waiter = waiters[Math.floor(Math.random() * waiters.length)];
        const payment = payments[Math.floor(Math.random() * payments.length)];

        const billNumber = saveToStorage ? String(Bills.getNextBillNumber(restaurantId)) : 'PREVIEW-' + (n + 1);
        const bill = {
          billVersion: BILL_VERSION,
          billNumber,
          restaurantId,
          restaurantName: restaurantName || '',
          date: billDateObj.toISOString(),
          tableNumber: table,
          kotNumber: billNumber,
          waiterName: waiter,
          phone: '',
          paymentMode: payment,
          items: lineItems,
          subtotal: calc.subtotal,
          discount: calc.discountAmount,
          discountType: fields.discountType,
          discountValue: fields.discountValue,
          cgstPercent: calc.cgstPercent,
          sgstPercent: calc.sgstPercent,
          cgstAmount: calc.cgstAmount,
          sgstAmount: calc.sgstAmount,
          serviceCharge: calc.serviceCharge,
          grandTotal: calc.grandTotal,
          createdAt: new Date().toISOString(),
          source: saveToStorage ? 'bulk-generator' : 'bulk-preview',
        };
        if (saveToStorage && sessionId) bill.bulkSessionId = sessionId;
        generated.push(bill);
        if (saveToStorage) {
          try {
            Bills.saveBill(bill);
          } catch (e) {
            if (e.name === 'QuotaExceededError') {
              return {
                ok: false,
                error: 'Storage full. Only ' + (n + 1) + ' of ' + totalCount + ' bills saved.',
                saved: n + 1,
                bills: generated,
              };
            }
            throw e;
          }
        }
      }

      const totalRevenue = generated.reduce((s, b) => s + b.grandTotal, 0);
      return {
        ok: true,
        saved: saveToStorage ? totalCount : 0,
        bills: generated,
        sessionId: saveToStorage && sessionId ? sessionId : undefined,
        summary: {
          count: totalCount,
          dateFrom: dateFromD.toISOString().slice(0, 10),
          dateTo: dateToD.toISOString().slice(0, 10),
          priceMin,
          priceMax,
          totalRevenue,
        },
      };
    },

    /**
     * Returns an iterator that generates one bill per next() call, for live UI updates.
     * next() returns { done: false, bill, index, total, totalRevenueSoFar } or { done: true, generated, totalRevenue, summary } or { done: true, error }.
     */
    createBillsIterator(config, saveToStorage, sessionId) {
      const self = this;
      const {
        restaurantId,
        restaurantName,
        billsCount,
        dateFrom,
        dateTo,
        timeFrom,
        timeTo,
        priceMin,
        priceMax,
        distributionMode,
        dateBuckets,
        dateWeights,
        timeBuckets,
        timeWeights,
        priceBuckets,
        priceWeights,
        taxFields,
        tableNumbers,
        waiterNames,
        paymentModes,
        minItemsPerBill,
        maxItemsPerBill,
      } = config;

      const menuItems = Menu.getItems(restaurantId);
      if (!menuItems.length) return { next: () => ({ done: true, error: 'Restaurant has no menu items.' }) };

      const totalCount = Math.min(Math.max(1, parseInt(billsCount, 10) || 0), this.MAX_BILLS_PER_RUN);
      const dateFromD = new Date(dateFrom);
      const dateToD = new Date(dateTo);
      if (!Number.isFinite(dateFromD.getTime()) || !Number.isFinite(dateToD.getTime())) {
        return { next: () => ({ done: true, error: 'Invalid date from or date to.' }) };
      }
      if (dateFromD.getTime() > dateToD.getTime()) return { next: () => ({ done: true, error: 'Invalid date range.' }) };
      if (priceMin >= priceMax) return { next: () => ({ done: true, error: 'Price min must be less than max.' }) };

      const fields = taxFields || { discountValue: 0, discountType: 'amount', cgstPercent: 9, sgstPercent: 9, serviceCharge: 0 };
      const tables = Array.isArray(tableNumbers) && tableNumbers.length ? tableNumbers : ['1', '2', '3', '4', '5'];
      const waiters = Array.isArray(waiterNames) && waiterNames.length ? waiterNames : ['Waiter A', 'Waiter B'];
      const payments = Array.isArray(paymentModes) && paymentModes.length ? paymentModes : ['Cash', 'Card', 'UPI'];
      const minItems = Math.max(1, parseInt(minItemsPerBill, 10) || 2);
      const maxItems = Math.min(20, Math.max(minItems, parseInt(maxItemsPerBill, 10) || 8));

      let dateCounts = [];
      let timeCounts = [];
      let priceCounts = [];
      if (distributionMode === 'buckets' && dateBuckets && timeBuckets && priceBuckets) {
        const sum = (arr) => arr.reduce((a, b) => a + (Number(b) || 0), 0);
        if (Math.abs(sum(dateBuckets) - totalCount) > 0.5) return { next: () => ({ done: true, error: 'Date bucket counts must sum to total bill count.' }) };
        if (Math.abs(sum(timeBuckets) - totalCount) > 0.5) return { next: () => ({ done: true, error: 'Time bucket counts must sum to total bill count.' }) };
        if (Math.abs(sum(priceBuckets) - totalCount) > 0.5) return { next: () => ({ done: true, error: 'Price bucket counts must sum to total bill count.' }) };
        dateCounts = dateBuckets.map((x) => Math.max(0, Math.round(Number(x) || 0)));
        timeCounts = timeBuckets.map((x) => Math.max(0, Math.round(Number(x) || 0)));
        priceCounts = priceBuckets.map((x) => Math.max(0, Math.round(Number(x) || 0)));
      } else {
        const dw = (dateWeights || [1, 1, 1]).slice(0, this.NUM_BUCKETS);
        const tw = (timeWeights || [1, 1, 1]).slice(0, this.NUM_BUCKETS);
        const pw = (priceWeights || [1, 1, 1]).slice(0, this.NUM_BUCKETS);
        while (dw.length < this.NUM_BUCKETS) dw.push(1);
        while (tw.length < this.NUM_BUCKETS) tw.push(1);
        while (pw.length < this.NUM_BUCKETS) pw.push(1);
        dateCounts = this.weightsToCounts(dw, totalCount);
        timeCounts = this.weightsToCounts(tw, totalCount);
        priceCounts = this.weightsToCounts(pw, totalCount);
      }

      const dateRangeMs = dateToD.getTime() - dateFromD.getTime();
      const dateBucketWidth = dateRangeMs / this.NUM_BUCKETS;
      const priceRange = priceMax - priceMin;
      const priceBucketWidth = priceRange / this.NUM_BUCKETS;
      const timeParse = (s) => {
        const parts = String(s).trim().split(':');
        const h = parseInt(parts[0], 10) || 0;
        const m = parseInt(parts[1], 10) || 0;
        const sec = parseInt(parts[2], 10) || 0;
        return h * 3600 + m * 60 + sec;
      };
      const timeFromSec = timeParse(timeFrom);
      const timeToSec = timeParse(timeTo);
      const timeRangeSec = Math.max(0, timeToSec - timeFromSec);
      const timeBucketWidth = timeRangeSec / this.NUM_BUCKETS;
      const buildAndShuffle = (counts) => {
        const arr = [];
        counts.forEach((c, i) => { for (let k = 0; k < c; k++) arr.push(i); });
        for (let i = arr.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [arr[i], arr[j]] = [arr[j], arr[i]];
        }
        return arr;
      };
      const dateBucketAssign = buildAndShuffle(dateCounts);
      const timeBucketAssign = buildAndShuffle(timeCounts);
      const priceBucketAssign = buildAndShuffle(priceCounts);

      const generated = [];
      let n = 0;

      return {
        next() {
          if (n >= totalCount) {
            const totalRevenue = generated.reduce((s, b) => s + b.grandTotal, 0);
            return {
              done: true,
              generated,
              totalRevenue,
              summary: {
                count: totalCount,
                dateFrom: dateFromD.toISOString().slice(0, 10),
                dateTo: dateToD.toISOString().slice(0, 10),
                priceMin,
                priceMax,
                totalRevenue,
              },
            };
          }
          const dB = dateBucketAssign[n] ?? 0;
          const tB = timeBucketAssign[n] ?? 0;
          const pB = priceBucketAssign[n] ?? 0;
          const dateLow = dateFromD.getTime() + dB * dateBucketWidth;
          const dateHigh = dateLow + dateBucketWidth;
          const billDate = new Date(self.randomInSegment(dateLow, dateHigh));
          const timeLowSec = timeFromSec + tB * timeBucketWidth;
          const timeHighSec = timeLowSec + timeBucketWidth;
          const timeSec = timeLowSec + Math.random() * (timeHighSec - timeLowSec);
          const th = Math.min(23, Math.max(0, Math.floor(Number.isFinite(timeSec) ? timeSec / 3600 : 0)));
          const tm = Math.min(59, Math.max(0, Math.floor(Number.isFinite(timeSec) ? (timeSec % 3600) / 60 : 0)));
          const ts = Math.min(59, Math.max(0, Math.floor(Number.isFinite(timeSec) ? timeSec % 60 : 0)));
          const timeStr = [th, tm, ts].map((x) => String(Number.isFinite(x) ? x : 0).padStart(2, '0')).join(':');
          const dateIso = Number.isFinite(billDate.getTime())
            ? billDate.toISOString().slice(0, 10) + 'T' + timeStr + '.000Z'
            : dateFromD.toISOString().slice(0, 10) + 'T' + timeStr + '.000Z';
          const billDateObj = new Date(dateIso);
          const priceLow = priceMin + pB * priceBucketWidth;
          const priceHigh = priceLow + priceBucketWidth;
          const targetGrandTotal = self.randomInSegment(priceLow, priceHigh);
          const targetSubtotal = self.subtotalFromGrandTotal(targetGrandTotal, fields);
          const lineItems = self.buildLineItemsForSubtotal(menuItems, targetSubtotal, minItems, maxItems);
          const subtotal = lineItems.reduce((s, i) => s + i.total, 0);
          const calc = self.computeWithFields(subtotal, fields);
          const table = tables[Math.floor(Math.random() * tables.length)];
          const waiter = waiters[Math.floor(Math.random() * waiters.length)];
          const payment = payments[Math.floor(Math.random() * payments.length)];
          const billNumber = saveToStorage ? String(Bills.getNextBillNumber(restaurantId)) : 'PREVIEW-' + (n + 1);
          const bill = {
            billVersion: BILL_VERSION,
            billNumber,
            restaurantId,
            restaurantName: restaurantName || '',
            date: billDateObj.toISOString(),
            tableNumber: table,
            kotNumber: billNumber,
            waiterName: waiter,
            phone: '',
            paymentMode: payment,
            items: lineItems,
            subtotal: calc.subtotal,
            discount: calc.discountAmount,
            discountType: fields.discountType,
            discountValue: fields.discountValue,
            cgstPercent: calc.cgstPercent,
            sgstPercent: calc.sgstPercent,
            cgstAmount: calc.cgstAmount,
            sgstAmount: calc.sgstAmount,
            serviceCharge: calc.serviceCharge,
            grandTotal: calc.grandTotal,
            createdAt: new Date().toISOString(),
            source: saveToStorage ? 'bulk-generator' : 'bulk-preview',
          };
          if (saveToStorage && sessionId) bill.bulkSessionId = sessionId;
          generated.push(bill);
          if (saveToStorage) {
            try {
              Bills.saveBill(bill);
            } catch (e) {
              if (e.name === 'QuotaExceededError') {
                return { done: true, error: 'Storage full. Only ' + (n + 1) + ' of ' + totalCount + ' bills saved.', generated };
              }
              throw e;
            }
          }
          n++;
          const totalRevenueSoFar = generated.reduce((s, b) => s + b.grandTotal, 0);
          return { done: false, bill, index: n, total: totalCount, totalRevenueSoFar };
        },
      };
    },
  };

  // ==================== CUSTOM TEMPLATES (PDF / IMAGE) ====================
  const CustomTemplates = {
    getAll() {
      try {
        const raw = localStorage.getItem(POS_KEYS.TEMPLATES);
        return raw ? JSON.parse(raw) : [];
      } catch {
        return [];
      }
    },

    get(id) {
      return this.getAll().find((t) => t.id === id) || null;
    },

    save(template) {
      const list = this.getAll();
      const t = { ...template, id: template.id || 'template_' + Date.now() };
      const idx = list.findIndex((x) => x.id === t.id);
      if (idx >= 0) list[idx] = t;
      else list.push(t);
      try {
        localStorage.setItem(POS_KEYS.TEMPLATES, JSON.stringify(list));
        return t.id;
      } catch (e) {
        if (e.name === 'QuotaExceededError') throw e;
        return null;
      }
    },

    delete(id) {
      const list = this.getAll().filter((t) => t.id !== id);
      localStorage.setItem(POS_KEYS.TEMPLATES, JSON.stringify(list));
    },
  };

  const DEFAULT_IMAGE_LAYOUT = {
    restaurantName: { x: 0.1, y: 0.05 },
    address: { x: 0.1, y: 0.10 },
    billInfo: { x: 0.1, y: 0.14 },
    itemsStart: { x: 0.1, y: 0.20, lineHeight: 0.035 },
    summary: { x: 0.1, y: 0.72 },
    grandTotal: { x: 0.1, y: 0.82 },
    footer: { x: 0.1, y: 0.90 },
  };

  // ==================== RECEIPT MODULE ====================
  let receiptDebounceTimer = null;
  let currentReceiptTemplate = TEMPLATE_IDS.CLASSIC;
  function scheduleReceiptRefresh(immediate) {
    if (immediate) {
      if (receiptDebounceTimer) clearTimeout(receiptDebounceTimer);
      receiptDebounceTimer = null;
      renderReceipt();
      return;
    }
    if (receiptDebounceTimer) clearTimeout(receiptDebounceTimer);
    receiptDebounceTimer = setTimeout(() => {
      receiptDebounceTimer = null;
      renderReceipt();
    }, RECEIPT_REFRESH_DEBOUNCE_MS);
  }

  function getReceiptData() {
    const rest = Restaurant.getActive();
    const cartItems = Cart.getItems();
    const subtotal = Cart.getSubtotal();
    const calc = Billing.compute(subtotal);
    const f = Billing.getFields();
    const billNumber = f.billNumberOverride || (rest ? String(Bills.getNextBillNumber(rest.id)) : '--');
    let date = new Date();
    if (f.billDate) {
      const timePart = f.billTime || '00:00:00';
      date = new Date(f.billDate + 'T' + timePart);
      if (isNaN(date.getTime())) date = new Date();
    }
    return {
      restaurant: rest,
      billNumber,
      date,
      tableNumber: f.tableNumber,
      kotNumber: f.kotNumber || billNumber,
      waiterName: f.waiterName,
      phone: f.phone,
      paymentMode: f.paymentMode,
      items: cartItems.map((i) => ({ name: i.name, quantity: i.quantity, price: i.price, total: i.price * i.quantity })),
      subtotal: calc.subtotal,
      discountAmount: calc.discountAmount,
      cgstPercent: calc.cgstPercent,
      sgstPercent: calc.sgstPercent,
      cgstAmount: calc.cgstAmount,
      sgstAmount: calc.sgstAmount,
      serviceCharge: calc.serviceCharge,
      grandTotal: calc.grandTotal,
    };
  }

  function escapeHtml(s) {
    const div = document.createElement('div');
    div.textContent = s;
    return div.innerHTML;
  }

  function buildReceiptHTML(data, template) {
    const r = data.restaurant;
    const name = r ? r.name : 'Restaurant';
    const address = r ? (r.address || '').replace(/\n/g, ', ') : '';
    const phone = r ? r.phone : '';
    const gst = r ? r.gstNumber : '';
    const logoHtml = r && r.logo ? '<img src="' + r.logo + '" alt="Logo" />' : '';

    const rows = (data.items || []).map((i) => '<tr><td>' + escapeHtml(i.name) + '</td><td>' + i.quantity + '</td><td>' + formatCurrency(i.price) + '</td><td>' + formatCurrency(i.total) + '</td></tr>').join('');

    const summary = '<p>Subtotal: ' + formatCurrency(data.subtotal) + '</p>' +
      '<p>Discount: −' + formatCurrency(data.discountAmount) + '</p>' +
      '<p>CGST (' + (data.cgstPercent || 0) + '%): ' + formatCurrency(data.cgstAmount) + '</p>' +
      '<p>SGST (' + (data.sgstPercent || 0) + '%): ' + formatCurrency(data.sgstAmount) + '</p>' +
      '<p>Service Charge: ' + formatCurrency(data.serviceCharge) + '</p>' +
      '<p class="receipt-grand-total">Grand Total: ' + formatCurrency(data.grandTotal) + '</p>';

    if (template === TEMPLATE_IDS.MODERN) {
      return '<div class="receipt-header-row">' +
        (logoHtml ? '<div class="receipt-logo-wrap">' + logoHtml + '</div>' : '') +
        '<div class="receipt-restaurant-block"><div class="receipt-restaurant-name">' + escapeHtml(name) + '</div><div class="receipt-restaurant-details">' + escapeHtml(address) + '<br/>' + escapeHtml(phone) + '<br/>GST: ' + escapeHtml(gst) + '</div></div></div>' +
        '<div class="receipt-bill-info">Bill # ' + escapeHtml(String(data.billNumber)) + ' | ' + formatDateTime(data.date) + ' | Table: ' + escapeHtml(data.tableNumber) + (data.phone ? ' | Ph: ' + escapeHtml(data.phone) : '') + '</div>' +
        '<table class="receipt-items"><thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Total</th></tr></thead><tbody>' + rows + '</tbody></table>' +
        '<div class="receipt-summary">' + summary + '</div>' +
        '<div class="receipt-footer">Payment: ' + escapeHtml(data.paymentMode) + '<br/>Thank you!</div>';
    }

    if (template === TEMPLATE_IDS.CRUMBLE) {
      return (logoHtml ? '<div class="receipt-logo-wrap">' + logoHtml + '</div>' : '') +
        '<div class="receipt-restaurant-name">' + escapeHtml(name) + '</div>' +
        '<div class="receipt-restaurant-details">' + escapeHtml(address) + ' | ' + escapeHtml(phone) + '</div>' +
        '<div class="receipt-bill-info">Bill # ' + escapeHtml(String(data.billNumber)) + ' | ' + formatDateTime(data.date) + ' | Table: ' + escapeHtml(data.tableNumber) + (data.phone ? ' | Ph: ' + escapeHtml(data.phone) : '') + '</div>' +
        '<table class="receipt-items"><thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Total</th></tr></thead><tbody>' + rows + '</tbody></table>' +
        '<div class="receipt-summary">' + summary + '</div>' +
        '<div class="receipt-footer">Payment: ' + escapeHtml(data.paymentMode) + '<br/>Thank you!</div>';
    }

    if (template === TEMPLATE_IDS.THERMAL) {
      const d = data.date instanceof Date ? data.date : new Date(data.date);
      const dateStr = d.toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' });
      const timeStr = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
      const addrLines = (r && r.address ? r.address.split(/\n/) : []).filter(Boolean);
      const thermalRows = (data.items || []).map((i) => '<tr><td class="thermal-item">' + escapeHtml(i.name) + '</td><td class="thermal-qty">' + i.quantity + '</td><td class="thermal-rate">' + formatCurrency(i.price) + '</td><td class="thermal-amount">' + formatCurrency(i.total) + '</td></tr>').join('');
      return '<div class="receipt-thermal">' +
        '<div class="thermal-header">' +
        '<div class="thermal-restaurant-name">' + escapeHtml(name).toUpperCase() + '</div>' +
        (addrLines.length ? '<div class="thermal-address">' + addrLines.map(function (line) { return escapeHtml(line).toUpperCase(); }).join('<br/>') + '</div>' : '') +
        (data.phone ? '<div class="thermal-phone">Ph: ' + escapeHtml(data.phone) + '</div>' : '') +
        '</div>' +
        '<div class="thermal-dash"></div>' +
        '<div class="thermal-bill-section">' +
        '<div class="thermal-label">RESTAURANT</div>' +
        '<div class="thermal-bill-row"><span>Bill : ' + escapeHtml(String(data.billNumber)) + '</span><span>Time : ' + timeStr + '</span></div>' +
        '<div class="thermal-meta-row">' +
        '<span class="thermal-meta-col"><span class="thermal-meta-label">Date</span><span class="thermal-meta-value">' + dateStr + '</span></span>' +
        '<span class="thermal-meta-col"><span class="thermal-meta-label">Table</span><span class="thermal-meta-value">' + escapeHtml(data.tableNumber || '—') + '</span></span>' +
        '<span class="thermal-meta-col"><span class="thermal-meta-label">Cvr Stw</span><span class="thermal-meta-value">0</span></span>' +
        '<span class="thermal-meta-col"><span class="thermal-meta-label">UID</span><span class="thermal-meta-value">&nbsp;</span></span>' +
        '</div>' +
        '</div>' +
        '<div class="thermal-dash"></div>' +
        '<table class="thermal-items"><thead><tr><th class="thermal-item">Item Name</th><th class="thermal-qty">Qty.</th><th class="thermal-rate">Rate</th><th class="thermal-amount">Amount</th></tr></thead><tbody>' + thermalRows + '</tbody></table>' +
        '<div class="thermal-totals">' +
        '<div class="thermal-total-row"><span>Sub Total</span><span>' + formatCurrency(data.subtotal) + '</span></div>' +
        '<div class="thermal-total-row"><span>Service Charge</span><span>' + formatCurrency(data.serviceCharge) + '</span></div>' +
        '<div class="thermal-total-row"><span>CGST ' + (data.cgstPercent || 0) + ' %</span><span>' + formatCurrency(data.cgstAmount) + '</span></div>' +
        '<div class="thermal-total-row"><span>SGST ' + (data.sgstPercent || 0) + ' %</span><span>' + formatCurrency(data.sgstAmount) + '</span></div>' +
        '</div>' +
        '<div class="thermal-dash"></div>' +
        '<div class="thermal-gross-row"><span>Gross Amount</span><span>' + formatCurrency(data.grandTotal) + '</span></div>' +
        '<div class="thermal-dash"></div>' +
        '<div class="thermal-footer">' +
        '<div class="thermal-kot">KOT No. : ' + escapeHtml(String(data.kotNumber != null ? data.kotNumber : data.billNumber)) + '</div>' +
        '<div class="thermal-thanks">THANKS FOR YOUR KIND VISIT</div>' +
        '</div>' +
        '</div>';
    }

    // Classic
    return '<div class="receipt-restaurant-name">' + escapeHtml(name) + '</div>' +
      '<div class="receipt-restaurant-details">' + escapeHtml(address) + '<br/>' + escapeHtml(phone) + '<br/>GST: ' + escapeHtml(gst) + '</div>' +
      '<div class="receipt-bill-info">Bill # ' + escapeHtml(String(data.billNumber)) + ' | ' + formatDateTime(data.date) + ' | Table: ' + escapeHtml(data.tableNumber) + (data.phone ? ' | Ph: ' + escapeHtml(data.phone) : '') + '</div>' +
      '<table class="receipt-items"><thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Total</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<div class="receipt-summary">' + summary + '</div>' +
      '<div class="receipt-footer">Payment: ' + escapeHtml(data.paymentMode) + '</div>';
  }

  /** Recreate receipt design from layout only — no uploaded image/PDF as background. All content = actual Current Order data. */
  function buildReceiptFromLayout(data, layout) {
    layout = layout || DEFAULT_IMAGE_LAYOUT;
    const L = layout;
    const name = data.restaurant ? data.restaurant.name : 'Restaurant';
    const address = (data.restaurant ? data.restaurant.address || '' : '').replace(/\n/g, ', ');
    const phone = data.restaurant ? data.restaurant.phone : '';
    const gst = data.restaurant ? data.restaurant.gstNumber : '';
    const billInfo = 'Bill # ' + String(data.billNumber) + ' | ' + formatDateTime(data.date) + ' | Table: ' + (data.tableNumber || '');
    const itemLines = (data.items || []).map((i) => escapeHtml(i.name) + '  x  ' + i.quantity + '  ' + formatCurrency(i.price) + '  ' + formatCurrency(i.total));
    const lineHeight = (L.itemsStart && L.itemsStart.lineHeight) || 0.035;
    let itemsHtml = '';
    itemLines.forEach(function (line, i) {
      const y = (L.itemsStart ? L.itemsStart.y : 0.2) + i * lineHeight;
      itemsHtml += '<div class="receipt-recreated-line" style="left:' + ((L.itemsStart ? L.itemsStart.x : 0.1) * 100) + '%;top:' + (y * 100) + '%">' + line + '</div>';
    });
    const summary = 'Subtotal: ' + formatCurrency(data.subtotal) + ' | Discount: −' + formatCurrency(data.discountAmount) + ' | CGST: ' + formatCurrency(data.cgstAmount) + ' | SGST: ' + formatCurrency(data.sgstAmount) + ' | Service: ' + formatCurrency(data.serviceCharge);
    const grandTotal = 'Grand Total: ' + formatCurrency(data.grandTotal);
    const footer = 'Payment: ' + escapeHtml(data.paymentMode) + ' | Thank you!';
    const px = function (o) { return o ? (o.x * 100) + '%' : '10%'; };
    const py = function (o) { return o ? (o.y * 100) + '%' : '0'; };
    return '<div class="receipt-recreated-template">' +
      '<div class="receipt-recreated-field" style="left:' + px(L.restaurantName) + ';top:' + py(L.restaurantName) + '">' + escapeHtml(name) + '</div>' +
      '<div class="receipt-recreated-field" style="left:' + px(L.address) + ';top:' + py(L.address) + '">' + escapeHtml(address) + (phone ? ' | ' + escapeHtml(phone) : '') + (gst ? ' | GST: ' + escapeHtml(gst) : '') + '</div>' +
      '<div class="receipt-recreated-field receipt-recreated-bill" style="left:' + px(L.billInfo) + ';top:' + py(L.billInfo) + '">' + escapeHtml(billInfo) + '</div>' +
      itemsHtml +
      '<div class="receipt-recreated-field receipt-recreated-summary" style="left:' + px(L.summary) + ';top:' + py(L.summary) + '">' + summary + '</div>' +
      '<div class="receipt-recreated-field receipt-recreated-grand" style="left:' + px(L.grandTotal) + ';top:' + py(L.grandTotal) + '">' + grandTotal + '</div>' +
      '<div class="receipt-recreated-field receipt-recreated-footer" style="left:' + px(L.footer) + ';top:' + py(L.footer) + '">' + footer + '</div>' +
      '</div>';
  }

  function isCustomTemplateId(id) {
    return typeof id === 'string' && id.startsWith('custom_');
  }

  function getCustomTemplateFromCurrent() {
    if (!isCustomTemplateId(currentReceiptTemplate)) return null;
    const id = currentReceiptTemplate.replace(/^custom_/, '');
    return CustomTemplates.get(id);
  }

  function renderReceipt() {
    const container = document.getElementById('receiptPreview');
    if (!container) return;
    const custom = getCustomTemplateFromCurrent();
    let baseClass = '';
    if (custom) {
      if (custom.type === 'pdf' || custom.type === 'image') {
        baseClass = 'receipt-preview receipt-recreated-wrap';
        container.style.backgroundImage = '';
        const data = getReceiptData();
        const layout = custom.layout || DEFAULT_IMAGE_LAYOUT;
        container.innerHTML = buildReceiptFromLayout(data, layout);
      }
    }
    if (!baseClass) {
      const data = getReceiptData();
      container.style.backgroundImage = '';
      baseClass = 'receipt-preview receipt-' + currentReceiptTemplate;
      container.innerHTML = buildReceiptHTML(data, currentReceiptTemplate);
    }
    container.className = baseClass;
  }

  function getFilledPdfBytes(templateId) {
    const template = CustomTemplates.get(templateId);
    if (!template || template.type !== 'pdf' || !template.pdfBase64) return Promise.resolve(null);
    const mapping = template.fieldMapping || PDF_FIELD_STANDARD;
    const data = getReceiptDataForPdf();
    const raw = atob(template.pdfBase64);
    const arr = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    const PdfDoc = getPdfLibDocument();
    if (!PdfDoc) return Promise.resolve(null);
    return PdfDoc.load(arr).then(function (doc) {
      const form = doc.getForm();
      Object.keys(PDF_FIELD_STANDARD).forEach(function (ourKey) {
        const pdfName = mapping[ourKey] || PDF_FIELD_STANDARD[ourKey];
        const value = data[ourKey];
        if (pdfName == null || value == null) return;
        try {
          form.getTextField(pdfName).setText(String(value));
        } catch (e) {}
      });
      return doc.save();
    }).catch(function () {
      return null;
    });
  }

  function renderPdfBytesFirstPage(bytes, container) {
    if (typeof pdfjsLib === 'undefined') {
      container.innerHTML = '<p class="receipt-pdf-loading">PDF preview requires PDF.js.</p>';
      return Promise.resolve();
    }
    if (pdfjsLib.GlobalWorkerOptions && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.worker.min.js';
    }
    return pdfjsLib.getDocument({ data: bytes }).promise.then(function (doc) {
      return doc.getPage(1);
    }).then(function (page) {
      const scale = 0.8;
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      canvas.height = viewport.height;
      canvas.width = viewport.width;
      container.innerHTML = '';
      container.appendChild(canvas);
      return page.render({ canvasContext: ctx, viewport: viewport }).promise;
    }).then(function () {
      container.classList.remove('receipt-pdf-loading');
    }).catch(function () {
      container.innerHTML = '<p class="receipt-pdf-loading">Preview unavailable. Generate PDF to see receipt.</p>';
    });
  }

  function renderFilledPdfFirstPage(templateId, container) {
    getFilledPdfBytes(templateId).then(function (bytes) {
      if (!bytes) {
        container.innerHTML = '<p class="receipt-pdf-loading">Preview unavailable. Generate PDF to see receipt.</p>';
        return;
      }
      renderPdfBytesFirstPage(bytes, container);
    });
  }

  function renderPdfFirstPage(pdfBase64, container) {
    const raw = atob(pdfBase64);
    const arr = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    renderPdfBytesFirstPage(arr, container);
  }

  function buildReceiptHTMLFromSavedBill(bill) {
    const restList = Restaurant.getAll();
    const rest = bill.restaurantId ? restList.find((r) => r.id === bill.restaurantId) : null;
    const data = {
      restaurant: rest || { name: bill.restaurantName, address: '', phone: '', gstNumber: '', logo: null },
      billNumber: bill.billNumber,
      date: bill.date,
      tableNumber: bill.tableNumber || '',
      kotNumber: bill.kotNumber != null ? bill.kotNumber : bill.billNumber,
      waiterName: bill.waiterName || '',
      phone: bill.phone || '',
      paymentMode: bill.paymentMode || 'Cash',
      items: bill.items || [],
      subtotal: bill.subtotal,
      discountAmount: (bill.subtotal || 0) - (bill.subtotal - (bill.discount || 0)),
      cgstPercent: bill.cgstPercent || 0,
      sgstPercent: bill.sgstPercent || 0,
      cgstAmount: bill.cgstAmount || 0,
      sgstAmount: bill.sgstAmount || 0,
      serviceCharge: bill.serviceCharge || 0,
      grandTotal: bill.grandTotal,
    };
    if (isCustomTemplateId(currentReceiptTemplate)) {
      const custom = CustomTemplates.get(currentReceiptTemplate.replace(/^custom_/, ''));
      return buildReceiptFromLayout(data, custom && custom.layout ? custom.layout : DEFAULT_IMAGE_LAYOUT);
    }
    return buildReceiptHTML(data, currentReceiptTemplate);
  }

  function getReceiptDataForPdf() {
    const data = getReceiptData();
    const d = data.date instanceof Date ? data.date : new Date(data.date);
    const dateStr = d.toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' });
    const timeStr = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const itemsText = (data.items || []).map((i) => i.name + '  x  ' + i.quantity + '  ' + formatCurrency(i.price) + '  ' + formatCurrency(i.total)).join('\n');
    return {
      restaurantName: data.restaurant ? data.restaurant.name : 'Restaurant',
      address: data.restaurant ? (data.restaurant.address || '').replace(/\n/g, ', ') : '',
      phone: data.restaurant ? data.restaurant.phone : '',
      gstNumber: data.restaurant ? data.restaurant.gstNumber : '',
      billNumber: String(data.billNumber),
      date: dateStr,
      time: timeStr,
      tableNumber: data.tableNumber || '',
      waiterName: data.waiterName || '',
      paymentMode: data.paymentMode || 'Cash',
      items: itemsText,
      subtotal: formatCurrency(data.subtotal),
      discount: formatCurrency(data.discountAmount),
      cgst: formatCurrency(data.cgstAmount),
      sgst: formatCurrency(data.sgstAmount),
      serviceCharge: formatCurrency(data.serviceCharge),
      grandTotal: formatCurrency(data.grandTotal),
    };
  }

  function fillPdfWithBillData(templateId) {
    const template = CustomTemplates.get(templateId);
    if (!template || template.type !== 'pdf' || !template.pdfBase64) return Promise.resolve(null);
    const mapping = template.fieldMapping || PDF_FIELD_STANDARD;
    const data = getReceiptDataForPdf();
    const raw = atob(template.pdfBase64);
    const arr = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    const PdfDoc = getPdfLibDocument();
    if (!PdfDoc) return Promise.resolve(null);
    return PdfDoc.load(arr).then(function (doc) {
      const form = doc.getForm();
      Object.keys(PDF_FIELD_STANDARD).forEach(function (ourKey) {
        const pdfName = mapping[ourKey] || PDF_FIELD_STANDARD[ourKey];
        const value = data[ourKey];
        if (pdfName == null || value == null) return;
        try {
          form.getTextField(pdfName).setText(String(value));
        } catch (e) {}
      });
      form.flatten();
      return doc.save();
    }).then(function (bytes) {
      return new Blob([bytes], { type: 'application/pdf' });
    }).catch(function () {
      return null;
    });
  }

  const Receipt = {
    setTemplate(id) {
      currentReceiptTemplate = TEMPLATE_IDS[id] || id || TEMPLATE_IDS.CLASSIC;
      scheduleReceiptRefresh(true);
    },
    getTemplate() {
      return currentReceiptTemplate;
    },
    render() {
      renderReceipt();
    },
    getReceiptElement() {
      return document.getElementById('receiptPreview');
    },
    scheduleRefresh(immediate) {
      scheduleReceiptRefresh(immediate);
    },
  };

  // ==================== STORAGE QUOTA ====================
  function getStorageEstimate() {
    if (navigator.storage && navigator.storage.estimate) {
      return navigator.storage.estimate();
    }
    return Promise.resolve({ usage: 0, quota: 0 });
  }

  function updateStorageUsageDisplay() {
    const el = document.getElementById('storageUsageText');
    if (!el) return;
    getStorageEstimate().then((est) => {
      const usage = est.usage || 0;
      const quota = est.quota || 0;
      const usageMB = (usage / 1024 / 1024).toFixed(2);
      const quotaMB = quota ? (quota / 1024 / 1024).toFixed(1) : '?';
      el.textContent = usageMB + ' MB used' + (quota ? ' of ~' + quotaMB + ' MB' : '');
      if (quota && usage > quota * 0.9) el.parentElement.classList.add('storage-warning');
    }).catch(() => {
      el.textContent = 'Unable to read storage';
    });
  }

  // ==================== APP INIT ====================
  let lastModalFocus = null;

  function openModal(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    lastModalFocus = document.activeElement;
    modal.hidden = false;
    const focusable = modal.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    const first = focusable[0];
    if (first) first.focus();

    function handleKey(e) {
      if (e.key !== 'Tab') return;
      const arr = Array.from(focusable);
      const idx = arr.indexOf(document.activeElement);
      if (idx === -1) return;
      if (e.shiftKey) {
        if (idx <= 0) {
          e.preventDefault();
          arr[arr.length - 1].focus();
        }
      } else {
        if (idx >= arr.length - 1) {
          e.preventDefault();
          arr[0].focus();
        }
      }
    }
    modal._focusHandler = handleKey;
    modal.addEventListener('keydown', handleKey);
  }

  function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    modal.hidden = true;
    if (modal._focusHandler) modal.removeEventListener('keydown', modal._focusHandler);
    if (lastModalFocus && typeof lastModalFocus.focus === 'function') lastModalFocus.focus();
  }

  function renderRestaurantSelect() {
    const sel = document.getElementById('restaurantSelect');
    if (!sel) return;
    const list = Restaurant.getAll();
    const activeId = Restaurant.getActiveId();
    sel.innerHTML = '<option value="">-- No restaurant --</option>' + list.map((r) => '<option value="' + r.id + '"' + (r.id === activeId ? ' selected' : '') + '>' + escapeAttr(r.name) + '</option>').join('');
    function escapeAttr(s) {
      const div = document.createElement('div');
      div.textContent = s;
      return div.innerHTML;
    }
  }

  function renderMenuTiles(resetPage) {
    if (resetPage) currentMenuPage = 1;
    const container = document.getElementById('menuTiles');
    const emptyEl = document.getElementById('menuEmptyState');
    const searchEmptyEl = document.getElementById('menuSearchEmpty');
    const paginationEl = document.getElementById('menuPagination');
    const pageInfoEl = document.getElementById('menuPageInfo');
    const pagePrevBtn = document.getElementById('menuPagePrev');
    const pageNextBtn = document.getElementById('menuPageNext');
    const searchInput = document.getElementById('menuSearch');
    const searchClearBtn = document.getElementById('menuSearchClear');
    if (!container) return;
    const activeId = Restaurant.getActiveId();
    const activeCat = document.querySelector('.filter-btn.active');
    const category = (activeCat && activeCat.dataset.category) || 'all';
    let items = Menu.getItems(activeId, category === 'all' ? null : category);
    const query = (searchInput && searchInput.value) ? searchInput.value.trim().toLowerCase() : '';
    if (query) {
      items = items.filter((item) => (item.name || '').toLowerCase().includes(query));
    }
    if (searchClearBtn) searchClearBtn.classList.toggle('hidden', !query);
    if (items.length === 0) {
      if (emptyEl) emptyEl.classList.add('hidden');
      if (searchEmptyEl) searchEmptyEl.classList.toggle('hidden', !query);
      if (paginationEl) paginationEl.classList.add('hidden');
      container.innerHTML = '';
      return;
    }
    if (emptyEl) emptyEl.classList.add('hidden');
    if (searchEmptyEl) searchEmptyEl.classList.add('hidden');
    const totalFiltered = items.length;
    const totalPages = Math.max(1, Math.ceil(totalFiltered / MENU_PAGE_SIZE));
    currentMenuPage = Math.min(Math.max(1, currentMenuPage), totalPages);
    const start = (currentMenuPage - 1) * MENU_PAGE_SIZE;
    const pageItems = items.slice(start, start + MENU_PAGE_SIZE);
    container.innerHTML = '';
    pageItems.forEach((item) => {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'menu-tile';
      tile.setAttribute('aria-label', 'Add ' + item.name + ', ' + formatCurrency(item.price));
      tile.dataset.id = item.id;
      tile.dataset.name = item.name;
      tile.dataset.price = item.price;
      tile.innerHTML = '<span class="tile-name">' + escapeHtml(item.name) + '</span><span class="tile-price">' + formatCurrency(item.price) + '</span>';
      tile.addEventListener('click', () => {
        Cart.addItem(item.id, item.name, item.price);
      });
      container.appendChild(tile);
    });
    if (paginationEl) {
      paginationEl.classList.toggle('hidden', totalPages <= 1);
      if (pageInfoEl) pageInfoEl.textContent = 'Page ' + currentMenuPage + ' of ' + totalPages + ' (' + totalFiltered + ' items)';
      if (pagePrevBtn) {
        pagePrevBtn.disabled = currentMenuPage <= 1;
        pagePrevBtn.setAttribute('aria-disabled', currentMenuPage <= 1 ? 'true' : 'false');
      }
      if (pageNextBtn) {
        pageNextBtn.disabled = currentMenuPage >= totalPages;
        pageNextBtn.setAttribute('aria-disabled', currentMenuPage >= totalPages ? 'true' : 'false');
      }
    }
  }

  function renderCategoryFilters() {
    const container = document.getElementById('categoryFilters');
    if (!container) return;
    const rid = Restaurant.getActiveId();
    const categories = rid ? Menu.getCategoriesFromItems(rid) : [];
    const allCount = rid ? Menu.getItems(rid).length : 0;
    container.innerHTML = '';
    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'filter-btn active';
    allBtn.dataset.category = 'all';
    allBtn.setAttribute('aria-label', 'Filter: All (' + allCount + ' items)');
    allBtn.textContent = 'All (' + allCount + ')';
    container.appendChild(allBtn);
    categories.forEach((cat) => {
      const count = rid ? Menu.getItems(rid, cat).length : 0;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'filter-btn';
      btn.dataset.category = cat;
      btn.setAttribute('aria-label', 'Filter: ' + cat + ' (' + count + ' items)');
      btn.textContent = cat + ' (' + count + ')';
      container.appendChild(btn);
    });
    container.querySelectorAll('.filter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        container.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        renderMenuTiles(true);
      });
    });
  }

  function renderCart() {
    const tbody = document.getElementById('cartBody');
    if (!tbody) return;
    const items = Cart.getItems();
    tbody.innerHTML = '';
    items.forEach((item) => {
      const tr = document.createElement('tr');
      const total = item.price * item.quantity;
      tr.innerHTML = '<td>' + escapeHtml(item.name) + '</td>' +
        '<td><div class="cart-qty-wrap"><button type="button" aria-label="Decrease quantity" data-id="' + escapeAttr(item.id) + '" data-delta="-1">−</button><span>' + item.quantity + '</span><button type="button" aria-label="Increase quantity" data-id="' + escapeAttr(item.id) + '" data-delta="1">+</button></div></td>' +
        '<td>' + formatCurrency(item.price) + '</td>' +
        '<td>' + formatCurrency(total) + '</td>' +
        '<td><button type="button" class="btn btn-small" aria-label="Remove item" data-remove="' + escapeAttr(item.id) + '">Remove</button></td>';
      tbody.appendChild(tr);
    });
    document.getElementById('cartSubtotal').textContent = formatCurrency(Cart.getSubtotal());
    const calc = Billing.compute(Cart.getSubtotal());
    document.getElementById('billingSubtotal').textContent = formatCurrency(calc.subtotal);
    document.getElementById('billingDiscount').textContent = '−' + formatCurrency(calc.discountAmount);
    document.getElementById('billingCgst').textContent = formatCurrency(calc.cgstAmount);
    document.getElementById('billingSgst').textContent = formatCurrency(calc.sgstAmount);
    document.getElementById('billingServiceCharge').textContent = formatCurrency(calc.serviceCharge);
    document.getElementById('grandTotal').textContent = formatCurrency(calc.grandTotal);
    function escapeHtml(s) {
      const d = document.createElement('div');
      d.textContent = s;
      return d.innerHTML;
    }
    function escapeAttr(s) {
      const d = document.createElement('div');
      d.textContent = s;
      return d.innerHTML;
    }
  }

  function updateBillNumberDisplay() {
    const el = document.getElementById('currentBillNumber');
    const input = document.getElementById('billNumberInput');
    const rest = Restaurant.getActive();
    const next = rest ? Bills.getNextBillNumber(rest.id) : null;
    if (el) el.textContent = next != null ? next : '--';
    if (input) input.placeholder = next != null ? 'Auto (' + next + ')' : 'Auto';
  }

  function bindCartEvents() {
    document.getElementById('cartBody')?.addEventListener('click', (e) => {
      const id = e.target.dataset?.id || e.target.closest('[data-id]')?.dataset?.id;
      const delta = e.target.dataset?.delta || e.target.closest('[data-delta]')?.dataset?.delta;
      const remove = e.target.dataset?.remove || e.target.closest('[data-remove]')?.dataset?.remove;
      if (id && delta) Cart.updateQty(id, parseInt(delta, 10));
      if (remove) Cart.removeItem(remove);
    });
  }

  function bindBillingInputs() {
    const ids = ['billDate', 'billTime', 'billNumberInput', 'tableNumber', 'kotNumber', 'waiterName', 'orderPhone', 'paymentMode', 'discountValue', 'discountType', 'cgstPercent', 'sgstPercent', 'serviceCharge'];
    ids.forEach((id) => {
      document.getElementById(id)?.addEventListener('input', () => {
        renderCart();
        Receipt.scheduleRefresh(false);
      });
      document.getElementById(id)?.addEventListener('change', () => {
        renderCart();
        Receipt.scheduleRefresh(true);
      });
    });
  }

  function setupKeyboardShortcuts() {
    document.addEventListener('keydown', (e) => {
      const tag = document.activeElement?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.ctrlKey || e.metaKey) {
        if (e.key === 'n') {
          e.preventDefault();
          document.getElementById('btnNewBill')?.click();
        }
        if (e.key >= '1' && e.key <= '9') {
          e.preventDefault();
          const btns = document.querySelectorAll('#categoryFilters .filter-btn');
          const idx = parseInt(e.key, 10) - 1;
          if (btns[idx]) btns[idx].click();
        }
      }
    });
  }

  function showEmptyStates() {
    const noRest = document.getElementById('emptyStateNoRestaurant');
    const appLayout = document.getElementById('appLayout');
    const main = document.getElementById('mainContent');
    const tabbar = document.getElementById('posTabbar');
    const list = Restaurant.getAll();
    if (list.length === 0) {
      if (noRest) noRest.classList.remove('hidden');
      if (appLayout) appLayout.classList.add('hidden');
      if (main) main.classList.add('hidden');
      if (tabbar) {
        tabbar.setAttribute('hidden', '');
        tabbar.setAttribute('aria-hidden', 'true');
      }
    } else {
      if (noRest) noRest.classList.add('hidden');
      if (appLayout) appLayout.classList.remove('hidden');
      if (main) main.classList.remove('hidden');
      if (typeof window.POS !== 'undefined' && window.POS.syncMobileTabs) window.POS.syncMobileTabs();
    }
  }

  function renderReceiptTemplateOptions() {
    const sel = document.getElementById('receiptTemplate');
    if (!sel) return;
    const builtIn = '<option value="classic">Classic Restaurant Receipt</option><option value="modern">Modern POS Invoice</option><option value="crumble">Crumble POS Receipt</option><option value="thermal">Thermal (Bill Style)</option>';
    const custom = CustomTemplates.getAll().map(function (t) {
      return '<option value="custom_' + t.id + '">' + escapeHtml(t.name) + ' (' + (t.type === 'pdf' ? 'PDF' : 'Image') + ')</option>';
    }).join('');
    sel.innerHTML = builtIn + (custom ? '<optgroup label="Custom">' + custom + '</optgroup>' : '');
    if (sel.querySelector('option[value="' + currentReceiptTemplate + '"]')) sel.value = currentReceiptTemplate;
    else sel.value = TEMPLATE_IDS.CLASSIC;
  }

  function init() {
    const settingsRaw = localStorage.getItem(POS_KEYS.SETTINGS);
    const settings = settingsRaw ? JSON.parse(settingsRaw) : {};
    currentReceiptTemplate = settings.defaultReceiptTemplate || TEMPLATE_IDS.CLASSIC;
    renderReceiptTemplateOptions();

    const now = new Date();
    const billDateEl = document.getElementById('billDate');
    const billTimeEl = document.getElementById('billTime');
    if (billDateEl && !billDateEl.value) billDateEl.value = now.toISOString().slice(0, 10);
    if (billTimeEl && !billTimeEl.value) billTimeEl.value = now.toTimeString().slice(0, 8);

    renderRestaurantSelect();
    const activeId = Restaurant.getActiveId();
    if (!activeId && Restaurant.getAll().length > 0) Restaurant.setActive(Restaurant.getAll()[0].id);
    updateBillNumberDisplay();
    renderCategoryFilters();
    renderMenuTiles();
    renderCart();
    renderReceipt();
    showEmptyStates();

    document.getElementById('menuSearch')?.addEventListener('input', () => renderMenuTiles(true));
    document.getElementById('menuSearch')?.addEventListener('change', () => renderMenuTiles(true));
    document.getElementById('menuSearchClear')?.addEventListener('click', () => {
      const el = document.getElementById('menuSearch');
      if (el) { el.value = ''; el.focus(); }
      renderMenuTiles(true);
    });
    document.getElementById('menuPagePrev')?.addEventListener('click', () => {
      if (currentMenuPage > 1) { currentMenuPage--; renderMenuTiles(); }
    });
    document.getElementById('menuPageNext')?.addEventListener('click', () => {
      const info = document.getElementById('menuPageInfo')?.textContent || '';
      const m = info.match(/of\s+(\d+)/);
      const totalPages = m ? parseInt(m[1], 10) : 1;
      if (currentMenuPage < totalPages) { currentMenuPage++; renderMenuTiles(); }
    });

    document.getElementById('restaurantSelect')?.addEventListener('change', (e) => {
      Restaurant.setActive(e.target.value || '');
      updateBillNumberDisplay();
      renderCategoryFilters();
      renderMenuTiles(true);
      Receipt.scheduleRefresh(true);
    });

    document.getElementById('btnAddRestaurant')?.addEventListener('click', () => {
      document.getElementById('restaurantId').value = '';
      document.getElementById('formRestaurant').reset();
      document.getElementById('modalRestaurantTitle').textContent = 'Add Restaurant';
      document.getElementById('logoPreview').classList.add('hidden');
      document.getElementById('logoPreview').src = '';
      openModal('modalRestaurant');
    });

    document.getElementById('btnEmptyAddRestaurant')?.addEventListener('click', () => document.getElementById('btnAddRestaurant')?.click());

    document.getElementById('btnEditRestaurant')?.addEventListener('click', () => {
      const rest = Restaurant.getActive();
      if (!rest) {
        alert('Select a restaurant to edit.');
        return;
      }
      document.getElementById('restaurantId').value = rest.id;
      document.getElementById('restaurantName').value = rest.name || '';
      document.getElementById('restaurantAddress').value = rest.address || '';
      document.getElementById('restaurantPhone').value = rest.phone || '';
      document.getElementById('restaurantGst').value = rest.gstNumber || '';
      const logoEl = document.getElementById('logoPreview');
      if (rest.logo) {
        logoEl.src = rest.logo;
        logoEl.classList.remove('hidden');
        document.querySelector('.logo-placeholder')?.classList.add('hidden');
      } else {
        logoEl.src = '';
        logoEl.classList.add('hidden');
        document.querySelector('.logo-placeholder')?.classList.remove('hidden');
      }
      document.getElementById('modalRestaurantTitle').textContent = 'Edit Restaurant';
      openModal('modalRestaurant');
    });

    document.getElementById('formRestaurant')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const id = document.getElementById('restaurantId').value || 'restaurant_' + Date.now();
      const name = document.getElementById('restaurantName').value.trim();
      const address = document.getElementById('restaurantAddress').value.trim();
      const phone = document.getElementById('restaurantPhone').value.trim();
      const gstNumber = document.getElementById('restaurantGst').value.trim();
      const logo = document.getElementById('logoPreview').src && document.getElementById('logoPreview').src.indexOf('data:') === 0 ? document.getElementById('logoPreview').src : null;
      try {
        Restaurant.save({ id, name, address, phone, gstNumber, logo });
        renderRestaurantSelect();
        document.getElementById('restaurantSelect').value = id;
        Restaurant.setActive(id);
        updateBillNumberDisplay();
        renderCategoryFilters();
        renderMenuTiles();
        closeModal('modalRestaurant');
        showEmptyStates();
      } catch (err) {
        if (err.name === 'QuotaExceededError') alert('Storage full. Try a smaller logo or clear old data.');
        else alert('Failed to save.');
      }
    });

    const logoZone = document.getElementById('logoDropZone');
    const logoInput = document.getElementById('logoInput');
    if (logoZone && logoInput) {
      logoZone.addEventListener('click', () => logoInput.click());
      logoZone.addEventListener('dragover', (e) => { e.preventDefault(); logoZone.classList.add('dragover'); });
      logoZone.addEventListener('dragleave', () => logoZone.classList.remove('dragover'));
      logoZone.addEventListener('drop', (e) => {
        e.preventDefault();
        logoZone.classList.remove('dragover');
        const file = e.dataTransfer?.files?.[0];
        if (file && file.type.match(/^image\/(png|jpe?g)$/)) handleLogoFile(file);
      });
      logoInput.addEventListener('change', () => {
        const file = logoInput.files?.[0];
        if (file) handleLogoFile(file);
        logoInput.value = '';
      });
    }

    function handleLogoFile(file) {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const maxW = 200;
          const scale = Math.min(1, maxW / img.width);
          const w = Math.round(img.width * scale);
          const h = Math.round(img.height * scale);
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
          document.getElementById('logoPreview').src = dataUrl;
          document.getElementById('logoPreview').classList.remove('hidden');
          document.querySelector('.logo-placeholder')?.classList.add('hidden');
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    }

    document.getElementById('btnManageMenu')?.addEventListener('click', () => {
      if (!Restaurant.getActiveId()) {
        alert('Select a restaurant first.');
        return;
      }
      renderManageMenuList();
      openModal('modalManageMenu');
    });

    document.getElementById('btnDownloadMenu')?.addEventListener('click', () => {
      const rid = Restaurant.getActiveId();
      if (!rid) {
        alert('Select a restaurant first.');
        return;
      }
      const items = Menu.getItems(rid);
      if (!items.length) {
        alert('No menu items to download.');
        return;
      }
      const escapeCsv = (s) => {
        const str = String(s == null ? '' : s);
        if (/[",\r\n]/.test(str)) return '"' + str.replace(/"/g, '""') + '"';
        return str;
      };
      const header = 'Item Type,Item,Price';
      const rows = items.map((i) => [escapeCsv(i.category), escapeCsv(i.name), escapeCsv(i.price)].join(','));
      const csv = [header].concat(rows).join('\r\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const rest = Restaurant.getActive();
      const baseName = (rest && rest.name) ? rest.name.replace(/[^\w\s-]/g, '').replace(/\s+/g, '-') : 'menu';
      a.download = (baseName || 'menu') + '-menu.csv';
      a.click();
      URL.revokeObjectURL(url);
    });

    function renderManageMenuList() {
      const rid = Restaurant.getActiveId();
      if (!rid) return;
      const items = Menu.getItems(rid);
      const container = document.getElementById('manageMenuList');
      if (!container) return;
      container.innerHTML = '<table><thead><tr><th>Name</th><th>Category</th><th>Price</th><th></th></tr></thead><tbody>' +
        items.map((i) => '<tr><td>' + escapeHtml(i.name) + '</td><td>' + escapeHtml(i.category) + '</td><td>' + formatCurrency(i.price) + '</td><td>' +
          '<button type="button" class="btn btn-small btn-edit-item" data-id="' + escapeAttr(i.id) + '" aria-label="Edit item">Edit</button> ' +
          '<button type="button" class="btn btn-small btn-delete-item" data-id="' + escapeAttr(i.id) + '" aria-label="Delete item">Delete</button></td></tr>').join('') +
        '</tbody></table>';
      container.querySelectorAll('.btn-edit-item').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.id;
          const item = items.find((it) => it.id === id);
          if (!item) return;
          document.getElementById('menuItemId').value = item.id;
          document.getElementById('menuItemName').value = item.name;
          document.getElementById('menuItemPrice').value = item.price;
          document.getElementById('menuItemCategoryNew').value = '';
          const catSel = document.getElementById('menuItemCategory');
          const cats = Menu.getCategories(rid);
          catSel.innerHTML = cats.map((c) => '<option value="' + c + '"' + (c === item.category ? ' selected' : '') + '>' + c + '</option>').join('');
          closeModal('modalManageMenu');
          openModal('modalMenuItem');
        });
      });
      container.querySelectorAll('.btn-delete-item').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (!confirm('Delete this item?')) return;
          Menu.deleteItem(rid, btn.dataset.id);
          renderManageMenuList();
          renderCategoryFilters();
          renderMenuTiles();
        });
      });
      function escapeAttr(s) {
        const d = document.createElement('div');
        d.textContent = s;
        return d.innerHTML;
      }
    }

    document.getElementById('btnAddMenuItem')?.addEventListener('click', () => {
      document.getElementById('menuItemId').value = '';
      document.getElementById('menuItemName').value = '';
      document.getElementById('menuItemCategoryNew').value = '';
      document.getElementById('menuItemPrice').value = '';
      const catSel = document.getElementById('menuItemCategory');
      const cats = Menu.getCategories(Restaurant.getActiveId());
      catSel.innerHTML = cats.map((c) => '<option value="' + c + '">' + c + '</option>').join('');
      closeModal('modalManageMenu');
      openModal('modalMenuItem');
    });

    document.getElementById('formMenuItem')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const rid = Restaurant.getActiveId();
      if (!rid) return;
      const id = document.getElementById('menuItemId').value;
      const name = document.getElementById('menuItemName').value.trim();
      const newCat = document.getElementById('menuItemCategoryNew')?.value?.trim();
      const category = newCat || (document.getElementById('menuItemCategory').value || '').trim() || DEFAULT_CATEGORIES[0];
      const price = parseFloat(document.getElementById('menuItemPrice').value) || 0;
      if (id) {
        Menu.updateItem(rid, id, { name, category, price });
      } else {
        Menu.addItem(rid, { name, category, price });
      }
      renderCategoryFilters();
      renderMenuTiles();
      closeModal('modalMenuItem');
    });

    (function setupCsvBulkUpload() {
      const fileInput = document.getElementById('menuBulkUploadCsv');
      const panel = document.getElementById('csvImportPanel');
      const loader = document.getElementById('csvImportLoader');
      const statusText = document.getElementById('csvImportStatusText');
      const logEl = document.getElementById('csvImportLog');

      function showPanel(show) {
        if (!panel) return;
        if (show) panel.classList.remove('hidden');
        else panel.classList.add('hidden');
      }

      function showLoader(show) {
        if (loader) loader.style.display = show ? 'flex' : 'none';
      }

      function appendLog(message, type) {
        if (!logEl) return;
        const entry = document.createElement('div');
        entry.className = 'csv-import-log-entry' + (type ? ' ' + type : '');
        entry.textContent = message;
        logEl.appendChild(entry);
        logEl.scrollTop = logEl.scrollHeight;
      }

      function finishCsvImport(summary, input) {
        showLoader(false);
        if (statusText) statusText.textContent = summary;
        if (input) input.value = '';
        renderManageMenuList();
        renderCategoryFilters();
        renderMenuTiles();
      }

      if (!fileInput || !panel || !logEl) return;

      fileInput.addEventListener('change', function (e) {
        const rid = Restaurant.getActiveId();
        if (!rid) {
          alert('Select a restaurant first.');
          e.target.value = '';
          return;
        }
        const file = e.target.files?.[0];
        if (!file) return;

        showPanel(true);
        showLoader(true);
        if (statusText) statusText.textContent = 'Processing CSV…';
        logEl.innerHTML = '';
        appendLog('Reading file: ' + file.name, '');

        const reader = new FileReader();

        reader.onerror = function () {
          appendLog('Failed to read file: ' + (reader.error?.message || 'Unknown error'), 'error');
          finishCsvImport('Import failed.', e.target);
        };

        reader.onload = function () {
          const text = (reader.result || '').toString().trim();
          const lines = text.split(/\r?\n/).filter((l) => l.trim());

          if (lines.length < 2) {
            appendLog('CSV must have a header row and at least one data row.', 'error');
            finishCsvImport('Import failed.', e.target);
            return;
          }

          const parseRow = (line) => {
            const out = [];
            let cell = '';
            let inQuotes = false;
            for (let i = 0; i < line.length; i++) {
              const c = line[i];
              if (c === '"') inQuotes = !inQuotes;
              else if ((c === ',' && !inQuotes) || (c === '\t' && !inQuotes)) {
                out.push(cell.trim());
                cell = '';
              } else cell += c;
            }
            out.push(cell.trim());
            return out;
          };

          const headerRow = parseRow(lines[0]);
          const headerLower = headerRow.map((h) => (h || '').toLowerCase());
          const idxItemType = headerLower.findIndex((h) => h === 'item type' || h === 'itemtype');
          const idxItem = headerLower.findIndex((h) => h === 'item' || h === 'name');
          const idxPrice = headerLower.findIndex((h) => h === 'price');

          if (idxItem < 0 || idxPrice < 0) {
            appendLog('CSV must have "Item" and "Price" columns. Headers found: ' + headerRow.join(', '), 'error');
            finishCsvImport('Import failed.', e.target);
            return;
          }

          appendLog('Headers OK. Importing rows…', '');
          let added = 0;
          const BATCH = 15;

          function processBatch(start) {
            const end = Math.min(start + BATCH, lines.length);
            for (let r = start; r < end; r++) {
              const cells = parseRow(lines[r]);
              const itemType = idxItemType >= 0 ? (cells[idxItemType] || '').trim() : '';
              const item = (cells[idxItem] || '').trim();
              const priceStr = (cells[idxPrice] || '').trim().replace(/[₹,\s]/g, '');
              const price = parseFloat(priceStr);

              if (!item) {
                appendLog('Row ' + (r + 1) + ': missing item name', 'error');
                continue;
              }
              if (Number.isNaN(price) || price < 0) {
                appendLog('Row ' + (r + 1) + ': invalid price "' + (cells[idxPrice] || '') + '"', 'error');
                continue;
              }
              const category = itemType || DEFAULT_CATEGORIES[0];
              try {
                Menu.addItem(rid, { name: item, category, price });
                added++;
                appendLog('Row ' + (r + 1) + ': added "' + item + '" ₹' + price, 'success');
              } catch (err) {
                appendLog('Row ' + (r + 1) + ': ' + (err.message || 'failed to add'), 'error');
              }
            }

            if (end < lines.length) {
              requestAnimationFrame(() => processBatch(end));
            } else {
              const summary = 'Done. Imported ' + added + ' of ' + (lines.length - 1) + ' row(s).';
              finishCsvImport(summary, e.target);
            }
          }

          processBatch(1);
        };

        reader.readAsText(file, 'UTF-8');
      });
    })();

    window.POS = {
      onCartChange() {
        renderCart();
        Receipt.scheduleRefresh(true);
      },
    };

    bindCartEvents();
    bindBillingInputs();
    setupKeyboardShortcuts();

    function setupMobileTabs() {
      const tabbar = document.getElementById('posTabbar');
      const main = document.getElementById('mainContent');
      const MOBILE_BREAK = 768;
      const isMobile = () => window.innerWidth < MOBILE_BREAK;

      function setActivePanel(panelId) {
        document.querySelectorAll('.pos-panel').forEach((p) => p.classList.remove('panel-active'));
        document.querySelectorAll('.pos-tabbar-btn').forEach((b) => {
          b.classList.remove('active');
          b.setAttribute('aria-selected', 'false');
        });
        const panel = document.getElementById('panel' + (panelId === 'menu' ? 'Menu' : panelId === 'order' ? 'Order' : 'Receipt'));
        const tab = document.getElementById('tab' + (panelId === 'menu' ? 'Menu' : panelId === 'order' ? 'Order' : 'Receipt'));
        if (panel) panel.classList.add('panel-active');
        if (tab) {
          tab.classList.add('active');
          tab.setAttribute('aria-selected', 'true');
        }
      }

      function syncToViewport() {
        if (isMobile()) {
          if (tabbar) {
            tabbar.removeAttribute('hidden');
            tabbar.setAttribute('aria-hidden', 'false');
          }
          if (main) main.classList.add('has-tabbar');
          if (!document.querySelector('.pos-panel.panel-active')) setActivePanel('order');
        } else {
          if (tabbar) {
            tabbar.setAttribute('hidden', '');
            tabbar.setAttribute('aria-hidden', 'true');
          }
          if (main) main.classList.remove('has-tabbar');
          document.querySelectorAll('.pos-panel').forEach((p) => p.classList.add('panel-active'));
          document.querySelectorAll('.pos-tabbar-btn').forEach((b) => {
            b.classList.remove('active');
            b.setAttribute('aria-selected', 'false');
          });
        }
      }

      tabbar?.querySelectorAll('.pos-tabbar-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (!isMobile()) return;
          const panelId = btn.dataset.panel;
          if (panelId) setActivePanel(panelId);
        });
      });

      window.addEventListener('resize', syncToViewport);
      syncToViewport();
      if (typeof window.POS !== 'undefined') window.POS.syncMobileTabs = syncToViewport;
    }
    setupMobileTabs();

    (function setupSidebar() {
      const SIDEBAR_DESKTOP_BREAK = 1024;
      const layout = document.getElementById('appLayout');
      const toggleBtn = document.getElementById('sidebarToggle');
      const openBtn = document.getElementById('sidebarOpenBtn');
      const overlay = document.getElementById('sidebarOverlay');
      if (!layout) return;
      function isDesktop() { return window.innerWidth >= SIDEBAR_DESKTOP_BREAK; }
      toggleBtn?.addEventListener('click', () => {
        if (isDesktop()) layout.classList.toggle('sidebar-collapsed');
        else layout.classList.remove('sidebar-open');
      });
      openBtn?.addEventListener('click', () => layout.classList.add('sidebar-open'));
      overlay?.addEventListener('click', () => layout.classList.remove('sidebar-open'));
    })();

    document.getElementById('btnNewBill')?.addEventListener('click', () => {
      Cart.clear();
      Billing.reset();
      updateBillNumberDisplay();
      renderCart();
      renderReceipt();
    });

    document.getElementById('btnSaveBill')?.addEventListener('click', () => {
      const rest = Restaurant.getActive();
      if (!rest) {
        alert('Select a restaurant first.');
        return;
      }
      const items = Cart.getItems();
      if (items.length === 0) {
        alert('Cart is empty.');
        return;
      }
      const f = Billing.getFields();
      const subtotal = Cart.getSubtotal();
      const calc = Billing.compute(subtotal);
      const billNumber = f.billNumberOverride || String(Bills.getNextBillNumber(rest.id));
      let dateIso = new Date().toISOString();
      if (f.billDate) {
        const t = f.billTime || '00:00:00';
        const d = new Date(f.billDate + 'T' + t);
        if (!isNaN(d.getTime())) dateIso = d.toISOString();
      }
      const bill = {
        billVersion: BILL_VERSION,
        billNumber,
        restaurantId: rest.id,
        restaurantName: rest.name,
        date: dateIso,
        tableNumber: f.tableNumber,
        kotNumber: f.kotNumber || billNumber,
        waiterName: f.waiterName,
        phone: f.phone,
        paymentMode: f.paymentMode,
        items: items.map((i) => ({ name: i.name, quantity: i.quantity, price: i.price, total: i.price * i.quantity })),
        subtotal: calc.subtotal,
        discount: calc.discountAmount,
        discountType: f.discountType,
        discountValue: f.discountValue,
        cgstPercent: calc.cgstPercent,
        sgstPercent: calc.sgstPercent,
        cgstAmount: calc.cgstAmount,
        sgstAmount: calc.sgstAmount,
        serviceCharge: calc.serviceCharge,
        grandTotal: calc.grandTotal,
        createdAt: new Date().toISOString(),
        source: 'pos',
      };
      try {
        Bills.saveBill(bill);
        updateBillNumberDisplay();
        Cart.clear();
        Billing.reset();
        renderCart();
        renderReceipt();
      } catch (err) {
        if (err.name === 'QuotaExceededError') alert('Storage full. Export old bills or clear data.');
        else alert('Failed to save bill.');
      }
    });

    document.getElementById('btnClearBill')?.addEventListener('click', () => {
      Cart.clear();
      Billing.reset();
      renderCart();
      renderReceipt();
    });

    document.getElementById('btnRepeatLastOrder')?.addEventListener('click', () => {
      const rest = Restaurant.getActive();
      if (!rest) {
        alert('Select a restaurant first.');
        return;
      }
      const last = Bills.getLastBill(rest.id);
      if (!last || !last.items || last.items.length === 0) {
        alert('No previous bill to repeat.');
        return;
      }
      last.items.forEach((i) => {
        const menuItems = Menu.getItems(rest.id);
        const match = menuItems.find((m) => m.name === i.name);
        const id = match ? match.id : 'item_' + Date.now() + '_' + Math.random().toString(36).slice(2);
        for (let q = 0; q < (i.quantity || 1); q++) Cart.addItem(id, i.name, i.price);
      });
      Billing.setFields({ tableNumber: last.tableNumber, waiterName: last.waiterName, paymentMode: last.paymentMode });
      document.getElementById('tableNumber').value = last.tableNumber || '';
      document.getElementById('waiterName').value = last.waiterName || '';
      document.getElementById('paymentMode').value = last.paymentMode || 'Cash';
      renderCart();
      Receipt.scheduleRefresh(true);
    });

    document.getElementById('receiptTemplate')?.addEventListener('change', (e) => {
      Receipt.setTemplate(e.target.value);
    });

    document.getElementById('btnGeneratePdf')?.addEventListener('click', function () {
      const el = document.getElementById('receiptPreview');
      if (!el || typeof html2pdf === 'undefined') return;
      const rest = Restaurant.getActive();
      const billNum = rest ? Bills.getNextBillNumber(rest.id) : '1';
      const dateStr = new Date().toISOString().slice(0, 10);
      const name = rest ? sanitizeFilename(rest.name) : 'Receipt';
      const filename = 'Receipt_' + name + '_' + billNum + '_' + dateStr + '.pdf';
      html2pdf().from(el).save(filename);
    });

    document.getElementById('btnPrintReceipt')?.addEventListener('click', function () {
      window.print();
    });

    document.getElementById('btnPreviousBills')?.addEventListener('click', showPreviousBillsPage);

    document.getElementById('previousBillsSearchInput')?.addEventListener('input', () => {
      renderPreviousBillsPage();
    });

    function getPreviousBillsFilteredList() {
      const query = document.getElementById('previousBillsSearchInput')?.value?.trim() || '';
      return query ? Bills.searchByBillNumber(query) : Bills.getAll();
    }

    function escapeAttr(s) {
      const t = String(s == null ? '' : s);
      return t.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function buildBillDetailsHTML(bill) {
      const createdLabel = bill.createdAt ? formatDateTime(bill.createdAt) : (bill.date ? formatDateTime(bill.date) : '—');
      const sourceLabel = bill.source === 'bulk-generator' ? 'Bulk Bills Generator' : bill.source === 'pos' ? 'POS' : bill.source === 'bulk-preview' ? 'Preview (not saved)' : (bill.source || '—');
      const rows = (bill.items || []).map((i) => {
        const copyText = (i.name || '') + '\t' + (i.quantity ?? '') + '\t' + formatCurrency(i.price) + '\t' + formatCurrency(i.total);
        return '<tr><td>' + escapeHtml(i.name) + '</td><td>' + i.quantity + '</td><td>' + formatCurrency(i.price) + '</td><td>' + formatCurrency(i.total) + '</td><td class="previous-bills-copy-cell"><button type="button" class="btn btn-small btn-copy-line" data-copy="' + escapeAttr(copyText) + '" aria-label="Copy line">Copy</button></td></tr>';
      }).join('');
      return '<table class="previous-bills-bill-details-table"><tr><th>Field</th><th>Value</th></tr>' +
        '<tr><td>Table</td><td>' + escapeHtml(bill.tableNumber || '—') + '</td></tr>' +
        '<tr><td>Waiter</td><td>' + escapeHtml(bill.waiterName || '—') + '</td></tr>' +
        '<tr><td>Phone</td><td>' + escapeHtml(bill.phone != null ? bill.phone : '—') + '</td></tr>' +
        '<tr><td>Payment</td><td>' + escapeHtml(bill.paymentMode || '—') + '</td></tr>' +
        '<tr><td>Subtotal</td><td>' + formatCurrency(bill.subtotal) + '</td></tr>' +
        '<tr><td>Discount</td><td>' + formatCurrency(bill.discount != null ? bill.discount : 0) + '</td></tr>' +
        '<tr><td>CGST</td><td>' + formatCurrency(bill.cgstAmount != null ? bill.cgstAmount : 0) + '</td></tr>' +
        '<tr><td>SGST</td><td>' + formatCurrency(bill.sgstAmount != null ? bill.sgstAmount : 0) + '</td></tr>' +
        '<tr><td>Service charge</td><td>' + formatCurrency(bill.serviceCharge != null ? bill.serviceCharge : 0) + '</td></tr>' +
        '<tr><td>Grand total</td><td><strong>' + formatCurrency(bill.grandTotal) + '</strong></td></tr>' +
        '<tr><td>Created</td><td>' + escapeHtml(createdLabel) + '</td></tr>' +
        '<tr><td>Source</td><td>' + escapeHtml(sourceLabel) + '</td></tr>' +
        '</table>' +
        '<h4 class="previous-bills-bill-items-title">Items</h4>' +
        '<table class="previous-bills-bill-details-table"><thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Total</th><th></th></tr></thead><tbody>' + rows + '</tbody></table>' +
        '<div class="previous-bills-bill-actions">' +
        '<button type="button" class="btn btn-small btn-view-bill" data-bill-id="' + escapeHtml(String(bill.id || bill.billNumber)) + '" aria-label="View bill">View</button>' +
        '<button type="button" class="btn btn-small btn-reload-bill" data-bill-id="' + escapeHtml(String(bill.id || bill.billNumber)) + '" aria-label="Reload into cart">Reload</button>' +
        '<button type="button" class="btn btn-small btn-reprint-bill" data-bill-id="' + escapeHtml(String(bill.id || bill.billNumber)) + '" aria-label="Reprint">Reprint</button>' +
        '</div>';
    }

    function renderPreviousBillsPage() {
      const container = document.getElementById('previousBillsContent');
      if (!container) return;
      const allBills = getPreviousBillsFilteredList();
      const sessions = BulkSessions.getAll();
      const billsBySession = {};
      const otherBills = [];
      allBills.forEach((b) => {
        const sid = b.bulkSessionId;
        if (sid) {
          if (!billsBySession[sid]) billsBySession[sid] = [];
          billsBySession[sid].push(b);
        } else {
          otherBills.push(b);
        }
      });
      const sortByDate = (a, b) => {
        const ta = (a.date && new Date(a.date).getTime()) || 0;
        const tb = (b.date && new Date(b.date).getTime()) || 0;
        return tb - ta;
      };
      Object.keys(billsBySession).forEach((sid) => billsBySession[sid].sort(sortByDate));
      otherBills.sort(sortByDate);

      let html = '';
      sessions.forEach((s) => {
        const sessionBills = billsBySession[s.id] || [];
        if (sessionBills.length === 0) return;
        const dateStr = s.createdAt ? new Date(s.createdAt).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : '—';
        const sessionIdEsc = escapeHtml(s.id);
        html += '<div class="previous-bills-session" data-session-id="' + sessionIdEsc + '" aria-expanded="false">' +
          '<button type="button" class="previous-bills-session-header" aria-expanded="false">' +
          '<span class="previous-bills-session-chevron" aria-hidden="true">›</span>' +
          '<span class="previous-bills-session-meta">' + escapeHtml(dateStr) + ' · ' + sessionBills.length + ' bill(s) · ' + formatCurrency(s.totalRevenue || 0) + '</span>' +
          '<code class="previous-bills-session-id">' + sessionIdEsc + '</code>' +
          '</button>' +
          '<div class="previous-bills-session-body">' +
          '<div class="previous-bills-session-bills">';
        sessionBills.forEach((b) => {
          const billId = (b.id || b.billNumber);
          const dateStrBill = b.date ? formatDateTime(b.date) : '—';
          html += '<div class="previous-bills-bill" data-bill-id="' + escapeHtml(String(billId)) + '" aria-expanded="false">' +
            '<button type="button" class="previous-bills-bill-header" aria-expanded="false">' +
            '<span class="previous-bills-bill-chevron" aria-hidden="true">›</span>' +
            '<span>#' + escapeHtml(String(b.billNumber)) + ' ' + escapeHtml(b.restaurantName || '') + ' | ' + escapeHtml(dateStrBill) + ' | ' + formatCurrency(b.grandTotal) + '</span>' +
            '</button>' +
            '<div class="previous-bills-bill-body">' + buildBillDetailsHTML(b) + '</div>' +
            '</div>';
        });
        html += '</div></div></div>';
      });

      if (otherBills.length > 0) {
        html += '<h3 class="previous-bills-other-header">Other bills (no session)</h3>';
        html += '<div class="previous-bills-session" data-session-id="other" aria-expanded="false">' +
          '<button type="button" class="previous-bills-session-header" aria-expanded="false">' +
          '<span class="previous-bills-session-chevron" aria-hidden="true">›</span>' +
          '<span class="previous-bills-session-meta">' + otherBills.length + ' bill(s) · ' + formatCurrency(otherBills.reduce((s, b) => s + b.grandTotal, 0)) + '</span>' +
          '<code class="previous-bills-session-id">—</code>' +
          '</button>' +
          '<div class="previous-bills-session-body">' +
          '<div class="previous-bills-session-bills">';
        otherBills.forEach((b) => {
          const billId = (b.id || b.billNumber);
          const dateStrBill = b.date ? formatDateTime(b.date) : '—';
          html += '<div class="previous-bills-bill" data-bill-id="' + escapeHtml(String(billId)) + '" aria-expanded="false">' +
            '<button type="button" class="previous-bills-bill-header" aria-expanded="false">' +
            '<span class="previous-bills-bill-chevron" aria-hidden="true">›</span>' +
            '<span>#' + escapeHtml(String(b.billNumber)) + ' ' + escapeHtml(b.restaurantName || '') + ' | ' + escapeHtml(dateStrBill) + ' | ' + formatCurrency(b.grandTotal) + '</span>' +
            '</button>' +
            '<div class="previous-bills-bill-body">' + buildBillDetailsHTML(b) + '</div>' +
            '</div>';
        });
        html += '</div></div></div>';
      }

      if (!html && allBills.length === 0) {
        html = '<p class="previous-bills-empty">No bills found. Use the search to filter by bill number.</p>';
      } else if (!html) {
        html = '<p class="previous-bills-empty">No bills match the search.</p>';
      }

      container.innerHTML = html;

      container.querySelectorAll('.previous-bills-session-header').forEach((btn) => {
        btn.addEventListener('click', () => {
          const session = btn.closest('.previous-bills-session');
          const expanded = session.classList.toggle('expanded');
          btn.setAttribute('aria-expanded', expanded);
        });
      });

      container.querySelectorAll('.previous-bills-bill-header').forEach((btn) => {
        btn.addEventListener('click', () => {
          const billRow = btn.closest('.previous-bills-bill');
          const expanded = billRow.classList.toggle('expanded');
          btn.setAttribute('aria-expanded', expanded);
        });
      });

      container.querySelectorAll('.btn-copy-line').forEach((btn) => {
        btn.addEventListener('click', () => {
          const text = btn.getAttribute('data-copy') || '';
          if (!text) return;
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(() => {
              const label = btn.getAttribute('aria-label') || 'Copy';
              btn.textContent = 'Copied';
              btn.setAttribute('aria-label', 'Copied');
              setTimeout(() => { btn.textContent = 'Copy'; btn.setAttribute('aria-label', 'Copy line'); }, 1500);
            }).catch(() => {});
          } else {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.setAttribute('readonly', '');
            ta.style.position = 'absolute';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.select();
            try { document.execCommand('copy'); } catch (e) {}
            document.body.removeChild(ta);
            btn.textContent = 'Copied';
            setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
          }
        });
      });

      container.querySelectorAll('.btn-view-bill').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-bill-id');
          const bill = Bills.getBill(id);
          if (!bill) return;
          const content = document.getElementById('viewBillContent');
          if (!content) return;
          const createdLabel = bill.createdAt ? formatDateTime(bill.createdAt) : (bill.date ? formatDateTime(bill.date) : '—');
          const sourceLabel = bill.source === 'bulk-generator' ? 'Bulk Bills Generator' : bill.source === 'pos' ? 'POS' : bill.source === 'bulk-preview' ? 'Preview (not saved)' : (bill.source || '—');
          content.innerHTML = '<p><strong>Bill #' + bill.billNumber + '</strong> | ' + (bill.restaurantName || '') + ' | ' + formatDateTime(bill.date) + '</p>' +
            '<p>Table: ' + (bill.tableNumber || '') + ' | Waiter: ' + (bill.waiterName || '') + (bill.phone ? ' | Ph: ' + escapeHtml(bill.phone) : '') + ' | Payment: ' + (bill.paymentMode || '') + '</p>' +
            '<table class="cart-table"><thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Total</th></tr></thead><tbody>' +
            (bill.items || []).map((i) => '<tr><td>' + escapeHtml(i.name) + '</td><td>' + i.quantity + '</td><td>' + formatCurrency(i.price) + '</td><td>' + formatCurrency(i.total) + '</td></tr>').join('') +
            '</tbody></table><p>Grand Total: ' + formatCurrency(bill.grandTotal) + '</p>' +
            '<div class="bill-history"><h4 class="bill-history-title">History</h4><p class="bill-history-row">Created: ' + createdLabel + '</p><p class="bill-history-row">Source: ' + escapeHtml(sourceLabel) + '</p></div>';
          content.dataset.billId = bill.id || bill.billNumber;
          openModal('modalViewBill');
        });
      });

      container.querySelectorAll('.btn-reload-bill').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-bill-id');
          const bill = Bills.getBill(id);
          if (!bill) return;
          Cart.clear();
          (bill.items || []).forEach((i) => {
            for (let q = 0; q < (i.quantity || 1); q++) Cart.addItem('item_' + i.name + '_' + Math.random().toString(36).slice(2), i.name, i.price);
          });
          const billDate = bill.date ? new Date(bill.date) : null;
          const dateStr = billDate && !isNaN(billDate.getTime()) ? billDate.toISOString().slice(0, 10) : '';
          const timeStr = billDate && !isNaN(billDate.getTime()) ? billDate.toTimeString().slice(0, 8) : '';
          Billing.setFields({
            billDate: dateStr,
            billTime: timeStr,
            billNumberOverride: bill.billNumber != null ? String(bill.billNumber) : '',
            tableNumber: bill.tableNumber,
            kotNumber: bill.kotNumber != null ? bill.kotNumber : '',
            waiterName: bill.waiterName,
            phone: bill.phone != null ? bill.phone : '',
            paymentMode: bill.paymentMode,
            discountValue: bill.discountValue,
            discountType: bill.discountType || 'amount',
            cgstPercent: bill.cgstPercent,
            sgstPercent: bill.sgstPercent,
            serviceCharge: bill.serviceCharge,
          });
          document.getElementById('tableNumber').value = bill.tableNumber || '';
          document.getElementById('waiterName').value = bill.waiterName || '';
          document.getElementById('orderPhone').value = bill.phone != null ? bill.phone : '';
          document.getElementById('paymentMode').value = bill.paymentMode || 'Cash';
          document.getElementById('discountValue').value = bill.discountValue ?? '';
          document.getElementById('discountType').value = bill.discountType || 'amount';
          document.getElementById('cgstPercent').value = bill.cgstPercent ?? '';
          document.getElementById('sgstPercent').value = bill.sgstPercent ?? '';
          document.getElementById('serviceCharge').value = bill.serviceCharge ?? '';
          showPosView();
          renderCart();
          Receipt.scheduleRefresh(true);
        });
      });

      container.querySelectorAll('.btn-reprint-bill').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-bill-id');
          const bill = Bills.getBill(id);
          if (!bill) return;
          const prev = document.getElementById('receiptPreview');
          const origHtml = prev.innerHTML;
          const origClass = prev.className;
          prev.className = isCustomTemplateId(currentReceiptTemplate) ? 'receipt-preview receipt-recreated-wrap' : 'receipt-preview receipt-' + currentReceiptTemplate;
          prev.innerHTML = buildReceiptHTMLFromSavedBill(bill);
          if (typeof html2pdf !== 'undefined') {
            html2pdf().from(prev).save('Receipt_' + (bill.billNumber || '') + '.pdf').then(() => {
              prev.innerHTML = origHtml;
              prev.className = origClass;
              renderReceipt();
            });
          } else {
            window.print();
            prev.innerHTML = origHtml;
            prev.className = origClass;
            renderReceipt();
          }
        });
      });
    }

    document.getElementById('btnPreviousBillsExportJson')?.addEventListener('click', () => {
      const list = getPreviousBillsFilteredList();
      Bills.exportBillsAsJSON(list);
    });

    document.getElementById('btnPreviousBillsExportCsv')?.addEventListener('click', () => {
      const list = getPreviousBillsFilteredList();
      Bills.exportBillsAsCSV(list);
    });

    function showSettingsPage() {
      const main = document.getElementById('mainContent');
      const settingsPage = document.getElementById('settingsPage');
      const tabbar = document.getElementById('posTabbar');
      const settingsBtn = document.getElementById('btnShowSettingsPage');
      if (main) main.classList.add('hidden');
      if (settingsPage) settingsPage.classList.remove('hidden');
      if (tabbar) { tabbar.setAttribute('hidden', ''); tabbar.setAttribute('aria-hidden', 'true'); }
      if (settingsBtn) settingsBtn.classList.add('active');
      document.getElementById('settingsDefaultTemplate').value = currentReceiptTemplate;
      updateStorageUsageDisplay();
      renderManageTemplatesList();
      document.getElementById('appLayout')?.classList.remove('sidebar-open');
    }

    function showPosView() {
      const main = document.getElementById('mainContent');
      const settingsPage = document.getElementById('settingsPage');
      const previousBillsPage = document.getElementById('previousBillsPage');
      const settingsBtn = document.getElementById('btnShowSettingsPage');
      if (main) main.classList.remove('hidden');
      if (settingsPage) settingsPage.classList.add('hidden');
      if (previousBillsPage) previousBillsPage.classList.add('hidden');
      if (settingsBtn) settingsBtn.classList.remove('active');
      if (typeof window.POS !== 'undefined' && window.POS.syncMobileTabs) window.POS.syncMobileTabs();
    }

    function showPreviousBillsPage() {
      const main = document.getElementById('mainContent');
      const settingsPage = document.getElementById('settingsPage');
      const previousBillsPage = document.getElementById('previousBillsPage');
      const tabbar = document.getElementById('posTabbar');
      const settingsBtn = document.getElementById('btnShowSettingsPage');
      if (main) main.classList.add('hidden');
      if (settingsPage) settingsPage.classList.add('hidden');
      if (previousBillsPage) previousBillsPage.classList.remove('hidden');
      if (tabbar) { tabbar.setAttribute('hidden', ''); tabbar.setAttribute('aria-hidden', 'true'); }
      if (settingsBtn) settingsBtn.classList.remove('active');
      document.getElementById('appLayout')?.classList.remove('sidebar-open');
      renderPreviousBillsPage();
    }

    document.getElementById('btnShowSettingsPage')?.addEventListener('click', showSettingsPage);
    document.getElementById('btnBackToPos')?.addEventListener('click', showPosView);
    document.getElementById('btnBackToPosFromBills')?.addEventListener('click', showPosView);

    (function setupBulkBillsModal() {
      const modal = document.getElementById('modalBulkBills');
      const restaurantSelect = document.getElementById('bulkRestaurantSelect');
      const distMode = document.getElementById('bulkDistMode');
      const presetSelect = document.getElementById('bulkPresetSelect');
      const summaryEl = document.getElementById('bulkBillsSummary');
      const loaderEl = document.getElementById('bulkBillsLoader');

      function getWeightInputs(containerId) {
        const c = document.getElementById(containerId);
        if (!c) return [];
        return Array.from(c.querySelectorAll('input')).map((i) => i.value.trim());
      }
      function setWeightInputs(containerId, values) {
        const c = document.getElementById(containerId);
        if (!c) return;
        c.querySelectorAll('input').forEach((input, i) => {
          input.value = values[i] != null ? values[i] : '';
        });
      }
      function getBucketInputs(containerId) {
        const c = document.getElementById(containerId);
        if (!c) return [];
        return Array.from(c.querySelectorAll('input')).map((i) => i.value.trim());
      }
      function setBucketInputs(containerId, values) {
        const c = document.getElementById(containerId);
        if (!c) return;
        c.querySelectorAll('input').forEach((input, i) => {
          input.value = values[i] != null ? values[i] : '';
        });
      }

      function syncDistModeUI() {
        const mode = distMode?.value || 'weights';
        const showWeights = mode !== 'buckets';
        const showBuckets = mode === 'buckets';
        document.getElementById('bulkDateWeights')?.classList.toggle('hidden', !showWeights);
        document.getElementById('bulkTimeWeights')?.classList.toggle('hidden', !showWeights);
        document.getElementById('bulkPriceWeights')?.classList.toggle('hidden', !showWeights);
        document.getElementById('bulkDateBuckets')?.classList.toggle('hidden', !showBuckets);
        document.getElementById('bulkTimeBuckets')?.classList.toggle('hidden', !showBuckets);
        document.getElementById('bulkPriceBuckets')?.classList.toggle('hidden', !showBuckets);
        document.getElementById('bulkDistPresetRow')?.classList.toggle('hidden', mode !== 'preset');
      }

      function populateRestaurantSelect() {
        if (!restaurantSelect) return;
        const list = Restaurant.getAll();
        restaurantSelect.innerHTML = '<option value="">-- Select restaurant --</option>' +
          list.map((r) => '<option value="' + r.id + '">' + (r.name || r.id) + '</option>').join('');
      }

      function populatePresetSelect() {
        if (!presetSelect) return;
        const list = BulkBillsPresets.getAll();
        presetSelect.innerHTML = '<option value="">-- Select preset --</option>' +
          list.map((p) => '<option value="' + p.id + '"' + (p.builtIn ? ' data-builtin="true"' : '') + '>' + (p.name || p.id) + '</option>').join('');
      }

      function setDefaultDates() {
        const to = new Date();
        const from = new Date(to);
        from.setMonth(from.getMonth() - 1);
        const elFrom = document.getElementById('bulkDateFrom');
        const elTo = document.getElementById('bulkDateTo');
        if (elFrom && !elFrom.value) elFrom.value = from.toISOString().slice(0, 10);
        if (elTo && !elTo.value) elTo.value = to.toISOString().slice(0, 10);
      }

      /** Normalize date string to YYYY-MM-DD. Accepts YYYY-MM-DD, DD/MM/YYYY, D/M/YYYY, or any format Date() can parse. Returns '' if invalid. */
      function normalizeDateToISO(str) {
        if (str == null || typeof str !== 'string') return '';
        const s = str.trim();
        if (!s) return '';
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
        const parts = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
        if (parts) {
          const a = parseInt(parts[1], 10);
          const b = parseInt(parts[2], 10);
          const year = parseInt(parts[3], 10);
          let day, month;
          if (a <= 31 && b <= 12) {
            day = a;
            month = b - 1;
            const d = new Date(year, month, day);
            if (d.getFullYear() === year && d.getMonth() === month && d.getDate() === day) return d.toISOString().slice(0, 10);
          }
          if (b <= 31 && a <= 12) {
            day = b;
            month = a - 1;
            const d = new Date(year, month, day);
            if (d.getFullYear() === year && d.getMonth() === month && d.getDate() === day) return d.toISOString().slice(0, 10);
          }
        }
        const d = new Date(s);
        return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : '';
      }

      /** Parse pasted CSV: first line = header, rest = rows. Returns { headers: string[], rows: string[][] } or null. */
      function parseBulkCsv(text) {
        const t = String(text).trim();
        if (!t) return null;
        const lines = t.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        if (lines.length < 2) return null;
        const headers = lines[0].split(',').map((h) => h.trim().toLowerCase().replace(/\s+/g, '').replace(/^\uFEFF/, ''));
        const rows = [];
        for (let i = 1; i < lines.length; i++) {
          const vals = lines[i].split(',').map((v) => v.trim());
          if (vals.some((v) => v.length > 0)) rows.push(vals);
        }
        return rows.length ? { headers, rows } : null;
      }

      /** Map CSV row to config overrides. Supports "date" (exact day) or dateFrom/dateTo. */
      function csvRowToOverrides(headers, row) {
        const keyMap = {
          date: 'date',
          datefrom: 'dateFrom',
          dateto: 'dateTo',
          billscount: 'billsCount',
          count: 'billsCount',
          timefrom: 'timeFrom',
          timeto: 'timeTo',
          pricemin: 'priceMin',
          pricemax: 'priceMax',
        };
        const overrides = {};
        headers.forEach((h, i) => {
          const key = keyMap[h] || h;
          const raw = row[i] != null ? String(row[i]).trim() : '';
          if (raw === '') return;
          if (key === 'date') {
            overrides.dateFrom = raw;
            overrides.dateTo = raw;
          } else if (key === 'billsCount' || key === 'count') {
            overrides.billsCount = raw;
          } else if (key === 'priceMin' || key === 'priceMax') {
            overrides[key] = parseFloat(raw);
          } else {
            overrides[key] = raw;
          }
        });
        return overrides;
      }

      function getConfigFromForm(overrides) {
        const rid = restaurantSelect?.value?.trim();
        const rest = rid ? Restaurant.getAll().find((r) => r.id === rid) : null;
        const count = document.getElementById('bulkBillsCount')?.value;
        const dateFrom = document.getElementById('bulkDateFrom')?.value;
        const dateTo = document.getElementById('bulkDateTo')?.value;
        const timeFrom = document.getElementById('bulkTimeFrom')?.value || '09:00';
        const timeTo = document.getElementById('bulkTimeTo')?.value || '22:00';
        const priceMin = parseFloat(document.getElementById('bulkPriceMin')?.value) || 0;
        const priceMax = parseFloat(document.getElementById('bulkPriceMax')?.value) || 0;
        const mode = distMode?.value || 'weights';
        const waiterNames = (document.getElementById('bulkWaiterNames')?.value || '').split(',').map((s) => s.trim()).filter(Boolean);
        const tableNumbers = (document.getElementById('bulkTableNumbers')?.value || '').split(',').map((s) => s.trim()).filter(Boolean);
        const minItems = document.getElementById('bulkMinItems')?.value;
        const maxItems = document.getElementById('bulkMaxItems')?.value;
        const cgstPercent = (() => {
          const raw = document.getElementById('bulkCgstPercent')?.value;
          const n = parseFloat(raw);
          return isNaN(n) ? 9 : n;
        })();
        const sgstPercent = (() => {
          const raw = document.getElementById('bulkSgstPercent')?.value;
          const n = parseFloat(raw);
          return isNaN(n) ? 9 : n;
        })();

        let distributionMode = 'weights';
        let dateBuckets = null;
        let timeBuckets = null;
        let priceBuckets = null;
        let dateWeights = [1, 1, 1];
        let timeWeights = [1, 1, 1];
        let priceWeights = [1, 1, 1];

        if (mode === 'buckets') {
          distributionMode = 'buckets';
          dateBuckets = getBucketInputs('bulkDateBuckets').map((v) => parseInt(v, 10) || 0);
          timeBuckets = getBucketInputs('bulkTimeBuckets').map((v) => parseInt(v, 10) || 0);
          priceBuckets = getBucketInputs('bulkPriceBuckets').map((v) => parseInt(v, 10) || 0);
        } else {
          dateWeights = getWeightInputs('bulkDateWeights').map((v) => parseFloat(v) || 1);
          timeWeights = getWeightInputs('bulkTimeWeights').map((v) => parseFloat(v) || 1);
          priceWeights = getWeightInputs('bulkPriceWeights').map((v) => parseFloat(v) || 1);
        }

        const config = {
          restaurantId: rid,
          restaurantName: rest?.name || '',
          billsCount: count,
          dateFrom,
          dateTo,
          timeFrom,
          timeTo,
          priceMin,
          priceMax,
          distributionMode,
          dateBuckets,
          timeBuckets,
          priceBuckets,
          dateWeights,
          timeWeights,
          priceWeights,
          taxFields: { discountValue: 0, discountType: 'amount', cgstPercent, sgstPercent, serviceCharge: 0 },
          tableNumbers: tableNumbers.length ? tableNumbers : undefined,
          waiterNames: waiterNames.length ? waiterNames : undefined,
          paymentModes: ['Cash', 'Card', 'UPI'],
          minItemsPerBill: minItems,
          maxItemsPerBill: maxItems,
        };
        if (overrides && typeof overrides === 'object') {
          Object.keys(overrides).forEach((k) => {
            if (config[k] !== undefined) config[k] = overrides[k];
          });
        }
        config.dateFrom = normalizeDateToISO(config.dateFrom);
        config.dateTo = normalizeDateToISO(config.dateTo);
        return config;
      }

      function showSummary(text, isError) {
        if (!summaryEl) return;
        summaryEl.textContent = text;
        summaryEl.classList.toggle('error', !!isError);
        summaryEl.classList.remove('hidden');
      }

      function renderBulkSessions() {
        const container = document.getElementById('bulkSessionsList');
        if (!container) return;
        const sessions = BulkSessions.getAll().slice(0, 10);
        if (!sessions.length) {
          container.innerHTML = '';
          container.classList.add('hidden');
          return;
        }
        container.classList.remove('hidden');
        container.innerHTML = '<h4 class="bulk-sessions-label">Recent sessions</h4><ul class="bulk-sessions-list">' +
          sessions.map((s) => {
            const dateStr = s.createdAt ? new Date(s.createdAt).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : '—';
            return '<li class="bulk-session-item"><span class="bulk-session-meta">' + escapeHtml(dateStr) + ' · ' + (s.billCount || 0) + ' bills</span><span class="bulk-session-revenue">' + formatCurrency(s.totalRevenue || 0) + '</span><code class="bulk-session-id">' + escapeHtml(s.id) + '</code></li>';
          }).join('') +
          '</ul>';
      }

      document.getElementById('btnBulkBillsGenerator')?.addEventListener('click', () => {
        populateRestaurantSelect();
        setDefaultDates();
        populatePresetSelect();
        syncDistModeUI();
        if (summaryEl) summaryEl.classList.add('hidden');
        if (loaderEl) loaderEl.classList.add('hidden');
        if (liveViewEl) liveViewEl.classList.add('hidden');
        renderBulkSessions();
        openModal('modalBulkBills');
      });

      distMode?.addEventListener('change', syncDistModeUI);

      document.getElementById('bulkSpreadEvenly')?.addEventListener('click', () => {
        const total = parseInt(document.getElementById('bulkBillsCount')?.value, 10) || 50;
        const each = Math.floor(total / 3);
        const remainder = total - each * 3;
        setWeightInputs('bulkDateWeights', ['1', '1', '1']);
        setWeightInputs('bulkTimeWeights', ['1', '1', '1']);
        setWeightInputs('bulkPriceWeights', ['1', '1', '1']);
        setBucketInputs('bulkDateBuckets', [each + (remainder > 0 ? 1 : 0), each + (remainder > 1 ? 1 : 0), each]);
        setBucketInputs('bulkTimeBuckets', [each + (remainder > 0 ? 1 : 0), each + (remainder > 1 ? 1 : 0), each]);
        setBucketInputs('bulkPriceBuckets', [each + (remainder > 0 ? 1 : 0), each + (remainder > 1 ? 1 : 0), each]);
      });

      document.getElementById('bulkPresetApply')?.addEventListener('click', () => {
        const id = presetSelect?.value;
        if (!id) return;
        const preset = BulkBillsPresets.get(id);
        if (!preset || !preset.distribution) return;
        const d = preset.distribution;
        if (d.dateWeights) setWeightInputs('bulkDateWeights', d.dateWeights.map(String));
        if (d.timeWeights) setWeightInputs('bulkTimeWeights', d.timeWeights.map(String));
        if (d.priceWeights) setWeightInputs('bulkPriceWeights', d.priceWeights.map(String));
        if (d.dateBuckets) setBucketInputs('bulkDateBuckets', d.dateBuckets.map(String));
        if (d.timeBuckets) setBucketInputs('bulkTimeBuckets', d.timeBuckets.map(String));
        if (d.priceBuckets) setBucketInputs('bulkPriceBuckets', d.priceBuckets.map(String));
        if (d.dateWeights || d.dateBuckets) distMode.value = d.dateBuckets ? 'buckets' : 'weights';
        syncDistModeUI();
      });

      document.getElementById('bulkPresetSave')?.addEventListener('click', () => {
        const name = prompt('Preset name:');
        if (!name || !name.trim()) return;
        const mode = distMode?.value || 'weights';
        const distribution = {
          dateWeights: getWeightInputs('bulkDateWeights').map(parseFloat),
          timeWeights: getWeightInputs('bulkTimeWeights').map(parseFloat),
          priceWeights: getWeightInputs('bulkPriceWeights').map(parseFloat),
        };
        if (mode === 'buckets') {
          const total = parseInt(document.getElementById('bulkBillsCount')?.value, 10) || 50;
          distribution.dateBuckets = getBucketInputs('bulkDateBuckets').map((v) => parseInt(v, 10) || 0);
          distribution.timeBuckets = getBucketInputs('bulkTimeBuckets').map((v) => parseInt(v, 10) || 0);
          distribution.priceBuckets = getBucketInputs('bulkPriceBuckets').map((v) => parseInt(v, 10) || 0);
        }
        BulkBillsPresets.save({ name: name.trim(), distribution });
        populatePresetSelect();
      });

      document.getElementById('bulkPresetDelete')?.addEventListener('click', () => {
        const id = presetSelect?.value;
        if (!id) return;
        const preset = BulkBillsPresets.get(id);
        if (preset?.builtIn) return;
        if (!confirm('Delete this preset?')) return;
        BulkBillsPresets.delete(id);
        presetSelect.value = '';
        populatePresetSelect();
      });

      document.getElementById('bulkBillsPreview')?.addEventListener('click', () => {
        const baseConfig = getConfigFromForm();
        if (!baseConfig.restaurantId) {
          showSummary('Select a restaurant.', true);
          return;
        }
        const csvEl = document.getElementById('bulkCsvInput');
        const csvData = csvEl && csvEl.value ? parseBulkCsv(csvEl.value) : null;
        const configs = csvData
          ? csvData.rows.map((row) => getConfigFromForm(csvRowToOverrides(csvData.headers, row)))
          : [baseConfig];
        for (let i = 0; i < configs.length; i++) {
          const config = configs[i];
          if (!config.dateFrom || !config.dateTo) {
            showSummary(
              configs.length > 1
                ? 'Row ' + (i + 1) + ' has no valid date. Use a "date" column (or dateFrom and dateTo) with YYYY-MM-DD or DD/MM/YYYY.'
                : 'Set the Date range (From/To) in the form, or provide a "date" column in CSV. Use YYYY-MM-DD or DD/MM/YYYY.',
              true
            );
            return;
          }
        }
        showSummary('Previewing…');
        let totalBills = 0;
        let totalRevenue = 0;
        let dateMin = configs[0].dateFrom;
        let dateMax = configs[0].dateTo;
        for (const config of configs) {
          const result = BulkBillsGenerator.generateBills(config, false);
          if (!result.ok) {
            showSummary(result.error || 'Preview failed.', true);
            return;
          }
          totalBills += result.summary.count;
          totalRevenue += result.summary.totalRevenue;
          if (result.summary.dateFrom < dateMin) dateMin = result.summary.dateFrom;
          if (result.summary.dateTo > dateMax) dateMax = result.summary.dateTo;
        }
        showSummary('Preview: ' + totalBills + ' bills across ' + configs.length + ' batch(es). Date range: ' + dateMin + ' to ' + dateMax + '. Total revenue: ' + formatCurrency(totalRevenue) + '. (Not saved.)', false);
      });

      const liveViewEl = document.getElementById('bulkBillsLiveView');
      const liveProgressEl = document.getElementById('bulkBillsLiveProgress');
      const liveListEl = document.getElementById('bulkBillsLiveList');
      const LIVE_LIST_MAX_ROWS = 80;

      function updateLiveView(bill, index, total, totalRevenueSoFar) {
        if (!liveProgressEl) return;
        liveProgressEl.textContent = 'Generating… ' + index + ' / ' + total + (totalRevenueSoFar != null ? ' · ' + formatCurrency(totalRevenueSoFar) : '');
        if (!liveListEl) return;
        const dateStr = bill.date ? new Date(bill.date).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : '—';
        const row = document.createElement('div');
        row.className = 'bulk-bills-live-row';
        row.innerHTML = '<span><span class="bill-num">#' + escapeHtml(String(bill.billNumber)) + '</span> <span class="bill-meta">' + escapeHtml(dateStr) + '</span></span><span class="bill-total">' + formatCurrency(bill.grandTotal) + '</span>';
        liveListEl.appendChild(row);
        const rows = liveListEl.querySelectorAll('.bulk-bills-live-row');
        if (rows.length > LIVE_LIST_MAX_ROWS) rows[0].remove();
        liveListEl.scrollTop = liveListEl.scrollHeight;
      }

      document.getElementById('bulkBillsGenerate')?.addEventListener('click', () => {
        const baseConfig = getConfigFromForm();
        if (!baseConfig.restaurantId) {
          showSummary('Select a restaurant.', true);
          return;
        }
        const csvEl = document.getElementById('bulkCsvInput');
        const csvData = csvEl && csvEl.value ? parseBulkCsv(csvEl.value) : null;
        const configs = csvData
          ? csvData.rows.map((row) => getConfigFromForm(csvRowToOverrides(csvData.headers, row)))
          : [baseConfig];
        for (let i = 0; i < configs.length; i++) {
          const config = configs[i];
          if (!config.dateFrom || !config.dateTo) {
            showSummary(
              configs.length > 1
                ? 'Row ' + (i + 1) + ' has no valid date. Use a "date" column (or dateFrom and dateTo) with YYYY-MM-DD or DD/MM/YYYY.'
                : 'Set the Date range (From/To) in the form, or provide a "date" column in CSV. Use YYYY-MM-DD or DD/MM/YYYY.',
              true
            );
            return;
          }
          if (config.priceMin >= config.priceMax) {
            showSummary('Price min must be less than max.', true);
            return;
          }
        }
        if (summaryEl) summaryEl.classList.add('hidden');
        if (loaderEl) loaderEl.classList.add('hidden');
        if (liveViewEl) {
          liveViewEl.classList.remove('hidden');
          if (liveListEl) liveListEl.innerHTML = '';
          if (liveProgressEl) liveProgressEl.textContent = 'Generating… 0 / …';
        }
        const sessionId = 'bulk_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9);
        const totalTarget = configs.reduce((sum, c) => sum + Math.min(Math.max(1, parseInt(c.billsCount, 10) || 0), BulkBillsGenerator.MAX_BILLS_PER_RUN), 0);
        let totalDone = 0;
        let totalRevenue = 0;
        let billsFromPreviousConfigs = 0;
        let dateMin = configs[0].dateFrom;
        let dateMax = configs[0].dateTo;
        let configIndex = 0;
        let iterator = null;
        let lastError = null;

        function runNext() {
          if (lastError) {
            finish();
            return;
          }
          if (!iterator) {
            if (configIndex >= configs.length) {
              finish();
              return;
            }
            const config = configs[configIndex];
            iterator = BulkBillsGenerator.createBillsIterator(config, true, sessionId);
          }
          const r = iterator.next();
          if (r.done) {
            if (r.error) {
              lastError = r.error;
              setTimeout(runNext, 0);
              return;
            }
            if (r.generated && r.generated.length) {
              billsFromPreviousConfigs += r.generated.length;
              totalDone = billsFromPreviousConfigs;
              totalRevenue = (totalRevenue || 0) + (r.totalRevenue || 0);
              if (r.summary) {
                if (r.summary.dateFrom < dateMin) dateMin = r.summary.dateFrom;
                if (r.summary.dateTo > dateMax) dateMax = r.summary.dateTo;
              }
            }
            iterator = null;
            configIndex++;
            setTimeout(runNext, 0);
            return;
          }
          totalDone = billsFromPreviousConfigs + r.index;
          const displayRevenue = configIndex === 0 ? r.totalRevenueSoFar : (totalRevenue + r.totalRevenueSoFar);
          updateLiveView(r.bill, totalDone, totalTarget, displayRevenue);
          setTimeout(runNext, 0);
        }

        function finish() {
          if (liveViewEl) liveViewEl.classList.add('hidden');
          if (lastError) {
            showSummary(lastError || 'Generation failed.', true);
            return;
          }
          BulkSessions.save({
            id: sessionId,
            createdAt: new Date().toISOString(),
            billCount: totalDone,
            totalRevenue,
            dateFrom: dateMin,
            dateTo: dateMax,
            batches: configs.length,
            restaurantId: baseConfig.restaurantId,
            restaurantName: baseConfig.restaurantName || '',
          });
          showSummary('Generated ' + totalDone + ' bills across ' + configs.length + ' batch(es). Date range: ' + dateMin + ' to ' + dateMax + '. Total revenue: ' + formatCurrency(totalRevenue) + '. Session: ' + sessionId + '.', false);
          updateBillNumberDisplay();
          renderBulkSessions();
        }

        setTimeout(runNext, 10);
      });
    })();

    let pendingPdfTemplate = null;

    function renderFieldMappingRows(pdfFieldNames) {
      const container = document.getElementById('fieldMappingRows');
      if (!container) return;
      const standardLabels = {
        restaurantName: 'Restaurant name',
        address: 'Address',
        phone: 'Phone',
        gstNumber: 'GST number',
        billNumber: 'Bill number',
        date: 'Date',
        time: 'Time',
        tableNumber: 'Table number',
        waiterName: 'Waiter name',
        paymentMode: 'Payment mode',
        items: 'Items',
        subtotal: 'Subtotal',
        discount: 'Discount',
        cgst: 'CGST',
        sgst: 'SGST',
        serviceCharge: 'Service charge',
        grandTotal: 'Grand total',
      };
      const opts = ['—'].concat(pdfFieldNames || []);
      container.innerHTML = Object.keys(PDF_FIELD_STANDARD).map(function (key) {
        const standardName = PDF_FIELD_STANDARD[key];
        const selected = pdfFieldNames && pdfFieldNames.indexOf(standardName) >= 0 ? standardName : '—';
        return '<div class="field-mapping-row"><label>' + (standardLabels[key] || key) + '</label><select data-our-key="' + key + '">' +
          opts.map(function (n) { return '<option value="' + (n === '—' ? '' : n) + '"' + (n === selected ? ' selected' : '') + '>' + (n === '—' ? '—' : n) + '</option>'; }).join('') +
          '</select></div>';
      }).join('');
    }

    function renderManageTemplatesList() {
      const listEl = document.getElementById('manageTemplatesList');
      if (!listEl) return;
      const list = CustomTemplates.getAll();
      listEl.innerHTML = list.length === 0
        ? '<p class="manage-templates-hint">No custom templates yet. Use &quot;Add template&quot; in the Receipt panel.</p>'
        : list.map(function (t) {
            return '<div class="template-row" data-template-id="' + t.id + '"><span>' + escapeHtml(t.name) + ' <em>(' + (t.type === 'pdf' ? 'PDF' : 'Image') + ')</em></span><button type="button" class="btn btn-small btn-delete-template" aria-label="Delete template">Delete</button></div>';
          }).join('');
      listEl.querySelectorAll('.btn-delete-template').forEach(function (btn) {
        btn.addEventListener('click', function () {
          const row = btn.closest('.template-row');
          const id = row ? row.dataset.templateId : null;
          if (!id || !confirm('Delete this template?')) return;
          CustomTemplates.delete(id);
          if (currentReceiptTemplate === 'custom_' + id) {
            currentReceiptTemplate = TEMPLATE_IDS.CLASSIC;
            document.getElementById('receiptTemplate').value = TEMPLATE_IDS.CLASSIC;
          }
          renderReceiptTemplateOptions();
          renderManageTemplatesList();
          renderReceipt();
        });
      });
    }

    document.getElementById('btnAddTemplate')?.addEventListener('click', function () {
      document.getElementById('addTemplateFileInput').click();
    });

    document.getElementById('addTemplateFileInput')?.addEventListener('change', function (e) {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const isPdf = file.type === 'application/pdf';
      if (isPdf) {
        const reader = new FileReader();
        reader.onload = function () {
          const arr = new Uint8Array(reader.result);
          const PdfDoc = getPdfLibDocument();
          if (!PdfDoc) {
            alert('pdf-lib not loaded. Cannot add PDF template.');
            return;
          }
          const ab = reader.result;
          const base64 = btoa(String.fromCharCode.apply(null, new Uint8Array(ab)));
          PdfDoc.load(ab).then(function (doc) {
            const form = doc.getForm();
            const fields = form.getFields();
            const names = [];
            fields.forEach(function (f) {
              try {
                names.push(f.getName());
              } catch (err) {}
            });
            pendingPdfTemplate = { pdfBase64: base64, fieldNames: names };
            renderFieldMappingRows(names);
            document.getElementById('newTemplateName').value = (file.name || '').replace(/\.pdf$/i, '') || 'PDF Template';
            openModal('modalFieldMapping');
          }).catch(function () {
            alert('Could not load PDF. It may not have a valid form.');
          });
        };
        reader.readAsArrayBuffer(file);
        return;
      }
      if (file.type.match(/^image\/(png|jpe?g)$/)) {
        const reader = new FileReader();
        reader.onload = function () {
          const img = new Image();
          img.onload = function () {
            const maxW = 400;
            const scale = Math.min(1, maxW / img.width);
            const w = Math.round(img.width * scale);
            const h = Math.round(img.height * scale);
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, w, h);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
            const name = prompt('Template name:', (file.name || '').replace(/\.(png|jpe?g)$/i, '') || 'Image Template');
            if (name == null) return;
            const t = { name: (name || 'Image Template').trim(), type: 'image', imageBase64: dataUrl, layout: DEFAULT_IMAGE_LAYOUT };
            try {
              const id = CustomTemplates.save(t);
              renderReceiptTemplateOptions();
              if (id) Receipt.setTemplate('custom_' + id);
            } catch (err) {
              if (err.name === 'QuotaExceededError') alert('Storage full. Use a smaller image.');
              else alert('Failed to save.');
            }
          };
          img.src = reader.result;
        };
        reader.readAsDataURL(file);
      }
    });

    document.getElementById('btnSavePdfTemplate')?.addEventListener('click', function () {
      if (!pendingPdfTemplate) return;
      const nameInput = document.getElementById('newTemplateName');
      const name = (nameInput && nameInput.value || '').trim() || 'PDF Template';
      const mapping = {};
      document.querySelectorAll('#fieldMappingRows .field-mapping-row select').forEach(function (sel) {
        const key = sel.dataset.ourKey;
        if (key && sel.value) mapping[key] = sel.value;
      });
      const t = { name: name, type: 'pdf', pdfBase64: pendingPdfTemplate.pdfBase64, fieldMapping: mapping, layout: DEFAULT_IMAGE_LAYOUT };
      try {
        const id = CustomTemplates.save(t);
        pendingPdfTemplate = null;
        closeModal('modalFieldMapping');
        renderReceiptTemplateOptions();
        if (id) Receipt.setTemplate('custom_' + id);
      } catch (err) {
        if (err.name === 'QuotaExceededError') alert('Storage full. Use a smaller PDF.');
        else alert('Failed to save.');
      }
    });

    document.getElementById('settingsDefaultTemplate')?.addEventListener('change', (e) => {
      const settings = JSON.parse(localStorage.getItem(POS_KEYS.SETTINGS) || '{}');
      settings.defaultReceiptTemplate = e.target.value;
      localStorage.setItem(POS_KEYS.SETTINGS, JSON.stringify(settings));
      Receipt.setTemplate(e.target.value);
    });

    document.getElementById('btnExportData')?.addEventListener('click', () => Bills.exportFullData());

    document.getElementById('btnImportData')?.addEventListener('click', () => document.getElementById('importDataInput').click());

    document.getElementById('importDataInput')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const mode = confirm('Replace all existing data? Cancel to merge.') ? 'replace' : 'merge';
        const result = Bills.importFullData(reader.result, mode);
        if (result.ok) {
          alert('Data imported.');
          location.reload();
        } else {
          alert('Import failed: ' + (result.error || 'Unknown error'));
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    document.querySelectorAll('.modal-close').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.modal));
    });

    document.querySelectorAll('.modal .modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', () => {
        const modal = backdrop.closest('.modal');
        if (modal?.id) closeModal(modal.id);
      });
    });

    document.getElementById('btnReloadBill')?.addEventListener('click', () => {
      const id = document.getElementById('viewBillContent')?.dataset?.billId;
      const bill = Bills.getBill(id);
      if (!bill) return;
      Cart.clear();
      (bill.items || []).forEach((i) => {
        for (let q = 0; q < (i.quantity || 1); q++) Cart.addItem('item_' + i.name + '_' + Math.random().toString(36).slice(2), i.name, i.price);
      });
      const billDate = bill.date ? new Date(bill.date) : null;
      const dateStr = billDate && !isNaN(billDate.getTime()) ? billDate.toISOString().slice(0, 10) : '';
      const timeStr = billDate && !isNaN(billDate.getTime()) ? billDate.toTimeString().slice(0, 8) : '';
      Billing.setFields({
        billDate: dateStr,
        billTime: timeStr,
        billNumberOverride: bill.billNumber != null ? String(bill.billNumber) : '',
        tableNumber: bill.tableNumber,
        kotNumber: bill.kotNumber != null ? bill.kotNumber : '',
        waiterName: bill.waiterName,
        phone: bill.phone != null ? bill.phone : '',
        paymentMode: bill.paymentMode,
        discountValue: bill.discountValue,
        discountType: bill.discountType || 'amount',
        cgstPercent: bill.cgstPercent,
        sgstPercent: bill.sgstPercent,
        serviceCharge: bill.serviceCharge,
      });
      document.getElementById('tableNumber').value = bill.tableNumber || '';
      document.getElementById('waiterName').value = bill.waiterName || '';
      document.getElementById('orderPhone').value = bill.phone != null ? bill.phone : '';
      document.getElementById('paymentMode').value = bill.paymentMode || 'Cash';
      document.getElementById('discountValue').value = bill.discountValue ?? '';
      document.getElementById('discountType').value = bill.discountType || 'amount';
      document.getElementById('cgstPercent').value = bill.cgstPercent ?? '';
      document.getElementById('sgstPercent').value = bill.sgstPercent ?? '';
      document.getElementById('serviceCharge').value = bill.serviceCharge ?? '';
      closeModal('modalViewBill');
      renderCart();
      Receipt.scheduleRefresh(true);
    });

    document.getElementById('btnReprintBill')?.addEventListener('click', () => {
      const id = document.getElementById('viewBillContent')?.dataset?.billId;
      const bill = Bills.getBill(id);
      if (!bill) return;
      const prev = document.getElementById('receiptPreview');
      const origHtml = prev.innerHTML;
      const origClass = prev.className;
      prev.className = isCustomTemplateId(currentReceiptTemplate) ? 'receipt-preview receipt-recreated-wrap' : 'receipt-preview receipt-' + currentReceiptTemplate;
      prev.innerHTML = buildReceiptHTMLFromSavedBill(bill);
      if (typeof html2pdf !== 'undefined') {
        html2pdf().from(prev).save('Receipt_' + bill.billNumber + '.pdf').then(() => {
          prev.innerHTML = origHtml;
          prev.className = origClass;
        });
      } else {
        window.print();
        prev.innerHTML = origHtml;
        prev.className = origClass;
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
