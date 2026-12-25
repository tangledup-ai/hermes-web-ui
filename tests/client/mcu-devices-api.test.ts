import { describe, expect, it, vi, beforeEach } from 'vitest'

const requestMock = vi.fn()
vi.mock('../../packages/client/src/api/client', () => ({ request: requestMock }))

describe('mcu-devices client API', () => {
  beforeEach(() => {
    requestMock.mockReset()
    requestMock.mockResolvedValue({ devices: [] })
  })

  it('calls the expected MCU device endpoints and methods', async () => {
    const api = await import('../../packages/client/src/api/hermes/mcu-devices')

    await api.fetchMcuDevices()
    expect(requestMock).toHaveBeenLastCalledWith('/api/mcu-devices')

    await api.createMcuDevice({ name: 'Desk', device_code: 'MCU-01' })
    expect(requestMock).toHaveBeenLastCalledWith('/api/mcu-devices', {
      method: 'POST',
      body: JSON.stringify({ name: 'Desk', device_code: 'MCU-01' }),
    })

    await api.updateMcuDeviceName(7, 'Lab')
    expect(requestMock).toHaveBeenLastCalledWith('/api/mcu-devices/7', {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Lab' }),
    })

    await api.connectMcuDeviceRemote(7)
    expect(requestMock).toHaveBeenLastCalledWith('/api/mcu-devices/7/remote-connect', { method: 'POST' })

    await api.disconnectMcuDeviceRemote(7)
    expect(requestMock).toHaveBeenLastCalledWith('/api/mcu-devices/7/remote-disconnect', { method: 'POST' })

    await api.deleteMcuDevice(7)
    expect(requestMock).toHaveBeenLastCalledWith('/api/mcu-devices/7', { method: 'DELETE' })
  })
})
