import { Title } from '@solidjs/meta';
import type { RouteDefinition } from '@solidjs/router';

import { TwoFactor } from '../components/TwoFactor';
import { getSession, getTwoFactor } from '../lib/api';

export const route = {
  preload: () => {
    void getSession();
    void getTwoFactor();
  },
} satisfies RouteDefinition;

export default function TwoFactorPage() {
  return (
    <main id="main" class="mx-auto w-full max-w-3xl p-6">
      <Title>Two-factor authentication - Toralane</Title>
      <TwoFactor />
    </main>
  );
}
