/**
 * notificationStore.ts
 *
 * Holds a reference to the antd notification API instance obtained from
 * App.useApp() so that plain (non-React) utility functions like
 * DisplayNotification can call it without triggering the
 * "[antd: notification] Static function can not consume context" warning.
 *
 * Usage:
 *   1. Render <NotificationInit /> once inside an <App> (antd) wrapper.
 *   2. Call getNotificationApi() in any utility that needs to show a toast.
 */

import type { NotificationInstance } from 'antd/es/notification/interface';

let _api: NotificationInstance | null = null;

export function setNotificationApi(api: NotificationInstance): void {
  _api = api;
}

/**
 * Returns the context-aware antd notification API.
 * Falls back to `null` if called before <NotificationInit /> has mounted
 * (shouldn't happen in practice, but callers can fall back to the static API).
 */
export function getNotificationApi(): NotificationInstance | null {
  return _api;
}
