/* قواعد عمليات المتجر. تُنشأ نسخة كاملة للعملية قبل حفظها في التخزين. */
export const copy = (value) => JSON.parse(JSON.stringify(value));
export const round = (value, digits = 2) => Math.round((Number(value) + Number.EPSILON) * 10 ** digits) / 10 ** digits;
export function number(value, label, { min = 0, max = 1e10, digits = 2 } = {}) {
  const text = String(value ?? '').trim().replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 1632)).replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 1776)).replace(/٫/g, '.');
  const parsed = Number(text);
  if (!text || !Number.isFinite(parsed) || parsed < min || parsed > max || Math.abs(parsed - round(parsed, digits)) > 1e-7) throw new Error(`تحقق من ${label}؛ يسمح بـ ${digits} منازل عشرية`);
  return round(parsed, digits);
}
export function quantity(value, item) {
  const qty = number(value, 'الكمية', { min: .001, max: 1e7, digits: 3 });
  if (!['كيلو', 'لتر'].includes(item.unit) && !Number.isInteger(qty)) throw new Error('القطع والكراتين تباع بأعداد صحيحة. استخدم كيلو أو لتر للكميات الكسرية.');
  return qty;
}
export function totals(cart, discount = 0) {
  const subtotal = round(cart.reduce((sum, line) => sum + round(line.qty * line.price), 0));
  const reduction = number(discount || 0, 'الخصم', { max: subtotal });
  return { subtotal, discount: reduction, total: round(subtotal - reduction) };
}
export function accountBalance(state, type, accountId, currency) {
  const invoices = type === 'customer' ? state.sales : state.purchases;
  const key = type === 'customer' ? 'customerId' : 'supplierId';
  const due = invoices.filter((x) => x[key] === accountId && x.currency === currency).reduce((sum, x) => sum + Number(x.total) - Number(x.paid), 0);
  const payments = state.payments.filter((x) => x.type === type && x.accountId === accountId && x.currency === currency).reduce((sum, x) => sum + Number(x.amount), 0);
  const credits = type === 'customer' ? (state.returns || []).filter((x) => x.customerId === accountId && x.currency === currency).reduce((sum, x) => sum + x.total - x.refund, 0) : 0;
  return round(due - payments - credits);
}
function movement(state, item, delta, reason, ref, meta) {
  state.stockMoves = state.stockMoves || [];
  state.stockMoves.unshift({ id: `${meta.id}-${state.stockMoves.length}`, productId: item.id, name: item.name, delta: round(delta, 3), after: item.stock, reason, ref, createdAt: meta.createdAt });
}
export function checkout(state, cart, info, meta) {
  const prior = state.sales.find((sale) => sale.operationId && sale.operationId === info.operationId);
  if (prior) return { state, record: prior };
  if (!cart.length) throw new Error('أضف منتجاً إلى السلة');
  const next = copy(state), seen = new Set();
  const currency = cart[0].currency;
  if (!['YER', 'SAR'].includes(currency)) throw new Error('عملة الفاتورة غير صالحة');
  const items = cart.map((line, index) => {
    const item = next.products.find((p) => p.id === line.productId);
    if (!item || item.active === false) throw new Error(`المنتج ${line.name || ''} غير متاح للبيع`);
    if (seen.has(item.id)) throw new Error('السلة تحتوي صفوفاً مكررة للمنتج نفسه');
    seen.add(item.id);
    const qty = quantity(line.qty, item);
    if (qty > item.stock) throw new Error(`المتوفر من ${item.name} هو ${item.stock} فقط`);
    if (currency !== item.currency || line.currency !== currency) throw new Error('عملة المنتج تغيرت؛ أعد إضافته إلى فاتورة بنفس العملة');
    const price = number(line.price, 'السعر');
    if (price !== Number(item.price)) throw new Error(`تغير سعر ${item.name}؛ احذفه وأعد إضافته لمراجعة السعر الجديد`);
    return { productId: item.id, name: item.name, barcode: item.barcode || '', unit: item.unit, qty, price, cost: number(item.cost, 'التكلفة', { digits: 6 }), currency, lineIndex: index, gross: round(qty * price) };
  });
  const values = totals(items, info.discount);
  let allocatedDiscount = 0, runningGross = 0;
  const discountCents = Math.round(values.discount * 100);
  const grossCents = Math.round(values.subtotal * 100);
  items.forEach((line, index) => {
    const cents = Math.round(line.gross * 100);
    runningGross += cents;
    const cumulative = index === items.length - 1 ? discountCents : grossCents ? Math.round(discountCents * runningGross / grossCents) : 0;
    const allocation = cumulative - allocatedDiscount;
    allocatedDiscount = cumulative;
    line.netTotal = round((cents - allocation) / 100);
  });
  const selectedCustomer = info.customerId ? next.customers.find((c) => c.id === info.customerId) : null;
  if (info.customerId && !selectedCustomer) throw new Error('اختر ملف عميل موجود');
  if (selectedCustomer && selectedCustomer.currency !== currency) throw new Error('عملة العميل تختلف عن عملة الفاتورة');
  const tendered = number(info.paid, 'المبلغ المستلم');
  if (!selectedCustomer && tendered < values.total) throw new Error('اختر عميلاً لتسجيل المتبقي كدين، أو أدخل كامل المبلغ');
  const method = info.method || 'cash';
  if (!['cash', 'transfer'].includes(method)) throw new Error('اختر طريقة السداد');
  if (method === 'transfer' && tendered > values.total) throw new Error('التحويل لا يتجاوز إجمالي الفاتورة');
  const sequence = next.sales.reduce((highest, sale) => Math.max(highest, Number(String(sale.code).match(/^INV-(\d+)$/)?.[1]) || 0), Math.max(1000, Number(next.invoiceSequence || 0))) + 1;
  const record = { id: meta.id, code: `INV-${sequence}`, operationId: info.operationId || meta.id, customerId: info.customerId || '', customerName: selectedCustomer?.name || 'عميل نقدي', items, ...values, tendered, paid: Math.min(tendered, values.total), change: round(Math.max(0, tendered - values.total)), method, currency, createdAt: meta.createdAt, note: String(info.note || '').trim() };
  next.invoiceSequence = sequence;
  for (const line of items) {
    const item = next.products.find((p) => p.id === line.productId);
    item.stock = round(item.stock - line.qty, 3);
    movement(next, item, -line.qty, 'بيع', record.code, meta);
  }
  next.sales.unshift(record);
  next.checkoutDraft = null;
  next.logs.unshift({ id: meta.id, action: 'تسجيل بيع', detail: record.code, createdAt: meta.createdAt });
  return { state: next, record };
}
export function returnedQuantity(state, saleId, index) {
  return round((state.returns || []).filter((r) => r.saleId === saleId).flatMap((r) => r.items).filter((line) => line.lineIndex === index).reduce((sum, line) => sum + line.qty, 0), 3);
}
export function returnSale(state, saleId, quantities, reason, meta) {
  const prior = (state.returns || []).find((r) => r.id === meta.id);
  if (prior) return { state, record: prior };
  if (!String(reason || '').trim()) throw new Error('اكتب سبب الإرجاع');
  const next = copy(state), sale = next.sales.find((s) => s.id === saleId);
  if (!sale) throw new Error('الفاتورة غير موجودة');
  const items = [];
  sale.items.forEach((line, index) => {
    const raw = quantities[index];
    if (raw === '' || raw === undefined || Number(raw) === 0) return;
    const qty = quantity(raw, line);
    const returned = returnedQuantity(next, saleId, index);
    if (round(returned + qty, 3) > line.qty) throw new Error(`الكمية المرتجعة من ${line.name} تتجاوز الكمية المباعة`);
    const item = next.products.find((p) => p.id === line.productId);
    if (!item || item.currency !== sale.currency || (line.unit && item.unit !== line.unit)) throw new Error('بيانات المنتج تغيرت. راجع عملة ووحدة المنتج قبل الإرجاع.');
    const originalNet = line.netTotal ?? round(line.qty * line.price);
    const previousCredit = (next.returns || []).filter((r) => r.saleId === saleId).flatMap((r) => r.items).filter((entry) => entry.lineIndex === index).reduce((sum, entry) => sum + entry.total, 0);
    const total = round(round(originalNet * round(returned + qty, 3) / line.qty) - previousCredit);
    items.push({ lineIndex: index, productId: line.productId, name: line.name, unit: line.unit || item.unit, qty, total, cost: line.cost ?? null });
  });
  if (!items.length) throw new Error('حدد كمية مرتجعة واحدة على الأقل');
  const total = round(items.reduce((sum, line) => sum + line.total, 0));
  const debt = sale.customerId ? Math.max(0, accountBalance(next, 'customer', sale.customerId, sale.currency)) : 0;
  const debtReduction = round(Math.min(total, debt));
  const record = { id: meta.id, saleId, code: `RET-${(next.returns || []).length + 1001}`, customerId: sale.customerId, customerName: sale.customerName, currency: sale.currency, total, refund: round(total - debtReduction), debtReduction, method: sale.method || 'cash', items, reason: String(reason).trim(), createdAt: meta.createdAt };
  for (const line of items) {
    const item = next.products.find((p) => p.id === line.productId);
    item.stock = round(item.stock + line.qty, 3);
    movement(next, item, line.qty, 'مرتجع بيع', record.code, meta);
  }
  next.returns = next.returns || [];
  next.returns.unshift(record);
  next.logs.unshift({ id: meta.id, action: 'مرتجع بيع', detail: `${sale.code}: ${record.reason}`, createdAt: meta.createdAt });
  return { state: next, record };
}
export function stockCount(state, productId, actual, reason, meta) {
  if (!String(reason || '').trim()) throw new Error('اكتب سبب تسوية المخزون');
  const next = copy(state), item = next.products.find((p) => p.id === productId);
  if (!item) throw new Error('المنتج غير موجود');
  const count = number(actual, 'الكمية الفعلية', { digits: 3, max: 1e7 });
  if (count) quantity(count, item);
  const delta = round(count - item.stock, 3);
  if (!delta) throw new Error('الكمية الفعلية تطابق الكمية المسجلة');
  item.stock = count;
  movement(next, item, delta, String(reason).trim(), 'جرد', meta);
  next.logs.unshift({ id: meta.id, action: 'جرد المخزون', detail: `${item.name}: ${delta}`, createdAt: meta.createdAt });
  return { state: next, record: next.stockMoves[0] };
}
export function report(state, from = '', to = '') {
  if (from && to && from > to) throw new Error('بداية الفترة يجب أن تسبق نهايتها');
  const inRange = (row) => { const d = new Date(row.createdAt); const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; return (!from || local >= from) && (!to || local <= to); };
  return ['YER', 'SAR'].map((currency) => {
    const filter = (rows) => (rows || []).filter((r) => r.currency === currency && inRange(r));
    const sales = filter(state.sales), returns = filter(state.returns), purchases = filter(state.purchases), expenses = filter(state.expenses), payments = filter(state.payments);
    const sum = (rows, field) => round(rows.reduce((n, row) => n + Number(row[field] || 0), 0));
    const unknownCosts = sales.flatMap((s) => s.items).filter((line) => line.cost === undefined || line.cost === null).length + returns.flatMap((r) => r.items).filter((line) => line.cost === undefined || line.cost === null).length;
    const cost = round(sales.flatMap((s) => s.items).reduce((n, line) => n + round(Number(line.cost || 0) * line.qty), 0) - returns.flatMap((r) => r.items).reduce((n, line) => n + round(Number(line.cost || 0) * line.qty), 0));
    const revenue = round(sum(sales, 'total') - sum(returns, 'total'));
    const expense = sum(expenses, 'total');
    const methods = ['cash', 'transfer'].map((method) => ({ method, net: round(sum(sales.filter((s) => (s.method || 'cash') === method), 'paid') + sum(payments.filter((p) => p.type === 'customer' && (p.method || 'cash') === method), 'amount') - sum(returns.filter((r) => (r.method || 'cash') === method), 'refund') - sum(purchases.filter((p) => (p.method || 'cash') === method), 'paid') - sum(payments.filter((p) => p.type === 'supplier' && (p.method || 'cash') === method), 'amount') - sum(expenses.filter((p) => (p.method || 'cash') === method), 'total')) }));
    return { currency, sales: sum(sales, 'total'), returns: sum(returns, 'total'), revenue, cost, expenses: expense, grossProfit: unknownCosts ? null : round(revenue - cost), netProfit: unknownCosts ? null : round(revenue - cost - expense), unknownCosts, methods, invoices: sales.length };
  });
}
