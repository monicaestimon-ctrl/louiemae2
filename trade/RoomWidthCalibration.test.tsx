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

  it('keeps a partial metres entry while typing after a clear', () => {
    render(<Harness initialWidthM={4.2} initialUnits="m" />);
    const input = screen.getByLabelText('Photo width in metres');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.change(input, { target: { value: '0' } });
    expect(input).toHaveValue(0);
    expect(screen.getByTestId('width-m')).toHaveTextContent('none');
    fireEvent.change(input, { target: { value: '0.8' } });
    expect(input).toHaveValue(0.8);
    expect(screen.getByTestId('width-m')).toHaveTextContent('0.8');
  });

  it('commits only wall widths from 0.5 to 40 m in either unit and says why', () => {
    render(<Harness initialWidthM={4.2} initialUnits="m" />);
    const metres = screen.getByLabelText('Photo width in metres');
    fireEvent.change(metres, { target: { value: '55' } });
    expect(screen.getByTestId('width-m')).toHaveTextContent('4.2');
    expect(screen.getByText(/from 0\.5 to 40 m/)).toBeInTheDocument();
    fireEvent.change(metres, { target: { value: '40' } });
    expect(screen.getByTestId('width-m')).toHaveTextContent('40');
    expect(screen.queryByText(/from 0\.5 to 40 m/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Feet & inches' }));
    const feet = screen.getByLabelText('Photo width feet');
    const inches = screen.getByLabelText('Photo width inches');
    fireEvent.change(feet, { target: { value: '0' } });
    fireEvent.change(inches, { target: { value: '6' } });
    expect(screen.getByTestId('width-m')).toHaveTextContent('40');
    expect(screen.getByText(/from 0\.5 to 40 m/)).toBeInTheDocument();
    fireEvent.change(feet, { target: { value: '200' } });
    expect(screen.getByTestId('width-m')).toHaveTextContent('40');
    fireEvent.change(feet, { target: { value: '10' } });
    expect(screen.getByTestId('width-m')).toHaveTextContent('3.2');
  });
});
