import { ExclamationCircleFilled } from "@ant-design/icons";
import { Modal, Tag, Tooltip, message } from "antd";
import React, { useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../../../apis/make-api-call";
import NoDataTable from "../../../../component/no-data-table";
import EsfTable from "../../../../component/esf-table";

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
  /** Which halves of this account have lost access, if any. */
  needs_reconnect: ('SP-API' | 'Advertising-API')[];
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

const ADD_ACCOUNT_KEYS = [
  'add_account_current_step',
  'add_account_marketplace',
  'add_account_marketplace_name',
  'add_account_sp_connected',
  'add_account_ads_connected',
  'add_account_profiles',
  'add_account_oauth_in_progress',
];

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
      render: (record: AccountRow) => record.region || '-',
    },
    {
      title: 'Marketplace',
      render: (record: AccountRow) => record.marketplace || '-',
    },
    {
      // Until this column existed the table looked identical whether an account was
      // working or had had its access revoked — the only symptom was a raw Amazon error
      // on some other page, which tells the seller nothing about what to do.
      title: 'Status',
      width: 190,
      render: (record: AccountRow) =>
        record.needs_reconnect.length ? (
          <Tooltip
            title={
              `Amazon is refusing our access to ${record.needs_reconnect.join(' and ')}. ` +
              `This usually means the connection was removed from your Amazon account. ` +
              `Nothing will sync or update until you reconnect.`
            }
          >
            <Tag color="error" className="m-0">Reconnect needed</Tag>
          </Tooltip>
        ) : (
          <Tag color="success" className="m-0">Connected</Tag>
        ),
    },
    {
      title: 'Actions',
      width: 150,
      render: (record: AccountRow) => (
        <div className="d-flex align-items-center gap-2">
          {record.needs_reconnect.length > 0 && (
            <button
              className="btn btn-sm btn-light-primary"
              title="Authorise Bid Bison on Amazon again"
              onClick={handleAddAccount}
            >
              Reconnect
            </button>
          )}
          <button
            className="btn btn-sm btn-icon btn-light-danger"
            title="Remove account"
            onClick={() => deleteCredential(record)}
          >
            <i className="ki-outline ki-trash fs-4" />
          </button>
        </div>
      ),
    },
  ];

  const handleAddAccount = () => {
    ADD_ACCOUNT_KEYS.forEach((k) => localStorage.removeItem(k));
    navigate('/add-amazon-account');
  };

  // Arrived here from the "needs reconnect" dialog, which links with ?reconnect=1 so the
  // seller lands on the authorisation flow rather than on a table with a button in it.
  // Only fires when a row actually needs it: a stale link in someone's history must not
  // drag a working account into re-authorising for no reason.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('reconnect') !== '1') return;
    params.delete('reconnect');
    const qs = params.toString();
    window.history.replaceState({}, '', window.location.pathname + (qs ? `?${qs}` : ''));
    if (rows.some((r) => r.needs_reconnect.length > 0)) handleAddAccount();
  }, [rows]);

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
