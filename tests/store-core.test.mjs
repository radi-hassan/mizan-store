import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../app/src/main/assets/js/store-core.js';

const meta = (id = 'sale-1') => ({ id, createdAt: '2026-12-17T12:00:00.000Z' });
function fixture() {
  return { products: [{ id: 'p', name: 'ماء', unit: 'قطعة', stock: 20, price: 10, cost: 4, active: true, currency: 'YER' }, { id: 'w', name: 'سكر', unit: 'كيلو', stock: 20, price: 12.5, cost: 6.25, active: true, currency: 'YER' }], customers: [{ id: 'c', name: 'عميل', currency: 'YER' }], suppliers: [], sales: [], returns: [], payments: [], purchases: [], expenses: [], stockMoves: [], logs: [] };
}
const cart = (p, qty = 1) => [{ productId: p.id, name: p.name, price: p.price, qty, currency: p.currency }];
const sell = (state, { qty = 2, paid = 20, customerId = '', discount = 0, method = 'cash', operationId = 'op' } = {}) => core.checkout(state, cart(state.products[0], qty), { paid, discount, customerId, method, operationId }, meta());

test('checkout changes a copy and stores sale-time cost, change and stock ledger', () => {
  const state = fixture(); const { state: next, record } = sell(state, { paid: 50 });
  assert.equal(state.products[0].stock, 20);
  assert.equal(next.products[0].stock, 18);
  assert.equal(record.change, 30);
  assert.equal(record.paid, 20);
  assert.equal(record.items[0].cost, 4);
  assert.equal(next.stockMoves[0].delta, -2);
});
test('same checkout operation cannot decrement inventory twice', () => {
  const first = sell(fixture());
  const second = sell(first.state);
  assert.equal(second.state.sales.length, 1);
  assert.equal(second.state.products[0].stock, 18);
});
test('cashier cannot oversell or mix currencies, and failure leaves state intact', () => {
  const state = fixture(); const before = core.copy(state);
  assert.throws(() => sell(state, { qty: 21, paid: 210 }), /المتوفر/);
  state.products[1].currency = 'SAR';
  assert.throws(() => core.checkout(state, [...cart(state.products[0]), ...cart(state.products[1])], { paid: 99 }, meta()), /عملة/);
  state.products[1].currency = 'YER';
  assert.deepEqual(state, before);
});
test('fractional weights are rounded, while piece fractions are rejected', () => {
  const state = fixture();
  const result = core.checkout(state, cart(state.products[1], .125), { paid: 2 }, meta());
  assert.equal(result.record.total, 1.56);
  assert.equal(result.state.products[1].stock, 19.875);
  assert.throws(() => sell(state, { qty: .5 }), /أعداد صحيحة/);
});
test('discount cannot exceed subtotal and transfer cannot create cash change', () => {
  assert.throws(() => sell(fixture(), { discount: 21 }), /الخصم/);
  assert.throws(() => sell(fixture(), { paid: 30, method: 'transfer' }), /التحويل/);
});
test('discount allocation over many low-value lines never creates a negative net', () => {
  const state = fixture();
  state.products = Array.from({ length: 100 }, (_, n) => ({ ...state.products[0], id: `p-${n}`, price: .01 }));
  const lines = state.products.flatMap((p) => cart(p));
  const sale = core.checkout(state, lines, { discount: .99, paid: .01 }, meta()).record;
  assert.equal(core.round(sale.items.reduce((sum, line) => sum + line.netTotal, 0)), .01);
  assert.ok(sale.items.every((line) => line.netTotal >= 0));
});
test('partial return restores inventory and refunds only discounted original price', () => {
  const first = sell(fixture(), { discount: 3, paid: 17 });
  const result = core.returnSale(first.state, first.record.id, { 0: 1 }, 'إرجاع عميل', meta('r1'));
  assert.equal(result.state.products[0].stock, 19);
  assert.equal(result.record.total, 8.5);
  assert.equal(result.record.refund, 8.5);
  const full = core.returnSale(result.state, first.record.id, { 0: 1 }, 'الباقي', meta('r2'));
  assert.equal(full.state.products[0].stock, 20);
  assert.equal(full.state.returns.reduce((sum, r) => sum + r.total, 0), 17);
  assert.throws(() => core.returnSale(full.state, first.record.id, { 0: 1 }, 'تكرار', meta('r3')), /تتجاوز/);
});
test('credit-sale return reduces outstanding debt before refunding money', () => {
  const first = sell(fixture(), { paid: 5, customerId: 'c' });
  const returned = core.returnSale(first.state, first.record.id, { 0: 2 }, 'مرتجع كامل', meta('r1'));
  assert.equal(returned.record.debtReduction, 15);
  assert.equal(returned.record.refund, 5);
  assert.equal(core.accountBalance(returned.state, 'customer', 'c', 'YER'), 0);
});
test('payments made after sale are accounted for when returning goods', () => {
  const first = sell(fixture(), { paid: 0, customerId: 'c' });
  first.state.payments.push({ type: 'customer', accountId: 'c', currency: 'YER', amount: 20 });
  const result = core.returnSale(first.state, first.record.id, { 0: 2 }, 'مرتجع بعد السداد', meta('r1'));
  assert.equal(result.record.refund, 20);
  assert.equal(core.accountBalance(result.state, 'customer', 'c', 'YER'), 0);
});
test('duplicate return operation does not refund twice', () => {
  const first = sell(fixture());
  const once = core.returnSale(first.state, first.record.id, { 0: 1 }, 'مرتجع', meta('r1'));
  const twice = core.returnSale(once.state, first.record.id, { 0: 1 }, 'مرتجع', meta('r1'));
  assert.equal(twice.state.returns.length, 1);
  assert.equal(twice.state.products[0].stock, 19);
});
test('fractional returns conserve every cent of a discounted line', () => {
  const state = fixture();
  const first = core.checkout(state, cart(state.products[1], .3), { discount: .01, paid: 4 }, meta());
  let current = first.state;
  for (let n = 0; n < 3; n++) current = core.returnSale(current, first.record.id, { 0: .1 }, 'مرتجع وزن', meta(`r${n}`)).state;
  assert.equal(core.round(current.returns.reduce((sum, r) => sum + r.total, 0)), first.record.total);
  assert.equal(current.products[1].stock, 20);
});
test('profit remains correct after changing the current purchase cost', () => {
  const first = sell(fixture()); first.state.products[0].cost = 99;
  first.state.expenses.push({ total: 2, currency: 'YER', createdAt: meta().createdAt });
  const summary = core.report(first.state)[0];
  assert.equal(summary.cost, 8);
  assert.equal(summary.netProfit, 10);
});
test('old invoices without cost snapshots never produce invented profit', () => {
  const first = sell(fixture()); delete first.state.sales[0].items[0].cost;
  const summary = core.report(first.state)[0];
  assert.equal(summary.grossProfit, null);
  assert.equal(summary.unknownCosts, 1);
});
test('return reduces revenue and reverses original cost in report', () => {
  const first = sell(fixture());
  const result = core.returnSale(first.state, first.record.id, { 0: 1 }, 'مرتجع', meta('r1'));
  const summary = core.report(result.state)[0];
  assert.equal(summary.revenue, 10);
  assert.equal(summary.cost, 4);
  assert.equal(summary.grossProfit, 6);
  assert.equal(summary.methods[0].net, 10);
});
test('physical count records discrepancy and reason without altering invoice history', () => {
  const state = fixture();
  const result = core.stockCount(state, 'p', 17, 'ثلاث قطع تالفة', meta('count'));
  assert.equal(result.record.delta, -3);
  assert.equal(result.record.after, 17);
  assert.equal(state.products[0].stock, 20);
  assert.throws(() => core.stockCount(state, 'p', 17, '', meta()), /السبب|سبب/);
});
test('report date boundaries and currencies stay independent', () => {
  const first = sell(fixture());
  assert.equal(core.report(first.state, '2026-12-18', '2026-12-31')[0].revenue, 0);
  assert.equal(core.report(first.state)[1].sales, 0);
  assert.throws(() => core.report(first.state, '2026-12-31', '2026-12-01'), /الفترة/);
});
test('invoice numbering resumes after imported invoice sequence', () => {
  const state = fixture(); state.invoiceSequence = 9000;
  assert.equal(sell(state).record.code, 'INV-9001');
});
test('Arabic numbers are accepted and NaN and excess precision rejected', () => {
  assert.equal(core.number('١٢٫٥٠', 'المبلغ'), 12.5);
  for (const value of ['NaN', 'Infinity', '-1', '12.001', '']) assert.throws(() => core.number(value, 'المبلغ'));
});
