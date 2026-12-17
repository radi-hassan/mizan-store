import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { test } from 'node:test';
import * as core from '../app/src/main/assets/js/store-core.js';

const here = dirname(fileURLToPath(import.meta.url));
const source = (await readFile(resolve(here, '../app/src/main/assets/js/store-app.js'), 'utf8'))
  .replace("import { icon } from './icons.js';", 'const icon = () => "";')
  .replace("import { installSelectPicker } from './select-picker.js';", '')
  .replace("import * as core from './store-core.js';", '')
  .replace('export function mountStoreApp', 'function mountStoreApp');
const pickerSource = (await readFile(resolve(here, '../app/src/main/assets/js/select-picker.js'), 'utf8'))
  .replace('export function installSelectPicker', 'function installSelectPicker');

function fixture({ products = [], customers = [], android = {} } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="app"></div><div id="toasts"></div></body></html>', { url: 'https://mizan.local/assets/mizan.html' });
  const { window } = dom;
  const local = window.localStorage;
  let stored = null;
  window.AndroidBridge = {
    loadStore: () => stored,
    saveStore: (text) => { stored = text; return true; },
    setDarkMode() {}, stopScanner() {}, scanFeedback() {},
    ...android,
  };
  const context = vm.createContext({
    console, Date, Math, JSON, String, Number, Object, Array, Map, Set, Promise, core,
    URL, Blob: window.Blob, FormData: window.FormData, Event: window.Event,
    document: window.document, window, localStorage: local, navigator: window.navigator,
    setTimeout: () => 0, requestAnimationFrame: (fn) => fn(),
  });
  vm.runInContext(`${pickerSource}\n${source}\n;globalThis.__test = { get data(){return data}, set data(v){data=v}, get saleCart(){return saleCart}, set saleCart(v){saleCart=v}, get cameraReturn(){return cameraReturn}, set cameraReturn(v){cameraReturn=v}, get pendingSaleScan(){return pendingSaleScan}, set pendingSaleScan(v){pendingSaleScan=v}, backup, maybeBackup, addSaleProduct, handleBarcode, handleSubmit, save, loadState, saleForm, refreshSaleCart, render, mountStoreApp, installSelectPicker };`, context);
  const api = context.__test;
  api.data.products = structuredClone(products);
  api.data.customers = structuredClone(customers);
  return { api, context, window, local, get stored() { return stored; } };
}

const product = (id, currency = 'YER', stock = 10) => ({ id, name: id, barcode: id, price: 12, cost: 6, currency, stock, minStock: 0, unit: 'قطعة', active: true });

test('saved barcode adds to cart; repeated scan increments quantity', () => {
  const f = fixture({ products: [product('111')] });
  f.api.saleCart = [];
  f.api.cameraReturn = { kind: 'sale' };
  f.api.handleBarcode('111');
  f.api.handleBarcode('111');
  assert.equal(f.api.saleCart[0].qty, 2);
});

test('cart rejects overstock and products in another currency', () => {
  const f = fixture({ products: [product('yer', 'YER', 1), product('sar', 'SAR', 3)] });
  f.api.saleCart = [];
  assert.equal(f.api.addSaleProduct(f.api.data.products[0]), true);
  assert.equal(f.api.addSaleProduct(f.api.data.products[0]), false);
  assert.equal(f.api.addSaleProduct(f.api.data.products[1]), false);
  assert.equal(f.api.saleCart.length, 1);
});

test('sale form adds a selected item and saves invoice while reducing stock', async () => {
  const item = product('p');
  const account = { id: 'c', name: 'Customer', currency: 'YER' };
  const f = fixture({ products: [item], customers: [account] });
  f.api.render();
  f.window.document.querySelector('[data-action="open-sale"]').click();
  const form = f.window.document.querySelector('#sale-form');
  form.elements.productId.value = 'p';
  form.querySelector('[data-action="add-sale-item"]').click();
  assert.equal(f.api.saleCart[0].qty, 1);
  assert.equal(form.querySelector('[type="submit"]').disabled, false);
  assert.equal(Number(form.elements.paid.value), 12);
  form.elements.customerId.value = 'c';
  form.elements.customerId.dispatchEvent(new f.window.Event('change', { bubbles: true }));
  form.requestSubmit();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.api.data.sales.length, 1);
  assert.equal(f.api.data.products[0].stock, 9);
  assert.equal(f.api.data.sales[0].total, 12);
  assert.equal(JSON.parse(f.stored).sales.length, 1);
});

test('unknown barcode opens first-time product form and preserves existing basket', () => {
  const f = fixture({ products: [product('saved')] });
  f.api.render();
  f.api.saleCart = [{ productId: 'saved', name: 'saved', price: 12, qty: 1, currency: 'YER', unit: 'قطعة', stock: 10 }];
  f.api.cameraReturn = { kind: 'sale' };
  f.api.handleBarcode('new-code');
  assert.equal(f.api.pendingSaleScan, true);
  assert.equal(f.api.saleCart.length, 1);
  assert.match(f.window.document.querySelector('#product-form').elements.barcode.value, /new-code/);
  const form = f.window.document.querySelector('#product-form');
  form.elements.name.value = 'New product';
  form.elements.cost.value = '6';
  form.elements.price.value = '18';
  form.elements.stock.value = '3';
  form.requestSubmit();
  assert.equal(f.api.saleCart.length, 2);
  assert.equal(f.api.saleCart[0].productId, 'saved');
  assert.ok(f.window.document.querySelector('#sale-form'));
});

test('saved Android state is not hidden by stale browser state', () => {
  const f = fixture();
  const saved = { settings: { theme: 'dark' }, products: [product('p')], customers: [{ id: 'c' }], sales: [{ id: 's' }] };
  f.window.AndroidBridge.loadStore = () => JSON.stringify(saved);
  f.local.setItem('mizan-store-v1', JSON.stringify({ products: [] }));
  assert.equal(f.api.loadState().products.length, 1);
});

test('dark theme is applied to page and native color scheme', () => {
  const f = fixture();
  f.api.data.settings.theme = 'dark';
  f.api.render();
  assert.equal(f.window.document.documentElement.dataset.theme, 'dark');
  assert.equal(f.window.document.documentElement.style.colorScheme, 'dark');
  assert.ok(f.window.document.querySelector('.mizan-app.dark'));
});

test('picker renders searchable options, changes selection, and restores focus', () => {
  const f = fixture();
  const select = f.window.document.createElement('select');
  select.innerHTML = '<option value="">Choose</option><option value="1">YER</option><option value="2">SAR</option>';
  f.window.document.body.append(select);
  const close = f.api.installSelectPicker();
  select.dispatchEvent(new f.window.Event('pointerdown', { bubbles: true, cancelable: true }));
  const search = f.window.document.querySelector('.m-picker input');
  search.value = 'sar';
  search.dispatchEvent(new f.window.Event('input', { bubbles: true }));
  const choice = f.window.document.querySelector('.m-picker-options button');
  assert.equal(choice.textContent, 'SAR');
  choice.click();
  assert.equal(select.value, '2');
  assert.equal(f.window.document.querySelector('.m-picker-back'), null);
  assert.equal(f.window.document.activeElement, select);
  close();
});

test('cancelling unknown product returns to sale with prior note and lines', () => {
  const f = fixture({ products: [product('111')] });
  f.api.render();
  f.window.document.querySelector('[data-action="open-sale"]').click();
  let form = f.window.document.querySelector('#sale-form');
  f.api.addSaleProduct(f.api.data.products[0]);
  form.elements.note.value = 'Keep my note';
  form.elements.saleBarcode.value = 'unknown';
  form.querySelector('[data-action="add-sale-barcode"]').click();
  f.window.document.querySelector('#product-form [data-action="close-modal"]').click();
  form = f.window.document.querySelector('#sale-form');
  assert.equal(form.elements.note.value, 'Keep my note');
  assert.equal(f.api.saleCart[0].qty, 1);
});

test('opening several forms does not multiply cart quantity handlers', () => {
  const f = fixture({ products: [product('p')] });
  f.api.render();
  for (let i = 0; i < 3; i++) {
    f.window.document.querySelector('[data-action="open-sale"]').click();
    const form = f.window.document.querySelector('#sale-form');
    form.elements.productId.value = 'p';
    form.querySelector('[data-action="add-sale-item"]').click();
    form.querySelector('[data-cart-action="increase"]').click();
    assert.equal(f.api.saleCart[0].qty, (i + 1) * 2);
    form.closest('.m-modal').querySelector('[data-action="close-modal"]').click();
  }
});

test('multiple product invoice totals and stock deductions are persisted together', () => {
  const f = fixture({ products: [product('p'), product('q')] });
  f.api.render();
  f.window.document.querySelector('[data-action="open-sale"]').click();
  f.api.addSaleProduct(f.api.data.products[0], 2);
  f.api.addSaleProduct(f.api.data.products[1]);
  f.window.document.querySelector('#sale-form').requestSubmit();
  assert.equal(f.api.data.sales.length, 1);
  assert.equal(f.api.data.sales[0].items.length, 2);
  assert.equal(f.api.data.sales[0].total, 36);
  assert.equal(f.api.data.products[0].stock, 8);
  assert.equal(f.api.data.products[1].stock, 9);
});

test('changing night mode applies immediately and survives saved state reload', () => {
  const f = fixture();
  f.api.render();
  f.window.document.querySelector('[data-view="settings"]').click();
  const toggle = f.window.document.querySelector('#setting-dark');
  toggle.checked = true;
  toggle.dispatchEvent(new f.window.Event('change', { bubbles: true }));
  assert.ok(f.window.document.querySelector('.mizan-app.dark'));
  assert.equal(f.api.loadState().settings.theme, 'dark');
});

test('failed storage leaves the invoice unsaved and stock unchanged', () => {
  const f = fixture({ products: [product('p')] });
  f.api.render();
  f.window.document.querySelector('[data-action="open-sale"]').click();
  f.api.addSaleProduct(f.api.data.products[0]);
  f.window.AndroidBridge.saveStore = () => false;
  f.window.Storage.prototype.setItem = () => { throw new Error('Quota exceeded'); };
  f.window.document.querySelector('#sale-form').requestSubmit();
  assert.equal(f.api.data.sales.length, 0);
  assert.equal(f.api.data.products[0].stock, 10);
  assert.equal(f.api.saleCart[0].qty, 1);
});

test('product camera scan preserves fields already entered in the form', () => {
  const f = fixture({ android: { scanBarcode() {} } });
  f.api.render();
  f.window.document.querySelector('[data-action="open-product"]').click();
  const form = f.window.document.querySelector('#product-form');
  form.elements.name.value = 'Water';
  form.elements.price.value = '200';
  form.querySelector('[data-action="open-camera"]').click();
  f.api.handleBarcode('12345678');
  assert.equal(form.elements.name.value, 'Water');
  assert.equal(form.elements.price.value, '200');
  assert.equal(form.elements.barcode.value, '12345678');
});

test('holding and resuming a ticket preserves quantities without reserving stock', () => {
  const f = fixture({ products: [product('p')] });
  const doc = f.window.document;
  f.api.render(); doc.querySelector('[data-action="open-sale"]').click();
  f.api.addSaleProduct(f.api.data.products[0], 2);
  doc.querySelector('[data-retail="hold"]').click();
  assert.equal(f.api.data.heldSales.length, 1, doc.querySelector('#toasts').textContent);
  assert.equal(f.api.data.products[0].stock, 10);
  assert.equal(f.api.data.checkoutDraft, null);
  doc.querySelector('[data-retail="resume-held"]').click();
  assert.equal(f.api.saleCart[0].qty, 2);
  assert.equal(f.api.data.heldSales.length, 0);
  assert.equal(f.api.data.checkoutDraft.cart[0].qty, 2);
});

test('discounted cash receipt and partial return work through the real forms', () => {
  const f = fixture({ products: [product('p')] }), doc = f.window.document;
  f.api.render(); doc.querySelector('[data-action="open-sale"]').click();
  f.api.addSaleProduct(f.api.data.products[0], 2);
  let form = doc.querySelector('#sale-form');
  form.elements.discount.value = '4'; form.elements.discount.dispatchEvent(new f.window.Event('input', { bubbles: true }));
  form.elements.paid.value = '30'; form.elements.paid.dispatchEvent(new f.window.Event('input', { bubbles: true }));
  form.requestSubmit();
  assert.equal(f.api.data.sales[0].total, 20);
  assert.equal(f.api.data.sales[0].change, 10);
  assert.ok(doc.querySelector('.m-receipt').textContent.includes('INV-1001'));
  doc.querySelector('[data-retail="return"]').click();
  form = doc.querySelector('#return-form');
  assert.ok(form, doc.querySelector('#toasts').textContent);
  form.elements['return-0'].value = '1'; form.elements.reason.value = 'تالف عند الشراء';
  form.requestSubmit();
  assert.equal(f.api.data.returns[0].refund, 10);
  assert.equal(f.api.data.products[0].stock, 9);
  assert.ok(doc.querySelector('.m-receipt').textContent.includes('RET-1001'));
});

test('backup snapshot stays immutable and local copies have a bounded size', () => {
  const f = fixture({ products: [product('p')] });
  f.api.render(); f.api.backup(false);
  f.api.data.products[0].stock = 1;
  assert.equal(f.api.data.backups[0].snapshot.data.products[0].stock, 10);
  for (let n = 0; n < 6; n++) f.api.backup(false);
  assert.equal(f.api.data.backups.length, 3);
});

test('inventory count through UI preserves its reason and stock discrepancy', () => {
  const f = fixture({ products: [product('p')] }), doc = f.window.document;
  f.api.render(); doc.querySelector('[data-view="products"]').click();
  doc.querySelector('[data-retail="stock"]').click();
  const form = doc.querySelector('#stock-count-form');
  form.elements.actual.value = '7'; form.elements.reason.value = 'جرد نهاية اليوم'; form.requestSubmit();
  assert.equal(f.api.data.products[0].stock, 7);
  assert.equal(f.api.data.stockMoves[0].delta, -3);
  assert.equal(f.api.data.stockMoves[0].reason, 'جرد نهاية اليوم');
});

test('expense entry is saved and reports show independent currency summaries', () => {
  const f = fixture(), doc = f.window.document;
  f.api.render(); doc.querySelector('[data-view="reports"]').click();
  doc.querySelector('[data-retail="expense"]').click();
  const form = doc.querySelector('#expense-form');
  form.elements.name.value = 'نقل البضاعة'; form.elements.amount.value = '50'; form.elements.currency.value = 'SAR'; form.requestSubmit();
  assert.equal(f.api.data.expenses[0].total, 50);
  assert.equal(f.api.data.expenses[0].currency, 'SAR');
  assert.equal(doc.querySelectorAll('.m-retail-reports .m-card').length, 2);
});

test('saved checkout draft survives a new app context', () => {
  const f = fixture({ products: [product('p')] }), doc = f.window.document;
  f.api.render(); doc.querySelector('[data-action="open-sale"]').click();
  f.api.addSaleProduct(f.api.data.products[0], 3);
  const saved = f.stored;
  const restored = fixture();
  restored.window.AndroidBridge.loadStore = () => saved;
  restored.api.data = restored.api.loadState();
  assert.equal(restored.api.data.checkoutDraft.cart[0].qty, 3);
  assert.ok(restored.api.data.checkoutDraft.fields.operationId);
});
