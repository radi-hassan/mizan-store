import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8' }).trim();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
await mkdir('verification', { recursive: true });
let page;
for (let attempt = 0; attempt < 40; attempt++) {
  try {
    const pid = adb('shell', 'pidof', 'com.mizan.store').split(' ')[0];
    adb('forward', 'tcp:9222', `localabstract:webview_devtools_remote_${pid}`);
    const pages = await (await fetch('http://127.0.0.1:9222/json')).json();
    page = pages.find((target) => target.url.includes('mizan.local'));
    if (page) break;
  } catch { /* WebView is still starting. */ }
  await pause(500);
}
assert.ok(page, 'Android WebView did not expose the local app');
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
let sequence = 0;
const pending = new Map();
const diagnostics = [];
socket.addEventListener('message', ({ data }) => {
  const message = JSON.parse(data);
  if (['Runtime.exceptionThrown', 'Runtime.consoleAPICalled', 'Log.entryAdded'].includes(message.method)) diagnostics.push(message);
  if (message.id && pending.has(message.id)) {
    const { resolve, reject, timeout } = pending.get(message.id); pending.delete(message.id); clearTimeout(timeout);
    if (message.error) reject(new Error(JSON.stringify(message.error))); else resolve(message.result);
  }
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++sequence;
  const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 20000);
  pending.set(id, { resolve, reject, timeout });
  socket.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
};
const check = async (expression, label) => { assert.equal(await evaluate(expression), true, label); console.log(`PASS ${label}`); };
const screenshot = async (name) => { const result = await send('Page.captureScreenshot', { format: 'png' }); await writeFile(`verification/${name}.png`, Buffer.from(result.data, 'base64')); };
try {
  await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');
  await evaluate(`new Promise((resolve, reject) => { let n=0; const timer=setInterval(()=>{ if(document.querySelector('[data-action="open-product"]')){clearInterval(timer);resolve(true)} else if(++n>60){clearInterval(timer);reject(new Error('App did not render'))}},200) })`);
  await evaluate(`window.__smoke = { click(s){const el=document.querySelector(s);if(!el)throw new Error('Missing '+s);el.click()}, fill(s,v){const el=document.querySelector(s);if(!el)throw new Error('Missing '+s);el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))}, state(){return JSON.parse(AndroidBridge.loadStore())} }; true`);
  await check(`typeof AndroidBridge.saveStore === 'function'`, 'native storage bridge exists');
  await evaluate(`__smoke.click('[data-action="open-product"]'); __smoke.fill('#product-form [name="name"]','Android water'); __smoke.fill('#product-form [name="barcode"]','628100000001'); __smoke.fill('#product-form [name="cost"]','4'); __smoke.fill('#product-form [name="price"]','10'); __smoke.fill('#product-form [name="stock"]','20'); document.querySelector('#product-form').requestSubmit(); true`);
  await check(`__smoke.state().products.some(p=>p.name==='Android water'&&p.stock===20)`, 'product saved through Android AtomicFile');
  await evaluate(`__smoke.click('[data-action="open-sale"]'); __smoke.fill('#sale-form [name="saleBarcode"]','628100000001'); __smoke.click('[data-action="add-sale-barcode"]'); __smoke.fill('#sale-form [name="saleBarcode"]','628100000001'); __smoke.click('[data-action="add-sale-barcode"]'); true`);
  await check(`__smoke.state().checkoutDraft.cart[0].qty===2`, 'repeated barcode adds two units and persists draft');
  await screenshot('android-checkout-light');
  await evaluate(`__smoke.fill('#sale-form [name="discount"]','2'); __smoke.fill('#sale-form [name="paid"]','20'); document.querySelector('#sale-form').requestSubmit(); true`);
  await check(`__smoke.state().sales.length===1&&__smoke.state().sales[0].total===18&&__smoke.state().sales[0].change===2&&__smoke.state().products[0].stock===18`, 'discounted checkout, change and stock are consistent');
  await check(`document.querySelector('.m-receipt')?.textContent.includes('INV-1001')===true`, 'saved receipt opens');
  await screenshot('android-receipt');
  await evaluate(`__smoke.click('[data-retail="return"]'); __smoke.fill('[data-return-qty]','1'); __smoke.fill('#return-form [name="reason"]','Android test return'); document.querySelector('#return-form').requestSubmit(); true`);
  await check(`__smoke.state().returns[0].refund===9&&__smoke.state().products[0].stock===19`, 'partial return uses discounted amount and restores stock');
  await evaluate(`__smoke.click('.m-modal-head [data-action="close-modal"]'); __smoke.click('[data-view="settings"]'); document.querySelector('#setting-dark').checked=true; document.querySelector('#setting-dark').dispatchEvent(new Event('change',{bubbles:true})); true`);
  await check(`document.documentElement.dataset.theme==='dark'&&__smoke.state().settings.theme==='dark'`, 'night mode applies and persists');
  await evaluate(`__smoke.click('#setting-currency'); true`);
  await check(`document.querySelectorAll('.m-picker-options button').length===2&&getComputedStyle(document.querySelector('.m-picker')).backgroundColor==='rgb(24, 35, 52)'`, 'options are visible inside dark themed picker');
  await screenshot('android-options-dark');
  await evaluate(`document.querySelector('.m-picker header button').click(); location.reload(); true`);
  await pause(1500);
  await check(`document.documentElement.dataset.theme==='dark'&&JSON.parse(AndroidBridge.loadStore()).sales.length===1`, 'reload preserves dark mode and invoice');
  await writeFile('verification/result.json', JSON.stringify({ platform: 'Android 11 / API 30 emulator', result: 'passed', limitations: ['Physical camera decoding, printer hardware and biometric sensor require device testing.'] }, null, 2));
} catch (error) {
  try { await screenshot('android-failure'); diagnostics.push({ page: await evaluate('({url:location.href,body:document.body.innerText,scripts:[...document.scripts].map(s=>s.src),agent:navigator.userAgent})') }); } catch { /* preserve original error */ }
  await writeFile('verification/failure.json', JSON.stringify({ error: error.stack, diagnostics }, null, 2));
  console.error(JSON.stringify(diagnostics, null, 2));
  throw error;
} finally { socket.close(); }
