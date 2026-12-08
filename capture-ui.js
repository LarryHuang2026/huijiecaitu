'use strict';
// Shared by both extension pages. Reflect persisted state, not a pending click.
function bindCaptureSwitch({ save, onError }) {
  const input = document.getElementById('enabled');
  const status = document.getElementById('enabled-state');
  let stored, pending = false;
  function paint() {
    input.checked = stored === true;
    input.disabled = stored === undefined;
    input.setAttribute('aria-disabled', String(pending));
    const label = pending ? '保存中…' : stored === undefined ? '读取中…' : stored ? '已开启' : '已关闭';
    if (status.textContent !== label) status.textContent = label;
    status.dataset.on = stored === true && !pending;
  }
  input.addEventListener('change', async () => {
    if (pending) { paint(); return; }
    const next = input.checked;
    pending = true;
    paint();
    try { await save(next); stored = next; }
    catch (e) { onError(e); }
    finally { pending = false; paint(); }
  });
  return value => { stored = value === true; paint(); };
}

