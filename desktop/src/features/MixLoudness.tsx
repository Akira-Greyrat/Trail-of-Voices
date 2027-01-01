import { Choice } from '../components/ui'

export function MixLoudness({ value, onChange }: { value: number; onChange: (db: number) => void }) {
  return (
    <Choice
      label="目标响度"
      value={String(value)}
      onChange={(v) => onChange(Number(v))}
      options={[
        ['0', '不做标准化'],
        ['-14', '−14 LUFS'],
        ['-16', '−16 LUFS'],
        ['-18', '−18 LUFS'],
      ]}
    />
  )
}
