import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Choice, Numeric } from '../components/ui'
import type { RvcResult } from '../services/types'
import { coverInfo } from './CoverHome'
import { useCapability } from '../services/api'

export function useSeedControls(take?: RvcResult, preferRvc = false) {
  const rvc = useCapability('rvc')
  const [choice, enable] = useState(take ? take.engine === 'seed' : preferRvc ? false : undefined)
  const { data, error } = useQuery({ ...coverInfo, enabled: !rvc || choice !== false })
  const seed = !rvc || (choice ?? (data?.config.engine === 'seed'))
  const [id, select] = useState(take?.reference)
  const [pitch, transpose] = useState(take?.pitch ?? 0)
  const [diffusion, steps] = useState(take?.diffusion ?? 25)
  const [guidance, guide] = useState(take?.guidance ?? 0.7)
  const voices = Object.entries(data?.voices ?? {})
  const reference = id ?? (data?.config.voice || voices[0]?.[0])
  const issue = !data
    ? error?.message || '正在检测 Seed-VC 环境…'
    : data.seedMissing.length
      ? 'Seed-VC 待配置 · ' + data.seedMissing.join('、')
      : !reference || !data.voices[reference]
        ? '请选择带参考录音的音色'
        : ''
  return {
    seed,
    issue,
    select,
    recall(result: RvcResult) {
      enable(result.engine === 'seed')
      if (result.engine === 'seed') {
        select(result.reference)
        transpose(result.pitch)
        steps(result.diffusion ?? 25)
        guide(result.guidance ?? 0.7)
      }
    },
    params: { engine: 'seed', reference, pitch, diffusion, guidance },
    engine: (
      <Choice
        label="换声引擎"
        disabled={!rvc}
        value={seed ? 'seed' : 'rvc'}
        onChange={(v) => enable(v === 'seed')}
        options={[
          ['rvc', 'RVC · 角色模型'],
          ['seed', 'Seed-VC · 参考录音'],
        ]}
      />
    ),
    target: <Choice label="参考音色" value={reference ?? ''} options={voices} onChange={select} />,
    controls: (
      <div className="rvcControls">
        <Numeric label="升降调（半音）" min={-24} max={24} step={1} value={pitch} onChange={transpose} />
        <Numeric label="扩散步数" min={4} max={50} step={1} value={diffusion} onChange={steps} />
        <Numeric label="引导强度" min={0} max={1} step={0.05} value={guidance} onChange={guide} />
      </div>
    ),
  }
}
