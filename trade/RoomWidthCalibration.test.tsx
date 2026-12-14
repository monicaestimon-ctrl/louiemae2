import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { RoomWidthCalibration } from './RoomWidthCalibration';
import { feetInchesToMeters, metersToFeetInches, type CalibrationUnits } from './studioUnits';

afterEach(cleanup);

function Harness({ initialWidthM, initialUnits = 'm' }: { initialWidthM?: number; initialUnits?: CalibrationUnits }) {
  const [widthM, setWidthM] = useState<number | undefined>(initialWidthM);
  const [units, setUnits] = useState<CalibrationUnits>(initialUnits);
  return (
    <div>
      <RoomWidthCalibration widthM={widthM} units={units} onUnitsChange={setUnits} onChange={setWidthM} />
      <output data-testid="width-m">{widthM ?? 'none'}</output>
    </div>
  );
}

describe('RoomWidthCalibration', () => {
  it('converts accurately between metres and feet/inches', () => {
    expect(feetInchesToMeters(12, 6)).toBe(3.81);
    expect(metersToFeetInches(3.81)).toEqual({ feet: 12, inches: 6 });
    expect(metersToFeetInches(4.2)).toEqual({ feet: 13, inches: 9 });
    expect(feetInchesToMeters(0, 0)).toBeUndefined();
  });

  it('toggles between metres and feet/inches and updates wall width in metres', () => {
    render(<Harness initialWidthM={4.2} initialUnits="m" />);

    const mInput = screen.getByLabelText('Photo width in metres');
    expect(mInput).toHaveValue(4.2);

    // Switch to Feet & inches
    fireEvent.click(screen.getByRole('button', { name: 'Feet & inches' }));
    const ftInput = screen.getByLabelText('Photo width feet');
    const inInput = screen.getByLabelText('Photo width inches');
    expect(ftInput).toHaveValue(13);
    expect(inInput).toHaveValue(9);

    // Enter 12 ft 6 in -> 3.81 m
    fireEvent.change(ftInput, { target: { value: '12' } });
    fireEvent.change(inInput, { target: { value: '6' } });
    expect(screen.getByTestId('width-m')).toHaveTextContent('3.81');

    // Switch back to Metres -> shows 3.81
    fireEvent.click(screen.getByRole('button', { name: 'Metres' }));
    expect(screen.getByLabelText('Photo width in metres')).toHaveValue(3.81);

    // Clearing resets widthM to undefined
    fireEvent.change(screen.getByLabelText('Photo width in metres'), { target: { value: '' } });
    expect(screen.getByTestId('width-m')).toHaveTextContent('none');
  });
});
