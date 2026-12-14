import { ConvexReactClient } from 'convex/react';
import { ConvexAuthProvider } from '@convex-dev/auth/react';

export { ConvexAuthProvider };

export function createConvexClient() {
  return new ConvexReactClient(import.meta.env.VITE_CONVEX_URL as string);
}
