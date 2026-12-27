import { useAuthActions } from '@convex-dev/auth/react';
import { useQuery } from 'convex/react';
import { api } from '../../convex/_generated/api';

type Props = {
  redirectTo: '/admin' | '/furniture/admin';
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setError: (message: string) => void;
  className: string;
};

export function StaffGoogleSignIn({ redirectTo, busy, setBusy, setError, className }: Props) {
  const options = useQuery(api.holm.signInOptions);
  const { signIn } = useAuthActions();
  const google = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await signIn('google', { redirectTo });
    } catch {
      setError('Google sign-in is unavailable. Please try again.');
    } finally {
      setBusy(false);
    }
  };
  return <>
    <p>Staff access requires a verified staff email.</p>
    {options?.google && (
      <button type="button" className={className} disabled={busy} onClick={google}>
        Continue with Google
      </button>
    )}
  </>;
}
