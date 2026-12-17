// مكونات واجهة مساعدة

import { icon } from './icons.js';

export const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export const fmtNum = (n) => {
  const v = Number(n || 0);
  if (Math.abs(v) >= 1000000) return (v / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
  if (Math.abs(v) >= 10000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
  return v.toLocaleString('en-US');
};

export const fmtMoney = (n, currency = 'ر.ي') => `${fmtNum(n)} ${currency || 'ر.ي'}`;

export function fmtDate(iso, withTime = false) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const date = d.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' });
  if (!withTime) return date;
  return `${date} · ${d.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' })}`;
}

export function timeAgo(iso) {
  if (!iso) return '—';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '—';
  const diff = Math.max(0, Date.now() - t);
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'الآن';
  if (m < 60) return `قبل ${m} دقيقة`;
  const h = Math.floor(m / 60);
  if (h < 24) return `قبل ${h} ساعة`;
  const d = Math.floor(h / 24);
  if (d < 30) return `قبل ${d} يوم`;
  return fmtDate(iso);
}

export function toast(message, type = '') {
  const box = document.getElementById('toasts');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span>${type === 'ok' ? '✓' : type === 'err' ? '!' : '•'}</span><span>${esc(message)}</span>`;
  box.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .2s, transform .2s';
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    setTimeout(() => el.remove(), 220);
  }, type === 'err' ? 5200 : 3200);
}

export function modal({ title = '', body = '', footer = '', wide = false, slim = false, closable = true, onMount } = {}) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `
    <div class="modal ${wide ? 'wide' : ''} ${slim ? 'slim' : ''}" role="dialog" aria-modal="true">
      ${title ? `<div class="modal-h"><h3>${esc(title)}</h3>${closable ? `<button class="x-btn" type="button" data-close aria-label="إغلاق">✕</button>` : ''}</div>` : ''}
      <div class="modal-b">${body}</div>
      ${footer ? `<div class="modal-f">${footer}</div>` : ''}
    </div>`;
  document.body.appendChild(back);
  document.body.style.overflow = 'hidden';
  const close = () => {
    back.remove();
    if (!document.querySelector('.modal-back')) document.body.style.overflow = '';
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if (e.key === 'Escape' && closable) close(); };
  document.addEventListener('keydown', onKey);
  back.addEventListener('mousedown', (e) => {
    if (e.target === back && closable) close();
    if (e.target.closest('[data-close]')) close();
  });
  if (onMount) onMount(back.querySelector('.modal'), close);
  return { el: back, close };
}

export function confirmDialog({ title = 'تأكيد', text = '', confirmText = 'تأكيد', cancelText = 'إلغاء', danger = false } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    const m = modal({
      title,
      slim: true,
      body: `<p style="margin:0;color:var(--muted)">${esc(text)}</p>`,
      footer: `<button class="btn btn-ghost" data-no type="button">${esc(cancelText)}</button>
               <button class="btn ${danger ? 'btn-danger' : ''}" data-yes type="button">${esc(confirmText)}</button>`,
      onMount(root, close) {
        root.querySelector('[data-no]').onclick = () => { done(false); close(); };
        root.querySelector('[data-yes]').onclick = () => { done(true); close(); };
      },
    });
    m.el.addEventListener('click', (e) => { if (e.target === m.el) done(false); });
  });
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('تم النسخ إلى الحافظة', 'ok');
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    toast(ok ? 'تم النسخ إلى الحافظة' : 'تعذر النسخ', ok ? 'ok' : 'err');
    return ok;
  }
}

export function debounce(fn, ms = 300) {
  let t;
  const wrapped = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
  wrapped.flush = (...args) => { clearTimeout(t); fn(...args); };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

export function emptyState(iconName, title, text = '', action = '') {
  return `<div class="empty-state"><div class="ico">${icon(iconName)}</div><h3>${esc(title)}</h3>
    ${text ? `<p class="muted">${esc(text)}</p>` : ''}${action}</div>`;
}

export const SITE_STATUS = {
  published: { label: 'منشور', cls: 'ok' },
  draft: { label: 'مسودة', cls: '' },
};
export const ORDER_STATUS = {
  new: { label: 'جديد', cls: 'warn' },
  confirmed: { label: 'مؤكد', cls: 'info' },
  shipped: { label: 'تم الشحن', cls: 'brand' },
  done: { label: 'مكتمل', cls: 'ok' },
  cancelled: { label: 'ملغي', cls: 'danger' },
};
export const BOOKING_STATUS = {
  new: { label: 'جديد', cls: 'warn' },
  confirmed: { label: 'مؤكد', cls: 'info' },
  done: { label: 'مكتمل', cls: 'ok' },
  cancelled: { label: 'ملغي', cls: 'danger' },
};

export function badge(status, map) {
  const s = map[status] || { label: status, cls: '' };
  return `<span class="badge ${s.cls}">${esc(s.label)}</span>`;
}

export function initials(name = '') {
  const n = String(name).trim();
  return n ? n.slice(0, 1) : '؟';
}
