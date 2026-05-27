/**
 * NotificationInit.tsx
 *
 * Invisible component that must be rendered inside antd's <App> wrapper.
 * It extracts the context-aware notification API via App.useApp() and
 * stores it in notificationStore so that utility functions (e.g.
 * DisplayNotification) can consume it without using static methods.
 */

import { App } from 'antd';
import { useEffect } from 'react';
import { setNotificationApi } from './notificationStore';

export function NotificationInit() {
  const { notification } = App.useApp();

  useEffect(() => {
    setNotificationApi(notification);
  }, [notification]);

  return null;
}
