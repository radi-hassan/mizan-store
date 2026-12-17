/* قائمة خيارات داخل التطبيق لضمان وضوح النص في Android WebView. */
export function installSelectPicker() {
  let picker = null;
  let origin = null;
  const close = () => { picker?.remove(); picker = null; const control = origin; origin = null; control?.focus(); };
  const open = (select) => {
    if (select.disabled) return;
    close();
    origin = select;
    picker = document.createElement('div');
    picker.className = 'm-picker-back';
    picker.innerHTML = '<section class="m-picker" role="dialog" aria-modal="true" aria-label="اختيار من القائمة"><header><b>اختر من القائمة</b><button type="button" aria-label="إغلاق">×</button></header><input type="search" aria-label="بحث في الخيارات" placeholder="ابحث في القائمة…"><div class="m-picker-options"></div></section>';
    const list = picker.querySelector('.m-picker-options');
    const search = picker.querySelector('input');
    const draw = () => {
      list.replaceChildren();
      const options = [...select.options].filter((option) => !option.hidden && option.textContent.toLowerCase().includes(search.value.toLowerCase()));
      for (const option of options) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = `${option.selected ? '✓ ' : ''}${option.textContent}`;
        button.disabled = option.disabled;
        button.setAttribute('aria-pressed', String(option.selected));
        button.addEventListener('click', () => {
          select.value = option.value;
          close();
          select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        list.append(button);
      }
      if (!options.length) { const empty = document.createElement('p'); empty.textContent = 'لا توجد نتائج'; list.append(empty); }
    };
    picker.addEventListener('click', (event) => { if (event.target === picker) close(); });
    picker.querySelector('header button').addEventListener('click', close);
    search.addEventListener('input', draw);
    picker.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); close(); return; }
      if (event.key === 'Tab') {
        const controls = [...picker.querySelectorAll('button:not(:disabled), input')];
        const index = controls.indexOf(document.activeElement);
        if ((event.shiftKey && index === 0) || (!event.shiftKey && index === controls.length - 1)) {
          event.preventDefault(); controls[event.shiftKey ? controls.length - 1 : 0].focus();
        }
      }
    });
    document.body.append(picker);
    draw();
    picker.querySelector('header button').focus();
  };
  document.addEventListener('pointerdown', (event) => {
    const select = event.target.closest('select');
    if (!select) return;
    event.preventDefault(); open(select);
  }, true);
  document.addEventListener('click', (event) => {
    const select = event.target.closest('select');
    if (!select) return;
    event.preventDefault(); if (!picker) open(select);
  }, true);
  document.addEventListener('keydown', (event) => {
    if (event.target.matches('select') && ['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault(); open(event.target);
    }
  }, true);
  return close;
}
