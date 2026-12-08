import { createHash, createHmac } from 'node:crypto'

export interface OssSettings {
  bucket: string
  region: string
  accessKey: string
  secret: string
  securityToken: string
  prefix: string
}

const algorithm = 'OSS4-HMAC-SHA256'
const unsigned = 'UNSIGNED-PAYLOAD'
const sign = (key: string | Buffer, message: string) => createHmac('sha256', key).update(message).digest()
const sha256 = (message: string) => createHash('sha256').update(message).digest('hex')
const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, character =>
  `%${character.charCodeAt(0).toString(16).toUpperCase()}`)

export function ossObject(settings: OssSettings, name: string, mediaType = 'audio/wav') {
  const key = `${settings.prefix}/${name}`.split('/').map(encode).join('/')
  const url = new URL(`https://${settings.bucket}.oss-${settings.region}.aliyuncs.com/${key}`)
  const canonicalPath = `/${settings.bucket}${url.pathname}`

  function credentials(now: Date) {
    const timestamp = now.toISOString().replace(/[-:]|\.\d{3}/g, '')
    const date = timestamp.slice(0, 8)
    const segments = [settings.region, 'oss', 'aliyun_v4_request']
    const scope = [date, ...segments].join('/')
    const signingKey = segments.reduce((derived, value) => sign(derived, value), sign(`aliyun_v4${settings.secret}`, date))
    const signature = (canonical: string) => sign(signingKey, [algorithm, timestamp, scope, sha256(canonical)].join('\n')).toString('hex')
    return { timestamp, credential: `${settings.accessKey}/${scope}`, signature }
  }

  function headers(method: 'PUT' | 'DELETE', now = new Date()): Record<string, string> {
    const { timestamp, credential, signature } = credentials(now)
    const headers: Record<string, string> = { 'x-oss-content-sha256': unsigned, 'x-oss-date': timestamp }
    if (settings.securityToken) headers['x-oss-security-token'] = settings.securityToken
    if (method === 'PUT') {
      headers['content-type'] = mediaType
      headers['x-oss-object-acl'] = 'private'
      headers['x-oss-forbid-overwrite'] = 'true'
    }
    const canonicalHeaders = Object.keys(headers).sort().map(name => `${name}:${headers[name]}\n`).join('')
    const canonical = [method, canonicalPath, '', canonicalHeaders, '', unsigned].join('\n')
    return { ...headers, authorization: `${algorithm} Credential=${credential},Signature=${signature(canonical)}` }
  }

  function downloadUrl(now = new Date()): URL {
    const { timestamp, credential, signature } = credentials(now)
    const query: Record<string, string> = {
      'x-oss-additional-headers': 'host', 'x-oss-credential': credential, 'x-oss-date': timestamp,
      'x-oss-expires': '300', 'x-oss-signature-version': algorithm,
    }
    if (settings.securityToken) query['x-oss-security-token'] = settings.securityToken
    const canonicalQuery = Object.keys(query).sort().map(name => `${name}=${encode(query[name])}`).join('&')
    const canonical = ['GET', canonicalPath, canonicalQuery, `host:${url.host}\n`, 'host', unsigned].join('\n')
    return new URL(`${url.href}?${canonicalQuery}&x-oss-signature=${signature(canonical)}`)
  }

  return { url, headers, downloadUrl }
}
