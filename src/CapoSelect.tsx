export const fretOptions = Array.from({ length: 24 }, (_, index) => index + 1)

export function CapoSelect({ id, value, disabled, onChange }: {
  id: string; value: number | null; disabled?: boolean; onChange: (fret: number | null) => void
}) {
  return <>
    <label htmlFor={id}>Capo</label>
    <select id={id} value={value ?? ''} disabled={disabled} onChange={event => {
      const selected = event.target.value
      onChange(selected === '' ? null : Number(selected))
    }}>
      <option value="">Unspecified</option>
      <option value={0}>No capo</option>
      {fretOptions.map(fret => <option key={fret} value={fret}>Fret {fret}</option>)}
    </select>
  </>
}
