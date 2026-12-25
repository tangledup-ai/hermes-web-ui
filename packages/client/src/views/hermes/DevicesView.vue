<script setup lang="ts">
import { computed, h, onMounted, ref } from 'vue'
import { NButton, NDataTable, NForm, NFormItem, NInput, NModal, NSpace, NTag, useDialog, useMessage } from 'naive-ui'
import type { DataTableColumns } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import XiaozhiConnection from '@/components/hermes/XiaozhiConnection.vue'
import {
  connectMcuDeviceRemote,
  createMcuDevice,
  deleteMcuDevice,
  disconnectMcuDeviceRemote,
  fetchMcuDevices,
  updateMcuDeviceName,
  type McuDevice,
} from '@/api/hermes/mcu-devices'

const { t } = useI18n()
const message = useMessage()
const dialog = useDialog()

const loading = ref(false)
const saving = ref(false)
const editing = ref(false)
const connectingDeviceId = ref(0)
const showAddModal = ref(false)
const showEditModal = ref(false)
const devices = ref<McuDevice[]>([])
const form = ref({ name: '', device_code: '' })
const editForm = ref({ id: 0, name: '' })

function statusTag(connected: boolean | undefined) {
  return h(
    NTag,
    { size: 'small', type: connected ? 'success' : 'default', bordered: false },
    { default: () => (connected ? t('mcuDevices.connected') : t('mcuDevices.disconnected')) },
  )
}

const columns = computed<DataTableColumns<McuDevice>>(() => [
  {
    title: t('mcuDevices.name'),
    key: 'name',
    minWidth: 120,
    ellipsis: { tooltip: true },
    render: row => row.name || row.device_code,
  },
  {
    title: t('mcuDevices.deviceCode'),
    key: 'device_code',
    minWidth: 160,
    ellipsis: { tooltip: true },
  },
  {
    title: t('mcuDevices.channel'),
    key: 'is_official',
    width: 96,
    render: row =>
      h(
        NTag,
        { size: 'small', type: row.is_official ? 'success' : 'warning', bordered: false },
        { default: () => (row.is_official ? t('mcuDevices.official') : t('mcuDevices.unofficial')) },
      ),
  },
  {
    title: t('mcuDevices.lanStatus'),
    key: 'lan_connected',
    width: 100,
    render: row => statusTag(row.lan_connected),
  },
  {
    title: t('mcuDevices.remoteStatus'),
    key: 'remote_connected',
    width: 100,
    render: row => statusTag(row.remote_connected),
  },
  {
    title: t('mcuDevices.actions'),
    key: 'actions',
    width: 230,
    render: row =>
      h(NSpace, { size: 4, wrap: false }, {
        default: () => [
          h(
            NButton,
            {
              size: 'tiny',
              quaternary: true,
              disabled: saving.value || editing.value,
              onClick: () => openEditModal(row),
            },
            { default: () => t('mcuDevices.edit') },
          ),
          h(
            NButton,
            {
              size: 'tiny',
              quaternary: true,
              type: row.remote_connected ? 'warning' : 'primary',
              loading: connectingDeviceId.value === row.id,
              disabled: connectingDeviceId.value !== 0 || saving.value || (!row.is_official && !row.remote_connected),
              onClick: () => toggleRemoteDevice(row),
            },
            { default: () => (row.remote_connected ? t('mcuDevices.remoteDisconnect') : t('mcuDevices.remoteConnect')) },
          ),
          h(
            NButton,
            {
              size: 'tiny',
              quaternary: true,
              type: 'error',
              disabled: saving.value || editing.value,
              onClick: () => confirmDeleteDevice(row),
            },
            { default: () => t('mcuDevices.delete') },
          ),
        ],
      }),
  },
])

async function loadDevices() {
  if (loading.value) return
  loading.value = true
  try {
    const response = await fetchMcuDevices()
    devices.value = response.devices
  } catch (error: any) {
    message.error(error?.message || t('mcuDevices.loadFailed'))
  } finally {
    loading.value = false
  }
}

function openAddModal() {
  form.value = { name: '', device_code: '' }
  showAddModal.value = true
}

function openEditModal(device: McuDevice) {
  editForm.value = { id: device.id, name: device.name }
  showEditModal.value = true
}

async function submitDevice() {
  if (saving.value) return
  const deviceCode = form.value.device_code.trim()
  if (!deviceCode) {
    message.warning(t('mcuDevices.deviceCodeRequired'))
    return
  }
  saving.value = true
  try {
    const response = await createMcuDevice({ name: form.value.name.trim(), device_code: deviceCode })
    devices.value = response.devices
    form.value = { name: '', device_code: '' }
    showAddModal.value = false
    message.success(t('mcuDevices.added'))
  } catch (error: any) {
    message.error(error?.message || t('mcuDevices.addFailed'))
  } finally {
    saving.value = false
  }
}

async function submitEdit() {
  if (editing.value || !editForm.value.id) return
  editing.value = true
  try {
    const response = await updateMcuDeviceName(editForm.value.id, editForm.value.name.trim())
    devices.value = response.devices
    showEditModal.value = false
    message.success(t('mcuDevices.updated'))
  } catch (error: any) {
    message.error(error?.message || t('mcuDevices.updateFailed'))
  } finally {
    editing.value = false
  }
}

async function toggleRemoteDevice(device: McuDevice) {
  if (connectingDeviceId.value !== 0) return
  connectingDeviceId.value = device.id
  try {
    const response = device.remote_connected
      ? await disconnectMcuDeviceRemote(device.id)
      : await connectMcuDeviceRemote(device.id)
    devices.value = response.devices
    message.success(device.remote_connected ? t('mcuDevices.remoteDisconnected') : t('mcuDevices.remoteConnected'))
  } catch (error: any) {
    message.error(error?.message || t('mcuDevices.remoteActionFailed'))
  } finally {
    connectingDeviceId.value = 0
  }
}

function confirmDeleteDevice(device: McuDevice) {
  dialog.warning({
    title: t('mcuDevices.deleteConfirmTitle'),
    content: t('mcuDevices.deleteConfirmContent', { name: device.name || device.device_code }),
    positiveText: t('mcuDevices.delete'),
    negativeText: t('common.cancel'),
    onPositiveClick: async () => {
      try {
        const response = await deleteMcuDevice(device.id)
        devices.value = response.devices
        message.success(t('mcuDevices.deleted'))
      } catch (error: any) {
        message.error(error?.message || t('mcuDevices.deleteFailed'))
      }
    },
  })
}

onMounted(() => {
  void loadDevices()
})
</script>

<template>
  <div class="devices-view">
    <header class="page-header">
      <div class="header-main">
        <h2 class="header-title">{{ t('mcuDevices.title') }}</h2>
        <p class="header-subtitle">{{ t('mcuDevices.subtitle') }}</p>
      </div>
      <NSpace :size="8">
        <NButton size="small" :loading="loading" @click="loadDevices">
          {{ t('mcuDevices.refresh') }}
        </NButton>
        <NButton size="small" type="primary" @click="openAddModal">
          {{ t('mcuDevices.add') }}
        </NButton>
      </NSpace>
    </header>

    <div class="devices-content">
      <XiaozhiConnection />
      <NDataTable
        :columns="columns"
        :data="devices"
        :loading="loading"
        :row-key="(row: McuDevice) => row.id"
        :scroll-x="720"
      />
    </div>

    <NModal v-model:show="showAddModal" preset="card" :title="t('mcuDevices.addTitle')" style="max-width: 440px">
      <NForm label-placement="top">
        <NFormItem :label="t('mcuDevices.name')">
          <NInput v-model:value="form.name" :placeholder="t('mcuDevices.namePlaceholder')" maxlength="128" />
        </NFormItem>
        <NFormItem :label="t('mcuDevices.deviceCode')" required>
          <NInput v-model:value="form.device_code" :placeholder="t('mcuDevices.deviceCodePlaceholder')" maxlength="128" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="showAddModal = false">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" :loading="saving" @click="submitDevice">{{ t('common.save') }}</NButton>
        </NSpace>
      </template>
    </NModal>

    <NModal v-model:show="showEditModal" preset="card" :title="t('mcuDevices.editTitle')" style="max-width: 440px">
      <NForm label-placement="top">
        <NFormItem :label="t('mcuDevices.name')">
          <NInput v-model:value="editForm.name" :placeholder="t('mcuDevices.namePlaceholder')" maxlength="128" />
        </NFormItem>
      </NForm>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="showEditModal = false">{{ t('common.cancel') }}</NButton>
          <NButton type="primary" :loading="editing" @click="submitEdit">{{ t('common.save') }}</NButton>
        </NSpace>
      </template>
    </NModal>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.devices-view {
  height: calc(100 * var(--vh));
  display: flex;
  flex-direction: column;
}

.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 24px;
  border-bottom: 1px solid $border-color;
  background-color: $bg-card;
}

.header-main {
  min-width: 0;
}

.header-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
}

.header-subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  color: $text-muted;
}

.devices-content {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 20px 24px;
}
</style>
