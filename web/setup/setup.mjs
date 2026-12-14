import * as build from './runtime-config.mjs'

const form = document.querySelector('#packages')
const button = form.querySelector('button')
const screen = document.querySelector('#screen')
const openScreen = document.querySelector('#open-screen')
const screenStatus = document.querySelector('#screen-status')
let canvas = screen.querySelector('canvas')
const output = document.querySelector('output')
const progress = document.querySelector('progress')
let worker
const { includesRuntime, includesGuest } = build
const loadExecutable = includesRuntime && await enableThreadedRuntime()

const diagnostic = document.querySelector('#diagnostic')
const runtimePackage = document.querySelector('#runtime-package')
const runtimeInput = form.elements.runtime
const portable = includesRuntime && !includesGuest
const playing = () => includesGuest || (portable && !diagnostic.checked)
const pilot = document.querySelector('#pilot')
const lobbyName = document.querySelector('#nickname')
const touchSwitch = document.querySelector('#touch-switch')
try { pilot.value = lobbyName.value = localStorage.getItem('steel-player') || '' } catch {}
for (const [source, target] of [[pilot, lobbyName], [lobbyName, pilot]]) {
  source.addEventListener('input', () => {
    target.value = source.value
    pilot.setCustomValidity('')
  })
}
const padMode = document.querySelector('#pad-mode')
const crowd = document.querySelector('#crowd')
const fastMode = document.querySelector('#performance-mode')
let connectedPad = ''
try {
  fastMode.checked = localStorage.getItem('steel-performance-mode') === 'true'
  crowd.checked = localStorage.getItem('steel-crowd') !== 'false'
  const mode = localStorage.getItem('steel-pad')
  if (['auto','off','p1'].includes(mode)) padMode.value = mode
} catch {}
fastMode.onchange = () => {
  try { localStorage.setItem('steel-performance-mode', String(fastMode.checked)) } catch {}
}
crowd.onchange = () => {
  try { localStorage.setItem('steel-crowd', String(crowd.checked)) } catch {}
}
function syncPad() {
  const show = padMode.value === 'p1' || (padMode.value === 'auto' && !connectedPad && navigator.maxTouchPoints > 0)
  screen.dataset.pad = show ? 'p1' : 'off'
  touchSwitch.textContent = show ? 'Сховати' : 'Кнопки'
  touchSwitch.setAttribute('aria-pressed', String(show))
  if (!show) screen.dispatchEvent(new Event('pad-hide'))
}
padMode.onchange = () => {
  try { localStorage.setItem('steel-pad', padMode.value) } catch {}
  syncPad()
}
touchSwitch.onclick = () => {
  padMode.value = screen.dataset.pad === 'off' ? 'p1' : 'off'
  padMode.onchange()
}
function onDevice(name, blocked) {
  connectedPad = name
  document.querySelector('#device-status').textContent = blocked ? 'Браузер заблокував доступ до геймпада.' :
    name ? 'Підключено · ' + name : 'Натисни кнопку на підключеному геймпаді.'
  syncPad()
}
function expanded(on) {
  screen.classList.toggle('expanded', on)
  document.body.classList.toggle('in-game', on)
  touchSwitch.hidden = !on
  openScreen.textContent = on ? 'До меню' : 'На весь екран'
}
function expandGame() {
  expanded(true)
  screen.focus({ preventScroll: true })
  // Request immediately while the Play gesture is still active. On browsers
  // without element fullscreen the fixed stage remains in the viewport.
  try { screen.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {}) } catch {}
}
function exitGameScreen() {
  expanded(false)
  if (document.fullscreenElement === screen) document.exitFullscreen().catch(() => {})
}
document.addEventListener('fullscreenchange', () => expanded(document.fullscreenElement === screen))
document.querySelector('#clear-extras').onclick = () => {
  for (const field of [form.elements.addons, form.elements.mods]) {
    field.value = ''
    field.previousElementSibling.textContent = 'Обрати файли'
    field.parentElement.classList.remove('selected')
  }
  prepare()
}

let verifiedRuntime
function configurePlayer() {
  document.querySelector('#screen-title').textContent = 'Керування'
  screen.querySelector('span').textContent = 'Wasm32 · v33'
  screen.querySelector('.stage').classList.add('live')
  canvas.setAttribute('aria-label', 'Кадр гри')
  if (!screen.classList.contains('expanded')) openScreen.textContent = 'На весь екран'
  openScreen.hidden = false
  screen.querySelector('p').textContent = 'Match Modes → Multiplayer · У збірці 2P бот приєднається автоматично. Після READY натисни A.'
  button.textContent = 'Грати'
}

async function enableThreadedRuntime() {
  if (crossOriginIsolated) return typeof SharedArrayBuffer === 'function'
  if (!navigator.serviceWorker) return false
  button.disabled = true
  output.textContent = 'Підготовка WebAssembly…'
  try {
    if (sessionStorage.getItem('realsteel-isolation-reload')) return false
    await navigator.serviceWorker.register(new URL('./pages-isolation.js', import.meta.url))
    const active = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise(resolve => setTimeout(resolve, 5000)),
    ])
    if (active) {
      sessionStorage.setItem('realsteel-isolation-reload', '1')
      location.reload()
    }
  } catch (error) {
    console.warn('WebAssembly isolation could not be initialized', error)
  } finally {
    button.disabled = false
    output.textContent = ''
  }
  return false
}

async function startGuest(files) {
  const lights = robotLights(files)
  // A previous diagnostic may have claimed the canvas with another context.
  const fresh = canvas.cloneNode(false)
  canvas.replaceWith(fresh)
  canvas = fresh
  configurePlayer()
  const resolution = document.querySelector('[name=quality]:checked')
  for (const choice of qualities) choice.disabled = true
  document.querySelector('#quality-info').textContent = 'Щоб змінити якість, зупини гру.'
  crowd.disabled = true
  fastMode.disabled = true
  const runtime = verifiedRuntime ? await openRuntime(verifiedRuntime, crowd.checked) : null
  verifiedRuntime = undefined
  if (runtime?.optimized) screen.querySelector('span').textContent = 'Wasm32 · v33 · O3'
  if (runtime) window.addEventListener('pagehide', event => {
    if (!event.persisted) runtime.release()
  })
  const { default: boot } = await import(runtime?.guest ?? './guest.mjs')

  let detach
  let closeRenderer
  let stopped = false
  const stop = message => {
    exitGameScreen()
    stopped = true
    window.dispatchEvent(new Event('game-stop'))
    detach?.()
    closeRenderer?.()
    openScreen.disabled = true
    button.type = 'button'
    button.textContent = 'Перезавантажити'
    button.onclick = () => location.reload()
    output.textContent = message
    button.disabled = false
  }
  const module = await boot({
    ...runtime?.options,
    preRun: [({ FS }) => {
      FS.mkdir('/user')
      for (const { path, bytes } of files) {
        const target = path.replace(/^\/installed\/game\//, '/game/').replace(/^\/installed\/tu\//, '/update/').replace(/^\/installed\/user\//, '/user/')
        FS.mkdirTree(target.slice(0, target.lastIndexOf('/')))
        FS.writeFile(target, bytes, { canOwn: true })
      }
      files.length = 0
    }],
    print(line) {
      console.log(line)
      if (line === 'Real guest entry point scheduled') output.textContent = 'Запущено гостьовий потік гри.'
      const swap = /^Guest VdSwap (\d+)$/.exec(line)
      if (swap) output.textContent = 'Гра працює. Викликів VdSwap — ' + swap[1]
    },
    onAbort: reason => stop('Помилка виконання гри. ' + reason),
    onExit: status => stop('Гостьовий потік завершено з кодом ' + status),
  })
  if (!stopped) {
    module._rs_set_crowd?.(crowd.checked ? 1 : 0)
    const swapCounter = module._rs_swap_counter?.() ?? runtime?.swapCounter
    if (runtime?.lto) screen.querySelector('span').textContent = runtime.direct ? 'Wasm32 · v33 · PPC32' :
      runtime.ppc ? 'Wasm32 · v33 · PPC' : 'Wasm32 · v33 · LTO'
    const second = module._rs_update_pad2
    const opponent = second ? createOpponent(second) : null
    detach = attachController({ _rs_update_pad: module._rs_update_pad, onDevice }, screen)
    button.textContent = 'Зупинити'
    button.type = 'button'
    button.disabled = false
    button.onclick = () => location.reload()
    try {
      screenStatus.textContent = 'Очікування викликів малювання…'
      let frameListener
      closeRenderer = await attachLiveRenderer(module, canvas, screenStatus, () => frameListener?.(), runtime?.loader, Number(resolution.value), lights, opponent, swapCounter, fastMode.checked)
      if (stopped) closeRenderer()
      else {
        openScreen.disabled = false
        if (second) window.dispatchEvent(new CustomEvent('game-start', { detail: {
          canvas, write: second,
          onFrame(callback) {
            frameListener = callback
            return () => { frameListener = undefined }
          },
          reserve(value) {
            opponent.reserve(value)
          },
        } }))
      }
    } catch (error) {
      exitGameScreen()
      screenStatus.textContent = 'Помилка рендерингу. ' + error.message
    }
  }
}

async function checkExecutable(executable, patch) {
  const { default: boot } = await import('./rexglue-boot-compat.mjs')
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail('Час очікування минув.'), 30_000)
    function fail(reason) {
      clearTimeout(timer)
      reject(new Error(String(reason)))
    }
    boot({
      arguments: ['--load-xex'],
      preRun: [({ FS }) => {
        FS.mkdir('/game')
        FS.mkdir('/update')
        FS.writeFile('/game/default.xex', executable)
        FS.writeFile('/game/default.xexp', patch)
        FS.writeFile('/update/default.xexp', patch)
      }],
      onAbort: fail,
      onExit(status) {
        clearTimeout(timer)
        if (status === 0) resolve()
        else fail(`Код помилки ${status}.`)
      },
    }).catch(fail)
  })
}

openScreen.addEventListener('click', async () => {
  if (playing()) {
    if (screen.classList.contains('expanded')) exitGameScreen()
    else expandGame()
    return
  }
  diagnostic.disabled = true
  for (const input of inputs) input.disabled = true
  openScreen.disabled = true
  button.disabled = true
  screenStatus.textContent = 'Перевірка графіки…'
  try {
    const { runReplayCheck } = await import('./replay/smoke.mjs')
    await runReplayCheck(canvas)
    canvas.hidden = false
    screenStatus.textContent = 'WebGPU відобразив тестовий кадр.'
  } catch (error) {
    console.error(error)
    screenStatus.textContent = 'Не вдалося відобразити тестовий кадр. Перевір підтримку WebGPU у браузері.'
  } finally {
    diagnostic.disabled = false
    for (const input of inputs) input.disabled = false
    button.disabled = false
    openScreen.disabled = false
  }
})


const inputs = [...document.querySelectorAll('input[type=file]')]
const endpointField = document.querySelector('#endpoint')
if (['localhost', '127.0.0.1'].includes(location.hostname)) {
  endpointField.value = 'http://127.0.0.1:43911'
  if (includesGuest) endpointField.nextElementSibling.textContent =
    'Для локального лобі запусти python3 serve.py --lobby (потрібен Node.js). Для запрошення друга вкажи адресу спільного сервера.'
}
let prepared
let busy = false
let revision = 0
button.disabled = true
if (portable) {
  document.querySelector('#mode').hidden = false
  document.querySelector('#hint').textContent += ' Для запуску також вибери приватний ZIP зі збіркою без розпакування.'
  diagnostic.addEventListener('change', () => {
    runtimePackage.hidden = diagnostic.checked
    prepare()
  })
}
reset()
function reset() {
  pilot.required = playing()
  document.querySelector('#checklist').textContent = inputs.filter(input => input !== runtimeInput || (portable && !diagnostic.checked))
    .map(input => input.parentElement.querySelector('strong').textContent + ' · ' + input.files.length).join('  /  ')
  ++revision
  worker?.terminate()
  worker = undefined
  prepared = undefined
  verifiedRuntime = undefined
  button.disabled = true
  button.textContent = playing() ? 'Грати' : 'Перевірити файли'
  openScreen.disabled = true
  screen.hidden = true
  canvas.hidden = true
  progress.hidden = true
  output.textContent = ''
}

async function prepare() {
  if (busy) return
  reset()
  if (!form.elements.game.files.length || !form.elements.update.files.length) return
  if (playing() && !loadExecutable) {
    output.textContent = 'Потрібна підтримка потоків WebAssembly. Відкрий сторінку у звичайному браузері.'
    return
  }
  if (portable && playing() && !runtimeInput.files.length) {
    output.textContent = 'Додай ZIP модуля запуску або вибери режим перевірки.'
    return
  }
  const version = revision
  const fail = error => {
    if (version !== revision) return
    reset()
    output.textContent = 'Помилка підготовки. ' + error
    button.textContent = 'Спробувати знову'
    button.disabled = false
  }
  output.textContent = 'Підготовка файлів…'
  progress.value = 0
  progress.hidden = false
  try {
    if (portable && playing()) {
      const verified = await verifyRuntime(runtimeInput.files[0])
      if (version !== revision) return
      verifiedRuntime = verified
    }
    worker = new Worker(new URL('./worker.mjs?v=11', import.meta.url), { type: 'module' })
    worker.onerror = () => fail('Не вдалося запустити розпаковувач.')
    worker.onmessage = async ({ data }) => {
      if (version !== revision) return
      if (data.type === 'progress') {
        progress.value = data.fraction
        return
      }
      worker.terminate()
      worker = undefined
      if (data.type !== 'ready') return fail(data.message)
      progress.hidden = true
      if (data.files) {
        if (!navigator.gpu) return fail('Потрібен браузер із WebGPU.')
        prepared = data.files
        output.textContent = 'Готово до гри. DLC — ' + form.elements.addons.files.length + ', замінено файлів — ' + (data.replaced || 0)
        button.disabled = false
      } else if (loadExecutable) {
        output.textContent = 'Перевірка Title Update…'
        try { await checkExecutable(data.executable, data.patch) }
        catch (error) { return fail(error.message) }
        if (version !== revision) return
        output.textContent = 'ReXGlue завантажив default.xex і застосував Title Update.'
        button.textContent = 'Тест WebGPU'
        button.disabled = false
        openScreen.disabled = false
      } else {
        output.textContent = 'Пакети перевірено.' + (includesRuntime ? ' Для запуску потрібна підтримка потоків WebAssembly.' : '')
      }
    }
    worker.postMessage({ game: form.elements.game.files[0], update: form.elements.update.files[0],
      addons: [...form.elements.addons.files], mods: [...form.elements.mods.files],
      loadExecutable, loadGuest: playing() && loadExecutable })
  } catch (error) { fail(error.message) }
}

for (const input of inputs) input.addEventListener('change', () => {
  const file = input.files[0]
  input.previousElementSibling.textContent = [...input.files].map(f => f.name).join(', ') || 'Обрати файл'
  input.parentElement.classList.toggle('selected', !!file)
  prepare()
})

form.addEventListener('submit', async event => {
  event.preventDefault()
  if (busy || button.disabled) return
  if (!prepared && openScreen.disabled) return prepare()
  if (playing() && (!pilot.value.trim() || [...pilot.value.trim()].length > 24 || /[\p{C}]/u.test(pilot.value))) {
    pilot.setCustomValidity('Введи нік від 1 до 24 символів.')
    pilot.reportValidity()
    return
  }
  screen.hidden = false
  if (!playing()) {
    openScreen.click()
    return
  }
  try { localStorage.setItem('steel-player', pilot.value.trim()) } catch {}
  screen.tabIndex = -1
  document.activeElement?.blur()
  openScreen.disabled = false
  document.querySelector('#clear-extras').disabled = true
  screenStatus.textContent = 'Запуск гри…'
  syncPad()
  expandGame()
  busy = true
  diagnostic.disabled = true
  button.disabled = true
  for (const input of inputs) input.disabled = true
  output.textContent = 'Запуск гри…'
  const files = prepared
  prepared = undefined
  try {
    await startGuest(files)
  } catch (error) {
    exitGameScreen()
    output.textContent = 'Помилка запуску гри. ' + error.message
    button.textContent = 'Перезавантажити'
    button.disabled = false
    button.onclick = () => location.reload()
  }
})

const qualities = [...document.querySelectorAll('[name=quality]')]
try {
  const saved = qualities.find(q => q.value === localStorage.getItem('steel-quality'))
  if (saved) saved.checked = true
} catch {}
function showQuality() {
  const selected = qualities.find(q => q.checked)
  document.querySelector('#current-quality').textContent = 'Графіка · ' + selected.nextElementSibling.textContent + ' →'
  document.querySelector('#quality-info').textContent = selected.value === '0' ?
    'Гра сама знижує або підвищує якість залежно від FPS.' : 'Фіксована роздільна здатність · ' + selected.parentElement.lastElementChild.textContent
  try { localStorage.setItem('steel-quality', selected.value) } catch {}
}
for (const choice of qualities) choice.onchange = showQuality
showQuality()
new MutationObserver(() => {
  document.querySelector('#mod-status').textContent = output.textContent
}).observe(output, {childList:true})
function highlightSection() {
  const pages = [...document.querySelectorAll('[data-page]')]
  const page = pages.find(el => '#' + el.id === location.hash) ||
    document.querySelector(!location.hash && new URL(location.href).searchParams.has('room') ? '#lobby' : '#setup')
  for (const section of pages) section.hidden = section !== page
  for (const link of document.querySelectorAll('aside a')) {
    if (link.hash === '#' + page.id) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  window.scrollTo(0,0)
}
window.addEventListener('hashchange', highlightSection)
highlightSection()
