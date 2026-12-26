import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { StaffGoogleSignIn } from './StaffGoogleSignIn';

const mocks = vi.hoisted(() => ({ google: true, signIn: vi.fn() }));
vi.mock('convex/react', () => ({ useQuery: () => ({ google: mocks.google }) }));
vi.mock('@convex-dev/auth/react', () => ({ useAuthActions: () => ({ signIn: mocks.signIn }) }));
const props = { busy: false, setBusy: vi.fn(), setError: vi.fn(), className: 'login' };
beforeEach(() => {
  mocks.google = true;
  vi.clearAllMocks();
});

it.each(['/admin', '/furniture/admin'] as const)('returns Google sign-in to %s and reports provider errors', async redirectTo => {
  mocks.signIn.mockRejectedValueOnce(new Error('Unavailable'));
  render(<StaffGoogleSignIn {...props} redirectTo={redirectTo} />);
  const button = screen.getByRole('button', { name: 'Continue with Google' });
  expect(button).toHaveAttribute('type', 'button');
  fireEvent.click(button);
  expect(mocks.signIn).toHaveBeenCalledWith('google', { redirectTo });
  await waitFor(() => expect(props.setError).toHaveBeenCalledWith(expect.stringMatching(/unavailable/)));
  expect(props.setBusy).toHaveBeenLastCalledWith(false);
});

it('offers no Google action when unconfigured and disables it during password sign-in', () => {
  mocks.google = false;
  const view = render(<StaffGoogleSignIn {...props} redirectTo="/admin" />);
  expect(screen.queryByRole('button')).toBeNull();
  mocks.google = true;
  view.rerender(<StaffGoogleSignIn {...props} busy redirectTo="/admin" />);
  expect(screen.getByRole('button')).toBeDisabled();
  expect(mocks.signIn).not.toHaveBeenCalled();
});
