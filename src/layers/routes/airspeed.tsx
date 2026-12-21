import type { VerticalPerformance } from '@zlayer/domain';

export type SpeedUnit = 'KIAS' | 'KTAS';
type PhaseFields = { speed: string; unit: SpeedUnit; rate: string; fuel: string };

export function verticalFields(phase?: VerticalPerformance): PhaseFields {
  return { speed: phase ? String(phase.tasKt ?? phase.iasKt) : '',
    unit: phase?.tasKt === undefined ? 'KIAS' : 'KTAS',
    rate: phase ? String(phase.rateFpm) : '', fuel: String(phase?.fuelGph ?? '') };
}

export function verticalPerformance({ speed, unit, rate, fuel }: PhaseFields): VerticalPerformance {
  return { ...(unit === 'KTAS' ? { tasKt: Number(speed) } : { iasKt: Number(speed) }),
    rateFpm: Number(rate), ...(fuel === '' ? {} : { fuelGph: Number(fuel) }) };
}

export function SpeedUnitSelect({ phase, unit, disabled, onChange }: {
  phase: string; unit: SpeedUnit; disabled?: boolean; onChange(unit: SpeedUnit): void;
}) {
  return <select className="ui-input ui-input--compact" aria-label={`${phase} speed unit`}
    value={unit} disabled={disabled} onChange={event => onChange(event.target.value as SpeedUnit)}>
    <option>KIAS</option>
    <option>KTAS</option>
  </select>;
}
