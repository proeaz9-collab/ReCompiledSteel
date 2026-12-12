// Standard Gamepad API indices in Xbox button order. Triggers are analog.
const masks = [4096, 8192, 16384, 32768, 256, 512, 0, 0, 32, 16, 64, 128, 1, 2, 4, 8]
const LT = 1 << 16, RT = 1 << 17
const keys = [
  { ArrowUp: 1, ArrowDown: 2, ArrowLeft: 4, ArrowRight: 8, Enter: 16, Escape: 32,
    KeyW: LT, KeyR: RT, KeyQ: 256, KeyE: 512, KeyZ: 4096, KeyX: 8192, KeyA: 16384, KeyS: 32768 },
  { KeyI: 1, KeyK: 2, KeyJ: 4, KeyL: 8, KeyP: 16, Backspace: 32,
    KeyY: LT, KeyH: RT, KeyU: 256, KeyO: 512, KeyV: 4096, KeyB: 8192, KeyN: 16384, KeyM: 32768 },
]

export function attachController(module, panel) {
  const pressed = new Set()
  const touches = new Map()
  let active = true
  let frame
  const events = new AbortController()
  const listen = (target, event, handler) => target.addEventListener(event, handler, { signal: events.signal })
  const stats = document.createElement('p')
  const pads = [module._rs_update_pad, module._rs_update_pad2].filter(Boolean).map((write, player) => {
    const group = document.createElement('div')
    const label = document.createElement('p')
    label.textContent = module.remote ? 'P2 · Стрілки · Enter (Start) · Z/X/A/S · Q/E · W/R' : player ? 'P2 · I/J/K/L · P (Start) · V/B/N/M · U/O · Y/H' : 'P1 · Стрілки · Enter (Start) · Z/X/A/S · Q/E · W/R'
    const controls = document.createElement('div')
    controls.className = 'controller'
    controls.setAttribute('role', 'group')
    controls.setAttribute('aria-label', 'P' + (player + 1))
    for (const [name, mask] of Object.entries({
      '←': 4, '↑': 1, '↓': 2, '→': 8, A: 4096, B: 8192, X: 16384, Y: 32768,
      LB: 256, RB: 512, LT, RT, Back: 32, Start: 16,
    })) {
      const button = document.createElement('button')
      button.textContent = name
      listen(button, 'pointerdown', event => {
        button.setPointerCapture(event.pointerId)
        touches.set(event.pointerId, { player, mask })
        sample()
      })
      listen(button, 'lostpointercapture', event => {
        touches.delete(event.pointerId)
        sample()
      })
      controls.append(button)
    }
    group.append(label, controls)
    panel.append(group)
    return { write, group, previous: [], index: null }
  })
  panel.append(stats)
  listen(window, 'keydown', event => {
    if (event.target.closest?.('input, select, textarea, [contenteditable]') ||
        (!module.remote && event.target.closest?.('#lobby'))) return
    if (!pads.some((_, i) => keys[i][event.code]) || event.metaKey || event.ctrlKey || event.altKey) return
    event.preventDefault()
    pressed.add(event.code)
    sample()
  })
  listen(window, 'keyup', event => {
    if (pressed.delete(event.code)) sample()
  })
  listen(window, 'blur', () => {
    active = false
    pressed.clear()
    touches.clear()
    sample()
  })
  listen(window, 'focus', () => { active = true })

  function sample() {
    const devices = Array.from(navigator.getGamepads?.() ?? [])
    // Keep P2 on P2 if P1 unplugs during a round.
    for (const slot of pads) if (!devices[slot.index]) slot.index = null
    for (const device of devices) {
      if (device?.mapping !== 'standard' || pads.some(slot => slot.index === device.index)) continue
      const free = pads.find(slot => slot.index === null)
      if (free) free.index = device.index
    }
    pads.forEach((slot, player) => {
      const pad = active && devices[slot.index]
      let buttons = 0
      for (const code of pressed) buttons |= keys[player][code] ?? 0
      for (const touch of touches.values()) if (touch.player === player) buttons |= touch.mask
      if (pad) masks.forEach((mask, i) => { if (pad.buttons[i]?.pressed) buttons |= mask })
      const axis = i => pad ? Math.round((pad.axes[i] ?? 0) * 32767) : 0
      const trigger = i => pad ? Math.round((pad.buttons[i]?.value ?? 0) * 255) : 0
      const next = [buttons & 0xffff, buttons & LT ? 255 : trigger(6), buttons & RT ? 255 : trigger(7),
        axis(0), -axis(1), axis(2), -axis(3)]
      if (next.some((value, i) => value !== slot.previous[i])) {
        slot.write(...next)
        slot.previous = next
      }
    })
  }
  function poll() {
    sample()
    frame = requestAnimationFrame(poll)
  }
  poll()
  const timer = module._rs_pad_polls && setInterval(() => {
    stats.textContent = 'Запитів гри до контролера — ' + module._rs_pad_polls()
  }, 500)
  return () => {
    clearInterval(timer)
    cancelAnimationFrame(frame)
    events.abort()
    for (const slot of pads) slot.group.remove()
    stats.remove()
  }
}
