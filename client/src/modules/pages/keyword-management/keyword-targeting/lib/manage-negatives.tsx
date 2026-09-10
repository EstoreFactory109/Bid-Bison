import { Input, Popconfirm, Select, Tag, Tooltip } from "antd";
import moment from "moment";
import React, { useContext, useEffect, useMemo, useState } from "react";
import { httpClient } from "../../../../../core/api/httpClient";
import { GlobalContext } from "../../../../../commonContext";
import EsfTable from "../../../../../component/esf-table";
import Pagination from "../../../../../component/esf-table/lib/pagination";
import NoDataTable from "../../../../../component/no-data-table";
import { DefaultPerPage, DisplayNotification } from "../../../../../config";

// "Manage negatives" tab — the negatives that actually exist on Amazon right now, and the
// only place they can be removed.
//
// This list is NOT built from advertising reports: Amazon's reports never contain negatives
// (they carry no metrics), so nothing in the report pipeline knows they exist. It is fed by
// negative-sync, which pulls the live set from the Ads API together with the Amazon-issued
// ids that a delete has to be addressed by. That is why "Refresh from Amazon" exists, and
// why an account that has never synced sees an empty table rather than an error.
const ENTITY_OPTIONS = [
  { label: "All types", value: "all" },
  { label: "Keywords", value: "keyword" },
  { label: "Products / brands", value: "target" },
];

const LEVEL_OPTIONS = [
  { label: "All levels", value: "all" },
  { label: "Ad group", value: "AD_GROUP" },
  { label: "Campaign", value: "CAMPAIGN" },
];

const MATCH_OPTIONS = [
  { label: "All match types", value: "" },
  { label: "Negative exact", value: "NEGATIVE_EXACT" },
  { label: "Negative phrase", value: "NEGATIVE_PHRASE" },
];

const ManageNegatives = (props) => {
  const { selected_marketplace } = props;
  const contextValue = useContext(GlobalContext);

  const [rows, setRows] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(DefaultPerPage);
  const [loading, setLoading] = useState(true);
  const [selectedRowKeys, setSelectedRowKeys] = useState<string[]>([]);
  const [deletingKeys, setDeletingKeys] = useState<Set<string>>(new Set());
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [campaigns, setCampaigns] = useState<any[]>([]);

  const [filters, setFilters] = useState({
    entity: "all",
    level: "all",
    campaign_id: undefined as string | undefined,
    match_type: "",
    search: "",
  });

  // ── Data ──────────────────────────────────────────────────────────────────
  const fetchList = async (overrides: any = {}) => {
    if (!selected_marketplace) return;
    setLoading(true);
    const f = { ...filters, ...overrides.filters };
    const nextPage = overrides.page ?? page;
    const nextPerPage = overrides.perPage ?? perPage;

    const res = await httpClient.get<any>(
      "advertising/keyword-targeting/negative-keywords",
      {
        marketplace_id: selected_marketplace,
        entity: f.entity,
        level: f.level,
        ...(f.campaign_id ? { campaign_id: f.campaign_id } : {}),
        ...(f.match_type ? { match_type: f.match_type } : {}),
        ...(f.search ? { search: f.search } : {}),
        page: nextPage,
        pageSize: nextPerPage,
      },
      true,
    );

    if (res.status) {
      const body = (res.data as any)?.data ?? {};
      setRows(Array.isArray(body?.records) ? body.records : []);
      setTotal(Number(body?.pagination?.totalCount ?? 0));
      setPage(nextPage);
      setPerPage(nextPerPage);
      setSelectedRowKeys([]);
    } else {
      setRows([]);
      setTotal(0);
      DisplayNotification("error", "Error", (res as any)?.message);
    }
    setLoading(false);
  };

  const fetchCampaigns = async () => {
    const res = await httpClient.get<any>(
      "advertising/get-all-campaigns",
      { marketplace_id: selected_marketplace },
      true,
    );
    if (res.status) {
      const body = (res.data as any)?.data ?? res.data;
      setCampaigns(Array.isArray(body) ? body : (body?.records ?? []));
    }
  };

  useEffect(() => {
    if (selected_marketplace) {
      fetchList({ page: 1 });
      fetchCampaigns();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected_marketplace, (contextValue as any)?.data?.selected_account]);

  // Campaign filter options: every synced campaign, plus any campaign named by a row on
  // this page. A negative can sit on a campaign that has not been synced yet — without the
  // merge that campaign would be missing from the filter that would find it.
  const campaignOptions = useMemo(() => {
    const map = new Map<string, any>();
    for (const c of campaigns || []) {
      if (c?.campaign_id) map.set(String(c.campaign_id), { label: c.campaign_name, value: String(c.campaign_id) });
    }
    for (const r of rows) {
      if (r?.campaign_id && !map.has(String(r.campaign_id))) {
        map.set(String(r.campaign_id), { label: r.campaign_name ?? r.campaign_id, value: String(r.campaign_id) });
      }
    }
    return Array.from(map.values());
  }, [campaigns, rows]);

  // ── Delete ────────────────────────────────────────────────────────────────
  /**
   * One code path for both buttons — a single-row delete is just a selection of one.
   *
   * The result is reported per item rather than as a blanket success: Amazon answers each
   * id independently, so "12 removed, 1 failed" is the honest outcome and the failing row
   * stays in the list for a retry.
   */
  const runDelete = async (ids: string[]) => {
    if (!ids.length) return;
    const res = await httpClient.request<any>(
      "advertising/keyword-targeting/negative-keywords",
      {
        method: "delete",
        data: { marketplace_id: selected_marketplace, ids },
        withBearer: true,
      },
    );

    if (!res.status) {
      DisplayNotification("error", "Error", (res as any)?.message);
      return;
    }

    const summary = (res.data as any)?.data ?? {};
    const removed = Number(summary?.affected_count ?? 0);
    const failed = Number(summary?.failed_count ?? 0);
    const firstError = (summary?.actions ?? []).find((a: any) => a?.status === "failed")?.error;

    if (failed && !removed) {
      DisplayNotification("error", "Nothing was removed", firstError ?? "Amazon rejected the request.");
    } else if (failed) {
      DisplayNotification(
        "warning",
        `Removed ${removed}, ${failed} failed`,
        firstError ? `First failure: ${firstError}` : "Some items could not be removed on Amazon.",
      );
    } else {
      DisplayNotification("success", "Removed", `${removed} negative${removed === 1 ? "" : "s"} removed from Amazon.`);
    }

    // Refetch rather than splice: partial failures mean the local list and the server's no
    // longer agree, and the page may need to pull rows forward from the next one.
    await fetchList();
  };

  const deleteOne = async (row: any) => {
    setDeletingKeys((prev) => new Set(prev).add(row.id));
    try {
      await runDelete([row.id]);
    } finally {
      setDeletingKeys((prev) => {
        const next = new Set(prev);
        next.delete(row.id);
        return next;
      });
    }
  };

  const deleteSelected = async () => {
    setBulkDeleting(true);
    try {
      await runDelete(selectedRowKeys);
    } finally {
      setBulkDeleting(false);
    }
  };

  const refreshFromAmazon = async () => {
    setSyncing(true);
    const res = await httpClient.post<any>(
      "advertising/keyword-targeting/negative-keywords/sync",
      { marketplace_id: selected_marketplace },
      true,
    );
    setSyncing(false);
    if (res.status) {
      DisplayNotification(
        "success",
        "Refresh started",
        "Fetching your negatives from Amazon. This takes a minute — reload the list shortly.",
      );
    } else {
      DisplayNotification("error", "Error", (res as any)?.message);
    }
  };

  // ── Columns ───────────────────────────────────────────────────────────────
  const columns: any[] = [
    {
      title: "Negative",
      dataIndex: "value",
      key: "value",
      width: 280,
      fixed: "left",
      render: (v, r) => (
        <div>
          <div className="fw-bold text-gray-800 fs-6">{v || "-"}</div>
          <div className="mt-1">
            <Tag color={r.entity === "keyword" ? "volcano" : "geekblue"}>
              {r.entity === "keyword" ? "Keyword" : r.expression_type || "Product / brand"}
            </Tag>
          </div>
        </div>
      ),
    },
    {
      title: "Match",
      dataIndex: "match_type",
      key: "match_type",
      width: 150,
      render: (v) => (v ? String(v).replace("NEGATIVE_", "Negative ").toLowerCase() : "-"),
    },
    {
      title: "Applies to",
      key: "level",
      width: 130,
      // Campaign-level negatives block the whole campaign; ad-group ones only that ad group.
      // Users routinely mistake one for the other, so it is spelled out rather than inferred
      // from whether the Ad group column happens to be blank.
      render: (_, r) => (
        <Tag color={r.level === "CAMPAIGN" ? "purple" : "default"}>
          {r.level === "CAMPAIGN" ? "Whole campaign" : "Ad group"}
        </Tag>
      ),
    },
    {
      title: "Campaign",
      dataIndex: "campaign_name",
      key: "campaign_name",
      width: 240,
      render: (v, r) => v || r.campaign_id || "-",
    },
    {
      title: "Ad group",
      dataIndex: "ad_group_name",
      key: "ad_group_name",
      width: 200,
      render: (v, r) => (r.level === "CAMPAIGN" ? "—" : v || r.ad_group_id || "-"),
    },
    {
      title: "Added",
      dataIndex: "created_at",
      key: "created_at",
      width: 130,
      render: (v) => (v ? moment.unix(Number(v)).format("MMM DD, YYYY") : "-"),
    },
    {
      title: "Action",
      key: "action",
      width: 110,
      fixed: "right",
      render: (_, r) => (
        <Popconfirm
          title="Remove this negative?"
          description="It will be deleted on Amazon and stop blocking searches."
          okText="Remove"
          okButtonProps={{ danger: true }}
          onConfirm={() => deleteOne(r)}
        >
          <button className="btn btn-sm btn-light-danger" disabled={deletingKeys.has(r.id) || bulkDeleting}>
            {deletingKeys.has(r.id) ? (
              <span className="spinner-border spinner-border-sm align-middle" />
            ) : (
              "Remove"
            )}
          </button>
        </Popconfirm>
      ),
    },
  ];

  const applyFilter = (patch: any) => {
    setFilters((prev) => ({ ...prev, ...patch }));
    fetchList({ page: 1, filters: patch });
  };

  return (
    <div className="col-lg-12">
      <div className="card">
        <div className="card-header border-0 pt-6">
          <div className="d-flex flex-wrap gap-2 align-items-center">
            <Input.Search
              placeholder="Search negative"
              allowClear
              style={{ width: 220 }}
              onSearch={(v) => applyFilter({ search: v })}
            />
            <Select
              style={{ width: 170 }}
              value={filters.entity}
              options={ENTITY_OPTIONS}
              onChange={(v) => applyFilter({ entity: v })}
            />
            <Select
              style={{ width: 150 }}
              value={filters.level}
              options={LEVEL_OPTIONS}
              onChange={(v) => applyFilter({ level: v })}
            />
            <Select
              style={{ width: 180 }}
              value={filters.match_type}
              options={MATCH_OPTIONS}
              onChange={(v) => applyFilter({ match_type: v })}
            />
            <Select
              style={{ width: 240 }}
              showSearch
              allowClear
              optionFilterProp="label"
              placeholder="All campaigns"
              value={filters.campaign_id}
              options={campaignOptions}
              onChange={(v) => applyFilter({ campaign_id: v })}
            />
          </div>

          <div className="card-toolbar d-flex gap-2">
            <Tooltip title="Pull the current negatives from Amazon. Anything added or removed outside Bid-Bison shows up after this.">
              <button className="btn btn-sm btn-light-primary" onClick={refreshFromAmazon} disabled={syncing}>
                {syncing && <span className="spinner-border spinner-border-sm align-middle me-2" />}
                Refresh from Amazon
              </button>
            </Tooltip>

            {/* Deletion is irreversible on Amazon, and the count is the one thing worth
                confirming — selecting across a filter change is easy to get wrong. */}
            <Popconfirm
              title={`Remove ${selectedRowKeys.length} negative${selectedRowKeys.length === 1 ? "" : "s"}?`}
              description="They will be deleted on Amazon and stop blocking searches."
              okText="Remove"
              okButtonProps={{ danger: true }}
              onConfirm={deleteSelected}
              disabled={!selectedRowKeys.length}
            >
              <button
                className="btn btn-sm btn-danger"
                disabled={!selectedRowKeys.length || bulkDeleting}
              >
                {bulkDeleting && <span className="spinner-border spinner-border-sm align-middle me-2" />}
                Delete Selected{selectedRowKeys.length ? ` (${selectedRowKeys.length})` : ""}
              </button>
            </Popconfirm>
          </div>
        </div>

        <div className="card-body pt-2">
          {loading ? (
            <NoDataTable columns={columns} type="loading" />
          ) : rows.length > 0 ? (
            <>
              <EsfTable
                columns={columns}
                dataSource={rows}
                rowKey="id"
                loading={loading}
                sticky={{ offsetHeader: "10px" }}
                scroll={{ x: "max-content", y: "calc(100vh - 400px)" }}
                isCheckBoxRow
                rowSelection={{
                  selectedRowKeys,
                  onChange: (keys) => setSelectedRowKeys(keys as string[]),
                }}
                pagination={false}
              />
              <Pagination
                loading={loading}
                pageSize={perPage}
                page={page}
                totalPage={total}
                onPerPage={(e) => fetchList({ page: 1, perPage: e })}
                onPageNo={(e) => fetchList({ page: e })}
              />
            </>
          ) : (
            // An empty table here usually means "never synced", not "no negatives" — the
            // list is populated only by negative-sync. Say so, and give them the button.
            <div className="text-center py-10">
              <div className="fs-5 fw-bold text-gray-800">No negatives to show</div>
              <div className="text-muted mt-2">
                Negatives live on Amazon. Pull them in to see and manage them here.
              </div>
              <button className="btn btn-sm btn-primary mt-4" onClick={refreshFromAmazon} disabled={syncing}>
                {syncing && <span className="spinner-border spinner-border-sm align-middle me-2" />}
                Refresh from Amazon
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default ManageNegatives;
