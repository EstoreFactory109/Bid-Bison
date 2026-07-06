import React, { useEffect, useRef, useState } from 'react';
import { Button, Input } from 'antd';
import { CalendarOutlined } from '@ant-design/icons';
import { useTheme } from '../../../../app/theme/ThemeContext';

const { TextArea } = Input;

const CALENDLY_BASE = 'https://calendly.com/bidbison-support/30min';
const DEFAULT_HEIGHT = 900;

function getUser(): { name?: string; email?: string } {
  try { return JSON.parse(localStorage.getItem('user_data') || '{}'); } catch { return {}; }
}

function buildUrl(reason: string): string {
  const user = getUser();
  // No background_color/text_color — let Calendly render its natural light theme.
  // In dark mode we apply invert+hue-rotate on the iframe itself (see below).
  const params = new URLSearchParams({
    embed_type:                'Inline',
    hide_landing_page_details: '1',
    hide_gdpr_banner:          '1',
    primary_color:             'E5484D',
  });
  if (user.name)     params.set('name',  user.name);
  if (user.email)    params.set('email', user.email);
  if (reason.trim()) params.set('a1',    reason.trim());
  return `${CALENDLY_BASE}?${params.toString()}`;
}

export default function BookACall() {
  const { mode }                        = useTheme();
  const [reason, setReason]             = useState('');
  const [calSrc, setCalSrc]             = useState<string | null>(null);
  const [iframeHeight, setIframeHeight] = useState(DEFAULT_HEIGHT);
  const iframeWrapRef                   = useRef<HTMLDivElement>(null);

  // Calendly fires { event: 'calendly.page_height', payload: { height } }
  // whenever its view changes. We resize the iframe to fit so no internal scrollbar appears.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== 'https://calendly.com') return;
      try {
        const raw: unknown = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
        if (raw !== null && typeof raw === 'object') {
          const d = raw as Record<string, unknown>;
          if (d['event'] === 'calendly.page_height') {
            const p = d['payload'];
            const h = typeof p === 'object' && p !== null
              ? Number((p as Record<string, unknown>)['height'])
              : NaN;
            if (!isNaN(h) && h > 0) setIframeHeight(Math.max(DEFAULT_HEIGHT, h + 40));
          }
        }
      } catch { /* ignore */ }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const handleFindTime = () => {
    setIframeHeight(DEFAULT_HEIGHT);
    setCalSrc(buildUrl(reason));
    setTimeout(() => {
      iframeWrapRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  };

  return (
    <div style={{ maxWidth: 780, margin: '0 auto', padding: '24px 0' }}>

      {/* ── Reason card ──────────────────────────────────────────────── */}
      <div style={{
        background:   'var(--color-surface)',
        border:       '1px solid var(--color-border)',
        borderRadius: 10,
        padding:      '28px 32px',
        marginBottom: 24,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
          <div style={{
            width: 36, height: 36, borderRadius: 8, flexShrink: 0,
            background:     'var(--color-primary-soft)',
            display:        'flex',
            alignItems:     'center',
            justifyContent: 'center',
          }}>
            <CalendarOutlined style={{ color: 'var(--color-primary)', fontSize: 17 }} />
          </div>
          <span style={{ fontSize: 17, fontWeight: 700, color: 'var(--color-text-primary)' }}>
            Book a 30-Minute Support Call
          </span>
        </div>

        <p style={{ margin: '0 0 20px', fontSize: 13, color: 'var(--color-text-muted)', lineHeight: 1.65 }}>
          Our team is here to help you get the most out of Bid Bison — whether it&#8217;s campaign
          setup, bid automation, day-parting, or understanding your performance data.
        </p>

        <label style={{
          display: 'block', fontSize: 13, fontWeight: 600,
          color: 'var(--color-text-secondary)', marginBottom: 8,
        }}>
          What would you like to discuss?
        </label>
        <TextArea
          rows={3}
          placeholder="e.g. I'd like help setting up automated bid rules for my Sponsored Products campaigns and understanding my ACOS trends..."
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={400}
          showCount
          style={{ resize: 'none' }}
        />
        <div style={{ fontSize: 12, color: 'var(--color-text-disabled)', marginTop: 6, marginBottom: 20 }}>
          This will be pre-filled in the booking form so we can prepare before the call.
        </div>

        <Button
          type="primary"
          size="large"
          icon={<CalendarOutlined />}
          onClick={handleFindTime}
          style={{ width: '100%', fontWeight: 600 }}
        >
          {calSrc ? 'Refresh Available Times' : 'Find Available Times'}
        </Button>
      </div>

      {/* ── Calendly embed ───────────────────────────────────────────── */}
      {calSrc ? (
        <div
          ref={iframeWrapRef}
          style={{
            border:       '1px solid var(--color-border)',
            borderRadius: 10,
            overflow:     'hidden',
            background:   'var(--color-surface)',
          }}
        >
          <iframe
            key={calSrc}
            src={calSrc}
            width="100%"
            height={iframeHeight}
            frameBorder={0}
            scrolling="no"
            title="Book a Call with Bid Bison"
            style={{ display: 'block', overflow: 'hidden' }}
          />
        </div>
      ) : (
        <div style={{
          border:       '1px dashed var(--color-border)',
          borderRadius: 10,
          padding:      '48px 32px',
          textAlign:    'center',
          background:   'var(--color-surface)',
        }}>
          <CalendarOutlined style={{ fontSize: 36, color: 'var(--color-text-disabled)', marginBottom: 14 }} />
          <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: 6 }}>
            Your calendar will appear here
          </div>
          <div style={{ fontSize: 13, color: 'var(--color-text-disabled)' }}>
            Fill in your reason above and click &#8220;Find Available Times&#8221; to see open slots.
          </div>
        </div>
      )}
    </div>
  );
}
