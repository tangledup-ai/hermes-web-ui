import { expect, test, type Page } from '@playwright/test'

const key = 'studio.star-invitation.v1'
const minute = 60_000
const dialog = (page: Page) => page.getByRole('dialog', { name: '愿意给 Quant Studio 一个 Star 吗？' })

async function openStudio(page: Page) {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') })
  await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'))
  await page.addInitScript(() => {
    localStorage.setItem('hermes_api_key', 'fixture.' + btoa(JSON.stringify({ sub: '1', role: 'super_admin' })) + '.fixture')
    localStorage.setItem('hermes_active_profile_name', 'default')
    localStorage.setItem('hermes_locale', 'zh')
  })
  await page.routeWebSocket('**/socket.io/**', () => {})
  await page.route(url => url.pathname.startsWith('/api/') || url.pathname === '/health', route => {
    const responses: Record<string, unknown> = {
      '/health': { status: 'ok' }, '/api/auth/status': { hasPasswordLogin: true, hasUsers: true },
      '/api/auth/me': { user: { id: 1, username: 'Tester', role: 'super_admin' } },
      '/api/hermes/profiles': { profiles: [{ name: 'default', active: true }] },
      '/api/hermes/available-models': {
        groups: [{ provider: 'fixture', models: ['model'], has_api_key: true }], allProviders: [], default: 'model', default_provider: 'fixture',
      },
      '/api/studio/sessions': { sessions: [] }, '/api/studio/person/conversations': { sessions: [] },
      '/api/navigation': { items: ['studioPlugins', 'connections'] },
      '/api/studio/plugins': { revision: 1, plugins: [] },
      '/api/studio/plugins/events': { generation: 'test', cursor: 0, events: [] },
    }
    return route.fulfill({ json: responses[new URL(route.request().url()).pathname] ?? {} })
  })
  await page.goto('/#/studio/plugins')
  await expect(page.locator('[data-navigation-id="connections"]')).toBeVisible()
}

test('Quant stays free of upstream promotional prompts after 30 minutes and reload', async ({ page }) => {
  await openStudio(page)
  await page.clock.fastForward(31 * minute)
  await page.reload()
  await expect(page.locator('[data-navigation-id="connections"]')).toBeVisible()
  await expect(dialog(page)).toHaveCount(0)
  expect(await page.evaluate(k => localStorage.getItem(k), key)).toBeNull()
})
