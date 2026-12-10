import React, { useEffect, useMemo, useState } from 'react';
import {
  BarChartOutlined,
  CalendarOutlined,
  ClockCircleOutlined,
  CustomerServiceOutlined,
  DollarOutlined,
  QuestionCircleOutlined,
  RocketOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons';
import { buildCalendlyUrl } from '../../../../config/calendly';
import { onceOnly, track } from '../../../../core/tracking/track';

// Tall enough for a month view; Calendly reports the real height once it has loaded.
const DEFAULT_HEIGHT = 900;

const buildUrl = () => buildCalendlyUrl({ embed_type: 'Inline' });

const FACTS = [
  { icon: <ClockCircleOutlined />, label: '30-minute call' },
  { icon: <VideoCameraOutlined />, label: 'Online meeting' },
];

const AGENDA = [
  { icon: <RocketOutlined />,         title: 'Campaign setup',        text: 'Connect your Amazon Ads account and launch campaigns the right way from day one.' },
  { icon: <BarChartOutlined />,       title: 'Bid automation',        text: 'Set up rules and AI strategies, and day-parting that fits when your shoppers buy.' },
  { icon: <DollarOutlined />,         title: 'Performance and spend', text: 'Understand your performance data and find where ad spend is going to waste.' },
  { icon: <QuestionCircleOutlined />, title: 'Your questions',        text: 'Anything about Bid Bison or your Amazon Ads account.' },
];

const STEPS = [
  'Pick a day and time on the calendar',
  'You get a calendar invite by email',
  'Join the call at your chosen time',
];

// Two columns from 992px up (info sticky on the left), one column below it.
const LAYOUT_CSS = `
  .bb-call-layout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; align-items: start; }
  .bb-call-info { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
  @media (min-width: 992px) {
    .bb-call-layout { grid-template-columns: 400px minmax(0, 1fr); }
    .bb-call-info { position: sticky; top: 24px; }
  }
  .bb-call-agenda-item { transition: border-color .15s ease; }
  .bb-call-agenda-item:hover { border-color: var(--color-primary) !important; }
`;

const cardStyle: React.CSSProperties = {
  background:   'var(--color-surface)',
  border:       '1px solid var(--color-border)',
  borderRadius: 10,
  padding:      20,
};

const cardTitleStyle: React.CSSProperties = {
  margin:        '0 0 16px',
  paddingBottom: 12,
  fontSize:      16,
  fontWeight:    700,
  lineHeight:    1.25,
  color:         'var(--color-text-primary)',
  borderBottom:  '1px dashed var(--color-border)',
};

export default function BookACall() {
  const [iframeHeight, setIframeHeight] = useState(DEFAULT_HEIGHT);
  // The calendar is always shown and loads straight away; the URL is built once.
  const calSrc = useMemo(buildUrl, []);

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
          } else if (d['event'] === 'calendly.event_scheduled') {
            // Demo booked. The invitee URI is unique per booking, so it is the event id.
            const p = d['payload'] as { invitee?: { uri?: string } } | undefined;
            const eventId = `schedule_${p?.invitee?.uri?.split('/').pop() ?? Date.now()}`;
            if (onceOnly(`bb_conv_${eventId}`)) track('generate_lead', { eventId });
          }
        }
      } catch { /* ignore */ }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  return (
    <div className="bb-call-layout">
      <style>{LAYOUT_CSS}</style>

      {/* Left: heading, what to expect, how it works. Stays in view while the calendar scrolls. */}
      <div className="bb-call-info">
        <header style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <span style={{
            alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: 8,
            padding: '4px 12px', borderRadius: 6, fontSize: 13, fontWeight: 600,
            background: 'var(--color-primary-soft)', color: 'var(--color-primary)',
          }}>
            <CalendarOutlined /> Book a call
          </span>
          <div>
            <h1 style={{ margin: '0 0 4px', fontSize: 18, fontWeight: 700, lineHeight: 1.25, color: 'var(--color-text-primary)' }}>
              Talk to a Bid Bison expert
            </h1>
            <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: 'var(--color-text-muted)' }}>
              Pick a time that suits you. We&#8217;ll help you get the most out of Bid Bison, from
              campaign setup and bid automation to day-parting and your performance data.
            </p>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 12, borderTop: '1px dashed var(--color-border)' }}>
            {FACTS.map(f => (
              <span key={f.label} style={{
                display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px',
                fontSize: 13, fontWeight: 500, borderRadius: 7,
                background: 'var(--color-surface-raised)', border: '1px dashed var(--color-border)',
                color: 'var(--color-text-secondary)',
              }}>
                <span style={{ color: 'var(--color-primary)', display: 'inline-flex' }}>{f.icon}</span> {f.label}
              </span>
            ))}
          </div>
        </header>

        <section style={cardStyle}>
          <h2 style={cardTitleStyle}>What we&#8217;ll cover</h2>
          <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 12 }}>
            {AGENDA.map(a => (
              <li
                key={a.title}
                className="bb-call-agenda-item"
                style={{
                  display: 'flex', gap: 12, padding: 12, borderRadius: 7,
                  background: 'var(--color-surface-raised)', border: '1px dashed var(--color-border)',
                }}
              >
                <span style={{
                  flex: 'none', width: 40, height: 40, borderRadius: 8,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  background: 'var(--color-primary-soft)', color: 'var(--color-primary)', fontSize: 17,
                }}>
                  {a.icon}
                </span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--color-text-primary)' }}>{a.title}</div>
                  <div style={{ fontSize: 13, lineHeight: 1.45, color: 'var(--color-text-secondary)' }}>{a.text}</div>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section style={cardStyle}>
          <h2 style={cardTitleStyle}>How it works</h2>
          <ol style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 12 }}>
            {STEPS.map((step, i) => (
              <li key={step} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span style={{
                  flex: 'none', width: 28, height: 28, borderRadius: 8,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: 13, fontWeight: 700, background: 'var(--color-primary)', color: '#fff',
                }}>
                  {i + 1}
                </span>
                <span style={{ fontSize: 14, color: 'var(--color-text-secondary)' }}>{step}</span>
              </li>
            ))}
          </ol>
        </section>

        <p style={{ margin: 0, padding: '0 4px', display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13, lineHeight: 1.4, color: 'var(--color-text-muted)' }}>
          <CustomerServiceOutlined style={{ flex: 'none', marginTop: 3 }} />
          <span>
            Prefer to write to us instead? Use <span style={{ color: 'var(--color-text-secondary)', fontWeight: 500 }}>Support</span> in
            the Account &amp; Settings menu.
          </span>
        </p>
      </div>

      {/* Right: the booking calendar, always shown and loaded immediately */}
      <section style={{ ...cardStyle, padding: 0, overflow: 'hidden', minWidth: 0 }}>
        <div style={{
          padding: '16px 20px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8,
          borderBottom: '1px dashed var(--color-border)',
        }}>
          <CalendarOutlined style={{ fontSize: 18, color: 'var(--color-primary)' }} />
          <span style={{ fontSize: 16, fontWeight: 700, lineHeight: 1.25, color: 'var(--color-text-primary)' }}>
            Choose a time
          </span>
          <span style={{ marginLeft: 'auto', fontSize: 13, color: 'var(--color-text-muted)' }}>
            Times are shown in your local timezone
          </span>
        </div>
        <iframe
          src={calSrc}
          width="100%"
          height={iframeHeight}
          frameBorder={0}
          scrolling="no"
          title="Book a Call with Bid Bison"
          style={{ display: 'block', overflow: 'hidden', minWidth: 288 }}
        />
      </section>
    </div>
  );
}
