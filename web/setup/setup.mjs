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
let verifiedRuntime
function configurePlayer() {
  document.querySelector('#screen-title').textContent = 'Керування'
  screen.querySelector('span').textContent = 'Wasm32'
  screen.querySelector('.stage').classList.add('live')
  canvas.setAttribute('aria-label', 'Кадр гри')
  openScreen.textContent = 'На весь екран'
  openScreen.hidden = false
  screen.querySelector('p').textContent = 'Локальна гра вдвох · Match Modes → Multiplayer. Натисни Start другого гравця у збірці 2P.'
  button.textContent = 'Play'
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
  // A previous diagnostic may have claimed the canvas with another context.
  const fresh = canvas.cloneNode(false)
  canvas.replaceWith(fresh)
  canvas = fresh
  configurePlayer()
  const resolution = document.querySelector('#render-height')
  resolution.disabled = true
  const runtime = verifiedRuntime ? await openRuntime(verifiedRuntime) : null
  verifiedRuntime = undefined
  if (runtime) window.addEventListener('pagehide', event => {
    if (!event.persisted) runtime.release()
  })
  const { default: boot } = await import(runtime?.guest ?? './guest.mjs')

  let detach
  let closeRenderer
  let stopped = false
  const stop = message => {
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
        const target = path.replace(/^\/installed\/game\//, '/game/').replace(/^\/installed\/tu\//, '/update/')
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
    let remote = false
    let local = [0, 0, 0, 0, 0, 0, 0]
    const second = module._rs_update_pad2
    detach = attachController({
      _rs_pad_polls: module._rs_pad_polls, _rs_update_pad: module._rs_update_pad,
      _rs_update_pad2: second && ((...state) => {
        local = state
        if (!remote) second(...state)
      }),
    }, screen)
    button.textContent = 'Зупинити'
    button.type = 'button'
    button.disabled = false
    button.onclick = () => location.reload()
    try {
      screenStatus.textContent = 'Очікування викликів малювання…'
      let frameListener
      closeRenderer = await attachLiveRenderer(module, canvas, screenStatus, () => frameListener?.(), runtime?.loader, Number(resolution.value))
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
            remote = value
            if (remote) second(0, 0, 0, 0, 0, 0, 0)
            else second(...local)
          },
        } }))
      }
    } catch (error) {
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
    if (document.fullscreenElement) await document.exitFullscreen()
    else if (screen.requestFullscreen) await screen.requestFullscreen().catch(() => screen.classList.toggle('expanded'))
    else screen.classList.toggle('expanded')
    openScreen.textContent = document.fullscreenElement || screen.classList.contains('expanded') ? 'Згорнути' : 'На весь екран'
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


const inputs = [...form.querySelectorAll('input[type=file]')]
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
  document.querySelector('#hint').textContent += ' Для Play також вибери приватний ZIP зі збіркою без розпакування.'
  diagnostic.addEventListener('change', () => {
    runtimePackage.hidden = diagnostic.checked
    prepare()
  })
}
reset()
function reset() {
  document.querySelector('#resolution').hidden = !playing()
  ++revision
  worker?.terminate()
  worker = undefined
  prepared = undefined
  verifiedRuntime = undefined
  button.disabled = true
  button.textContent = playing() ? 'Play' : 'Перевірити файли'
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
    worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' })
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
        output.textContent = 'Гру й оновлення підготовлено. Натисни Play.'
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
      loadExecutable, loadGuest: playing() && loadExecutable })
  } catch (error) { fail(error.message) }
}

for (const input of inputs) input.addEventListener('change', () => {
  const file = input.files[0]
  input.previousElementSibling.textContent = file?.name ?? 'Обрати файл'
  input.parentElement.classList.toggle('selected', !!file)
  prepare()
})

form.addEventListener('submit', async event => {
  event.preventDefault()
  if (busy || button.disabled) return
  if (!prepared && openScreen.disabled) return prepare()
  screen.hidden = false
  screen.scrollIntoView({ block: 'start' })
  if (!playing()) {
    openScreen.click()
    return
  }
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
    output.textContent = 'Помилка запуску гри. ' + error.message
    button.textContent = 'Перезавантажити'
    button.disabled = false
    button.onclick = () => location.reload()
  }
})
