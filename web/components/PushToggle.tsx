'use client';

import { useEffect, useState } from 'react';
import {
  fetchPushPublicKey,
  isIosDevice,
  isStandaloneDisplay,
  removeSubscriptionFromServer,
  saveSubscriptionToServer,
  urlBase64ToUint8Array,
} from '@/lib/push';

type Props = {
  matchId: string;
  token: string | null;
};

type PushUiState =
  | 'checking'
  | 'ready'
  | 'subscribed'
  | 'ios-needs-homescreen'
  | 'unsupported'
  | 'server-disabled'
  | 'denied'
  | 'busy';

export function PushToggle({ matchId, token }: Props) {
  const [state, setState] = useState<PushUiState>('checking');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const check = async () => {
      const ua = navigator.userAgent ?? '';
      const iosNotInstalled =
        isIosDevice(ua) &&
        !isStandaloneDisplay({
          matchMedia: (q) => window.matchMedia(q),
          navigator: navigator as unknown as { standalone?: boolean },
        });
      if (iosNotInstalled) {
        if (active) setState('ios-needs-homescreen');
        return;
      }

      if (
        !('serviceWorker' in navigator) ||
        !('PushManager' in window) ||
        !('Notification' in window)
      ) {
        if (active) setState('unsupported');
        return;
      }

      if (Notification.permission === 'denied') {
        if (active) setState('denied');
        return;
      }

      try {
        const keyInfo = await fetchPushPublicKey();
        if (!keyInfo.enabled || !keyInfo.publicKey) {
          if (active) setState('server-disabled');
          return;
        }
        const reg = await navigator.serviceWorker.getRegistration('/sw.js');
        const sub = await reg?.pushManager.getSubscription();
        if (active) setState(sub ? 'subscribed' : 'ready');
      } catch {
        if (active) setState('server-disabled');
      }
    };
    void check();
    return () => {
      active = false;
    };
  }, []);

  const handleEnable = async () => {
    setError(null);
    setState('busy');
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setState(permission === 'denied' ? 'denied' : 'ready');
        return;
      }

      const keyInfo = await fetchPushPublicKey();
      if (!keyInfo.enabled || !keyInfo.publicKey) {
        setState('server-disabled');
        return;
      }

      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      const sub =
        existing ??
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(keyInfo.publicKey) as BufferSource,
        }));

      await saveSubscriptionToServer(matchId, sub, token);
      setState('subscribed');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not enable wicket alerts.');
      setState('ready');
    }
  };

  const handleDisable = async () => {
    setError(null);
    setState('busy');
    try {
      const reg = await navigator.serviceWorker.getRegistration('/sw.js');
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await removeSubscriptionFromServer(matchId, sub.endpoint);
        await sub.unsubscribe();
      }
      setState('ready');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not disable wicket alerts.');
      setState('subscribed');
    }
  };

  if (state === 'checking' || state === 'server-disabled') {
    return null;
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs">
      <div className="min-w-0 flex-1 text-slate-700">
        {state === 'ios-needs-homescreen' && (
          <p>
            <strong>Wicket alerts on iPhone:</strong> tap Share →{' '}
            <strong>Add to Home Screen</strong> first, then reopen Krikbuzz Live to enable
            notifications.
          </p>
        )}
        {state === 'unsupported' && (
          <p>Wicket push notifications are not supported in this browser.</p>
        )}
        {state === 'denied' && (
          <p>Notification permission is blocked in browser settings.</p>
        )}
        {(state === 'ready' || state === 'subscribed' || state === 'busy') && (
          <p>
            {state === 'subscribed'
              ? 'Wicket push alerts are on.'
              : 'Get notified when a wicket falls (opt-in only).'}
          </p>
        )}
        {error && (
          <p role="alert" className="mt-1 font-medium text-rose-700">
            {error}
          </p>
        )}
      </div>

      {(state === 'ready' || state === 'subscribed' || state === 'busy') && (
        <button
          type="button"
          disabled={state === 'busy'}
          onClick={state === 'subscribed' ? handleDisable : handleEnable}
          className={`min-h-[40px] shrink-0 rounded-lg px-3 text-xs font-semibold ${
            state === 'subscribed'
              ? 'border border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100'
              : 'bg-emerald-800 text-white hover:bg-emerald-900'
          } disabled:opacity-60`}
        >
          {state === 'busy'
            ? '...'
            : state === 'subscribed'
              ? 'Turn off alerts'
              : 'Wicket alerts'}
        </button>
      )}
    </div>
  );
}
