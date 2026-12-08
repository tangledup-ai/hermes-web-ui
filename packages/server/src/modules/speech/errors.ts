export class SpeechError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export class ProviderHttpError extends SpeechError {
  constructor(readonly upstreamStatus: number, status: number) {
    super(status, status === 429 ? 'STT provider is rate limited' : 'STT provider rejected the request')
  }
}
