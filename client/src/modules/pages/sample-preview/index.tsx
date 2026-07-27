import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert, Button, Card, Col, Row } from 'antd';
import Chart from 'react-apexcharts';
import type { ApexOptions } from 'apexcharts';

// Fully static — zero API calls, zero ongoing fixture-maintenance burden. Numbers
// are illustrative only; the persistent banner below makes that unmistakable.
const STAT_TILES = [
  { label: 'Total Ad Spend', value: '$4,820', caption: 'Last 30 days' },
  { label: 'Total Ad Sales', value: '$21,340', caption: 'Last 30 days' },
  { label: 'ACoS', value: '22.6%', caption: 'Last 30 days' },
  { label: 'RoAS', value: '4.4x', caption: 'Last 30 days' },
];

const TREND_LABELS = ['Wk 1', 'Wk 2', 'Wk 3', 'Wk 4'];
const TREND_SPEND = [980, 1120, 1240, 1480];
const TREND_SALES = [3900, 4700, 5800, 6940];

const chartOptions: ApexOptions = {
  chart: { toolbar: { show: false }, zoom: { enabled: false } },
  colors: ['#E8A020', '#12B76A'],
  stroke: { curve: 'smooth', width: 3 },
  legend: { position: 'top' },
  xaxis: { categories: TREND_LABELS },
  dataLabels: { enabled: false },
  yaxis: { labels: { formatter: (v: number) => `$${v.toLocaleString()}` } },
};

const chartSeries = [
  { name: 'Ad Spend', data: TREND_SPEND },
  { name: 'Ad Sales', data: TREND_SALES },
];

export default function SamplePreview() {
  const navigate = useNavigate();

  return (
    <div style={{ maxWidth: 960, margin: '0 auto', padding: '40px 20px' }}>
      <Alert
        message="This is illustrative sample data, not your real account."
        type="info"
        showIcon
        closable={false}
        style={{ marginBottom: 24 }}
      />

      <div style={{ textAlign: 'center', marginBottom: 32 }}>
        <h1 style={{ fontSize: 26, fontWeight: 700, margin: '0 0 8px' }}>See what BidBison looks like</h1>
        <p style={{ color: 'var(--color-text-muted, #64748B)', fontSize: 14, margin: 0 }}>
          A preview of the dashboard you'll get once you connect your Amazon Ads account.
        </p>
      </div>

      <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
        {STAT_TILES.map((tile) => (
          <Col xs={12} md={6} key={tile.label}>
            <Card size="small" style={{ textAlign: 'center' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                {tile.label}
              </div>
              <div style={{ fontSize: 24, fontWeight: 700, margin: '6px 0 2px' }}>{tile.value}</div>
              <div style={{ fontSize: 11, color: '#94A3B8' }}>{tile.caption}</div>
            </Card>
          </Col>
        ))}
      </Row>

      <Card title="Sample daily spend vs. sales trend" size="small" style={{ marginBottom: 32 }}>
        <Chart options={chartOptions} series={chartSeries} type="line" height={260} />
      </Card>

      <div style={{ textAlign: 'center' }}>
        <Button type="primary" size="large" onClick={() => navigate('/onboarding-user')}>
          Continue setup <i className="ki-outline ki-arrow-right ms-2" />
        </Button>
      </div>
    </div>
  );
}
