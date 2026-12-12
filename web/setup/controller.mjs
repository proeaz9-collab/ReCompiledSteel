// Standard Gamepad API indices in Xbox button order. Triggers are analog.
const masks = [4096, 8192, 16384, 32768, 256, 512, 0, 0, 32, 16, 64, 128, 1, 2, 4, 8]
const keys = {
  ArrowUp: 1, ArrowDown: 2, ArrowLeft: 4, ArrowRight: 8, Enter: 16, Escape: 32,
  KeyQ: 256, KeyE: 512, KeyZ: 4096, KeyX: 8192, KeyA: 16384, KeyS: 32768,
}

export function attachController(module, panel) {
  const pressed = new Map()
  const touches = new Map()
  let previous = []
  let frame
  const events = new AbortController()
  const listen = (target, event, handler) => target.addEventListener(event, handler, { signal: events.signal })
  const controls = document.createElement('div')
  controls.className = 'controller'
  const stats = document.createElement('p')
  for (const [label, mask] of Object.entries({
    '←': 4, '↑': 1, '↓': 2, '→': 8, A: 4096, B: 8192, X: 16384, Y: 32768,
    LB: 256, RB: 512, Back: 32, Start: 16,
  })) {
    const button = document.createElement('button')
    button.textContent = label
    listen(button, 'pointerdown', event => {
      button.setPointerCapture(event.pointerId)
      touches.set(event.pointerId, mask)
      sample()
    })
    listen(button, 'lostpointercapture', event => {
      touches.delete(event.pointerId)
      sample()
    })
    controls.append(button)
  }
  panel.append(controls, stats)
  listen(window, 'keydown', event => {
    if (event.target.matches?.('input, textarea, [contenteditable]') || event.target.closest?.('#lobby')) return
    if (!keys[event.code] || event.metaKey || event.ctrlKey || event.altKey) return
    event.preventDefault()
    pressed.set(event.code, keys[event.code])
    sample()
  })
  listen(window, 'keyup', event => {
    if (pressed.delete(event.code)) sample()
  })
  let active = true
  listen(window, 'blur', () => {
    active = false
    pressed.clear()
    touches.clear()
    sample()
  })
  listen(window, 'focus', () => { active = true })

  function sample() {
    const pad = active && Array.from(navigator.getGamepads?.() ?? []).find(p => p?.mapping === 'standard')
    let buttons = 0
    for (const value of pressed.values()) buttons |= value
    for (const value of touches.values()) buttons |= value
    if (pad) masks.forEach((mask, i) => { if (pad.buttons[i]?.pressed) buttons |= mask })
    const axis = i => pad ? Math.round((pad.axes[i] ?? 0) * 32767) : 0
    const trigger = i => pad ? Math.round((pad.buttons[i]?.value ?? 0) * 255) : 0
    const next = [buttons, trigger(6), trigger(7), axis(0), -axis(1), axis(2), -axis(3)]
    if (next.some((value, i) => value !== previous[i])) {
      module._rs_update_pad(...next)
      previous = next
    }
  }
  function poll() {
    sample()
    frame = requestAnimationFrame(poll)
  }
  poll()
  const timer = setInterval(() => {
    stats.textContent = 'Запитів гри до контролера — ' + module._rs_pad_polls()
  }, 500)
  return () => {
    clearInterval(timer)
    cancelAnimationFrame(frame)
    events.abort()
    controls.remove()
    stats.remove()
  }
}
