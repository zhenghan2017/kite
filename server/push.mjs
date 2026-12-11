import webpush from 'web-push';
import { saveConfig } from './config.mjs';

export function initPush(config, tailscaleUrl = null) {
  // Apple Push Service (web.push.apple.com) strictly rejects localhost / .localdomain VAPID subjects
  const currentSub = config.vapidSubject || '';
  const isInvalidForApple =
    !currentSub ||
    currentSub.includes('localhost') ||
    currentSub.includes('.localdomain');

  if (isInvalidForApple) {
    config.vapidSubject = tailscaleUrl || 'mailto:kite@kite.app';
    saveConfig(config);
  }

  webpush.setVapidDetails(
    config.vapidSubject,
    config.vapidKeys.publicKey,
    config.vapidKeys.privateKey
  );
}

export function addSubscription(config, subscription) {
  if (!subscription || !subscription.endpoint) return false;
  const idx = config.subscriptions.findIndex((s) => s.endpoint === subscription.endpoint);
  if (idx >= 0) {
    config.subscriptions[idx] = subscription;
  } else {
    config.subscriptions.push(subscription);
  }
  saveConfig(config);
  console.log(`[push] Subscription saved (total: ${config.subscriptions.length})`);
  return true;
}

export function removeSubscription(config, endpoint) {
  const before = config.subscriptions.length;
  config.subscriptions = config.subscriptions.filter((s) => s.endpoint !== endpoint);
  if (config.subscriptions.length !== before) {
    saveConfig(config);
  }
}

export async function sendPushNotification(config, payload) {
  if (!config.subscriptions || config.subscriptions.length === 0) {
    return { sent: 0, failed: 0, errors: [] };
  }
  const body = JSON.stringify({
    title: payload.title || 'Kite',
    body: payload.body || '',
    tag: payload.tag || 'kite-general',
    url: payload.url || '/',
    sessionId: payload.sessionId || null,
    approvalId: payload.approvalId || null,
    type: payload.type || 'info',
    timestamp: Date.now(),
  });

  let sent = 0;
  let failed = 0;
  const errors = [];
  const staleEndpoints = [];

  await Promise.all(
    config.subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(sub, body, {
          TTL: 300,
          // Apple APNs throttles/delays `normal` (priority 5) under battery saving or burst traffic;
          // use `high` (priority 10) for user-visible approval, completion, and error alerts.
          urgency: payload.type === 'info' ? 'normal' : 'high',
        });
        sent += 1;
      } catch (err) {
        failed += 1;
        const detail = `${err?.statusCode || ''} ${err?.body || err?.message || 'unknown error'}`.trim();
        errors.push(detail);
        if (err?.statusCode === 404 || err?.statusCode === 410) {
          staleEndpoints.push(sub.endpoint);
        } else {
          console.error('[push] Failed to send notification:', detail);
        }
      }
    })
  );

  if (staleEndpoints.length > 0) {
    config.subscriptions = config.subscriptions.filter((s) => !staleEndpoints.includes(s.endpoint));
    saveConfig(config);
  }

  console.log(`[push] Dispatched "${payload.title || 'Kite'}" -> sent=${sent}, failed=${failed}`);
  return { sent, failed, errors };
}
