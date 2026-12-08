import { fork } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { SpeechError } from '../errors'

export type WorkerCommand =
  | { operation: 'validate'; directory: string }
  | { operation: 'open'; directory: string; sessionId: string }
  | { operation: 'feed'; sessionId: string; pcm: Buffer }
  | { operation: 'finish'; sessionId: string }
  | { operation: 'cancel'; sessionId: string }

interface Answer {
  id: string
  text?: string
  failed?: boolean
}

const processes = new Set<LocalWorker>()

export class LocalWorker {
  private child?: ChildProcess
  private idle?: NodeJS.Timeout
  private readonly pending = new Map<string, (answer: Answer | null) => void>()
  private readonly openSessions = new Set<string>()

  private start(): ChildProcess {
    if (this.child?.connected) return this.child
    this.close()
    const adjacentWorker = join(__dirname, 'speech-recognizer.cjs')
    const workerFile = existsSync(adjacentWorker) ? adjacentWorker
      : resolve(__dirname, '../../../../../../dist/server/speech-recognizer.cjs')
    const child = fork(workerFile, [], {
      env: {}, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced',
    })
    this.child = child
    processes.add(this)
    child.on('message', (message: Answer) => this.pending.get(message.id)?.(message))
    for (const event of ['exit', 'disconnect', 'error'] as const) {
      child.once(event, () => { if (this.child === child) this.close() })
    }
    return child
  }

  private setIdleDeadline() {
    clearTimeout(this.idle)
    if (this.child && !this.pending.size && !this.openSessions.size) {
      this.idle = setTimeout(() => this.close(), 60_000).unref()
    }
  }

  call(command: WorkerCommand, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted()
    const child = this.start()
    const id = randomUUID()
    clearTimeout(this.idle)
    return new Promise((resolve, reject) => {
      const limit = setTimeout(() => {
        // A wedged native process cannot be interrupted through its IPC mailbox.
        this.close()
      }, 45_000).unref()
      const onAbort = () => reject(signal.reason)
      this.pending.set(id, response => {
        signal.removeEventListener('abort', onAbort)
        clearTimeout(limit)
        this.pending.delete(id)
        if (command.operation === 'open' && response && !response.failed && !signal.aborted) {
          this.openSessions.add(command.sessionId)
        }
        if (command.operation === 'finish') this.openSessions.delete(command.sessionId)
        this.setIdleDeadline()
        if (signal.aborted) reject(signal.reason)
        else if (response && !response.failed) resolve(response.text ?? '')
        else reject(new SpeechError(503, 'Local recognition runtime is unavailable'))
      })
      signal.addEventListener('abort', onAbort, { once: true })
      child.send({ id, ...command }, error => { if (error) this.pending.get(id)?.(null) })
    })
  }

  cancel(sessionId: string): void {
    this.openSessions.delete(sessionId)
    if (this.child?.connected) this.child.send({ operation: 'cancel', sessionId }, () => {})
    this.setIdleDeadline()
  }

  close(): void {
    const child = this.child
    this.child = undefined
    clearTimeout(this.idle)
    child?.kill('SIGKILL')
    processes.delete(this)
    this.openSessions.clear()
    for (const finish of this.pending.values()) finish(null)
  }
}

export const localWorker = new LocalWorker()

export function closeLocalWorkers(): void {
  for (const worker of processes) worker.close()
}
