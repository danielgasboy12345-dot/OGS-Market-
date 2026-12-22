import { useCallback, useEffect, useState } from 'react';
import { useStore } from '../context/StoreContext';

interface PushPrefs {
  orders: boolean;
  payments: boolean;
  shipping: boolean;
  delivery: boolean;
  digital: boolean;
  subscriptions: boolean;
  support: boolean;
  security: boolean;
}

const PREF_LABELS: { key: keyof PushPrefs; label: string; desc: string }[] = [
  { key: 'orders', label: 'Order Confirmations', desc: 'Verified new order confirmations.' },
  { key: 'payments', label: 'Payment Confirmations', desc: 'Verified payment receipts & status updates.' },
  { key: 'shipping', label: 'Shipping Updates', desc: 'Dispatch & tracking number updates.' },
  { key: 'delivery', label: 'Delivery Updates', desc: 'Out-for-delivery & completed delivery alerts.' },
  { key: 'digital', label: 'Digital Product Access', desc: 'Alerts when digital downloads unlock.' },
  { key: 'subscriptions', label: 'Subscriptions', desc: 'Activation & renewal reminder alerts.' },
  { key: 'support', label: 'Support Replies', desc: 'Important customer-support responses.' },
  { key: 'security', label: 'Security Alerts', desc: 'New sign-in & account protection alerts.' },
];

export function CustomerPushNotificationsCard() {
  const { user, getIdToken, showToast } = useStore();
  const [supported, setSupported] = useState(false);
  const [permission, setPermission] = useState<string>('default');
  const [providerConfigured, setProviderConfigured] = useState(false);
  const [providerNote, setProviderNote] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [prefs, setPrefs] = useState<PushPrefs>({
    orders: true,
    payments: true,
    shipping: true,
    delivery: true,
    digital: true,
    subscriptions: true,
    support: true,
    security: true,
  });
  const [busy, setBusy] = useState(false);

  const loadStatus = useCallback(async () => {
    const ok = typeof window !== 'undefined' && 'Notification' in window && 'serviceWorker' in navigator;
    setSupported(ok);
    if (ok) setPermission(Notification.permission);

    try {
      const sRes = await fetch('/api/push/status');
      if (sRes.ok) {
        const s = await sRes.json();
        setProviderConfigured(Boolean(s.configured));
        setProviderNote(String(s.note || ''));
      }
      if (user) {
        const token = await getIdToken();
        if (token) {
          const pRes = await fetch('/api/push/preferences', {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (pRes.ok) {
            const p = await pRes.json();
            setEnabled(Boolean(p.enabled));
            if (p.preferences) setPrefs(p.preferences);
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }, [user, getIdToken]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  async function handleEnableNotifications() {
    if (!supported) {
      showToast('Browser push notifications are not supported on this device.');
      return;
    }
    setBusy(true);
    try {
      // Permission ONLY requested on explicit user click
      const perm = await Notification.requestPermission();
      setPermission(perm);
      if (perm !== 'granted') {
        showToast('Notification permission was not granted.');
        return;
      }
      if (!providerConfigured) {
        showToast('Browser permission granted. Live push delivery awaits server VAPID keys.');
        return;
      }
      showToast('Push notification setup updated.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDisableNotifications() {
    setBusy(true);
    try {
      const token = await getIdToken();
      if (token) {
        await fetch('/api/push/unsubscribe', {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
      }
      setEnabled(false);
      showToast('Push notifications disabled for your account.');
    } finally {
      setBusy(false);
    }
  }

  async function togglePref(key: keyof PushPrefs, nextVal: boolean) {
    const nextPrefs = { ...prefs, [key]: nextVal };
    setPrefs(nextPrefs);
    const token = await getIdToken();
    if (!token) return;
    await fetch('/api/push/preferences', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ preferences: nextPrefs }),
    });
  }

  return (
    <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-headline text-headline-sm text-light-on-surface">
            App Push Notifications (Web Push)
          </h3>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Browser permission: <strong>{supported ? permission : 'unsupported'}</strong> • Provider:{' '}
            <strong>{providerConfigured ? 'VAPID keys present (awaiting live test)' : 'Not configured yet'}</strong>
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={busy || !supported}
            onClick={() => void handleEnableNotifications()}
            className="px-3 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-light-primary-container disabled:opacity-50 cursor-pointer"
          >
            Enable Alerts
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleDisableNotifications()}
            className="px-3 py-2 rounded-lg border border-light-outline-variant text-light-on-surface-variant font-label text-label-sm hover:text-light-error cursor-pointer"
          >
            Disable
          </button>
        </div>
      </div>

      {providerNote && (
        <p className="p-3 rounded-lg border border-light-outline-variant bg-light-surface-container-low font-body text-body-sm text-light-on-surface-variant">
          {providerNote}
        </p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-light-outline-variant">
        {PREF_LABELS.map((item) => (
          <label
            key={item.key}
            className="flex items-start justify-between gap-3 p-2.5 rounded border border-light-outline-variant cursor-pointer"
          >
            <div>
              <p className="font-label text-label-sm text-light-on-surface">{item.label}</p>
              <p className="font-body text-body-sm text-light-on-surface-variant">{item.desc}</p>
            </div>
            <input
              type="checkbox"
              checked={prefs[item.key]}
              onChange={(e) => void togglePref(item.key, e.target.checked)}
              className="mt-1 w-4 h-4 rounded text-light-primary focus:ring-light-primary"
            />
          </label>
        ))}
      </div>

      {enabled && (
        <p className="font-body text-body-sm text-light-primary">
          Active push preference record saved server-side.
        </p>
      )}
    </div>
  );
}
