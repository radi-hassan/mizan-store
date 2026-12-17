/* مِيزان — واجهة المتجر المحلية. تحفظ البيانات داخل المتصفح وتعمل دون اتصال. */
import { icon } from './icons.js';
import { installSelectPicker } from './select-picker.js';
import * as core from './store-core.js';

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
function toast(message, type = '') {
  const box = document.getElementById('toasts');
  if (!box) return;
  const notice = document.createElement('div');
  notice.className = `toast ${type}`;
  notice.textContent = message;
  box.append(notice);
  setTimeout(() => notice.remove(), type === 'err' ? 5000 : 3200);
}

const STORAGE_KEY = 'mizan-store-v1';
const CURRENCIES = { YER: 'ر.ي', SAR: 'ر.س' };
const currencyName = { YER: 'الريال اليمني', SAR: 'الريال السعودي' };
const now = () => new Date().toISOString();
const id = (prefix) => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
const money = (value, currency = 'YER') => `${Number(value || 0).toLocaleString('ar-EG-u-nu-latn')} ${CURRENCIES[currency] || currency}`;
const date = (value) => value ? new Date(value).toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
const yearNow = new Date().getFullYear();

const seed = {
  settings: { storeName: 'متجري', owner: 'صاحب المتجر', phone: '', currency: 'YER', sound: true, voice: false, lock: false, pin: '', theme: 'light', lastBackup: null },
  products: [], customers: [], suppliers: [], sales: [], purchases: [],
  payments: [], expenses: [], backups: [], files: [], logs: [], returns: [], stockMoves: [], heldSales: [], checkoutDraft: null,
};

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function loadState() {
  const sources = [() => window.AndroidBridge?.loadStore?.(), () => localStorage.getItem(STORAGE_KEY)];
  const candidates = [];
  for (const read of sources) {
    try {
      const saved = JSON.parse(read() || 'null');
      if (saved && Array.isArray(saved.products)) {
        const state = { ...clone(seed), ...saved, settings: { ...seed.settings, ...(saved.settings || {}) } };
        for (const key of Object.keys(seed).filter((key) => Array.isArray(seed[key]))) {
          if (!Array.isArray(state[key])) state[key] = [];
        }
        state.products = state.products.map((item) => ({ ...item, id: item.id || id('product'), name: String(item.name || 'منتج بدون اسم'), barcode: String(item.barcode || '').trim(), unit: item.unit || 'قطعة', currency: item.currency || state.settings.currency, stock: Number(item.stock || 0), minStock: Number(item.minStock || 0), cost: Number(item.cost || 0), price: Number(item.price || 0), active: item.active !== false }));
        const records = ['products', 'customers', 'suppliers', 'sales', 'purchases', 'payments', 'expenses'].reduce((count, key) => count + state[key].length, 0);
        candidates.push({ state, records, savedAt: Number(saved.savedAt || 0) });
      }
    } catch { /* نجرب نسخة التخزين الأخرى قبل بدء متجر جديد */ }
  }
  if (candidates.length) return candidates.reduce((best, candidate) => candidate.savedAt > best.savedAt || (candidate.savedAt === best.savedAt && candidate.records > best.records) ? candidate : best).state;
  return clone(seed);
}
function save() {
  data.savedAt = Math.max(Date.now(), Number(data.savedAt || 0) + 1);
  const snapshot = JSON.stringify(data);
  let persisted = false;
  try { localStorage.setItem(STORAGE_KEY, snapshot); persisted = true; } catch { /* نحاول تخزين Android */ }
  try { if (window.AndroidBridge?.saveStore) persisted = window.AndroidBridge.saveStore(snapshot) !== false || persisted; } catch { /* تبقى نسخة المتصفح */ }
  if (!persisted) throw new Error('تعذر حفظ البيانات. صدّر نسخة احتياطية وتحقق من مساحة الجهاز.');
}
function notify(message, type = 'ok') {
  toast(message, type);
  if (data.settings.sound) beep(type === 'err' ? 160 : 660);
  if (data.settings.voice && 'speechSynthesis' in window) window.speechSynthesis.speak(new SpeechSynthesisUtterance(message));
}
function beep(frequency = 660) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const oscillator = ctx.createOscillator(); const gain = ctx.createGain();
    oscillator.frequency.value = frequency; oscillator.type = 'sine'; gain.gain.value = .04;
    oscillator.connect(gain); gain.connect(ctx.destination); oscillator.onended = () => ctx.close(); oscillator.start(); oscillator.stop(ctx.currentTime + .09);
  } catch { /* الصوت اختياري */ }
}
function totalByCurrency(items, field = 'total') {
  return Object.keys(CURRENCIES).map((currency) => ({ currency, total: items.filter((x) => x.currency === currency).reduce((s, x) => s + Number(x[field] || 0), 0) }));
}
function balanceForCustomer(customerId, currency) {
  return core.accountBalance(data, 'customer', customerId, currency);
}
function balanceForSupplier(supplierId, currency) {
  const purchases = data.purchases.filter((x) => x.supplierId === supplierId && x.currency === currency).reduce((s, x) => s + Number(x.total || 0) - Number(x.paid || 0), 0);
  const payments = data.payments.filter((x) => x.type === 'supplier' && x.accountId === supplierId && x.currency === currency).reduce((s, x) => s + Number(x.amount || 0), 0);
  return purchases - payments;
}
function product(idValue) { return data.products.find((x) => x.id === idValue); }
function customer(idValue) { return data.customers.find((x) => x.id === idValue); }
function supplier(idValue) { return data.suppliers.find((x) => x.id === idValue); }
function log(action, detail) { data.logs.unshift({ id: id('log'), action, detail, createdAt: now() }); }

let data = loadState();
let view = 'dashboard';
let selected = { customer: null, supplier: null };
let search = '';
let locked = false;
let cameraStream = null;
let cameraReturn = null;
let saleCart = clone(data.checkoutDraft?.cart || []);
let pendingSaleScan = false;
let saleDraft = clone(data.checkoutDraft?.fields || {});
let productDraft = {};
let currencyFilter = 'all';
let reportFrom = '';
let reportTo = '';

function commit(next) {
  const previous = data;
  try { data = next; save(); } catch (error) { data = previous; throw error; }
}
function transactionMeta(prefix) { return { id: id(prefix), createdAt: now() }; }
function cartTotals() {
  const discount = document.querySelector('#sale-form [name="discount"]')?.value ?? saleDraft.discount ?? 0;
  try { return core.totals(saleCart, discount); } catch { return { ...core.totals(saleCart), invalid: true }; }
}

function applyTheme() {
  const dark = data.settings.theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  document.querySelector('.mizan-app')?.classList.toggle('dark', dark);
  window.AndroidBridge?.setDarkMode?.(dark);
}

function navItem(key, label, ic) { return `<button class="m-nav-item ${view === key ? 'active' : ''}" data-action="navigate" data-view="${key}">${icon(ic)}<span>${label}</span></button>`; }
function layout(content) {
  const low = data.products.filter((p) => p.stock <= p.minStock).length;
  return `<div class="mizan-app ${data.settings.theme === 'dark' ? 'dark' : ''}">
    <aside class="m-sidebar">
      <div class="m-brand"><span class="m-brand-mark">م</span><span><b>مِيزان</b><small>إدارة متجرك بسهولة</small></span></div>
      <div class="m-store-mini"><span class="m-store-avatar">${esc((data.settings.storeName || 'م').slice(0, 1))}</span><span><b>${esc(data.settings.storeName)}</b><small>حساب محلي آمن</small></span></div>
      <nav class="m-sidebar-nav"><small class="m-nav-title">الرئيسية</small>${navItem('dashboard', 'نظرة عامة', 'grid')}${navItem('sales', 'المبيعات', 'cart')}${navItem('products', 'المنتجات والمخزون', 'box')}<small class="m-nav-title">الحسابات</small>${navItem('customers', 'العملاء والديون', 'users')}${navItem('suppliers', 'الموردون والمشتريات', 'layers')}${navItem('reports', 'التقارير', 'chart')}<small class="m-nav-title">الأدوات</small>${navItem('files', 'الملفات والنسخ', 'folder')}${navItem('settings', 'الإعدادات', 'settings')}</nav>
      <div class="m-sidebar-foot"><a class="m-support" href="https://wa.me/message/2PLXHUZRAG2HJ1" data-support>${icon('heart')} <span>تواصل معي عبر واتساب</span></a><button class="m-lock-link" data-action="lock-now">${icon('lock')} قفل التطبيق</button></div>
    </aside>
    <div class="m-main-wrap"><header class="m-topbar"><button class="m-mobile-menu" data-action="toggle-menu">${icon('menu')}</button><div class="m-search"><span>${icon('search')}</span><input id="global-search" value="${esc(search)}" placeholder="ابحث عن منتج، عميل أو مورد..." autocomplete="off"><div id="global-results"></div></div><div class="m-top-actions"><button class="m-icon-btn" data-action="notifications" title="التنبيهات">${icon('bell')}<i class="m-notif-dot"></i></button><button class="m-profile" data-action="navigate" data-view="settings"><span class="m-avatar">${esc((data.settings.owner || 'ص').slice(0, 1))}</span><span><b>${esc(data.settings.owner || 'صاحب المتجر')}</b><small>صاحب المتجر</small></span>${icon('chevron')}</button></div></header><main class="m-content">${content}</main></div><div id="m-modal-root"></div></div>`;
}
function header(title, subtitle, action = '') { return `<div class="m-page-head"><div><div class="m-breadcrumb">مِيزان <span>/</span> ${esc(title)}</div><h1>${esc(title)}</h1><p>${esc(subtitle)}</p></div><div class="m-head-actions">${action}</div></div>`; }
function stat(ic, label, value, meta, tone = 'teal') { return `<div class="m-stat"><span class="m-stat-icon ${tone}">${icon(ic)}</span><div><small>${esc(label)}</small><b>${value}</b><em>${esc(meta)}</em></div></div>`; }
function currencyPills(items, field = 'total') { return totalByCurrency(items, field).filter((x) => x.total !== 0).map((x) => `<span class="m-money-pill">${money(x.total, x.currency)}</span>`).join('') || '<span class="muted">لا توجد مبالغ</span>'; }

function dashboard() {
  const sales = data.sales.filter((sale) => new Date(sale.createdAt).toDateString() === new Date().toDateString()); const low = data.products.filter((p) => p.stock <= p.minStock);
  const customerDue = data.customers.map((c) => ({ currency: c.currency, total: Math.max(0, balanceForCustomer(c.id, c.currency)) }));
  const supplierDue = data.suppliers.map((s) => ({ currency: s.currency, total: Math.max(0, balanceForSupplier(s.id, s.currency)) }));
  const recent = [...data.sales].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5);
  return `${header('نظرة عامة', `مرحباً ${esc((data.settings.owner || 'بك').split(' ')[0])}، هذه ملخص حركة متجرك اليوم.`, `<button class="m-btn primary" data-action="open-sale">${icon('plus')} بيع جديد</button>`)}
    <div class="m-welcome"><div><span class="m-eyebrow">ملخص اليوم</span><h2>كل حساباتك في مكان واحد</h2><p>تابع المخزون، المبيعات، والديون بسرعة ووضوح.</p></div><div class="m-welcome-art"><span>ر.ي</span><span>ر.س</span><div></div></div></div>
    <div class="m-stats">${stat('cart', 'مبيعات اليوم', currencyPills(sales), `${sales.length} فاتورة مسجلة`, 'teal')}${stat('users', 'ديون العملاء', currencyPills(customerDue), `${data.customers.length} ملفات عملاء`, 'orange')}${stat('layers', 'للموردين', currencyPills(supplierDue), `${data.suppliers.length} موردين`, 'purple')}${stat('box', 'المنتجات', data.products.length.toLocaleString('ar-EG-u-nu-latn'), `${low.length} تحتاج إعادة تعبئة`, 'blue')}</div>
    <div class="m-dashboard-grid"><section class="m-card"><div class="m-card-head"><div><h3>آخر المبيعات</h3><p>أحدث الفواتير المسجلة في المتجر</p></div><button class="m-link" data-action="navigate" data-view="sales">عرض الكل ${icon('arrowL')}</button></div>${recent.length ? `<div class="m-table-wrap"><table class="m-table"><thead><tr><th>رقم الفاتورة</th><th>العميل</th><th>التاريخ</th><th>الإجمالي</th><th>الحالة</th></tr></thead><tbody>${recent.map((x) => `<tr><td><b>${esc(x.code)}</b></td><td>${esc(customer(x.customerId)?.name || 'عميل نقدي')}</td><td>${date(x.createdAt)}</td><td class="amount">${money(x.total, x.currency)}</td><td><span class="m-status success">مكتملة</span></td></tr>`).join('')}</tbody></table></div>` : empty('cart', 'لا توجد مبيعات بعد', 'ابدأ أول عملية بيع الآن.')}</section><section class="m-card"><div class="m-card-head"><div><h3>تنبيهات المخزون</h3><p>منتجات تحتاج انتباهك</p></div><button class="m-link" data-action="navigate" data-view="products">المخزون ${icon('arrowL')}</button></div>${low.length ? `<div class="m-alert-list">${low.slice(0, 4).map((p) => `<div class="m-alert-row"><span class="m-product-dot">${icon('box')}</span><div><b>${esc(p.name)}</b><small>المتبقي ${p.stock} ${esc(p.unit)}</small></div><span class="m-status warning">منخفض</span></div>`).join('')}</div>` : empty('check', 'المخزون ممتاز', 'لا توجد منتجات منخفضة الكمية.')}</section></div>
    <div class="m-quick-row"><button data-action="open-product" class="m-quick-card"><span class="green">${icon('box')}</span><b>إضافة منتج</b><small>سجل بضاعة جديدة</small>${icon('arrowL')}</button><button data-action="open-customer" class="m-quick-card"><span class="orange">${icon('user')}</span><b>إضافة عميل</b><small>افتح ملف حساب جديد</small>${icon('arrowL')}</button><button data-action="open-supplier" class="m-quick-card"><span class="purple">${icon('layers')}</span><b>إضافة مورد</b><small>سجل محل الجملة</small>${icon('arrowL')}</button></div>`;
}
function empty(ic, title, text) { return `<div class="m-empty">${icon(ic)}<b>${esc(title)}</b><span>${esc(text)}</span></div>`; }
function productsView() {
  const q = search.toLowerCase(); const list = data.products.filter((p) => `${p.name} ${p.barcode} ${p.category}`.toLowerCase().includes(q) && (currencyFilter === 'all' || p.currency === currencyFilter));
  return `${header('المنتجات والمخزون', 'أدر منتجاتك، أسعار الشراء والبيع، والكميات المتوفرة.', `<button class="m-btn secondary" data-action="open-camera">${icon('scan')} مسح باركود</button><button class="m-btn primary" data-action="open-product">${icon('plus')} إضافة منتج</button>`)}<div class="m-toolbar"><div class="m-inline-search">${icon('search')}<input data-local-search placeholder="ابحث في المنتجات..." value="${esc(search)}"></div><select data-filter-currency><option value="all">كل العملات</option><option value="YER">الريال اليمني</option><option value="SAR">الريال السعودي</option></select><span class="m-toolbar-count">${list.length} منتج</span></div><section class="m-card"><div class="m-table-wrap"><table class="m-table"><thead><tr><th>المنتج</th><th>الباركود</th><th>الوحدة</th><th>المخزون</th><th>التكلفة</th><th>سعر البيع</th><th>إجراء</th></tr></thead><tbody>${list.map((p) => `<tr><td><div class="m-item"><span class="m-product-img">${icon('box')}</span><span><b>${esc(p.name)}</b><small>${esc(p.category || 'بدون تصنيف')}</small></span></div></td><td><code>${esc(p.barcode || 'بدون كود')}</code></td><td>${esc(p.unit)}</td><td><span class="m-stock ${p.stock <= p.minStock ? 'low' : ''}">${p.stock} <small>${esc(p.unit)}</small></span></td><td>${money(p.cost, p.currency)}</td><td><b>${money(p.price, p.currency)}</b></td><td><div class="m-row-actions"><button class="m-icon-btn small" data-action="edit-product" data-id="${p.id}">${icon('edit')}</button><button class="m-icon-btn small" data-action="open-purchase" data-product="${p.id}" title="إضافة مخزون">${icon('plus')}</button></div></td></tr>`).join('') || `<tr><td colspan="7">${empty('box', 'لا توجد منتجات', 'أضف أول منتج إلى مخزونك.')}</td></tr>`}</tbody></table></div></section>`;
}
function accountBalancePill(type, account) { const amount = type === 'customer' ? balanceForCustomer(account.id, account.currency) : balanceForSupplier(account.id, account.currency); return `<span class="m-balance ${amount > 0 ? 'due' : 'clear'}">${amount > 0 ? money(amount, account.currency) : 'الحساب مسدد'}</span>`; }
function customersView() {
  if (selected.customer) return customerProfile(selected.customer);
  const q = search.toLowerCase(); const list = data.customers.filter((c) => `${c.name} ${c.phone}`.toLowerCase().includes(q));
  return `${header('العملاء والديون', 'ملف كامل لكل عميل: مشتريات، تسديدات، ملاحظات وكشف سنوي.', `<button class="m-btn primary" data-action="open-customer">${icon('plus')} إضافة عميل</button>`)}<div class="m-account-search">${icon('search')}<input data-local-search value="${esc(search)}" placeholder="ابحث باسم الشخص أو رقم الهاتف..."><span>ابحث وافتح الملف الشخصي</span></div><section class="m-card"><div class="m-list-head"><b>جميع العملاء</b><span>${list.length} ملفات</span></div>${list.length ? `<div class="m-account-list">${list.map((c) => `<button class="m-account-row" data-action="view-customer" data-id="${c.id}"><span class="m-avatar large">${esc(c.name.slice(0, 1))}</span><span class="m-account-main"><b>${esc(c.name)}</b><small>${esc(c.phone || 'بدون رقم')} · ${currencyName[c.currency]}</small></span><span class="m-account-meta"><small>الرصيد الحالي</small>${accountBalancePill('customer', c)}</span>${icon('chevron')}</button>`).join('')}</div>` : empty('users', 'لا يوجد عملاء', 'أضف عميلاً لتبدأ تسجيل المديونية.')}</section>`;
}
function customerProfile(customerId) {
  const c = customer(customerId); if (!c) { selected.customer = null; return customersView(); }
  const sales = data.sales.filter((s) => s.customerId === c.id); const payments = data.payments.filter((p) => p.type === 'customer' && p.accountId === c.id); const balance = balanceForCustomer(c.id, c.currency);
  const timeline = [...sales.map((x) => ({ ...x, kind: 'sale', at: x.createdAt })), ...payments.map((x) => ({ ...x, kind: 'payment', at: x.createdAt }))].sort((a, b) => b.at.localeCompare(a.at));
  return `${header('ملف العميل', 'تفاصيل الحساب والحركة المالية للعميل.', `<button class="m-btn ghost" data-action="back-customers">${icon('arrowR')} كل العملاء</button><button class="m-btn secondary" data-action="print-customer" data-id="${c.id}">${icon('download')} كشف PDF</button><button class="m-btn primary" data-action="open-payment" data-type="customer" data-id="${c.id}">${icon('wallet')} تسجيل تسديد</button>`)}<div class="m-profile-head"><span class="m-avatar xl">${esc(c.name.slice(0, 1))}</span><div><h2>${esc(c.name)}</h2><p>${esc(c.phone || 'بدون رقم')} · ${currencyName[c.currency]}</p><div class="m-profile-note">${icon('note')} ${esc(c.note || 'لا توجد ملاحظات')}</div></div><div class="m-profile-balance"><small>الرصيد المستحق</small><b>${money(Math.max(0, balance), c.currency)}</b><span>${balance > 0 ? 'على العميل' : 'الحساب مسدد'}</span></div></div><div class="m-profile-stats"><div><small>إجمالي المشتريات</small><b>${money(sales.reduce((s, x) => s + x.total, 0), c.currency)}</b></div><div><small>عدد الفواتير</small><b>${sales.length}</b></div><div><small>إجمالي التسديدات</small><b>${money(payments.reduce((s, x) => s + x.amount, 0) + sales.reduce((s, x) => s + x.paid, 0), c.currency)}</b></div><div><small>هذه السنة</small><b>${sales.filter((x) => new Date(x.createdAt).getFullYear() === yearNow).length} عملية</b></div></div><section class="m-card"><div class="m-card-head"><div><h3>سجل الحركة</h3><p>كل المبيعات والتسديدات مرتبة حسب التاريخ</p></div><button class="m-link" data-action="edit-customer" data-id="${c.id}">${icon('edit')} تعديل الملف</button></div>${timeline.length ? `<div class="m-timeline">${timeline.map((x) => x.kind === 'sale' ? `<div class="m-timeline-row"><span class="m-timeline-icon sale">${icon('cart')}</span><div><b>فاتورة بيع ${esc(x.code)}</b><small>${date(x.at)} · ${x.paid ? `مدفوع ${money(x.paid, x.currency)}` : 'بيع آجل'}</small></div><strong>${money(x.total, x.currency)}</strong></div>` : `<div class="m-timeline-row"><span class="m-timeline-icon payment">${icon('check')}</span><div><b>تسديد دفعة</b><small>${date(x.at)}${x.note ? ` · ${esc(x.note)}` : ''}</small></div><strong class="positive">+ ${money(x.amount, x.currency)}</strong></div>`).join('')}</div>` : empty('list', 'لا توجد حركة', 'ستظهر المبيعات والتسديدات هنا.')}</section>`;
}
function suppliersView() {
  if (selected.supplier) return supplierProfile(selected.supplier);
  const q = search.toLowerCase(); const list = data.suppliers.filter((s) => `${s.name} ${s.phone}`.toLowerCase().includes(q));
  return `${header('الموردون والمشتريات', 'سجل المحلات التي تشتري منها، وفواتيرك وديونك للموردين.', `<button class="m-btn primary" data-action="open-supplier">${icon('plus')} إضافة مورد</button>`)}<div class="m-account-search purple-search">${icon('search')}<input data-local-search value="${esc(search)}" placeholder="ابحث باسم المحل أو المورد..."><span>ديونك للمحلات تظهر داخل كل ملف</span></div><section class="m-card"><div class="m-list-head"><b>الموردون والمحلات</b><span>${list.length} مورد</span></div>${list.length ? `<div class="m-account-list">${list.map((s) => `<button class="m-account-row" data-action="view-supplier" data-id="${s.id}"><span class="m-avatar large purple">${esc(s.name.slice(0, 1))}</span><span class="m-account-main"><b>${esc(s.name)}</b><small>${esc(s.phone || 'بدون رقم')} · ${currencyName[s.currency]}</small></span><span class="m-account-meta"><small>مديونية المتجر</small>${accountBalancePill('supplier', s)}</span>${icon('chevron')}</button>`).join('')}</div>` : empty('layers', 'لا يوجد موردون', 'أضف المحلات التي تشتري منها البضاعة.')}</section>`;
}
function supplierProfile(supplierId) {
  const s = supplier(supplierId); if (!s) { selected.supplier = null; return suppliersView(); }
  const purchases = data.purchases.filter((p) => p.supplierId === s.id); const payments = data.payments.filter((p) => p.type === 'supplier' && p.accountId === s.id); const balance = balanceForSupplier(s.id, s.currency);
  const timeline = [...purchases.map((x) => ({ ...x, kind: 'purchase', at: x.createdAt })), ...payments.map((x) => ({ ...x, kind: 'payment', at: x.createdAt }))].sort((a, b) => b.at.localeCompare(a.at));
  return `${header('ملف المورد', 'فواتير الشراء والدفعات والرصيد المستحق للمحل.', `<button class="m-btn ghost" data-action="back-suppliers">${icon('arrowR')} كل الموردين</button><button class="m-btn secondary" data-action="print-supplier" data-id="${s.id}">${icon('download')} كشف PDF</button><button class="m-btn primary" data-action="open-payment" data-type="supplier" data-id="${s.id}">${icon('wallet')} تسجيل دفعة</button>`)}<div class="m-profile-head supplier"><span class="m-avatar xl purple">${esc(s.name.slice(0, 1))}</span><div><h2>${esc(s.name)}</h2><p>${esc(s.phone || 'بدون رقم')} · ${currencyName[s.currency]}</p><div class="m-profile-note">${icon('note')} ${esc(s.note || 'لا توجد ملاحظات')}</div></div><div class="m-profile-balance supplier"><small>المستحق للمورد</small><b>${money(Math.max(0, balance), s.currency)}</b><span>${balance > 0 ? 'دين على المتجر' : 'لا يوجد مستحق'}</span></div></div><div class="m-profile-stats supplier"><div><small>إجمالي المشتريات</small><b>${money(purchases.reduce((x, p) => x + p.total, 0), s.currency)}</b></div><div><small>عدد الفواتير</small><b>${purchases.length}</b></div><div><small>إجمالي المدفوع</small><b>${money(payments.reduce((x, p) => x + p.amount, 0) + purchases.reduce((x, p) => x + p.paid, 0), s.currency)}</b></div><div><small>هذه السنة</small><b>${purchases.filter((x) => new Date(x.createdAt).getFullYear() === yearNow).length} عملية</b></div></div><section class="m-card"><div class="m-card-head"><div><h3>فواتير الشراء والدفعات</h3><p>سجل كامل لحساب المحل</p></div><div class="m-row-actions"><button class="m-btn tiny" data-action="edit-supplier" data-id="${s.id}">${icon('edit')} تعديل</button><button class="m-btn tiny primary" data-action="open-purchase" data-supplier="${s.id}">${icon('plus')} فاتورة شراء</button></div></div>${timeline.length ? `<div class="m-timeline">${timeline.map((x) => x.kind === 'purchase' ? `<div class="m-timeline-row"><span class="m-timeline-icon purchase">${icon('layers')}</span><div><b>فاتورة شراء ${esc(x.code)}</b><small>${date(x.at)} · ${x.paid ? `مدفوع ${money(x.paid, x.currency)}` : 'شراء آجل'}</small></div><strong>${money(x.total, x.currency)}</strong></div>` : `<div class="m-timeline-row"><span class="m-timeline-icon payment">${icon('check')}</span><div><b>دفعة للمورد</b><small>${date(x.at)}${x.note ? ` · ${esc(x.note)}` : ''}</small></div><strong class="positive">- ${money(x.amount, x.currency)}</strong></div>`).join('')}</div>` : empty('list', 'لا توجد حركة', 'ستظهر فواتير الشراء والدفعات هنا.')}</section>`;
}
function salesView() {
  const q = search.toLowerCase();
  const list = data.sales.filter((s) => `${s.code} ${s.customerName || customer(s.customerId)?.name || ''} ${s.items.map((line) => line.name).join(' ')}`.toLowerCase().includes(q));
  return `${header('المبيعات والفواتير', 'افتح الإيصال، اطبعه أو سجل مرتجعاً مرتبطاً بالفاتورة.', `<button class="m-btn primary" data-action="open-sale">${icon('plus')} ${saleCart.length ? 'متابعة السلة المحفوظة' : 'بيع جديد'}</button>`)}
    ${data.heldSales.length ? `<section class="m-card m-held"><h3>فواتير معلّقة — لا تخصم من المخزون</h3>${data.heldSales.map((ticket) => `<button class="m-btn secondary" data-retail="resume-held" data-id="${esc(ticket.id)}">${esc(ticket.name)} · ${ticket.cart.length} أصناف</button>`).join('')}</section>` : ''}
    <div class="m-toolbar"><div class="m-inline-search">${icon('search')}<input data-local-search value="${esc(search)}" placeholder="رقم الفاتورة، العميل أو المنتج"></div><span>${list.length} فاتورة</span></div>
    <section class="m-card"><div class="m-table-wrap"><table class="m-table"><thead><tr><th>الفاتورة</th><th>العميل</th><th>الإجمالي</th><th>المقبوض عند البيع</th><th>المرتجعات</th><th>التاريخ</th><th>الإيصال</th></tr></thead><tbody>${list.map((s) => `<tr><td><button class="m-link" data-retail="invoice" data-id="${esc(s.id)}">${esc(s.code)}</button></td><td>${esc(s.customerName || customer(s.customerId)?.name || 'عميل نقدي')}</td><td>${money(s.total, s.currency)}</td><td>${money(s.paid, s.currency)}</td><td>${money(data.returns.filter((r) => r.saleId === s.id).reduce((sum, r) => sum + r.total, 0), s.currency)}</td><td>${date(s.createdAt)}</td><td><button class="m-btn tiny secondary" data-retail="invoice" data-id="${esc(s.id)}">فتح</button></td></tr>`).join('') || '<tr><td colspan="7">لا توجد فواتير مطابقة</td></tr>'}</tbody></table></div></section>`;
}
function invoiceBody(sale) {
  const returns = data.returns.filter((r) => r.saleId === sale.id);
  return `<div class="m-receipt"><h2>${esc(data.settings.storeName)}</h2><p>${esc(data.settings.phone || '')}</p><h3>${esc(sale.code)}</h3><p>${date(sale.createdAt)} · ${esc(sale.customerName || customer(sale.customerId)?.name || 'عميل نقدي')}</p>
    <div class="m-table-wrap"><table class="m-table"><thead><tr><th>المنتج</th><th>الكمية</th><th>السعر</th><th>الصافي</th><th>المرتجع</th></tr></thead><tbody>${sale.items.map((line, index) => `<tr><td>${esc(line.name)}</td><td>${line.qty} ${esc(line.unit || '')}</td><td>${money(line.price, sale.currency)}</td><td>${money(line.netTotal ?? core.round(line.qty * line.price), sale.currency)}</td><td>${core.returnedQuantity(data, sale.id, index)}</td></tr>`).join('')}</tbody></table></div>
    <dl><div><dt>قبل الخصم</dt><dd>${money(sale.subtotal ?? sale.total, sale.currency)}</dd></div><div><dt>الخصم</dt><dd>${money(sale.discount || 0, sale.currency)}</dd></div><div><dt>إجمالي الفاتورة</dt><dd>${money(sale.total, sale.currency)}</dd></div><div><dt>المقبوض عند البيع</dt><dd>${money(sale.paid, sale.currency)}</dd></div><div><dt>المبلغ المستلم</dt><dd>${money(sale.tendered ?? sale.paid, sale.currency)}</dd></div><div><dt>الباقي للعميل</dt><dd>${money(sale.change || 0, sale.currency)}</dd></div><div><dt>طريقة السداد</dt><dd>${sale.method === 'transfer' ? 'تحويل مسجّل' : 'نقداً'}</dd></div></dl>
    ${sale.customerId ? `<p class="m-form-hint">رصيد حساب العميل الحالي بعد التسديدات والمرتجعات: ${money(balanceForCustomer(sale.customerId, sale.currency), sale.currency)}</p>` : ''}
    ${sale.note ? `<p>${esc(sale.note)}</p>` : ''}
    ${returns.length ? `<h3>سجل المرتجعات</h3>${returns.map((r) => `<p>${esc(r.code)} · ${date(r.createdAt)} · ${money(r.total, r.currency)}<br>تخفيض الدين ${money(r.debtReduction, r.currency)} · المبلغ المعاد ${money(r.refund, r.currency)}<br>${esc(r.reason)}</p>`).join('')}` : ''}
    <small>شكراً لتعاملكم معنا · مِيزان</small></div>`;
}
function invoiceView(saleId) {
  const sale = data.sales.find((s) => s.id === saleId);
  if (!sale) throw new Error('الفاتورة غير موجودة');
  const canReturn = sale.items.some((line, index) => core.returnedQuantity(data, saleId, index) < line.qty);
  return modal(`فاتورة ${esc(sale.code)}`, `${invoiceBody(sale)}<div class="m-modal-actions"><button class="m-btn secondary" data-retail="print-invoice" data-id="${esc(saleId)}">${icon('download')} طباعة / PDF</button>${canReturn ? `<button class="m-btn ghost" data-retail="return" data-id="${esc(saleId)}">تسجيل مرتجع</button>` : '<span class="m-status warning">مرتجعة بالكامل</span>'}</div>`, 'wide');
}
function returnForm(saleId) {
  const sale = data.sales.find((s) => s.id === saleId);
  return modal(`مرتجع ${esc(sale.code)}`, `<form id="return-form" data-sale="${esc(saleId)}" data-operation="${id('return')}" class="m-form-grid"><p class="m-form-hint full">تعود الكمية إلى المخزون. تُخصم القيمة من دين العميل أولاً، ويُعاد الباقي بنفس طريقة السداد المسجلة. راجع المبلغ قبل التأكيد.</p>${sale.items.map((line, index) => {
    const remaining = core.round(line.qty - core.returnedQuantity(data, saleId, index), 3);
    return remaining > 0 ? `<label>${esc(line.name)} — المتاح للإرجاع ${remaining}<input name="return-${index}" data-return-qty type="number" min="0" max="${remaining}" step="${['كيلو', 'لتر'].includes(line.unit) ? '.001' : '1'}" value="0"></label>` : '';
  }).join('')}<label class="full">سبب الإرجاع<textarea name="reason" required placeholder="مثال: استرجاع العميل للمنتج"></textarea></label><div class="m-form-hint full" id="return-preview">حدد الكميات واكتب السبب لمراجعة المبلغ.</div><button class="m-btn primary full" type="submit">تأكيد المرتجع وإعادة الكميات</button></form>`, 'wide');
}
function retailReportsView() {
  const rows = core.report(data, reportFrom, reportTo);
  return `${header('التقارير والمصروفات', 'الربح يعتمد على تكلفة المنتج لحظة البيع، وكل عملة مستقلة.', `<button class="m-btn secondary" data-retail="print-financial">${icon('download')} طباعة الفترة</button><button class="m-btn primary" data-retail="expense">${icon('plus')} تسجيل مصروف</button>`)}
    <section class="m-card m-report-filters"><label>من تاريخ<input type="date" data-report-from value="${esc(reportFrom)}"></label><label>إلى تاريخ<input type="date" data-report-to value="${esc(reportTo)}"></label><button class="m-btn ghost" data-retail="reset-period">كل الفترات</button></section>
    <div class="m-retail-reports">${rows.map((row) => `<section class="m-card"><h3>${currencyName[row.currency]}</h3><dl class="m-report-values"><div><dt>المبيعات</dt><dd>${money(row.sales, row.currency)}</dd></div><div><dt>المرتجعات</dt><dd>${money(row.returns, row.currency)}</dd></div><div><dt>صافي المبيعات</dt><dd>${money(row.revenue, row.currency)}</dd></div><div><dt>تكلفة البضاعة المباعة</dt><dd>${row.unknownCosts ? 'بيانات تكلفة سابقة غير مكتملة' : money(row.cost, row.currency)}</dd></div><div><dt>الربح الإجمالي</dt><dd>${row.grossProfit === null ? 'غير متاح للفترة' : money(row.grossProfit, row.currency)}</dd></div><div><dt>المصروفات</dt><dd>${money(row.expenses, row.currency)}</dd></div><div><dt>الربح بعد المصروفات المسجلة</dt><dd>${row.netProfit === null ? 'غير متاح للفترة' : money(row.netProfit, row.currency)}</dd></div>${row.methods.map((method) => `<div><dt>صافي حركة ${method.method === 'cash' ? 'النقد' : 'التحويلات'}</dt><dd>${money(method.net, row.currency)}</dd></div>`).join('')}</dl><p class="m-form-hint">حركة النقد والتحويلات = المقبوضات − المدفوعات المسجلة؛ لا تمثل رصيد درج افتتاحياً أو تحققاً من البنك.</p>${row.unknownCosts ? '<p class="m-status warning">الفواتير القديمة لا تحفظ تكلفة وقت البيع؛ لن نخمن ربحها بسعر الشراء الحالي.</p>' : ''}</section>`).join('')}</div>
    <section class="m-card"><h3>المصروفات المسجلة</h3>${data.expenses.filter((e) => (!reportFrom || e.createdAt.slice(0, 10) >= reportFrom) && (!reportTo || e.createdAt.slice(0, 10) <= reportTo)).map((e) => `<div class="m-timeline-row"><div><b>${esc(e.name || e.note)}</b><small>${date(e.createdAt)} · ${e.method === 'transfer' ? 'تحويل' : 'نقداً'}</small></div><strong>${money(e.total, e.currency)}</strong></div>`).join('') || '<p class="muted">لا توجد مصروفات في الفترة.</p>'}</section>`;
}
function expenseForm() {
  return modal('تسجيل مصروف', `<form id="expense-form" data-operation="${id('expense')}" class="m-form-grid"><label class="full">البيان<input name="name" required placeholder="إيجار، كهرباء، نقل…"></label><label>المبلغ<input name="amount" type="number" min=".01" step=".01" required></label><label>العملة<select name="currency">${currencyOptions(data.settings.currency)}</select></label><label>طريقة الدفع<select name="method"><option value="cash">نقداً</option><option value="transfer">تحويل</option></select></label><button class="m-btn primary full" type="submit">تسجيل المصروف</button></form>`);
}
function inventoryForm(productId) {
  const item = product(productId);
  return modal(`جرد ${esc(item.name)}`, `<form id="stock-count-form" data-id="${esc(productId)}" data-operation="${id('count')}" class="m-form-grid"><p class="m-form-hint full">المسجل ${item.stock} ${esc(item.unit)}. أدخل العدد الفعلي؛ يحفظ الفرق والسبب في سجل المخزون.</p><label>الكمية الفعلية<input name="actual" type="number" min="0" step="${['كيلو', 'لتر'].includes(item.unit) ? '.001' : '1'}" value="${item.stock}" required></label><label>السبب<input name="reason" required placeholder="تلف، جرد، بضاعة افتتاحية…"></label><button class="m-btn primary full" type="submit">حفظ التسوية</button></form><h3>آخر حركات المخزون</h3>${data.stockMoves.filter((m) => m.productId === productId).slice(0, 30).map((m) => `<div class="m-timeline-row"><div><b>${esc(m.reason)}</b><small>${esc(m.ref)} · ${date(m.createdAt)}</small></div><strong>${m.delta > 0 ? '+' : ''}${m.delta} ← ${m.after}</strong></div>`).join('') || '<p class="muted">لم تسجل حركات بعد بدء هذا الإصدار.</p>'}`, 'wide');
}
function bindRetail(root) {
  root.querySelectorAll('[data-action="edit-product"]').forEach((edit) => {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'm-btn tiny secondary'; button.textContent = 'جرد'; button.dataset.retail = 'stock'; button.dataset.id = edit.dataset.id; edit.parentElement.append(button);
  });
  root.addEventListener('click', (event) => {
    const button = event.target.closest('[data-retail]');
    if (!button || !root.contains(button)) return;
    const action = button.dataset.retail, key = button.dataset.id;
    try {
      if (action === 'invoice') openModal(invoiceView(key));
      if (action === 'print-invoice') { const sale = data.sales.find((s) => s.id === key); printDocument(`فاتورة ${sale.code}`, invoiceBody(sale)); }
      if (action === 'return') openModal(returnForm(key));
      if (action === 'stock') openModal(inventoryForm(key));
      if (action === 'expense') openModal(expenseForm());
      if (action === 'print-financial') printDocument(`تقرير ${reportFrom || 'البداية'} — ${reportTo || 'اليوم'}`, document.querySelector('.m-retail-reports').innerHTML);
      if (action === 'reset-period') { reportFrom = ''; reportTo = ''; render(); }
      if (action === 'hold') {
        if (!saleCart.length) throw new Error('السلة فارغة');
        rememberSale();
        const next = clone(data), name = customer(saleDraft.customerId)?.name || `فاتورة ${next.heldSales.length + 1}`;
        next.heldSales.unshift({ id: id('held'), name, cart: clone(saleCart), fields: clone(saleDraft), createdAt: now() });
        next.checkoutDraft = null; commit(next);
        saleCart = []; saleDraft = {}; document.getElementById('sale-form').remove(); closeModal(); view = 'sales'; render(); notify('عُلّقت الفاتورة دون خصم المخزون');
      }
      if (action === 'resume-held') {
        if (saleCart.length) throw new Error('علّق السلة الحالية أو أفرغها قبل فتح فاتورة أخرى');
        const ticket = data.heldSales.find((t) => t.id === key);
        if (!ticket) throw new Error('الفاتورة المعلقة غير موجودة');
        const next = clone(data); next.heldSales = next.heldSales.filter((t) => t.id !== key); next.checkoutDraft = { cart: ticket.cart, fields: ticket.fields }; commit(next);
        saleCart = clone(ticket.cart); saleDraft = clone(ticket.fields); resumeSale();
      }
      if (action === 'discard') openModal(modal('تفريغ السلة؟', '<p>سيتم حذف أصناف السلة الحالية فقط. لن يتغير المخزون أو الفواتير المحفوظة.</p><button class="m-btn primary" data-retail="confirm-discard">تأكيد تفريغ السلة</button><button class="m-btn ghost" data-retail="keep-cart">العودة للسلة</button>'));
      if (action === 'keep-cart') resumeSale();
      if (action === 'confirm-discard') { const next = clone(data); next.checkoutDraft = null; commit(next); saleCart = []; saleDraft = {}; resumeSale(); }
    } catch (error) { notify(error.message, 'err'); }
  });
  for (const [selector, key] of [['[data-report-from]', 'from'], ['[data-report-to]', 'to']]) root.querySelector(selector)?.addEventListener('change', (event) => {
    const previous = [reportFrom, reportTo];
    if (key === 'from') reportFrom = event.target.value; else reportTo = event.target.value;
    if (reportFrom && reportTo && reportFrom > reportTo) { [reportFrom, reportTo] = previous; event.target.value = key === 'from' ? reportFrom : reportTo; notify('بداية الفترة يجب أن تسبق نهايتها', 'warn'); return; }
    render();
  });
}
function filesView() {
  const last = data.settings.lastBackup; return `${header('الملفات والنسخ الاحتياطية', 'احفظ بياناتك خارج التطبيق حتى لا تضيع عند الحذف أو فرمتة الهاتف.', `<button class="m-btn secondary" data-action="restore-backup">${icon('upload')} استرجاع نسخة</button><button class="m-btn primary" data-action="backup">${icon('download')} إنشاء نسخة الآن</button>`)}<div class="m-backup-banner"><span>${icon('shield')}</span><div><b>بياناتك محفوظة محلياً</b><p>يتم إنشاء تذكير تلقائي كل 24 ساعة. احفظ نسخة في التنزيلات أو Google Drive أو أرسلها لنفسك.</p></div><strong>${last ? `آخر نسخة ${date(last)}` : 'لم تنشئ نسخة بعد'}</strong></div><div class="m-file-grid"><section class="m-card"><div class="m-card-head"><div><h3>تصدير التقارير</h3><p>ملفات جاهزة للمشاركة والطباعة</p></div></div><div class="m-file-actions"><button data-action="print-report"><span class="green">${icon('file')}</span><b>تقرير المتجر PDF</b><small>المبيعات والمشتريات والأرصدة</small></button><button data-action="print-customers"><span class="orange">${icon('users')}</span><b>كشف العملاء PDF</b><small>قائمة الديون والتسديدات</small></button><button data-action="print-suppliers"><span class="purple">${icon('layers')}</span><b>كشف الموردين PDF</b><small>ديون المتجر للمحلات</small></button></div></section><section class="m-card"><div class="m-card-head"><div><h3>النسخ السابقة</h3><p>تخزين محلي للنسخ التي أنشأتها</p></div></div>${data.backups.length ? `<div class="m-backup-list">${data.backups.slice(0, 6).map((b) => `<div><span>${icon('archive')}</span><b>${date(b.date)}</b><small>${b.count} سجل</small><button class="m-icon-btn small" data-action="download-backup" data-id="${b.id}">${icon('download')}</button></div>`).join('')}</div>` : empty('archive', 'لا توجد نسخ سابقة', 'أنشئ نسخة احتياطية الآن.')}</section></div><input id="restore-file" type="file" accept="application/json" hidden>`;
}
function settingsView() {
  return `${header('الإعدادات', 'خصص المتجر، العملات، الأصوات والحماية كما يناسبك.', `<button class="m-btn primary" data-action="save-settings">${icon('check')} حفظ الإعدادات</button>`)}<div class="m-settings-grid"><section class="m-card"><div class="m-card-head"><div><h3>بيانات المتجر</h3><p>تظهر هذه البيانات في الفواتير والتقارير</p></div></div><div class="m-form-grid"><label>اسم المتجر<input id="setting-store" value="${esc(data.settings.storeName)}"></label><label>اسم صاحب المتجر<input id="setting-owner" value="${esc(data.settings.owner)}"></label><label>رقم الهاتف<input id="setting-phone" dir="ltr" value="${esc(data.settings.phone)}"></label><label>العملة الافتراضية<select id="setting-currency"><option value="YER" ${data.settings.currency === 'YER' ? 'selected' : ''}>الريال اليمني</option><option value="SAR" ${data.settings.currency === 'SAR' ? 'selected' : ''}>الريال السعودي</option></select></label></div></section><section class="m-card"><div class="m-card-head"><div><h3>الأصوات والتنبيهات</h3><p>تنبيهات محلية تساعدك أثناء العمل</p></div></div><label class="m-switch-row"><span><b>صوت المسح والتنبيهات</b><small>صوت عند نجاح قراءة الباركود أو تسجيل عملية</small></span><input id="setting-sound" type="checkbox" ${data.settings.sound ? 'checked' : ''}><i></i></label><label class="m-switch-row"><span><b>إرشاد صوتي</b><small>قراءة التنبيهات داخل التطبيق بصوت عربي</small></span><input id="setting-voice" type="checkbox" ${data.settings.voice ? 'checked' : ''}><i></i></label><label class="m-switch-row"><span><b>الوضع الليلي</b><small>مظهر مريح للاستخدام ليلاً</small></span><input id="setting-dark" type="checkbox" ${data.settings.theme === 'dark' ? 'checked' : ''}><i></i></label></section><section class="m-card"><div class="m-card-head"><div><h3>قفل التطبيق</h3><p>استخدم رمزاً وبصمة الهاتف عند توفرها</p></div><span class="m-security-icon">${icon('lock')}</span></div><div class="m-lock-box"><div><b>${data.settings.pin ? 'الرمز السري مفعل' : 'أضف رمزاً احتياطياً'}</b><small>يمكن استخدام بصمة الجهاز من شاشة القفل عند دعم المتصفح لها.</small></div><div class="m-row-actions"><button class="m-btn tiny" data-action="set-pin">${icon('lock')} ${data.settings.pin ? 'تغيير الرمز' : 'تفعيل الرمز'}</button><button class="m-btn tiny secondary" data-action="biometric">${icon('fingerprint')} تجربة بصمة الجهاز</button></div></div></section><section class="m-card m-subscription-card"><span class="m-sparkle">✦</span><div><h3>التطبيق مجاني للجميع</h3><p>الوظائف الأساسية وبياناتك المحلية لا تتوقف. إذا أفادك مِيزان يمكنك دعم التطوير باشتراك رمزي اختياري.</p></div><a class="m-btn ghost" href="https://wa.me/message/2PLXHUZRAG2HJ1">تواصل عبر واتساب</a></section></div>`;
}

function selectOptions(list, label, selectedId = '') { return `<option value="">${label}</option>${list.map((x) => `<option value="${x.id}" ${selectedId === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}`; }
function currencyOptions(selectedCurrency = 'YER') { return `<option value="YER" ${selectedCurrency === 'YER' ? 'selected' : ''}>الريال اليمني</option><option value="SAR" ${selectedCurrency === 'SAR' ? 'selected' : ''}>الريال السعودي</option>`; }
function modal(title, body, cls = '') { return `<div class="m-modal-back" data-action="close-modal"><div class="m-modal ${cls}" data-modal-box><div class="m-modal-head"><h3>${title}</h3><button class="m-icon-btn" data-action="close-modal">${icon('x')}</button></div><div class="m-modal-body">${body}</div></div></div>`; }
function productForm(item = {}) { return modal(item.id ? 'تعديل المنتج' : 'إضافة منتج جديد', `<form id="product-form" data-id="${item.id || ''}" class="m-form-grid"><label>اسم المنتج<input name="name" required value="${esc(item.name || '')}" placeholder="مثال: مياه صفا"></label><label>الباركود<div class="m-input-action"><input name="barcode" value="${esc(item.barcode || '')}" placeholder="امسح أو اكتب الكود"><button type="button" data-action="open-camera">${icon('scan')}</button></div></label><label>التصنيف<input name="category" value="${esc(item.category || '')}" placeholder="مواد غذائية"></label><label>الوحدة<select name="unit"><option ${item.unit === 'قطعة' ? 'selected' : ''}>قطعة</option><option ${item.unit === 'كرتون' ? 'selected' : ''}>كرتون</option><option ${item.unit === 'كيلو' ? 'selected' : ''}>كيلو</option><option ${item.unit === 'لتر' ? 'selected' : ''}>لتر</option></select></label><label>سعر الشراء<input name="cost" type="number" min="0" step="any" required value="${item.cost || ''}"></label><label>سعر البيع<input name="price" type="number" min="0" step="any" required value="${item.price || ''}"></label><label>العملة<select name="currency">${currencyOptions(item.currency || data.settings.currency)}</select></label><label>الكمية الحالية<input name="stock" type="number" min="0" step="any" required value="${item.stock ?? 0}"></label><label>حد التنبيه<input name="minStock" type="number" min="0" value="${item.minStock ?? 5}"></label><label class="full">المورد الافتراضي<select name="supplierId"><option value="">بدون مورد</option>${data.suppliers.map((s) => `<option value="${s.id}" ${item.supplierId === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label><div class="m-modal-actions full"><button type="button" class="m-btn ghost" data-action="close-modal">إلغاء</button><button class="m-btn primary" type="submit">${icon('check')} حفظ المنتج</button></div></form>`, 'wide'); }
function customerForm(item = {}) { return modal(item.id ? 'تعديل ملف العميل' : 'إضافة عميل جديد', `<form id="customer-form" data-id="${item.id || ''}" class="m-form-grid"><label>اسم الشخص<input name="name" required value="${esc(item.name || '')}" placeholder="الاسم الكامل"></label><label>رقم الهاتف<input name="phone" value="${esc(item.phone || '')}" placeholder="777 000 000"></label><label>عملة الحساب<select name="currency">${currencyOptions(item.currency || data.settings.currency)}</select></label><label class="full">ملاحظات<textarea name="note" placeholder="ملاحظات السداد أو التعامل">${esc(item.note || '')}</textarea></label><div class="m-modal-actions full"><button type="button" class="m-btn ghost" data-action="close-modal">إلغاء</button><button class="m-btn primary" type="submit">${icon('check')} حفظ الملف</button></div></form>`); }
function supplierForm(item = {}) { return modal(item.id ? 'تعديل ملف المورد' : 'إضافة مورد أو محل', `<form id="supplier-form" data-id="${item.id || ''}" class="m-form-grid"><label>اسم المحل أو المورد<input name="name" required value="${esc(item.name || '')}" placeholder="مثال: محلات الجملة"></label><label>رقم الهاتف<input name="phone" value="${esc(item.phone || '')}"></label><label>عملة الحساب<select name="currency">${currencyOptions(item.currency || data.settings.currency)}</select></label><label class="full">ملاحظات<textarea name="note" placeholder="موعد السداد أو بيانات مهمة">${esc(item.note || '')}</textarea></label><div class="m-modal-actions full"><button type="button" class="m-btn ghost" data-action="close-modal">إلغاء</button><button class="m-btn primary" type="submit">${icon('check')} حفظ المورد</button></div></form>`); }
function saleCartRows() {
  if (!saleCart.length) return '<div class="m-cart-empty">امسح باركود المنتج أو اختره لإضافته إلى الفاتورة.</div>';
  return `<div class="m-cart-list">${saleCart.map((line) => `<div class="m-cart-row"><div class="m-cart-product"><b>${esc(line.name)}</b><small>${money(line.price, line.currency)} · المتوفر ${product(line.productId)?.stock ?? 0} ${esc(line.unit)}</small></div><div class="m-cart-qty"><button type="button" data-cart-action="decrease" data-id="${line.productId}" aria-label="تقليل">−</button><input data-cart-qty="${esc(line.productId)}" aria-label="كمية ${esc(line.name)}" type="number" min="${['كيلو', 'لتر'].includes(line.unit) ? '.001' : '1'}" step="${['كيلو', 'لتر'].includes(line.unit) ? '.001' : '1'}" value="${line.qty}"><button type="button" data-cart-action="increase" data-id="${line.productId}" aria-label="زيادة">+</button></div><strong>${money(core.round(line.qty * line.price), line.currency)}</strong><button type="button" class="m-cart-remove" data-cart-action="remove" data-id="${line.productId}" aria-label="حذف">×</button></div>`).join('')}</div>`;
}
function saleTotals() {
  if (!saleCart.length) return '';
  const values = cartTotals();
  const paid = Number(document.querySelector('#sale-form [name="paid"]')?.value || 0);
  return `<div class="m-cart-total"><span>قبل الخصم ${money(values.subtotal, saleCart[0].currency)} · الخصم ${money(values.discount, saleCart[0].currency)}</span><b>${money(values.total, saleCart[0].currency)}</b></div><p class="m-form-hint">${values.invalid ? 'الخصم غير صالح؛ راجعه قبل الحفظ.' : paid > values.total ? `الباقي للعميل ${money(core.round(paid - values.total), saleCart[0].currency)}` : `المتبقي ${money(core.round(values.total - paid), saleCart[0].currency)}`}</p>`;
}
function refreshSaleCart() {
  const host = document.getElementById('sale-cart-lines');
  if (!host) return;
  host.innerHTML = saleCartRows();
  const totals = document.getElementById('sale-cart-total');
  if (totals) totals.innerHTML = saleTotals();
  const form = document.getElementById('sale-form');
  form.querySelector('[type="submit"]').disabled = !saleCart.length;
  form.querySelector('[data-sale-currency]').value = currencyName[saleCart[0]?.currency || data.settings.currency];
  form.querySelector('.m-sale-cart-head span').textContent = `${saleCart.reduce((sum, line) => sum + line.qty, 0)} قطعة · ${saleCart.length} أصناف`;
  const paid = form.elements.paid;
  if (!form.elements.customerId.value && paid.dataset.manual !== 'true') paid.value = cartTotals().total;
  if (totals) totals.innerHTML = saleTotals();
  rememberSale();
}
function addSaleProduct(item, quantity = 1) {
  if (!item || item.active === false) { notify('اختر منتجاً محفوظاً ومتاحاً للبيع', 'warn'); return false; }
  let qty;
  try { qty = core.quantity(quantity, item); } catch (error) { notify(error.message, 'warn'); return false; }
  const line = saleCart.find((entry) => entry.productId === item.id);
  const nextQty = core.round((line?.qty || 0) + qty, 3);
  if (nextQty > Number(item.stock || 0)) {
    notify(`المتوفر من ${item.name} هو ${item.stock} فقط`, 'warn');
    return false;
  }
  if (saleCart.length && saleCart[0].currency !== item.currency) {
    notify('لا يمكن جمع عملتين في فاتورة واحدة. أنشئ فاتورة منفصلة للعملة الأخرى.', 'warn');
    return false;
  }
  if (line) line.qty = nextQty;
  else saleCart.push({ productId: item.id, name: item.name, price: Number(item.price), qty, currency: item.currency, unit: item.unit, stock: Number(item.stock) });
  refreshSaleCart();
  notify(`أضيف ${item.name} إلى السلة`, 'ok');
  return true;
}
function saleForm() {
  const products = data.products.filter((p) => p.active);
  const body = `<form id="sale-form" data-operation="${esc(saleDraft.operationId || id('checkout'))}" class="m-form-grid">
    ${products.length ? `<div class="m-sale-add full"><label>إضافة منتج محفوظ<select name="productId">${selectOptions(products, 'اختر من بضائع المتجر')}</select></label><label>الكمية<input name="qty" type="number" min="1" value="1"></label><button type="button" class="m-btn secondary" data-action="add-sale-item">${icon('plus')} أضف للسلة</button><button type="button" class="m-btn scan-sale" data-action="open-camera">${icon('scan')} امسح باركود</button></div>` : `<div class="m-no-products full"><b>ما زالت قائمة البضائع فارغة</b><span>أضف اسم المنتج وباركوده مرة واحدة، وبعدها امسح باركوده في كل عملية بيع ليظهر تلقائياً في السلة.</span><button type="button" class="m-btn primary" data-action="create-first-product">${icon('plus')} إضافة أول منتج</button></div>`}
    <section class="m-sale-cart full"><div class="m-sale-cart-head"><b>سلة الفاتورة</b><span>${saleCart.length} منتجات</span></div><div id="sale-cart-lines">${saleCartRows()}</div><div id="sale-cart-total">${saleTotals()}</div></section>
    <label class="full">العميل<select name="customerId"><option value="">بيع نقدي — بدون ملف عميل</option>${data.customers.map((c) => `<option value="${c.id}">${esc(c.name)} · ${currencyName[c.currency]}</option>`).join('')}</select></label>
    <label>المبلغ المستلم<input name="paid" type="number" min="0" step=".01" value="0"></label>
    <label>خصم على الفاتورة<input name="discount" type="number" min="0" step=".01" value="0"></label>
    <label>طريقة السداد<select name="method"><option value="cash">نقداً</option><option value="transfer">تحويل تم استلامه</option></select></label>
    <label>عملة الفاتورة<input data-sale-currency value="${currencyName[saleCart[0]?.currency || data.settings.currency]}" readonly></label>
    <label class="full">إدخال الباركود يدوياً<div class="m-input-action"><input name="saleBarcode" inputmode="numeric" placeholder="رقم الباركود ثم اضغط إضافة"><button type="button" data-action="add-sale-barcode" aria-label="إضافة الباركود">${icon('plus')}</button></div></label>
    <label class="full">ملاحظة<textarea name="note" placeholder="ملاحظة الفاتورة"></textarea></label>
    <div class="m-form-hint full">امسح عدة منتجات بالتتابع؛ كل منتج محفوظ يضاف تلقائياً، وتكرار المسح يزيد كميته في السلة.</div>
    <div class="m-modal-actions full"><button type="button" class="m-btn ghost" data-retail="hold">تعليق الفاتورة</button><button type="button" class="m-btn ghost" data-retail="discard">تفريغ السلة</button><button class="m-btn primary" type="submit" ${saleCart.length ? '' : 'disabled'}>${icon('cart')} حفظ البيع</button></div>
  </form>`;
  return modal('بيع جديد', body, 'wide');
}
function purchaseForm(productId = '', supplierId = '') { return modal('فاتورة شراء وإضافة مخزون', `<form id="purchase-form" class="m-form-grid"><label>المورد<select name="supplierId" required>${selectOptions(data.suppliers, 'اختر المورد', supplierId)}</select></label><label>المنتج<select name="productId" required>${selectOptions(data.products, 'اختر المنتج', productId)}</select></label><label>الكمية الجديدة<input name="qty" type="number" min="1" value="1" required></label><label>سعر شراء الوحدة<input name="price" type="number" min="0" step="any" required></label><label>المدفوع الآن<input name="paid" type="number" min="0" step="any" value="0"></label><label>رقم الفاتورة<input name="code" placeholder="اختياري"></label><label class="full">ملاحظة أو موعد السداد<textarea name="note"></textarea></label><div class="m-modal-actions full"><button type="button" class="m-btn ghost" data-action="close-modal">إلغاء</button><button class="m-btn primary" type="submit">${icon('layers')} حفظ الفاتورة وتحديث المخزون</button></div></form>`); }
function paymentForm(type, accountId) { const account = type === 'customer' ? customer(accountId) : supplier(accountId); return modal(type === 'customer' ? 'تسجيل تسديد من عميل' : 'تسجيل دفعة للمورد', `<form id="payment-form" data-type="${type}" data-account="${accountId}" class="m-form-grid"><div class="m-payment-person full"><span class="m-avatar">${esc(account?.name?.slice(0, 1) || '?')}</span><div><b>${esc(account?.name || '')}</b><small>${currencyName[account?.currency]}</small></div></div><label>المبلغ<input name="amount" type="number" min="0.01" step="any" required autofocus></label><label>العملة<select name="currency">${currencyOptions(account?.currency || data.settings.currency)}</select></label><label class="full">ملاحظة<textarea name="note" placeholder="طريقة الدفع أو ملاحظة"></textarea></label><div class="m-modal-actions full"><button type="button" class="m-btn ghost" data-action="close-modal">إلغاء</button><button class="m-btn primary" type="submit">${icon('check')} حفظ الدفعة</button></div></form>`); }
function pinForm() { return modal('حماية التطبيق', `<form id="pin-form"><p class="m-modal-note">أضف رمزاً احتياطياً من 4 إلى 8 أرقام. تستخدمه عند قفل التطبيق إذا تعذر استخدام بصمة الهاتف.</p><label class="full">الرمز السري<input name="pin" inputmode="numeric" pattern="[0-9]{4,8}" minlength="4" maxlength="8" required placeholder="••••••"></label><div class="m-modal-actions"><button type="button" class="m-btn ghost" data-action="close-modal">إلغاء</button><button class="m-btn primary" type="submit">تفعيل الحماية</button></div></form>`); }

function bindModal() {
  const host = document.getElementById('m-modal-root');
  const productEditor = host.querySelector('#product-form');
  if (productEditor?.dataset.id) {
    const item = product(productEditor.dataset.id);
    productEditor.elements.stock.readOnly = true;
    productEditor.elements.stock.closest('label').insertAdjacentHTML('beforeend', '<small>لتغيير الكمية استخدم زر «جرد» أو فاتورة شراء.</small>');
    if (data.sales.some((s) => s.items.some((line) => line.productId === item.id)) || data.purchases.some((s) => s.items.some((line) => line.productId === item.id))) {
      productEditor.elements.currency.disabled = true; productEditor.elements.unit.disabled = true;
      for (const name of ['currency', 'unit']) { const input = document.createElement('input'); input.type = 'hidden'; input.name = name; input.value = item[name]; productEditor.append(input); }
    }
  }
  const payment = host.querySelector('#payment-form');
  if (payment) { const label = document.createElement('label'); label.textContent = 'طريقة السداد'; label.innerHTML += '<select name="method"><option value="cash">نقداً</option><option value="transfer">تحويل مسجّل</option></select>'; payment.querySelector('.m-modal-actions').before(label); }
  const quantityInput = host.querySelector('#sale-form [name="qty"]');
  if (quantityInput) { quantityInput.min = '.001'; quantityInput.step = '.001'; }
  host.querySelectorAll('[data-action="close-modal"]').forEach((el) => el.addEventListener('click', (e) => { if (el.matches('.m-modal-back') && e.target !== el) return; closeModal(); }));
  host.querySelectorAll('[data-action="open-camera"]').forEach((el) => el.addEventListener('click', openCamera));
  host.querySelector('[data-action="add-sale-item"]')?.addEventListener('click', () => {
    const form = host.querySelector('#sale-form');
    const item = product(form?.elements.productId.value);
    if (addSaleProduct(item, form?.elements.qty.value)) form.elements.qty.value = '1';
  });
  host.querySelector('[data-action="create-first-product"]')?.addEventListener('click', () => {
    rememberSale();
    pendingSaleScan = true;
    openModal(productForm());
  });
  host.onclick = (event) => {
    const button = event.target.closest('[data-cart-action]');
    if (!button) return;
    const lineIndex = saleCart.findIndex((entry) => entry.productId === button.dataset.id);
    if (lineIndex < 0) return;
    if (button.dataset.cartAction === 'remove' || (button.dataset.cartAction === 'decrease' && saleCart[lineIndex].qty <= 1)) saleCart.splice(lineIndex, 1);
    else if (button.dataset.cartAction === 'increase') {
      const item = product(button.dataset.id);
      if (item && core.round(saleCart[lineIndex].qty + 1, 3) <= item.stock) saleCart[lineIndex].qty = core.round(saleCart[lineIndex].qty + 1, 3);
      else return notify(`المتوفر من ${saleCart[lineIndex].name} هو ${item?.stock || 0} فقط`, 'warn');
    } else if (button.dataset.cartAction === 'decrease') saleCart[lineIndex].qty = core.round(saleCart[lineIndex].qty - 1, 3);
    refreshSaleCart();
  };
  host.querySelector('[data-action="add-sale-barcode"]')?.addEventListener('click', () => {
    rememberSale();
    cameraReturn = { kind: 'sale' };
    handleBarcode(host.querySelector('[name="saleBarcode"]').value);
  });
  host.querySelector('[name="saleBarcode"]')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); host.querySelector('[data-action="add-sale-barcode"]').click(); }
  });
  host.querySelector('#sale-form')?.addEventListener('input', (event) => {
    if (event.target.name === 'paid') event.target.dataset.manual = 'true';
    if (['paid', 'discount'].includes(event.target.name)) refreshSaleCart(); else rememberSale();
  });
  host.querySelector('#sale-form')?.addEventListener('change', (event) => {
    const key = event.target.dataset.cartQty;
    if (key) {
      const line = saleCart.find((entry) => entry.productId === key), item = product(key);
      try { const qty = core.quantity(event.target.value, item); if (qty > item.stock) throw new Error('الكمية تتجاوز المخزون'); line.qty = qty; } catch (error) { notify(error.message, 'warn'); }
      refreshSaleCart();
    } else rememberSale();
  });
  host.querySelector('#sale-form [name="customerId"]')?.addEventListener('change', () => {
    const form = host.querySelector('#sale-form');
    delete form.elements.paid.dataset.manual;
    if (form.elements.customerId.value) form.elements.paid.value = '0';
    refreshSaleCart();
  });
  host.querySelectorAll('form').forEach((form) => form.addEventListener('submit', handleSubmit));
  const returns = host.querySelector('#return-form');
  returns?.addEventListener('input', () => {
    const values = Object.fromEntries(new FormData(returns));
    const quantities = Object.fromEntries(Object.entries(values).filter(([key]) => key.startsWith('return-')).map(([key, value]) => [key.slice(7), value]));
    try { const { record } = core.returnSale(data, returns.dataset.sale, quantities, values.reason, { id: returns.dataset.operation, createdAt: now() }); document.getElementById('return-preview').textContent = `قيمة المرتجع ${money(record.total, record.currency)} · تخفيض الدين ${money(record.debtReduction, record.currency)} · أعد للعميل ${money(record.refund, record.currency)}`; }
    catch (error) { document.getElementById('return-preview').textContent = error.message; }
  });
}
function openModal(html) { document.getElementById('m-modal-root').innerHTML = html; bindModal(); }
function stopCamera() {
  window.AndroidBridge?.stopScanner?.();
  document.getElementById('m-scanner-root')?.remove();
  if (cameraStream) { cameraStream.getTracks().forEach((t) => t.stop()); cameraStream = null; }
}
function rememberSale() {
  const form = document.getElementById('sale-form');
  if (!form) return;
  saleDraft = { ...Object.fromEntries(new FormData(form)), paidManual: form.elements.paid.dataset.manual === 'true', operationId: form.dataset.operation };
  data.checkoutDraft = saleCart.length ? { cart: clone(saleCart), fields: clone(saleDraft) } : null;
  try { save(); } catch (error) { toast(error.message, 'err'); }
}
function resumeSale() {
  openModal(saleForm());
  const form = document.getElementById('sale-form');
  for (const [key, value] of Object.entries(saleDraft)) if (form.elements[key]) form.elements[key].value = value;
  if (saleDraft.paidManual) form.elements.paid.dataset.manual = 'true';
  refreshSaleCart();
}
function closeModal() {
  rememberSale();
  stopCamera();
  document.getElementById('m-modal-root').innerHTML = '';
  if (pendingSaleScan) { pendingSaleScan = false; resumeSale(); }
}
async function openCamera(event) {
  const sourceForm = event?.currentTarget?.closest('form');
  cameraReturn = { kind: sourceForm?.id === 'product-form' ? 'product' : sourceForm?.id === 'sale-form' ? 'sale' : 'lookup', id: sourceForm?.dataset.id || '' };
  if (sourceForm?.id === 'product-form') productDraft = Object.fromEntries(new FormData(sourceForm));
  if (sourceForm?.id === 'sale-form') rememberSale();
  if (window.AndroidBridge?.scanBarcode) {
    window.AndroidBridge.scanBarcode();
    return;
  }
  const scannerRoot = document.createElement('div'); scannerRoot.id = 'm-scanner-root';
  scannerRoot.innerHTML = modal('مسح باركود المنتج', '<div class="m-camera"><video id="camera-video" autoplay playsinline></video><div class="m-camera-line"></div></div><p class="m-camera-help">وجّه الكاميرا إلى الباركود. أبعد المنتج قبل مسحه مرة أخرى لزيادة الكمية.</p><button class="m-btn primary" type="button" data-stop-camera>العودة إلى الفاتورة</button>');
  document.body.append(scannerRoot);
  scannerRoot.querySelectorAll('[data-action="close-modal"], [data-stop-camera]').forEach((button) => button.addEventListener('click', (event) => { if (!button.classList.contains('m-modal-back') || event.target === button) stopCamera(); }));
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('الكاميرا غير مدعومة في هذا المتصفح');
    cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } });
    const video = document.getElementById('camera-video'); if (video) video.srcObject = cameraStream;
    if ('BarcodeDetector' in window) {
      const detector = new BarcodeDetector();
      let lastCode = '', lastSeen = 0;
      const scan = async () => { if (!cameraStream || !document.getElementById('camera-video')) return; try { const codes = await detector.detect(video); const code = codes[0]?.rawValue; if (code) { const time = Date.now(); const accept = code !== lastCode || time - lastSeen > 1500; lastCode = code; lastSeen = time; if (accept) handleBarcode(code); } } catch { /* نحاول الإطار التالي */ } if (cameraStream) requestAnimationFrame(scan); };
      video?.addEventListener('loadeddata', scan, { once: true });
    } else throw new Error('قارئ الباركود غير متوفر في هذا الهاتف. أدخل الرقم في حقل الباركود.');
  } catch (error) { stopCamera(); notify(error.message || 'تعذر فتح الكاميرا', 'err'); }
}
function handleBarcode(rawCode) {
  const code = String(rawCode || '').trim();
  if (!code) return;
  const existing = product(data.products.find((item) => item.barcode === code)?.id);
  if (cameraReturn?.kind === 'product') {
    stopCamera();
    const field = document.querySelector('#product-form [name="barcode"]');
    if (field) field.value = code;
    else openModal(productForm({ ...productDraft, id: cameraReturn.id, barcode: code }));
    notify(existing ? `الباركود مسجل للمنتج ${existing.name}` : 'أكمل بيانات المنتج لحفظ هذا الباركود', existing ? 'warn' : 'ok');
    cameraReturn = null;
    return;
  }
  if (existing && cameraReturn?.kind === 'sale') {
    const added = addSaleProduct(existing);
    window.AndroidBridge?.scanFeedback?.(added ? `${existing.name} · الكمية ${saleCart.find((line) => line.productId === existing.id)?.qty} · الإجمالي ${money(saleCart.reduce((sum, line) => sum + line.qty * line.price, 0), saleCart[0]?.currency)}` : `لم يضف ${existing.name}: تحقق من المخزون والعملة`);
    const input = document.querySelector('[name="saleBarcode"]'); if (input) input.value = '';
    return;
  }
  if (existing) {
    stopCamera();
    view = 'products'; search = existing.barcode; currencyFilter = 'all'; render();
    notify(`تم العثور على ${existing.name}`);
    cameraReturn = null;
    return;
  }
  stopCamera();
  pendingSaleScan = cameraReturn?.kind === 'sale';
  if (pendingSaleScan) rememberSale();
  openModal(productForm({ barcode: code, currency: data.settings.currency }));
  notify('هذا الباركود غير محفوظ. أضف بيانات المنتج مرة واحدة.', 'warn');
  cameraReturn = null;
}
function printDocument(title, body) {
  document.querySelector('.m-print-sheet')?.remove();
  const sheet = document.createElement('div'); sheet.className = 'm-print-sheet';
  sheet.innerHTML = `<div class="print-head"><h1>${esc(data.settings.storeName)}</h1><p>${esc(title)} · ${date(now())}</p></div>${body}<div class="print-foot">تم إنشاء هذا الكشف من تطبيق مِيزان</div>`;
  document.body.appendChild(sheet);
  const clean = () => sheet.remove();
  if (window.AndroidBridge?.printDocument) { window.onMizanPrintFinished = clean; requestAnimationFrame(() => window.AndroidBridge.printDocument(title)); }
  else { window.addEventListener('afterprint', clean, { once: true }); window.print(); }
}
function printCustomer(idValue) {
  const c = customer(idValue);
  const entries = [
    ...data.sales.filter((s) => s.customerId === idValue).map((s) => ({ at: s.createdAt, label: `فاتورة ${s.code}`, debit: s.total, credit: s.paid })),
    ...data.payments.filter((p) => p.type === 'customer' && p.accountId === idValue).map((p) => ({ at: p.createdAt, label: `تسديد ${p.note || ''}`, debit: 0, credit: p.amount })),
    ...data.returns.filter((r) => r.customerId === idValue).map((r) => ({ at: r.createdAt, label: `مرتجع ${r.code} (أُعيد ${money(r.refund, r.currency)})`, debit: 0, credit: core.round(r.total - r.refund) })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  let running = 0;
  const rows = entries.map((entry) => { running = core.round(running + entry.debit - entry.credit); return `<tr><td>${date(entry.at)}</td><td>${esc(entry.label)}</td><td>${money(entry.debit, c.currency)}</td><td>${money(entry.credit, c.currency)}</td><td>${money(running, c.currency)}</td></tr>`; }).join('');
  printDocument(`كشف حساب العميل: ${c.name}`, `<h2>${esc(c.name)}</h2><p>${esc(c.phone || '—')} · ${currencyName[c.currency]}</p><table><thead><tr><th>التاريخ</th><th>البيان</th><th>مدين</th><th>مسدد / تخفيض دين</th><th>الرصيد</th></tr></thead><tbody>${rows || '<tr><td colspan="5">لا توجد حركة</td></tr>'}</tbody></table><h3>الرصيد: ${money(balanceForCustomer(idValue, c.currency), c.currency)}</h3>`);
}
function printSupplier(idValue) { const s = supplier(idValue); const rows = data.purchases.filter((p) => p.supplierId === idValue).map((p) => `<tr><td>${date(p.createdAt)}</td><td>فاتورة ${esc(p.code)}</td><td>${money(p.total, p.currency)}</td><td>${money(p.paid, p.currency)}</td><td>${money(Math.max(0, p.total - p.paid), p.currency)}</td></tr>`).join(''); printDocument(`كشف حساب المورد: ${s.name}`, `<h2>${esc(s.name)}</h2><p>رقم الهاتف: ${esc(s.phone || '—')} · العملة: ${currencyName[s.currency]}</p><table><thead><tr><th>التاريخ</th><th>البيان</th><th>الإجمالي</th><th>المدفوع</th><th>المتبقي</th></tr></thead><tbody>${rows || '<tr><td colspan="5">لا توجد حركة</td></tr>'}</tbody></table><h3>المستحق للمورد: ${money(Math.max(0, balanceForSupplier(idValue, s.currency)), s.currency)}</h3>`); }
function printReport() {
  printDocument('تقرير المتجر — كل الفترات', `${core.report(data).map((row) => `<h2>${currencyName[row.currency]}</h2><p>المبيعات: ${money(row.sales, row.currency)} · المرتجعات: ${money(row.returns, row.currency)} · الصافي: ${money(row.revenue, row.currency)}</p><p>المصروفات: ${money(row.expenses, row.currency)} · الربح بعد المصروفات المسجلة: ${row.netProfit === null ? 'غير متاح؛ تكلفة الفواتير القديمة غير مكتملة' : money(row.netProfit, row.currency)}</p>`).join('')}<h3>أرصدة العملاء</h3><ul>${data.customers.map((c) => `<li>${esc(c.name)}: ${money(balanceForCustomer(c.id, c.currency), c.currency)}</li>`).join('')}</ul><h3>أرصدة الموردين</h3><ul>${data.suppliers.map((s) => `<li>${esc(s.name)}: ${money(balanceForSupplier(s.id, s.currency), s.currency)}</li>`).join('')}</ul>`);
}
function snapshotRecord() {
  const snapshot = { version: 2, app: 'mizan', date: now(), data: clone({ ...data, backups: [] }) };
  return { id: id('backup'), date: snapshot.date, count: data.products.length + data.customers.length + data.suppliers.length + data.sales.length + data.purchases.length, snapshot };
}
function downloadBackup(record) {
  const text = JSON.stringify(record.snapshot, null, 2), filename = `mizan-backup-${record.date.slice(0, 10)}.json`;
  if (window.AndroidBridge?.saveTextFile) window.AndroidBridge.saveTextFile(filename, text, 'application/json');
  else { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
}
function backup(download = true) {
  rememberSale();
  const record = snapshotRecord(), next = clone(data);
  next.backups = [record, ...next.backups].slice(0, 3); next.settings.lastBackup = record.date;
  try { commit(next); if (download) downloadBackup(record); notify('أُنشئت نسخة محلية. أكمل حفظ الملف خارج التطبيق لحمايتها من حذف التطبيق.'); render(); }
  catch (error) { notify(error.message, 'err'); }
}
function maybeBackup() {
  if (!data.settings.lastBackup || Date.now() - new Date(data.settings.lastBackup).getTime() > 86400000) {
    const record = snapshotRecord(), next = clone(data);
    next.backups = [record, ...next.backups].slice(0, 3); next.settings.lastBackup = record.date; commit(next);
  }
}
function lockScreen() { if (!data.settings.pin) { openModal(pinForm()); return; } stopCamera(); locked = true; render(); }
function renderLock() { document.getElementById('app').innerHTML = `<div class="m-lock-screen"><div class="m-lock-card"><span class="m-brand-mark">م</span><h1>${esc(data.settings.storeName)}</h1><p>التطبيق مقفل لحماية بيانات متجرك</p><form id="unlock-form"><input name="pin" inputmode="numeric" type="password" placeholder="أدخل الرمز السري" autofocus required><button class="m-btn primary" type="submit">${icon('lock')} فتح التطبيق</button></form><button class="m-biometric" data-action="biometric">${icon('fingerprint')} فتح ببصمة الهاتف</button><small>بياناتك محفوظة محلياً داخل هذا الجهاز</small></div></div>`; }

function render() { applyTheme(); if (locked) { renderLock(); return; } const views = { dashboard, products: productsView, customers: customersView, suppliers: suppliersView, sales: salesView, reports: retailReportsView, files: filesView, settings: settingsView }; document.getElementById('app').innerHTML = layout((views[view] || dashboard)()); bind(); }
function bind() {
  const root = document.querySelector('.mizan-app');
  bindRetail(root);
  root.querySelectorAll('[data-action="navigate"]').forEach((el) => el.addEventListener('click', () => { view = el.dataset.view; search = ''; selected = { customer: null, supplier: null }; root.classList.remove('menu-open'); render(); }));
  root.querySelectorAll('[data-action="toggle-menu"]').forEach((el) => el.addEventListener('click', () => root.classList.toggle('menu-open')));
  root.querySelectorAll('[data-action="open-product"]').forEach((el) => el.addEventListener('click', () => openModal(productForm())));
  root.querySelectorAll('[data-action="edit-product"]').forEach((el) => el.addEventListener('click', () => openModal(productForm(product(el.dataset.id)))));
  root.querySelectorAll('[data-action="open-customer"]').forEach((el) => el.addEventListener('click', () => openModal(customerForm())));
  root.querySelectorAll('[data-action="edit-customer"]').forEach((el) => el.addEventListener('click', () => openModal(customerForm(customer(el.dataset.id)))));
  root.querySelectorAll('[data-action="open-supplier"]').forEach((el) => el.addEventListener('click', () => openModal(supplierForm())));
  root.querySelectorAll('[data-action="edit-supplier"]').forEach((el) => el.addEventListener('click', () => openModal(supplierForm(supplier(el.dataset.id)))));
  root.querySelectorAll('[data-action="open-sale"]').forEach((el) => el.addEventListener('click', () => { pendingSaleScan = false; resumeSale(); }));
  root.querySelectorAll('[data-action="open-purchase"]').forEach((el) => el.addEventListener('click', () => openModal(purchaseForm(el.dataset.product || '', el.dataset.supplier || ''))));
  root.querySelectorAll('[data-action="open-payment"]').forEach((el) => el.addEventListener('click', () => openModal(paymentForm(el.dataset.type, el.dataset.id))));
  root.querySelectorAll('[data-action="open-camera"]').forEach((el) => el.addEventListener('click', openCamera));
  root.querySelectorAll('[data-action="close-modal"]').forEach((el) => el.addEventListener('click', (e) => { if (e.target === el || el.closest('.m-modal')) closeModal(); }));
  root.querySelectorAll('[data-action="view-customer"]').forEach((el) => el.addEventListener('click', () => { selected.customer = el.dataset.id; render(); }));
  root.querySelectorAll('[data-action="view-supplier"]').forEach((el) => el.addEventListener('click', () => { selected.supplier = el.dataset.id; render(); }));
  root.querySelectorAll('[data-action="back-customers"]').forEach((el) => el.addEventListener('click', () => { selected.customer = null; render(); }));
  root.querySelectorAll('[data-action="back-suppliers"]').forEach((el) => el.addEventListener('click', () => { selected.supplier = null; render(); }));
  root.querySelectorAll('[data-action="backup"]').forEach((el) => el.addEventListener('click', () => backup(true)));
  root.querySelectorAll('[data-action="restore-backup"]').forEach((el) => el.addEventListener('click', () => root.querySelector('#restore-file')?.click()));
  root.querySelector('#restore-file')?.addEventListener('change', restoreFile);
  const filter = root.querySelector('[data-filter-currency]');
  if (filter) { filter.value = currencyFilter; filter.addEventListener('change', () => { currencyFilter = filter.value; render(); }); }
  root.querySelector('#setting-dark')?.addEventListener('change', (event) => { data.settings.theme = event.target.checked ? 'dark' : 'light'; save(); applyTheme(); });
  root.querySelectorAll('[data-action="set-pin"]').forEach((el) => el.addEventListener('click', () => openModal(pinForm())));
  root.querySelectorAll('[data-action="lock-now"]').forEach((el) => el.addEventListener('click', lockScreen));
  root.querySelectorAll('[data-action="biometric"]').forEach((el) => el.addEventListener('click', biometric));
  root.querySelectorAll('[data-action="save-settings"]').forEach((el) => el.addEventListener('click', () => {
    data.settings.storeName = root.querySelector('#setting-store')?.value.trim() || 'متجري';
    data.settings.owner = root.querySelector('#setting-owner')?.value.trim() || 'صاحب المتجر';
    data.settings.phone = root.querySelector('#setting-phone')?.value.trim() || '';
    data.settings.currency = root.querySelector('#setting-currency')?.value || 'YER';
    data.settings.sound = !!root.querySelector('#setting-sound')?.checked;
    data.settings.voice = !!root.querySelector('#setting-voice')?.checked;
    data.settings.theme = root.querySelector('#setting-dark')?.checked ? 'dark' : 'light';
    save(); notify('تم حفظ الإعدادات'); render();
  }));
  root.querySelectorAll('[data-action="notifications"]').forEach((el) => el.addEventListener('click', () => {
    const lowCount = data.products.filter((p) => p.stock <= p.minStock).length;
    notify(lowCount ? `لديك ${lowCount} منتجات وصلت إلى حد المخزون المنخفض` : 'لا توجد تنبيهات جديدة', lowCount ? 'warn' : 'ok');
  }));
  root.querySelectorAll('[data-action="download-backup"]').forEach((el) => el.addEventListener('click', () => {
    const record = data.backups.find((b) => b.id === el.dataset.id); if (!record) return;
    const text = JSON.stringify(record.snapshot, null, 2); if (window.AndroidBridge?.saveTextFile) window.AndroidBridge.saveTextFile(`mizan-backup-${record.date.slice(0, 10)}.json`, text, 'application/json'); else { const blob = new Blob([text], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `mizan-backup-${record.date.slice(0, 10)}.json`; a.click(); URL.revokeObjectURL(a.href); }
  }));
  root.querySelectorAll('[data-action="print-customer"]').forEach((el) => el.addEventListener('click', () => printCustomer(el.dataset.id)));
  root.querySelectorAll('[data-action="print-supplier"]').forEach((el) => el.addEventListener('click', () => printSupplier(el.dataset.id)));
  root.querySelectorAll('[data-action="print-report"]').forEach((el) => el.addEventListener('click', printReport));
  root.querySelectorAll('[data-action="print-customers"]').forEach((el) => el.addEventListener('click', () => printDocument('كشف العملاء', `<table><thead><tr><th>العميل</th><th>الهاتف</th><th>الرصيد</th></tr></thead><tbody>${data.customers.map((c) => `<tr><td>${esc(c.name)}</td><td>${esc(c.phone || '—')}</td><td>${money(Math.max(0, balanceForCustomer(c.id, c.currency)), c.currency)}</td></tr>`).join('')}</tbody></table>`)));
  root.querySelectorAll('[data-action="print-suppliers"]').forEach((el) => el.addEventListener('click', () => printDocument('كشف الموردين', `<table><thead><tr><th>المورد</th><th>الهاتف</th><th>المستحق</th></tr></thead><tbody>${data.suppliers.map((s) => `<tr><td>${esc(s.name)}</td><td>${esc(s.phone || '—')}</td><td>${money(Math.max(0, balanceForSupplier(s.id, s.currency)), s.currency)}</td></tr>`).join('')}</tbody></table>`)));
  root.querySelector('#global-search')?.addEventListener('input', (e) => { search = e.target.value; const value = search.toLowerCase(); const results = [...data.customers.map((x) => ({ ...x, kind: 'customer' })), ...data.suppliers.map((x) => ({ ...x, kind: 'supplier' })), ...data.products.map((x) => ({ ...x, kind: 'product' }))].filter((x) => `${x.name} ${x.phone || ''} ${x.barcode || ''}`.toLowerCase().includes(value)).slice(0, 6); const box = root.querySelector('#global-results'); if (!value) { box.innerHTML = ''; return; } box.innerHTML = results.map((x) => `<button data-global-kind="${x.kind}" data-global-id="${x.id}">${icon(x.kind === 'customer' ? 'user' : x.kind === 'supplier' ? 'layers' : 'box')}<span>${esc(x.name)}</span><small>${x.kind === 'customer' ? 'عميل' : x.kind === 'supplier' ? 'مورد' : 'منتج'}</small></button>`).join('') || `<span class="global-empty">لا توجد نتائج</span>`; box.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { if (b.dataset.globalKind === 'customer') { view = 'customers'; selected.customer = b.dataset.globalId; } else if (b.dataset.globalKind === 'supplier') { view = 'suppliers'; selected.supplier = b.dataset.globalId; } else view = 'products'; search = ''; render(); })); });
  root.querySelectorAll('[data-local-search]').forEach((el) => el.addEventListener('input', (e) => { search = e.target.value; render(); const input = document.querySelector('[data-local-search]'); input?.focus(); input?.setSelectionRange(search.length, search.length); }));
  root.querySelectorAll('form').forEach((form) => form.addEventListener('submit', handleSubmit));
}
async function handleSubmit(e) {
  e.preventDefault(); const form = e.currentTarget; const fd = new FormData(form);
  if (form.dataset.completed === 'true') return;
  if (form.id === 'purchase-form') {
    const p = product(fd.get('productId')); const s = supplier(fd.get('supplierId'));
    if (p && s && p.currency !== s.currency) return notify('اختر مورداً بنفس عملة المنتج حتى لا يتغير سعره إلى عملة أخرى', 'warn');
    const qty = Number(fd.get('qty')); const price = Number(fd.get('price')); const paid = Number(fd.get('paid'));
    if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price < 0 || !Number.isFinite(paid) || paid < 0) return notify('تحقق من الكمية والأسعار والمبلغ المدفوع', 'warn');
  }
  if (form.id === 'payment-form') {
    const amount = Number(fd.get('amount'));
    if (!Number.isFinite(amount) || amount <= 0) return notify('أدخل مبلغاً أكبر من صفر', 'warn');
    const account = form.dataset.type === 'customer' ? customer(form.dataset.account) : supplier(form.dataset.account);
    if (!account || account.currency !== fd.get('currency')) return notify('اختر نفس عملة الحساب لتسجيل التسديد', 'warn');
  }
  const previous = clone(data);
  try {
   if (form.id === 'return-form') {
    const quantities = Object.fromEntries([...fd].filter(([key]) => key.startsWith('return-')).map(([key, value]) => [key.slice(7), value]));
    const result = core.returnSale(data, form.dataset.sale, quantities, fd.get('reason'), { id: form.dataset.operation, createdAt: now() });
    commit(result.state); form.dataset.completed = 'true'; closeModal(); render(); openModal(invoiceView(result.record.saleId));
    notify(`سُجل المرتجع. المبلغ المعاد للعميل ${money(result.record.refund, result.record.currency)}`); return;
   }
   if (form.id === 'stock-count-form') {
    const result = core.stockCount(data, form.dataset.id, fd.get('actual'), fd.get('reason'), { id: form.dataset.operation, createdAt: now() });
    commit(result.state); form.dataset.completed = 'true'; closeModal(); render(); notify('تم حفظ الجرد وحركة المخزون'); return;
   }
   if (form.id === 'expense-form') {
    const name = String(fd.get('name') || '').trim(); if (!name) throw new Error('اكتب بيان المصروف');
    const total = core.number(fd.get('amount'), 'المصروف', { min: .01 });
    const next = clone(data); const record = { id: form.dataset.operation, name, total, currency: fd.get('currency'), method: fd.get('method'), createdAt: now() };
    if (!CURRENCIES[record.currency] || !['cash', 'transfer'].includes(record.method)) throw new Error('تحقق من العملة وطريقة السداد');
    next.expenses.unshift(record); next.logs.unshift({ id: record.id, action: 'مصروف', detail: name, createdAt: record.createdAt });
    commit(next); form.dataset.completed = 'true'; closeModal(); render(); notify('تم تسجيل المصروف'); return;
   }
   if (form.id === 'product-form') {
    const item = data.products.find((x) => x.id === form.dataset.id);
    const barcode = String(fd.get('barcode') || '').trim();
    const duplicate = barcode && data.products.some((x) => x.barcode === barcode && x.id !== item?.id);
    if (duplicate) return notify('هذا الباركود محفوظ لمنتج آخر. ابحث عنه وأضفه مباشرة إلى السلة.', 'warn');
    const record = { id: item?.id || id('product'), name: String(fd.get('name')).trim(), barcode, category: String(fd.get('category') || '').trim(), unit: fd.get('unit'), cost: Number(fd.get('cost')), price: Number(fd.get('price')), currency: fd.get('currency'), stock: Number(fd.get('stock')), minStock: Number(fd.get('minStock') || 0), supplierId: fd.get('supplierId') || '', active: true, createdAt: item?.createdAt || now() };
    if (!record.name) return;
    if (![record.cost, record.price, record.stock, record.minStock].every((value) => Number.isFinite(value) && value >= 0)) return notify('الأسعار والكميات يجب أن تكون أرقاماً صحيحة غير سالبة', 'warn');
    if (!CURRENCIES[record.currency]) throw new Error('اختر عملة صالحة');
    core.number(record.price, 'سعر البيع'); core.number(record.cost, 'سعر الشراء');
    if (item && record.stock !== item.stock) throw new Error('استخدم جرد المخزون لتغيير الكمية مع تسجيل السبب');
    const hasHistory = item && (data.sales.some((s) => s.items.some((line) => line.productId === item.id)) || data.purchases.some((s) => s.items.some((line) => line.productId === item.id)));
    if (hasHistory && (item.currency !== record.currency || item.unit !== record.unit)) throw new Error('وحدة وعملة المنتج مرتبطة بفواتير سابقة؛ سجل منتجاً منفصلاً بالوحدة أو العملة الجديدة');
    if (record.stock) core.quantity(record.stock, record);
    if (item) Object.assign(item, record); else {
      data.products.unshift(record);
      data.stockMoves.unshift({ id: id('move'), productId: record.id, name: record.name, delta: record.stock, after: record.stock, reason: 'مخزون افتتاحي', ref: 'إضافة المنتج', createdAt: now() });
    }
    log(item ? 'تعديل منتج' : 'إضافة منتج', record.name); save();
    const returnToSale = pendingSaleScan;
    pendingSaleScan = false;
    closeModal();
    if (returnToSale) { render(); resumeSale(); addSaleProduct(record); }
    else { notify(item ? 'تم تحديث المنتج' : 'تمت إضافة المنتج'); render(); }
   }
  if (form.id === 'customer-form') { const item = data.customers.find((x) => x.id === form.dataset.id); const record = { id: item?.id || id('customer'), name: String(fd.get('name')).trim(), phone: String(fd.get('phone') || '').trim(), currency: fd.get('currency'), note: String(fd.get('note') || '').trim(), createdAt: item?.createdAt || now() }; if (!record.name || !CURRENCIES[record.currency]) throw new Error('تحقق من اسم العميل وعملة الحساب'); if (item && item.currency !== record.currency && (data.sales.some((s) => s.customerId === item.id) || data.payments.some((p) => p.type === 'customer' && p.accountId === item.id))) throw new Error('عملة الحساب مرتبطة بحركة سابقة؛ أضف حساباً منفصلاً للعملة الأخرى'); if (item) Object.assign(item, record); else data.customers.unshift(record); log(item ? 'تعديل عميل' : 'إضافة عميل', record.name); save(); closeModal(); notify(item ? 'تم تحديث ملف العميل' : 'تمت إضافة العميل'); render(); }
  if (form.id === 'supplier-form') { const item = data.suppliers.find((x) => x.id === form.dataset.id); const record = { id: item?.id || id('supplier'), name: String(fd.get('name')).trim(), phone: String(fd.get('phone') || '').trim(), currency: fd.get('currency'), note: String(fd.get('note') || '').trim(), createdAt: item?.createdAt || now() }; if (!record.name || !CURRENCIES[record.currency]) throw new Error('تحقق من اسم المورد وعملة الحساب'); if (item && item.currency !== record.currency && (data.purchases.some((s) => s.supplierId === item.id) || data.payments.some((p) => p.type === 'supplier' && p.accountId === item.id))) throw new Error('عملة المورد مرتبطة بحركة سابقة؛ أضف حساباً منفصلاً للعملة الأخرى'); if (item) Object.assign(item, record); else data.suppliers.unshift(record); log(item ? 'تعديل مورد' : 'إضافة مورد', record.name); save(); closeModal(); notify(item ? 'تم تحديث ملف المورد' : 'تمت إضافة المورد'); render(); }
   if (form.id === 'sale-form') {
    const result = core.checkout(data, saleCart, { ...Object.fromEntries(fd), operationId: form.dataset.operation }, transactionMeta('sale'));
    commit(result.state);
    form.dataset.completed = 'true';
    saleCart = []; saleDraft = {}; form.remove(); closeModal();
    view = 'sales'; search = ''; render(); openModal(invoiceView(result.record.id));
    notify(`حُفظت الفاتورة ${result.record.code}`);
   }
  if (form.id === 'purchase-form') {
    const p = product(fd.get('productId')), s = supplier(fd.get('supplierId'));
    if (!p || !s) throw new Error('اختر المنتج والمورد');
    const qty = core.quantity(fd.get('qty'), p), price = core.number(fd.get('price'), 'سعر الشراء');
    const paid = core.number(fd.get('paid') || 0, 'المدفوع'), total = core.round(qty * price);
    if (paid > total) throw new Error('المدفوع أكبر من فاتورة الشراء');
    const oldStock = p.stock, oldCost = p.cost;
    const purchase = { id: id('purchase'), code: String(fd.get('code') || `PUR-${String(data.purchases.length + 2001).padStart(4, '0')}`), supplierId: s.id, items: [{ productId: p.id, name: p.name, qty, price, currency: p.currency }], total, paid, currency: p.currency, method: 'cash', createdAt: now(), note: String(fd.get('note') || '') };
    p.stock = core.round(oldStock + qty, 3); p.cost = core.round(oldStock > 0 ? (oldStock * oldCost + qty * price) / p.stock : price, 6);
    data.purchases.unshift(purchase); data.stockMoves.unshift({ id: id('move'), productId: p.id, name: p.name, delta: qty, after: p.stock, reason: 'شراء', ref: purchase.code, createdAt: purchase.createdAt });
    log('إضافة فاتورة شراء', purchase.code); save(); form.dataset.completed = 'true'; closeModal(); notify('تم حفظ فاتورة الشراء وتحديث المخزون'); render();
  }
  if (form.id === 'payment-form') { const amount = core.number(fd.get('amount'), 'مبلغ الدفعة', { min: .01 }); const balance = core.accountBalance(data, form.dataset.type, form.dataset.account, fd.get('currency')); if (amount > balance) throw new Error('الدفعة تتجاوز الرصيد المستحق. سجّل مبلغاً يطابق الدين أو يقل عنه.'); data.payments.unshift({ id: id('payment'), type: form.dataset.type, accountId: form.dataset.account, amount, currency: fd.get('currency'), method: fd.get('method') || 'cash', note: String(fd.get('note') || ''), createdAt: now() }); log('تسجيل دفعة', money(amount, fd.get('currency'))); save(); form.dataset.completed = 'true'; closeModal(); notify('تم تسجيل الدفعة بنجاح'); render(); }
  if (form.id === 'pin-form') { data.settings.pin = String(fd.get('pin')); data.settings.lock = true; save(); closeModal(); notify('تم تفعيل قفل التطبيق'); render(); }
  if (form.id === 'unlock-form') { if (String(fd.get('pin')) !== data.settings.pin) return notify('الرمز غير صحيح', 'err'); locked = false; render(); }
  } catch (error) { data = previous; notify(error.message || 'تعذر حفظ العملية. حاول مرة أخرى.', 'err'); }
}
function restoreFile(e) {
  const file = e.target.files?.[0]; if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const previous = clone(data);
    try {
      const imported = JSON.parse(reader.result).data;
      if (!imported || !Array.isArray(imported.products)) throw new Error('الملف ليس نسخة مِيزان صالحة');
      for (const key of Object.keys(seed).filter((key) => Array.isArray(seed[key]))) {
        if (imported[key] !== undefined && !Array.isArray(imported[key])) throw new Error('الملف ليس نسخة مِيزان صالحة');
      }
      if (imported.products.some((p) => !p.id || !p.name || ![p.price, p.cost, p.stock].every((value) => Number.isFinite(Number(value)) && Number(value) >= 0))) throw new Error('توجد بيانات منتجات غير صالحة في هذه النسخة');
      if (imported.products.some((p) => !/^[\w-]{1,100}$/.test(p.id))) throw new Error('معرف منتج غير صالح في النسخة');
      const ids = imported.products.map((p) => p.id);
      if (new Set(ids).size !== ids.length) throw new Error('معرفات منتجات مكررة في النسخة');
      const barcodes = imported.products.map((p) => String(p.barcode || '').trim()).filter(Boolean);
      if (new Set(barcodes).size !== barcodes.length) throw new Error('باركود مكرر في النسخة');
      for (const key of ['customers', 'suppliers', 'sales', 'purchases', 'payments', 'returns', 'heldSales']) {
        if ((imported[key] || []).some((r) => !r || !/^[\w-]{1,100}$/.test(r.id))) throw new Error('سجلات غير صالحة في النسخة');
      }
      for (const key of ['sales', 'purchases']) {
        if ((imported[key] || []).some((r) => !Array.isArray(r.items) || !CURRENCIES[r.currency] || !Number.isFinite(Number(r.total)) || !Number.isFinite(Number(r.paid)) || Number(r.paid) < 0 || Number(r.total) < Number(r.paid) || !Number.isFinite(Date.parse(r.createdAt)))) throw new Error('فواتير غير صالحة في النسخة');
      }
      if (!window.confirm(`استبدال بيانات المتجر بهذه النسخة (${imported.products.length} منتج)؟ ستُحفظ نسخة محلية من بياناتك الحالية قبل الاستبدال.`)) return;
      const recovery = snapshotRecord();
      data = { ...clone(seed), ...imported, settings: { ...seed.settings, ...(imported.settings || {}) }, backups: [recovery, ...previous.backups].slice(0, 3) };
      data.products = data.products.map((p) => ({ ...p, barcode: String(p.barcode || '').trim(), active: p.active !== false, stock: Number(p.stock), price: Number(p.price), cost: Number(p.cost), minStock: Number(p.minStock || 0), currency: p.currency || data.settings.currency }));
      save(); saleCart = clone(data.checkoutDraft?.cart || []); saleDraft = clone(data.checkoutDraft?.fields || {}); notify('تم استرجاع النسخة الاحتياطية', 'ok'); render();
    } catch (error) { data = previous; notify(error.message || 'الملف ليس نسخة مِيزان صالحة', 'err'); }
  };
  reader.onerror = () => notify('تعذر قراءة ملف النسخة الاحتياطية', 'err');
  reader.readAsText(file);
}
async function biometric() { if (window.AndroidBridge?.authenticate) { window.AndroidBridge.authenticate(); return; } if (!window.PublicKeyCredential || !navigator.credentials) return notify('بصمة الهاتف غير متاحة في متصفح الويب الحالي، استخدم الرمز السري.', 'warn'); try { const challenge = crypto.getRandomValues(new Uint8Array(32)); await navigator.credentials.get({ publicKey: { challenge, timeout: 60000, userVerification: 'required', allowCredentials: [] } }); locked = false; notify('تم التحقق من حماية الجهاز', 'ok'); render(); } catch { notify('لم يتم التحقق بالبصمة، يمكنك استخدام الرمز السري.', 'warn'); } }

export function mountStoreApp(root) {
  const closePicker = installSelectPicker();
  locked = !!(data.settings.lock && data.settings.pin);
  try { maybeBackup(); } catch (error) { toast(error.message, 'err'); }
  render();
  window.onMizanBarcode = (code) => { if (!locked && cameraReturn) handleBarcode(code); };
  window.onMizanPause = () => { rememberSale(); if (data.settings.lock && data.settings.pin) { closePicker(); stopCamera(); locked = true; render(); } };
  window.onMizanBack = () => {
    if (document.querySelector('.m-picker-back')) { closePicker(); return true; }
    const modalRoot = document.getElementById('m-modal-root');
    if (modalRoot?.firstElementChild) { closeModal(); return true; }
    const app = document.querySelector('.mizan-app');
    if (app?.classList.contains('menu-open')) { app.classList.remove('menu-open'); return true; }
    return false;
  };
  window.onMizanBiometric = (success) => { if (success) { locked = false; notify('تم التحقق ببصمة الهاتف', 'ok'); render(); } else notify('لم يتم التحقق بالبصمة، استخدم الرمز السري.', 'warn'); };
  document.addEventListener('visibilitychange', () => { if (document.hidden && data.settings.lock && data.settings.pin) { closePicker(); stopCamera(); locked = true; } if (!document.hidden && locked) render(); });
  document.addEventListener('submit', (event) => {
    if (event.target.id !== 'unlock-form') return;
    event.preventDefault(); const supplied = String(new FormData(event.target).get('pin') || '');
    if (supplied !== data.settings.pin) return notify('الرمز غير صحيح', 'err');
    locked = false; render();
  });
  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action="biometric"]');
    if (button && locked) biometric();
  });
}
