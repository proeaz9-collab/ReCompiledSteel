const form = document.querySelector('form')
const button = form.querySelector('button')
const output = document.querySelector('output')
const progress = document.querySelector('progress')
let worker

form.addEventListener('submit', event => {
  event.preventDefault()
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
    worker.terminate()
    worker = undefined
  }

  worker.onmessage = ({ data }) => {
    if (data.type === 'progress') {
      progress.value = data.fraction
      return
    }
    if (data.type === 'ready') {
      finish(`Пакети перевірено. default.xex (${data.executableBytes} байтів), default.xexp (${data.patchBytes} байтів).`)
    } else {
      finish(`Не вдалося підготувати файли. ${data.message}`)
    }
  }
  worker.onerror = () => finish('Не вдалося запустити розпаковувач WebAssembly.')
  worker.postMessage({ game: files.get('game'), update: files.get('update') })
})
