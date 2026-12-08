'use strict';
// Shared by both extension pages. Reflect persisted state, not a pending click.
/** @param {{save: (enabled: boolean) => Promise<void>, onError: (error: unknown) => void}} handlers */
function bindCaptureSwitch({ save, onError }) {
  const input = document.getElementById('enabled');
  const status = document.getElementById('enabled-state');
  if(!(input instanceof HTMLInputElement) || !status) throw Error('找不到收藏开关');
  const control=input, labelNode=status;
  /** @type {boolean | undefined} */
  let stored;
  let pending=false;
  function paint() {
    control.checked = stored === true;
    control.disabled = stored === undefined;
    control.setAttribute('aria-disabled', String(pending));
    const label = pending ? '保存中…' : stored === undefined ? '读取中…' : stored ? '已开启' : '已关闭';
    if (labelNode.textContent !== label) labelNode.textContent = label;
    labelNode.dataset.on = String(stored === true && !pending);
  }
  control.addEventListener('change', async () => {
    if (pending) { paint(); return; }
    const next = control.checked;
    pending = true;
    paint();
    try { await save(next); stored = next; }
    catch (e) { onError(e); }
    finally { pending = false; paint(); }
  });
  /** @param {boolean} value */
  function update(value) {
    stored=value===true;
    paint();
  }
  return update;
}

