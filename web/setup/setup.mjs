import { includesRuntime } from './runtime-config.mjs'

const form = document.querySelector('form')
const button = form.querySelector('button')
const screen = document.querySelector('#screen')
const openScreen = document.querySelector('#open-screen')
const screenStatus = document.querySelector('#screen-status')
const canvas = screen.querySelector('canvas')
const output = document.querySelector('output')
const progress = document.querySelector('progress')
let worker
const loadExecutable = includesRuntime && await enableThreadedRuntime()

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
  worker.postMessage({ game: files.get('game'), update: files.get('update'), loadExecutable })
})
