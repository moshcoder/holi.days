// holi.days: the only script. Counts down to a locked door's opening, then reloads.
for (const el of document.querySelectorAll('.countdown[data-opens]')) {
  const at = Date.parse(el.dataset.opens)
  const tick = () => {
    const ms = at - Date.now()
    if (ms <= 0) return location.reload()
    const d = Math.floor(ms / 86400000)
    const h = Math.floor((ms % 86400000) / 3600000)
    const m = Math.floor((ms % 3600000) / 60000)
    const s = Math.floor((ms % 60000) / 1000)
    el.textContent = `${d ? `${d}d ` : ''}${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`
  }
  tick()
  setInterval(tick, 1000)
}
