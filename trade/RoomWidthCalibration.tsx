import { useState } from 'react';
import { feetInchesToMeters, metersToFeetInches, type CalibrationUnits } from './studioUnits';

const MIN_WIDTH_M = 0.5;
const MAX_WIDTH_M = 40;

export interface RoomWidthCalibrationProps {
  widthM?: number;
  units: CalibrationUnits;
  onUnitsChange: (units: CalibrationUnits) => void;
  onChange: (widthM: number | undefined) => void;
}

/** Studio room-photo wall width calibration with a Feet & Inches ↔ Metres toggle. */
export function RoomWidthCalibration({
  widthM,
  units,
  onUnitsChange,
  onChange,
}: RoomWidthCalibrationProps) {
  const initialImperial = widthM ? metersToFeetInches(widthM) : { feet: 0, inches: 0 };
  const [feetDraft, setFeetDraft] = useState<string>(widthM ? String(initialImperial.feet) : '');
  const [inchesDraft, setInchesDraft] = useState<string>(widthM ? String(initialImperial.inches) : '');
  const [syncedWidthM, setSyncedWidthM] = useState<number | undefined>(widthM);

  if (syncedWidthM !== widthM) {
    setSyncedWidthM(widthM);
    if (widthM && Number.isFinite(widthM) && widthM > 0) {
      const next = metersToFeetInches(widthM);
      setFeetDraft(String(next.feet));
      setInchesDraft(String(next.inches));
    } else {
      setFeetDraft('');
      setInchesDraft('');
    }
  }

  const updateImperial = (nextFeetStr: string, nextInchesStr: string) => {
    setFeetDraft(nextFeetStr);
    setInchesDraft(nextInchesStr);
    if (nextFeetStr.trim() === '' && nextInchesStr.trim() === '') {
      setSyncedWidthM(undefined);
      onChange(undefined);
      return;
    }
    const f = nextFeetStr.trim() === '' ? 0 : Number(nextFeetStr);
    const i = nextInchesStr.trim() === '' ? 0 : Number(nextInchesStr);
    if ((nextFeetStr.trim() !== '' && (!Number.isFinite(f) || f < 0)) || (nextInchesStr.trim() !== '' && (!Number.isFinite(i) || i < 0))) {
      return;
    }
    const nextMeters = feetInchesToMeters(f, i);
    setSyncedWidthM(nextMeters);
    onChange(nextMeters);
  };

  return (
    <div className="sx-col" style={{ gap: 6 }}>
      <span className="sx-lbl">How wide is the wall in this photo?</span>
      <div className="seg" role="group" aria-label="Calibration units" style={{ justifySelf: 'start' }}>
        {(
          [
            ['m', 'Metres'],
            ['ft', 'Feet & inches'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={units === key ? 'on' : ''}
            aria-pressed={units === key}
            onClick={() => onUnitsChange(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {units === 'm' ? (
        <span className="row" style={{ gap: 8 }}>
          <input
            className="field num"
            style={{ height: 38, width: 110 }}
            type="number"
            min={MIN_WIDTH_M}
            max={MAX_WIDTH_M}
            step={0.1}
            placeholder="e.g. 4.2"
            value={widthM ?? ''}
            onChange={(e) => {
              const raw = e.target.value;
              if (raw === '') {
                onChange(undefined);
                return;
              }
              const parsed = Number(raw);
              if (Number.isFinite(parsed) && parsed > 0) {
                onChange(parsed);
              }
            }}
            aria-label="Photo width in metres"
          />
          <span className="sx-note">metres</span>
        </span>
      ) : (
        <span className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="row" style={{ gap: 4 }}>
            <input
              className="field num"
              style={{ height: 38, width: 74 }}
              type="number"
              min={0}
              max={131}
              step={1}
              placeholder="13"
              value={feetDraft}
              onChange={(e) => updateImperial(e.target.value, inchesDraft)}
              aria-label="Photo width feet"
            />
            <span className="sx-note">ft</span>
          </span>
          <span className="row" style={{ gap: 4 }}>
            <input
              className="field num"
              style={{ height: 38, width: 68 }}
              type="number"
              min={0}
              max={11}
              step={1}
              placeholder="9"
              value={inchesDraft}
              onChange={(e) => updateImperial(feetDraft, e.target.value)}
              aria-label="Photo width inches"
            />
            <span className="sx-note">in</span>
          </span>
        </span>
      )}

      <span className="sx-note">
        {widthM
          ? 'Pieces in the room view are drawn at their real width.'
          : 'Give the width and pieces in the room view are drawn at true scale.'}
      </span>
    </div>
  );
}
