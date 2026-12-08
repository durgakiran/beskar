import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Button, Flex, Spinner, Text } from '@radix-ui/themes';
import { redirectToLogin } from './redirectToLogin';
import { revalidateWorkspaceQueries } from '../http/workspaceQueries';

export default function AuthGuard({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const [status, setStatus] = useState<'loading' | 'ok' | 'unauthenticated' | 'unavailable'>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let pending = false;
    let verified = false;
    let lastVerified = 0;

    const verifySession = async (canRetry: boolean) => {
      pending = true;
      try {
        const res = await fetch('/api/v1/authenticated', { credentials: 'include', cache: 'no-store', signal: controller.signal });
        if (controller.signal.aborted) return;
        if (res.status === 503 && canRetry) {
          retryTimer = setTimeout(() => void verifySession(false), 500);
        } else if (res.status === 200) {
          if (verified) revalidateWorkspaceQueries();
          verified = true;
          lastVerified = Date.now();
          setStatus('ok');
        } else if (res.status === 401) {
          setStatus('unauthenticated');
        } else if (!verified) {
          setStatus('unavailable');
        }
      } catch {
        if (!controller.signal.aborted && !verified) setStatus('unavailable');
      } finally {
        pending = false;
      }
    };

    const recheck = () => {
      if (verified && !pending && Date.now() - lastVerified > 1_000) void verifySession(false);
    };
    void verifySession(true);
    const onVisible = () => { if (document.visibilityState === 'visible') recheck(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', recheck);
    window.addEventListener('online', recheck);
    return () => {
      clearTimeout(retryTimer);
      controller.abort();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', recheck);
      window.removeEventListener('online', recheck);
    };
  }, [attempt]);

  if (status === 'loading') return (
    <Flex align="center" justify="center" style={{ minHeight: '100vh' }}>
      <Spinner size="3" />
    </Flex>
  );

  if (status === 'unavailable') return (
    <Flex direction="column" gap="3" align="center" justify="center" style={{ minHeight: '100vh' }}>
      <Text>Unable to verify your session. Check your connection and try again.</Text>
      <Button onClick={() => { setStatus('loading'); setAttempt(value => value + 1); }}>Try again</Button>
    </Flex>
  );

  if (status === 'unauthenticated') {
    redirectToLogin(location.pathname + location.search + location.hash);
    return null;
  }

  return <>{children}</>;
}
