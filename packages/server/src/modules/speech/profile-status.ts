import { getLocalModelStatus } from './local-model'
import { remoteConfigured } from './providers/remote'
import { providerConnection, speechSettings } from './settings'

export async function profileSpeechStatus(profile: string) {
  const { activeProvider } = speechSettings(profile)
  if (!activeProvider || activeProvider === 'browser') {
    const reason = activeProvider ? 'browser_stt_not_available_for_mcu' : 'active_stt_provider_missing'
    return { profile, configured: false, activeProvider, reason }
  }
  if (activeProvider === 'local') {
    const configured = (await getLocalModelStatus()).usable
    return { profile, configured, activeProvider, reason: configured ? null : 'local_stt_model_unavailable' }
  }
  const connection = providerConnection(profile, activeProvider)
  const configured = Boolean(connection.apiKey) && remoteConfigured(activeProvider, connection.settings, connection.apiKey)
  return { profile, configured, activeProvider, reason: configured ? null : 'active_stt_provider_secret_missing' }
}
