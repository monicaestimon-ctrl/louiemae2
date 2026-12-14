import { useState } from 'react';
import { feetInchesToMeters, metersToFeetInches, type CalibrationUnits } from './studioUnits';

const MIN_WIDTH_M = 0.5;
const MAX_WIDTH_M = 40;
const inRange = (m: number | undefined): m is number =>
  m !== undefined && Number.isFinite(m) && m >= MIN_WIDTH_M && m <= MAX_WIDTH_M;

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
  // Metres keep their own draft too, so a partial entry such as "0" on the way to "0.8" stays
  // on screen instead of being replaced by the last committed width.
  const [metresDraft, setMetresDraft] = useState<string>(widthM ? String(widthM) : '');
  const [outOfRange, setOutOfRange] = useState(false);
  const [syncedWidthM, setSyncedWidthM] = useState<number | undefined>(widthM);

  if (syncedWidthM !== widthM) {
    setSyncedWidthM(widthM);
    setOutOfRange(false);
    if (widthM && Number.isFinite(widthM) && widthM > 0) {
      const next = metersToFeetInches(widthM);
      setFeetDraft(String(next.feet));
      setInchesDraft(String(next.inches));
      setMetresDraft(String(widthM));
    } else {
      setFeetDraft('');
      setInchesDraft('');
      setMetresDraft('');
    }
  }

  /** Commit a width only when it is a real wall width; anything else stays a draft with a note. */
  const commit = (nextMeters: number | undefined, from: CalibrationUnits) => {
    if (!inRange(nextMeters)) {
      setOutOfRange(true);
      return;
    }
    setOutOfRange(false);
    // Keep the other unit's fields in step with the committed width.
    if (from === 'ft') setMetresDraft(String(nextMeters));
    else {
      const imperial = metersToFeetInches(nextMeters);
      setFeetDraft(String(imperial.feet));
      setInchesDraft(String(imperial.inches));
    }
    setSyncedWidthM(nextMeters);
    onChange(nextMeters);
  };

  const clear = () => {
    setOutOfRange(false);
    setFeetDraft('');
    setInchesDraft('');
    setMetresDraft('');
    setSyncedWidthM(undefined);
    onChange(undefined);
  };

  const updateMetres = (raw: string) => {
    if (raw.trim() === '') return clear();
    setMetresDraft(raw);
    commit(Number(raw), 'm');
  };

  const updateImperial = (nextFeetStr: string, nextInchesStr: string) => {
    setFeetDraft(nextFeetStr);
    setInchesDraft(nextInchesStr);
    if (nextFeetStr.trim() === '' && nextInchesStr.trim() === '') return clear();
    const f = nextFeetStr.trim() === '' ? 0 : Number(nextFeetStr);
    const i = nextInchesStr.trim() === '' ? 0 : Number(nextInchesStr);
    if (!Number.isFinite(f) || f < 0 || !Number.isFinite(i) || i < 0) return commit(undefined, 'ft');
    commit(feetInchesToMeters(f, i), 'ft');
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
            onClick={() => { setOutOfRange(false); onUnitsChange(key); }}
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
            value={metresDraft}
            onChange={(e) => updateMetres(e.target.value)}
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

      <span className="sx-note" aria-live="polite" style={outOfRange ? { color: 'var(--bad)' } : undefined}>
        {outOfRange
          ? 'Use a wall width from 0.5 to 40 m (about 1 ft 8 in to 131 ft).'
          : widthM
            ? 'Pieces in the room view are drawn at their real width.'
            : 'Give the width and pieces in the room view are drawn at true scale.'}
      </span>
    </div>
  );
}
