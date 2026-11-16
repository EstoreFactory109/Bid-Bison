import React, { useContext, useEffect, useState } from "react";
import {  ConvertParams,  DefaultPerPage,  DisplayNotification,  getTableLoading,} from "../../../../config";
import { MakeApiCall } from "../../../../apis/make-api-call";
import NoData from "../../../../component/no-data";
import moment from "moment";
import { Popover } from "antd";
import Pagination from "../../../../component/esf-table/lib/pagination";
import EsfTable from "../../../../component/esf-table";
import NoDataTable from "../../../../component/no-data-table";
import { GlobalContext } from "../../../../commonContext";
import { useLatestRequest } from "../../../../core/report/useLatestRequest";
import { usePagination } from "../../../../core/report/usePagination";

const SystemErrorLog = () => {
  const contextValue = useContext(GlobalContext);
  const [loading, setLoading] = useState(false);
  const [list, set_list] = useState([]);
  const [totalPage, setTotalPage] = useState(1);
  const [all_filters, set_all_filters] = useState({
    page: 1,
    "per-page": DefaultPerPage,
    search_key: "",
  });

  useEffect(() => {
    localStorage.setItem("token_type", "");
    if (contextValue?.data?.user_type == 2) {
      if (localStorage.getItem("sub_user_list")) {
        GetSystemErrorLogList(all_filters);
      } else {
        setLoading(false);
        DisplayNotification("error", "Error", "User not found");
      }
    } else {
      GetSystemErrorLogList(all_filters);
    }
  }, [contextValue?.data?.selected_sub_user]);

  // Only the newest list request may fill the table (paging quickly).
  const beginRequest = useLatestRequest();
  const GetSystemErrorLogList = async (filters) => {
    const isLatest = beginRequest();
    setLoading(true);
    const response = await MakeApiCall(
      `user/system-error-log${ConvertParams(filters)}`,
      `get`,
      null,
      true
    );
    if (!isLatest()) return;
    if (response?.status) {
      setLoading(false);
      set_list(response?.data?.records);
      setTotalPage(response?.data?.pagination?.totalCount);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  /** Store the next filters and load them. */
  const reload = (next) => {
    set_all_filters(next);
    GetSystemErrorLogList(next);
  };
  const { onPageNo, onPerPage } = usePagination({ filters: all_filters, reload });

  const columns = [
    {
      title: "#",
      render: (text) => (
        <span>
          {(all_filters?.page - 1) * all_filters?.["per-page"] + 1 + text?.key}
        </span>
      ),
    },
    {
      title: "Log Created at",
      width: 200,
      render: (record) => (
        <span>
          {moment(new Date(record?.created_at * 1000)).format(
            "MMM DD, YYYY hh:mm A"
          )}
        </span>
      ),
    },
    {
      title: "Event Name",
      dataIndex: "event_name",
      key: "event_name",
      width: 300,
      render: (text, record) => (
        <Popover
          content={
            <div style={{ height: "max-content", maxWidth: "400px" }}>
              {record?.event_name}
            </div>
          }
          placement="bottomLeft"
        >
          <div className="mb-1 text-one fs-6 popoverActionIconSingleLine">
            <span className="fw-bolder">{record?.event_name}</span>
          </div>
        </Popover>
      ),
    },
    {
      title: "Event Type",
      dataIndex: "event_type",
      key: "event_type",
      width: 200,
      render: (text, record) => (
        <span className="fw-bolder">{record?.event_type || "-"}</span>
      ),
    },
    {
      title: "Error Message",
      dataIndex: "error_message",
      key: "error_message",
      width: 400,
      render: (text, record) => (
        <Popover
          content={
            <div style={{ height: "max-content", maxWidth: "400px" }}>
              {record?.error_message}
            </div>
          }
          placement="bottomLeft"
        >
          <div
            className="mb-1 text-one fs-6 popoverActionIconTwoLine"
            style={{ minWidth: "100px" }}
          >
            {record?.error_message}
          </div>
        </Popover>
      ),
    },
    {
      title: "Error Data",
      dataIndex: "error_data",
      key: "error_data",
      width: 400,
      render: (text, record) => (
        <Popover
          content={
            <div
              style={{
                height: "400px",
                maxWidth: "600px",
                overflowY: "auto",
                wordBreak: "break-all",
              }}
            >
              {record?.error_data}
            </div>
          }
          placement="bottomLeft"
        >
          <div className="mb-1 text-one fs-6 popoverActionIconTwoLine">
            {record?.error_data || "-"}
          </div>
        </Popover>
      ),
    },
  ];

  return (
    <>
      <div className="container-fluid" id="kt_content_container">
        <div className="row gy-5 g-xl-5 ">
          <div className="col-xxl-12">
            <div className="card card-xxl-stretch mb-5 mb-xl-8">
              {/* <div className="card-header border-0">
                <div className="d-flex flex-stack flex-wrap gap-4 p-2"></div>
                <div className="card-toolbar" />
              </div> */}

              <div className="card-body py-2">
                <div className="table-responsive">
                  {loading ? (
                    <NoDataTable columns={columns} type="loading" />
                  ) : list?.length > 0 ? (
                    <EsfTable
                      columns={columns}
                      sticky={{
                        offsetHeader: "10px",
                      }}
                      scroll={{
                        x: "max-content",
                        y: "calc(100vh - 220px)",
                      }}
                      fixed="top"
                      dataSource={list}
                      rowKey="key"
                      loading={loading}
                      pagination={false}
                    />
                  ) : (
                    <>
                      <NoDataTable columns={columns} type="no-data" />
                    </>
                  )}
                </div>
                <Pagination
                  loading={loading || list?.length === 0}
                  pageSize={all_filters?.["per-page"]}
                  page={all_filters?.page}
                  totalPage={totalPage}
                  onPerPage={onPerPage}
                  onPageNo={onPageNo}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

export default SystemErrorLog;
