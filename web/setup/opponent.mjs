// TU3, 2P runtime. Read the existing 1280x720 HUD stream, never pixels.
// Check the Local Multiplayer heading as well as the right-hand panel
// so an A press can't leave the launcher or select a single-player mode.
export function createOpponent(write) {
  const low = hash => Number(BigInt.asUintN(32, hash))
  let multiplayer = false
  const font = low(13097174416651619881n)
  const colorPanel = low(11031380216262910683n)
  const readyPanel = low(5433142624396194818n)
  let remote = false, heading, join, name, color, ready, health
  let steps = 0
  let held = false, next = 0, combo = 0
  function release() {
    if (held) write(0,0,0,0,0,0,0)
    held = false
  }
  return {
    reserve(value) {
      remote = value
      write(0,0,0,0,0,0,0)
      held = false
      steps = next = combo = 0
    },
    begin() {
      heading = join = name = color = ready = health = false
    },
    hud(hash, view, data) {
      if (remote) return
      // The right-hand damage silhouette changes texture during combat.
      // Its position stays fixed even when a body part changes state.
      if (view.getFloat32(data+4) === 556 && view.getFloat32(data) === 1036) health = true
      if (hash === font) {
        const y = Math.round(view.getFloat32(data+4))
        const x = Math.round(view.getFloat32(data))
        if (y === 46 && x === 464) heading = true
        if (y === 546 && x === 716) join = true
        if (y === 534 && x >= 660 && x <= 980) name = true
      } else if (hash === colorPanel && Math.round(view.getFloat32(data+4)) === 530 && view.getFloat32(data)>640) color = true
      else if (hash === readyPanel && view.getFloat32(data)>640) ready = true
    },
    tick(feet, now = performance.now()) {
      if (remote) return
      if (heading) multiplayer = true
      const select = heading && !ready && (join || color || name)
      if (!select && !(multiplayer && health)) {
        release()
        steps = combo = 0
        return
      }
      // Keep walking for several game frames even on a very slow GPU.
      if (steps > 0) {
        steps--
        return
      }
      if (now < next) return
      if (held) {
        release()
        next = now + (select ? 240 : 80)
        return
      }
      function press(mask, duration, block = 0, stick = 0) {
        write(mask,0,block,stick,0,0,0)
        held = true
        next = now + duration
      }
      if (select) return press(join ? 16 : 4096, 160)
      const far = feet && feet[3] && feet[7] && Math.hypot(feet[0]-feet[4],feet[2]-feet[6]) > 12
      const roll = Math.random()
      if ((far && roll < 0.85) || roll < 0.08) {
        steps = 3
        return press(4, 320, 0, -30000)
      }
      if (combo === 0 && roll < 0.2) return press(0, 350, 255)
      if (combo === 0 && roll < 0.33) return press(256 | (roll < 0.26 ? 1 : 2), 190)
      const heavy = ++combo >= 3 || roll > 0.85
      press((Math.random() < 0.5 ? 1 : 2) * (heavy ? 4096 : 16384), heavy ? 250 : 125)
      if (heavy) combo = 0
    },
  }
}
