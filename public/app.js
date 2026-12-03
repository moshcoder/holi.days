// holi.days: the only script. Counts down to a locked door, and fills the booking form from the booker's site.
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

// Booking form: read the website the booker types and fill in what is still empty (name, tagline,
// description, logo). Fields the booker typed are never overwritten; fields we filled are, if the
// website changes. Works without this script too: the server prefills from ?ref= or ?url=.
const form = document.querySelector('form[data-autofill]')
if (form) {
  const url = form.elements.url
  const status = form.querySelector('.autofill-status')
  const preview = form.querySelector('.logo-preview')
  const fields = ['name', 'tagline', 'description', 'logoUrl']
  const auto = new Set(status && status.textContent.trim() ? fields.filter((k) => form.elements[k]?.value) : [])
  for (const k of fields) form.elements[k]?.addEventListener('input', () => auto.delete(k))
  const showLogo = () => {
    const v = form.elements.logoUrl.value.trim()
    if (/^https:\/\//.test(v)) {
      preview.src = v
      preview.hidden = false
    } else preview.hidden = true
  }
  preview?.addEventListener('error', () => (preview.hidden = true))
  form.elements.logoUrl?.addEventListener('input', showLogo)
  let last = url.value.trim()
  let seq = 0
  const fill = async (force) => {
    const v = url.value.trim()
    if (!v || (!force && v === last)) return
    last = v
    const mine = ++seq
    status.textContent = 'Reading your site…'
    try {
      const res = await fetch(`/api/v1/site-info?url=${encodeURIComponent(v)}`)
      const info = await res.json().catch(() => ({}))
      if (mine !== seq) return
      if (!res.ok) {
        status.textContent = info.error || 'Could not read that site. Fill the form in by hand.'
        return
      }
      let filled = 0
      for (const k of fields) {
        const el = form.elements[k]
        if (!el || !info[k]) continue
        if (!el.value.trim() || auto.has(k)) {
          el.value = info[k]
          auto.add(k)
          filled++
        }
      }
      showLogo()
      status.textContent = filled ? `Filled in from ${new URL(info.url).hostname}. Check it and change anything.` : 'Nothing to fill: your own words stay.'
    } catch {
      if (mine === seq) status.textContent = 'Could not read that site. Fill the form in by hand.'
    }
  }
  url.addEventListener('change', () => fill(false))
  url.addEventListener('paste', () => setTimeout(() => fill(false), 0))
  form.querySelector('[data-fetch-site]')?.addEventListener('click', () => fill(true))
}
