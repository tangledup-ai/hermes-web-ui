import { dictionary } from '@zxcvbn-ts/language-common'

const commonPasswords = new Set(dictionary['passwords-common'].map(normalize))
const productNames = new Set(['quant', 'quantstudio', 'hermes', 'hermesstudio', 'hermeswebui'])

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase().trim()
}

function contextWord(value: string): string {
  return value.replace(/[\p{N}\p{P}\p{S}\s]+$/u, '').replace(/[\p{P}\p{S}\s]/gu, '')
}

export function isBlockedPassword(password: string, username: string): boolean {
  const candidate = normalize(password)
  const account = normalize(username)
  const word = contextWord(candidate)
  return commonPasswords.has(candidate) || candidate === account ||
    (word !== '' && (productNames.has(word) || word === contextWord(account)))
}
