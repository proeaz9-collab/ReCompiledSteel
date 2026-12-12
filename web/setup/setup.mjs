import * as build from './runtime-config.mjs'

const form = document.querySelector('form')
const button = form.querySelector('button')
const screen = document.querySelector('#screen')
const openScreen = document.querySelector('#open-screen')
const screenStatus = document.querySelector('#screen-status')
const canvas = screen.querySelector('canvas')
const output = document.querySelector('output')
const progress = document.querySelector('progress')
let worker
const { includesRuntime, includesGuest } = build
const loadExecutable = includesRuntime && await enableThreadedRuntime()

if (includesGuest) {
  document.querySelector('#screen-title').textContent = 'Керування'
  screen.querySelector('span').textContent = 'Wasm32'
  screen.querySelector('.stage').classList.add('live')
  canvas.setAttribute('aria-label', 'Кадр гри')
  openScreen.textContent = 'На весь екран'
  openScreen.hidden = false
  screen.querySelector('p').textContent = 'Експериментальний рендеринг 3D. Стрілки, Enter, Esc, Z/X/A/S, Q/E або стандартний геймпад.'
  button.textContent = 'Запустити діагностику'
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
  const { default: boot } = await import('./guest.mjs')
  const { attachController } = await import('./controller.mjs')
  let detach
  let closeRenderer
  let stopped = false
  const stop = message => {
    stopped = true
    detach?.()
    closeRenderer?.()
    openScreen.disabled = true
    output.textContent = message
    button.disabled = false
  }
  const module = await boot({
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
    detach = attachController(module, screen)
    button.textContent = 'Зупинити'
    button.type = 'button'
    button.disabled = false
    button.onclick = () => location.reload()
    try {
      screenStatus.textContent = 'Очікування викликів малювання…'
      const { attachLiveRenderer } = await import('./live.mjs')
      closeRenderer = await attachLiveRenderer(module, canvas, screenStatus)
      if (stopped) closeRenderer()
      else openScreen.disabled = false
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
  if (includesGuest) {
    if (document.fullscreenElement) await document.exitFullscreen()
    else if (screen.requestFullscreen) await screen.requestFullscreen().catch(() => screen.classList.toggle('expanded'))
    else screen.classList.toggle('expanded')
    openScreen.textContent = document.fullscreenElement || screen.classList.contains('expanded') ? 'Згорнути' : 'На весь екран'
    return
  }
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
    button.disabled = false
    openScreen.disabled = false
  }
})

form.addEventListener('submit', event => {
  event.preventDefault()
  if (button.disabled) return
  openScreen.disabled = true
  canvas.hidden = true
  screenStatus.textContent = ''
  const files = new FormData(form)
  worker?.terminate()
  worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' })
  output.textContent = 'Підготовка файлів…'
  progress.value = 0
  progress.hidden = false
  button.disabled = true

  function finish(message) {
    output.textContent = message
    progress.hidden = true
    button.disabled = false
    worker?.terminate()
    worker = undefined
  }

  worker.onmessage = async ({ data }) => {
    if (data.type === 'progress') {
      progress.value = data.fraction
      return
    }
    if (data.type === 'ready') {
      if (loadExecutable) {
        worker.terminate()
        worker = undefined
        if (data.files) {
          progress.hidden = true
          output.textContent = 'Запуск гостьового коду…'
          try {
            await startGuest(data.files)
          } catch (error) {
            finish('Помилка запуску гри. ' + error.message)
          }
          return
        }
        output.textContent = 'Завантаження виконуваного файлу в ReXGlue…'
        try {
          await checkExecutable(data.executable, data.patch)
          finish('ReXGlue завантажив default.xex і застосував Title Update.')
          openScreen.disabled = false
        } catch (error) {
          finish(`Не вдалося завантажити виконуваний файл. ${error.message}`)
        }
      } else {
        const isolationHint = includesRuntime ? ' Для перевірки запуску відкрий сторінку в браузері з підтримкою потоків WebAssembly та дозволеними service workers.' : ''
        finish(`Пакети перевірено. default.xex (${data.executableBytes} байтів), default.xexp (${data.patchBytes} байтів).${isolationHint}`)
      }
    } else {
      finish(`Не вдалося підготувати файли. ${data.message}`)
    }
  }
  worker.onerror = () => finish('Не вдалося запустити розпаковувач WebAssembly.')
  worker.postMessage({ game: files.get('game'), update: files.get('update'), loadExecutable, loadGuest: includesGuest && loadExecutable })
})
