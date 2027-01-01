import { useEffect, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { ask } from '../components/Decision'
import { Button, Numeric } from '../components/ui'
import { api, client, rvcInfo } from '../services/api'
import { notify, report } from '../stores/workspace'
import type { RvcData, RvcModel, RvcParameters as Parameters } from '../services/types'
import './rvc.css'

export const defaults = { pitch: 0, indexRate: 0.6, protect: 0.33, rms: 0.25 }

function same(a: Parameters, b: Parameters) {
  return a.pitch === b.pitch && a.indexRate === b.indexRate && a.protect === b.protect && a.rms === b.rms
}

export function useRvcParameters(active?: RvcModel, initial?: { model: string; values: Parameters }) {
  const [draft, edit] = useState(initial)
  const base = active?.preset ?? defaults
  const changed = draft && draft.model === active?.model && !same(draft.values, base)
  useEffect(() => {
    if (draft && !changed) edit(undefined)
  }, [draft, changed])
  const params = changed ? draft.values : base
  const set = (values: Parameters, model = active?.model) => {
    if (model) edit({ model, values })
  }
  return { params, set, draft }
}

function invalid(params: Parameters) {
  if (!Number.isInteger(params.pitch) || Math.abs(params.pitch) > 24)
    return '升降调需为 −24 至 24 的整数半音'
  if (!(params.indexRate >= 0 && params.indexRate <= 1)) return '检索强度需在 0 到 1 之间'
  if (!(params.protect >= 0 && params.protect <= 0.5)) return '清辅音保护需在 0 到 0.5 之间'
  if (!(params.rms >= 0 && params.rms <= 1)) return '音量包络混合需在 0 到 1 之间'
  return ''
}

export function conversionIssue(missing: string[], active: RvcModel | undefined, params: Parameters) {
  if (missing.length) return '请先补齐运行环境'
  if (!active?.exists) return '请关联可用的 .pth 角色模型'
  if (active.index && params.indexRate > 0 && !active.indexOk)
    return '索引已失效，请重新关联或将检索强度设为 0'
  return invalid(params)
}

type Fields = { active?: RvcModel; params: Parameters; set: (next: Parameters) => void }

export function RvcPreset({ active, params, set }: Fields) {
  const update = useMutation({
    mutationFn: (req: { model: string; remove?: boolean; params?: Parameters }) =>
      api<RvcData>('rvc/preset', req),
    onSuccess: (next, req) => {
      client.setQueryData(rvcInfo.queryKey, next)
      notify(req.remove ? '已移除音色预设' : '已保存音色预设，翻唱与离线换声将自动使用')
    },
    onError: report,
  })
  if (!active) return null
  const { model, preset } = active
  const changed = !same(params, preset ?? defaults)
  const reason = conversionIssue([], active, params)
  return (
    <div className="rvcPreset">
      <small>
        {reason || (changed ? '本次已调整，尚未保存' : preset ? '已使用音色预设' : '使用系统默认参数')}
      </small>
      <div className="actions">
        {changed && (
          <Button className="plain" onClick={() => set(preset ?? defaults)}>
            {preset ? '还原音色预设' : '还原参数'}
          </Button>
        )}
        {preset && (
          <Button
            className="plain"
            disabled={update.isPending}
            onClick={async () => {
              if (await ask('移除「' + active.name + '」的换声预设？已加入队列的任务和历史版本会保留。'))
                update.mutate({ model, remove: true })
            }}
          >
            移除预设
          </Button>
        )}
        <Button
          disabled={update.isPending || !!reason || !changed}
          title="保存升降调、检索强度、清辅音保护和音量包络混合"
          onClick={() => update.mutate({ model, params })}
        >
          {preset ? '更新音色预设' : '保存为音色预设'}
        </Button>
      </div>
    </div>
  )
}

export function RvcControls({ active, params, set, hidePitch }: Fields & { hidePitch?: boolean }) {
  return (
    <div className="rvcControls">
      {!hidePitch && (
        <Numeric
          label="升降调（半音）"
          min={-24}
          max={24}
          step={1}
          value={params.pitch}
          onChange={(pitch) => set({ ...params, pitch })}
        />
      )}
      {active?.index ? (
        <Numeric
          label="检索强度"
          max={1}
          step={0.05}
          value={params.indexRate}
          onChange={(indexRate) => set({ ...params, indexRate })}
        />
      ) : (
        <small>未关联索引，已关闭检索</small>
      )}
      <Numeric
        label="清辅音保护"
        max={0.5}
        step={0.01}
        value={params.protect}
        onChange={(protect) => set({ ...params, protect })}
      />
      <Numeric
        label="音量包络混合"
        max={1}
        step={0.05}
        value={params.rms}
        onChange={(rms) => set({ ...params, rms })}
      />
    </div>
  )
}
