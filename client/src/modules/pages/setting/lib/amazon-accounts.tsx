import { ExclamationCircleFilled } from "@ant-design/icons";
import { Modal, Tag, Tooltip, message } from "antd";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import React, { useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../../../apis/make-api-call";
import NoDataTable from "../../../../component/no-data-table";
import EsfTable from "../../../../component/esf-table";
import { CredentialKind, clearAddAccountState, startReconnect } from "../../add-amazon-account/add-account-state";

dayjs.extend(relativeTime);

// Amazon's region codes mean nothing to a seller.
const REGION_NAMES: Record<string, string> = {
  "us-east-1": "North America", na: "North America", NA: "North America",
  "eu-west-1": "Europe", eu: "Europe", EU: "Europe",
  "us-west-2": "Far East", fe: "Far East", FE: "Far East",
};
export const regionName = (code: string): string => REGION_NAMES[code] ?? code ?? "";

/** "2 hours ago", with the full time on hover; "No data yet" before the first report. */
const lastSyncText = (at?: number | null) => (at ? dayjs.unix(at).fromNow() : "No data yet");

interface CredRecord {
  id: number;
  credential_type: string;
  marketplace_id: string;
  marketplace?: string;
  region?: string;
  profile_id?: string;
  credential_details: string;
  /** Set when Amazon refused the refresh token — the seller has to re-authorise. */
  reconnect_required_at?: number | null;
  /** Unix seconds this connection's last report arrived (Settings asks with with_sync=1). */
  last_sync_at?: number | null;
}

interface AccountRow {
  key: string;
  marketplace_id: string;
  marketplace: string;
  region: string;
  seller_name: string;
  brand_name: string;
  sp_id?: number;
  ads_id?: number;
  /** The Advertising profile, so a reconnect asks for that same profile. */
  ads_profile_id?: string;
  /** Which halves of this account have lost access, if any. */
  needs_reconnect: CredentialKind[];
  sp_last_sync?: number | null;
  ads_last_sync?: number | null;
}

function safeParseJson(s: string): Record<string, any> {
  try { return JSON.parse(s) || {}; } catch { return {}; }
}

function buildAccountRows(spList: CredRecord[], adList: CredRecord[]): AccountRow[] {
  const rows: AccountRow[] = [];
  const handledMarketplaces = new Set<string>();

  for (const ads of adList) {
    const adsDetails = safeParseJson(ads.credential_details);
    const sp = spList.find((s) => s.marketplace_id === ads.marketplace_id);
    const spDetails = sp ? safeParseJson(sp.credential_details) : {};

    rows.push({
      key: `ads-${ads.id}`,
      marketplace_id: ads.marketplace_id,
      marketplace: ads.marketplace || sp?.marketplace || ads.marketplace_id,
      region: ads.region || sp?.region || adsDetails?.region || '',
      seller_name: spDetails?.seller_name || '-',
      brand_name: adsDetails?.seller_name || '-',
      sp_id: sp?.id,
      ads_id: ads.id,
      ads_profile_id: String(ads.profile_id ?? adsDetails?.profile_id ?? '') || undefined,
      sp_last_sync: sp?.last_sync_at ?? null,
      ads_last_sync: ads.last_sync_at ?? null,
      needs_reconnect: [
        ...(ads.reconnect_required_at ? ['Advertising-API' as const] : []),
        ...(sp?.reconnect_required_at ? ['SP-API' as const] : []),
      ],
    });
    handledMarketplaces.add(ads.marketplace_id);
  }

  // SP-only rows (no matching Ads)
  for (const sp of spList) {
    if (!handledMarketplaces.has(sp.marketplace_id)) {
      const spDetails = safeParseJson(sp.credential_details);
      rows.push({
        key: `sp-${sp.id}`,
        marketplace_id: sp.marketplace_id,
        marketplace: sp.marketplace || sp.marketplace_id,
        region: sp.region || spDetails?.region || '',
        seller_name: spDetails?.seller_name || '-',
        brand_name: '-',
        sp_id: sp.id,
        ads_id: undefined,
        sp_last_sync: sp.last_sync_at ?? null,
        needs_reconnect: sp.reconnect_required_at ? ['SP-API'] : [],
      });
    }
  }

  return rows;
}

interface Props {
  spList: CredRecord[];
  adList: CredRecord[];
  spLoading: boolean;
  adLoading: boolean;
  getList: (type: string) => void;
}

export default function AmazonAccounts({ spList, adList, spLoading, adLoading, getList }: Props) {
  const navigate = useNavigate();
  const loading = spLoading || adLoading;

  const rows = useMemo(() => buildAccountRows(spList, adList), [spList, adList]);

  const deleteCredential = (row: AccountRow) => {
    Modal.confirm({
      title: 'Remove Amazon Account',
      icon: <ExclamationCircleFilled style={{ color: '#E5484D' }} />,
      content: `Remove the ${row.marketplace} account? All scheduled data fetching for this marketplace will be stopped.`,
      okText: 'Remove',
      okButtonProps: { danger: true },
      cancelText: 'Cancel',
      centered: true,
      onOk: async () => {
        const ids = ([row.sp_id, row.ads_id].filter(Boolean)) as number[];
        await Promise.all(ids.map((id) => MakeApiCall(`user-credential/${id}`, 'delete', null, true)));
        message.success('Account removed');
        getList('SP-API');
        getList('Advertising-API');
      },
    });
  };

  const columns = [
    {
      title: 'Seller Name',
      render: (record: AccountRow) => record.seller_name,
    },
    {
      title: 'Brand Name',
      render: (record: AccountRow) => record.brand_name,
    },
    {
      title: 'Region',
      render: (record: AccountRow) => regionName(record.region) || '-',
    },
    {
      title: 'Marketplace',
      render: (record: AccountRow) => record.marketplace || '-',
    },
    {
      // One line per connection: the Seller account (SP-API) and the Ads account are
      // authorised separately and can fail separately, so one "Connected" said too little.
      title: 'Status',
      width: 330,
      render: (record: AccountRow) => {
        const line = (label: string, kind: CredentialKind, connected: boolean, at?: number | null) => {
          const refused = record.needs_reconnect.includes(kind);
          return (
          <div className="d-flex align-items-center gap-2 mb-1">
            <span className="text-gray-700 fs-7" style={{ minWidth: 92 }}>{label}</span>
            {!connected ? (
              <Tag className="m-0">Not connected</Tag>
            ) : refused ? (
              <Tooltip
                title={
                  `Amazon is refusing our access to this ${label.toLowerCase()}. ` +
                  `This usually means the connection was removed from your Amazon account. ` +
                  `Nothing will sync or update until you reconnect. Click to reconnect it.`
                }
              >
                <Tag color="error" className="m-0" role="button" style={{ cursor: 'pointer' }} onClick={() => reconnect(record, kind)}>
                  Reconnect needed
                </Tag>
              </Tooltip>
            ) : (
              <Tag color="success" className="m-0">Connected</Tag>
            )}
            {connected ? (
              <Tooltip title={at ? `Last data received ${dayjs.unix(at).format('MMM DD, YYYY HH:mm')}` : 'No report has arrived yet'}>
                <span className="text-muted fs-8">{lastSyncText(at)}</span>
              </Tooltip>
            ) : null}
          </div>
          );
        };
        return (
          <div>
            {line('Seller account', 'SP-API', !!record.sp_id, record.sp_last_sync)}
            {line('Ads account', 'Advertising-API', !!record.ads_id, record.ads_last_sync)}
          </div>
        );
      },
    },
    {
      title: 'Actions',
      width: 220,
      render: (record: AccountRow) => (
        <div className="d-flex align-items-center gap-2">
          {record.needs_reconnect.length > 0 && (
            <button
              className="btn btn-sm btn-light-primary"
              title={`Authorise Bid Bison on Amazon again for the ${record.needs_reconnect[0] === 'SP-API' ? 'Seller' : 'Ads'} account`}
              onClick={() => reconnect(record, record.needs_reconnect[0])}
            >
              Reconnect
            </button>
          )}
          <button
            className="btn btn-sm btn-light-danger"
            title="Remove this account from Bid Bison (asks first)"
            onClick={() => deleteCredential(record)}
          >
            <i className="ki-outline ki-trash fs-4 me-1" />
            Remove
          </button>
        </div>
      ),
    },
  ];

  const handleAddAccount = () => {
    clearAddAccountState();
    navigate('/add-amazon-account');
  };

  // Re-authorises one connection of this row in place (same marketplace, same Amazon account),
  // not a new account: the flow skips the marketplace step and the plan limit.
  function reconnect(row: AccountRow, kind: CredentialKind) {
    startReconnect({
      kind,
      marketplace_id: row.marketplace_id,
      marketplace_name: row.marketplace,
      profile_id: kind === 'Advertising-API' ? row.ads_profile_id : undefined,
      account_name: kind === 'SP-API' ? row.seller_name : row.brand_name,
    });
    navigate('/add-amazon-account');
  }

  // Arrived here from the "needs reconnect" dialog, which links with ?reconnect=1 so the
  // seller lands on the authorisation flow rather than on a table with a button in it.
  // Only fires when a row actually needs it: a stale link in someone's history must not
  // drag a working account into re-authorising for no reason.
  useEffect(() => {
    if (loading) return; // rows are empty until both lists arrive
    const params = new URLSearchParams(window.location.search);
    if (params.get('reconnect') !== '1') return;
    params.delete('reconnect');
    const qs = params.toString();
    window.history.replaceState({}, '', window.location.pathname + (qs ? `?${qs}` : ''));
    const row = rows.find((r) => r.needs_reconnect.length > 0);
    if (row) reconnect(row, row.needs_reconnect[0]);
  }, [rows, loading]);

  return (
    <div className="row mt-0 gy-7 g-xl-7 settings-account-page">
      <div className="col-xxl-12">
        <div className="card card-xxl-stretch mb-5 mb-xl-8">
          <div className="card-header border-bottom-dashed">
            <div className="card-title m-0">
              <h3 className="fw-bold m-0">Amazon Account Details</h3>
            </div>
            <div className="card-toolbar">
              <button
                className="btn btn-warning fs-7 fw-bolder text-dark"
                onClick={handleAddAccount}
              >
                <i className="fab fa-amazon text-dark fs-2 me-2" />
                Add Amazon Account
              </button>
            </div>
          </div>
          <div className="card-body py-2">
            <div className="table-responsive">
              {loading ? (
                <NoDataTable columns={columns} type="loading" />
              ) : rows.length > 0 ? (
                <EsfTable
                  columns={columns}
                  sticky={{ offsetHeader: '10px' }}
                  scroll={{ x: 'max-content', y: 'calc(100vh - 430px)' }}
                  fixed="top"
                  dataSource={rows}
                  rowKey="key"
                  loading={loading}
                  pagination={false}
                />
              ) : (
                <NoDataTable columns={columns} type="no-data" />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
