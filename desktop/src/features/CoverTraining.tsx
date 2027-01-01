import { useState } from 'react'
import { Button, Choice } from '../components/ui'
import { api, choose, invalidate } from '../services/api'
import { workspace, go } from '../stores/workspace'
import type { RvcData } from '../services/types'
import { stepTo } from './CoverFlow'

export function returnToCover(model?: string) {
  const origin = workspace.getState().trainingReturn
  return go('cover', {
    coverView: origin || 'auto',
    coverStep: model ? 'song' : 'train',
    coverTrain: !!origin,
    startCoverModel: model,
    coverResume: undefined,
  })
}

export function CoverTraining({ voices }: { voices: RvcData }) {
  const view = workspace((s) => s.coverView)
  const auto = view === 'auto'
  const [selected, select] = useState(() => workspace.getState().startCoverModel || '')
  const models = voices.voices.filter((v) => v.exists)
  const model = models.find((v) => v.model === selected)
  return (
    <section className="panel autoCover">
      <div className="sectionhead">
        <div>
          <b>训练新音色</b>
          <p>在训练模块中使用单人干声，完成后点击「用于翻唱」返回。</p>
        </div>
        <Button
          className="primary"
          icon="training"
          onClick={() =>
            go('training', { trainingEngine: 'rvc', trainingTab: 'projects', trainingReturn: view })
          }
        >
          前往训练
        </Button>
      </div>
      <div className="mixDivider">
        <b>已有音色</b>
        <Choice
          label="已有音色"
          value={model?.model || ''}
          options={models.map((v) => [v.model, v.name])}
          onChange={select}
        />
        <Button
          onClick={async () => {
            const path = await choose('rvcWeight')
            if (!path) return
            if (!models.some((v) => v.model === path)) {
              await api('rvc/voice', { model: path })
              await invalidate('rvc/info')
            }
            select(path)
          }}
        >
          关联已有模型
        </Button>
        <Button
          className="primary"
          disabled={!model}
          onClick={() => {
            workspace.setState({ startCoverModel: model!.model })
            stepTo('song')
          }}
        >
          下一步 · {auto ? '选择歌曲' : '歌曲分轨'}
        </Button>
      </div>
    </section>
  )
}
