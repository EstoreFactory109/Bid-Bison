import React, { useState } from "react";
import { useDebouncedSearch } from "../../../../../core/report/useDebouncedSearch";
import { usePagination } from "../../../../../core/report/usePagination";
import { Modal } from "react-bootstrap";
import {
  ConvertParams,
  DownloadCsvUsingApi,
  ENDPOINT,
  NumberWithCommas,
} from "../../../../../config";
import EsfTable from "../../../../../component/esf-table";
import { Input, message, Popover, Tooltip } from "antd";
import Pagination from "../../../../../component/esf-table/lib/pagination";
import NoDataTable from "../../../../../component/no-data-table";
import { GetColumns } from "./get-columns";

// Rows for product-shaped alert types are already ordered by the backend so that
// every child ASIN of the same parent lands on adjacent rows. Here we just mark,
// per row, how many rows its "Parent ASIN" cell should visually span (0 = merged
// into the row above). Rows with no parent_asin (standalone products, or alert
// types that don't carry one at all) always get a span of 1 — no merging.
const withParentAsinGroups = (rows) => {
  const list = rows || [];
  const out = [];
  let i = 0;
  while (i < list.length) {
    const parent = list[i]?.parent_asin;
    if (!parent) {
      out.push({ ...list[i], _parentGroupSpan: 1 });
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < list.length && list[j]?.parent_asin === parent) j += 1;
    for (let k = i; k < j; k++) {
      out.push({ ...list[k], _parentGroupSpan: k === i ? j - i : 0 });
    }
    i = j;
  }
  return out;
};

export default function ({
  show,
  onHide,
  data,
  all_filters,
  set_all_filters,
  GetProductList,
  totalPage,
  loading,
  setLoading,
  selectedType,
  subTabs,
  onTabChange,
  // The alert's name and count, shown as the title ("Out Of Stock (2)").
  title,
  // The marketplace currency sign for the price columns.
  currency,
}) {
  // Debounced search over the (potentially 1000+ row) list for this alert type —
  // matched server-side against the stored product/ASIN/SKU/campaign data.
  const [searchInput, setSearchInput] = useState(all_filters?.search || "");
  const onSearchChange = (e) => setSearchInput(e.target.value);

  /** Store the next filters and load them, with the modal's loading message. */
  const reload = (next) => {
    set_all_filters(next);
    message.destroy();
    message.loading("Loading...", 0);
    setLoading(true);
    GetProductList(next);
  };
  useDebouncedSearch(
    searchInput.trim(),
    () => {
      const apiObj = { ...all_filters, page: 1, search: searchInput.trim() };
      set_all_filters(apiObj);
      setLoading(true);
      GetProductList(apiObj);
    },
    400
  );
  const { onPageNo, onPerPage } = usePagination({ filters: all_filters, reload });

  // Exports every row matching the current type + search (not just the current
  // page) — the backend streams it in batches so this is safe even for large lists.
  const onExport = () => {
    const qs = ConvertParams({
      marketplace_id: all_filters?.marketplace_id,
      type: selectedType,
      search: all_filters?.search,
    });
    DownloadCsvUsingApi(
      `${ENDPOINT}recommendation-alerts/export${qs}`,
      `${selectedType || "alerts"}_export`
    );
  };

  const columns = [
    {
      title: "#",
      width: 20,
      fixed: "left",
      render: (text) => (
        <span>
          {(all_filters?.page - 1) * all_filters?.["per-page"] + 1 + text?.key}
        </span>
      ),
    },
    {
      title: "Product",
      dataIndex: "item_name",
      key: "item_name",
      render: (text, record) => (
        <div className="d-flex align-items-center border border-dashed border-gray-300 p-3 rounded bdr-left-user1">
          <div className="symbol symbol-50px overflow-hidden me-3 shadow-sm">
            <img src={record?.image_url} />
          </div>
          <div className="d-flex flex-column">
            <Popover
              getPopupContainer={(triggerNode) => triggerNode.parentNode}
              content={
                <div
                  style={{
                    height: "max-content",
                    maxWidth: "400px",
                  }}
                >
                  {record?.item_name}
                </div>
              }
              placement="bottom"
            >
              <span
                className="text-gray-800 mb-1 fw-bolder popoverActionIconSingleLine fs-6"
                style={{ width: "300px" }}
              >
                {record?.item_name}
              </span>
            </Popover>

            <div>
              <span className="fs-7">
                <b>ASIN:</b>{" "}
                <span className="text-primary">{record?.asin1}</span>
              </span>{" "}
              |
              <span className="fs-7">
                <b>SKU:</b>{" "}
                <span className="text-primary">{record?.seller_sku}</span>
              </span>
            </div>
          </div>
        </div>
      ),
      width: 300,
    },
    {
      title: "Brand Name",
      dataIndex: "brand_name",
      key: "brand_name",
    },
    {
      title: "Ineligible Status",
      dataIndex: "ineligible_status",
      key: "ineligible_status",
    },
    {
      title: "Listing ID",
      dataIndex: "listing_id",
      key: "listing_id",
    },
    {
      title: "Price",
      dataIndex: "price",
      key: "price",
      render: (text) => `${currency || "$"}${NumberWithCommas(text)}`,
      width: 300,
    },
    {
      title: "Stock Quantity",
      dataIndex: "stock_quantity",
      key: "stock_quantity",
    },
    {
      title: "Stock Availability",
      dataIndex: "stock_availability",
      key: "stock_availability",
      render: (text) => text, // Render availability as text
    },
    {
      title: "Quantity",
      dataIndex: "quantity",
      key: "quantity",
    },
  ];
  return (
    <>
      <Modal show={show} onHide={onHide} size="xl" centered backdrop="static">
        <Modal.Header closeButton>
          <Modal.Title>{title || "Product List"}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <div style={{ minHeight: "300px" }}>
            <div className="mb-4 d-flex align-items-center gap-2">
              <div style={{ maxWidth: "320px", flex: 1 }}>
                <Input
                  allowClear
                  prefix={
                    <i className="ki-outline ki-magnifier text-gray-800 fs-1" />
                  }
                  placeholder="Search product, ASIN, SKU…"
                  size="large"
                  value={searchInput}
                  onChange={onSearchChange}
                />
              </div>
              <Tooltip title="Download the full list (matching the current search) as a CSV">
                <button
                  type="button"
                  className="btn btn-light-primary btn-sm"
                  disabled={loading}
                  onClick={onExport}
                >
                  <i className="ki-outline ki-exit-down fs-3 me-1" />
                  Export
                </button>
              </Tooltip>
            </div>
            {subTabs?.length > 0 && (
              <div
                className="mb-4 px-0"
                style={{ borderBottom: "1px solid #E5484D" }}
              >
                {subTabs.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    className="btn btn-sm mx-1 px-6 fs-6"
                    disabled={loading}
                    style={{
                      background: "rgba(229, 72, 77, 0.06)",
                      borderRadius: "20px 20px 0px 0px",
                      color: "#E5484D",
                      borderColor:
                        selectedType === t.key
                          ? "rgba(229, 72, 77, 0.76)"
                          : "rgba(229, 72, 77, 0.12)",
                      borderStyle: "solid",
                      borderWidth: "1px 1px 0px 1px",
                    }}
                    onClick={() => onTabChange?.(t.key)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            )}
            <div className="table-responsive ">
              {loading ? (
                <NoDataTable columns={columns} type="loading" />
              ) : (
                <EsfTable
                  columns={GetColumns(selectedType, all_filters, currency || "$")?.map((d) => ({
                    ...d,
                    width: d?.title?.length * 13,
                  }))}
                  sticky={{
                    offsetHeader: "10px",
                  }}
                  scroll={{
                    x: "max-content",
                    y: "calc(100vh - 100px)",
                  }}
                  fixed="top"
                  dataSource={withParentAsinGroups(data)}
                  rowKey="key"
                  // loading={loading}
                  pagination={false}
                />
              )}
            </div>
            <Pagination
              loading={loading || data?.length === 0}
              pageSize={all_filters?.["per-page"]}
              page={all_filters?.page}
              totalPage={totalPage}
              onPerPage={onPerPage}
              onPageNo={onPageNo}
            />
          </div>
        </Modal.Body>
        <Modal.Footer>
          <button
            type="button"
            class="btn btn-light fs-7"
            onClick={onHide}
            disabled={loading}
          >
            Close
          </button>
        </Modal.Footer>
      </Modal>
    </>
  );
}
