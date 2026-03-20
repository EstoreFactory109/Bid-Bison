import {
  Alert,
  Checkbox,
  Col,
  Input,
  Row,
  Select,
  Skeleton,
  message,
} from "antd";
import React, { useEffect, useState } from "react";
import { Modal } from "react-bootstrap";
import EsfTable from "../../../../component/esf-table";
import NoData from "../../../../component/no-data";
import dayjs from "dayjs";
import pagination from "../../../../component/esf-table/lib/pagination";
import {
  ConvertParams,
  DefaultPerPage,
  DisplayNotification,
} from "../../../../config";
import { MakeApiCall } from "../../../../apis/make-api-call";
import NoDataTable from "../../../../component/no-data-table";

export default function (props) {
  const {
    show,
    onHide,
    selectedActionLog,
    GetApplierRuleLogsList,
    fakeActionBidManagement,
  } = props;
  console.log(selectedActionLog, "selectedActionLog");
  const [logList, setLogList] = useState([
    {
      id: 255,
      date: "2023-12-28",
      rule_name: "Set 3",
      rule_type: "bid",
      rule_applied_time: 1703759102,
      campaign_name: "BR_B01MZD5T3E_20191216_type g",
      campaign_id: "239623179364754",
      ad_group_id: "242697884037498",
      ad_group_name: "AG_B01MZD5T3E_20191216",
      targeting_text: "type g plug adapter",
      match_type: "BROAD",
      targeting_expression_type: null,
      targeting_expression_value: null,
      old_value: 1.46,
      new_value: 1.31,
      change_type: "DECREASE",
      change_value_type: "PERCENTAGE",
      change_value: "10",
      display_change_text:
        "Rule: Set 3 applied on Keyword bid (BROAD) - type g plug adapter | Bid updated from 1.46 to 1.31 ",
      remark: "Bid updated from 1.46 to 1.31",
      marketplace_id: "A2EUQ1WTGCTBG2",
      marketplace_name: "Canada",
      profile_id: "4352599147475411",
    },
    {
      id: 254,
      date: "2023-12-23",
      rule_name: "Set 2",
      rule_type: "bid",
      rule_applied_time: 1703313007,
      campaign_name: "BR_B01MZD5T3E_20191216_type g",
      campaign_id: "239623179364754",
      ad_group_id: "242697884037498",
      ad_group_name: "AG_B01MZD5T3E_20191216",
      targeting_text: "type g travel adapter",
      match_type: "BROAD",
      targeting_expression_type: null,
      targeting_expression_value: null,
      old_value: 1.2,
      new_value: 1.32,
      change_type: "INCREASE",
      change_value_type: "PERCENTAGE",
      change_value: "10",
      display_change_text:
        "Rule: Set 1 applied on Keyword bid (BROAD) - type g travel adapter | Bid updated from 1.2 to 1.32 ",
      remark: "Bid updated from 1.2 to 1.32",
      marketplace_id: "A2EUQ1WTGCTBG2",
      marketplace_name: "Canada",
      profile_id: "4352599147475411",
    },
  ]);
  const [loading, setLoading] = useState(true);
  const [all_filters, set_all_filters] = useState({
    page: 1,
    "per-page": DefaultPerPage,
    master_rule_id: selectedActionLog?.id,
    // search_key: "",
    marketplace_id: "ATVPDKIKX0DER",
  });
  const [totalPage, setTotalPage] = useState(1);

  //   const GetAppliedRuleLogListRes = useSelector(
  //     (state) => state.BidManagement.GetAppliedRuleLogListResponse || {}
  //   );

  useEffect(() => {
    GetRuleManagementList(all_filters);
  }, []);

  const GetRuleManagementList = async (filters) => {
    const response = await MakeApiCall(
      `rule-management/get-applied-rule-logs${ConvertParams(filters)}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      setLoading(false);
      setLogList(response?.data?.records);
      setTotalPage(response?.data?.pagination?.totalCount);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const columns = [
    {
      title: "#",
      render: (text) => {
        if (text?.new_value > text?.old_value) {
          return (
            <label className="fw-bolder">
              <i
                class="ki-duotone ki-double-up fs-1"
                style={{ color: "green" }}
              >
                <span class="path1"></span>
                <span class="path2"></span>
                <span class="path3"></span>
              </i>
            </label>
          );
        } else {
          return (
            <label className="fw-bolder">
              <i
                class="ki-duotone ki-double-down fs-1"
                style={{ color: "red" }}
              >
                <span class="path1"></span>
                <span class="path2"></span>
                <span class="path3"></span>
              </i>
            </label>
          );
        }
      },
    },
    {
      title: "Date",
      dataIndex: "date",
      key: "date",
    },
    {
      title: "Target Name",
      dataIndex: "targeting_text",
      key: "targeting_text",
      width: 200,
      render: (text) => {
        return (
          <label className="fw-bolder" style={{ textTransform: "capitalize" }}>
            {text}
          </label>
        );
      },
    },
    // {
    //   title: "Target Type",
    //   dataIndex: "target_type",
    //   key: "target_type",
    // },
    {
      title: "Change",
      dataIndex: "change_type",
      key: "change_type",
    },
    {
      title: "Campaign",
      dataIndex: "campaign_name",
      key: "campaign_name",
    },
    {
      title: "AdGroup",
      dataIndex: "ad_group_name",
      key: "ad_group_name",
      width: 100,
    },
    {
      title: "Rule",
      dataIndex: "rule_name",
      key: "rule_name",
    },
    {
      title: "Rule Applied Time",
      width: 200,
      render: (text) => {
        if (!text?.rule_applied_time) {
          return "-";
        }
        return (
          <span>
            {dayjs(parseInt(text?.rule_applied_time) * 1000).format(
              "MMM DD, YYYY"
            )}
          </span>
        );
      },
    },
    {
      title: "Old Value",
      dataIndex: "old_value",
      key: "old_value",
      width: 100,
    },
    {
      title: "New Value",
      dataIndex: "new_value",
      key: "new_value",
      width: 120,
    },
    {
      title: "Remarks",
      dataIndex: "remark",
      key: "remark",
      width: 300,
    },
  ];

  return (
    <>
      <Modal
        show={show}
        onHide={() => {
          onHide();
        }}
        size="xl"
        centered
        backdrop="static"
      >
        <Modal.Header closeButton>
          <Modal.Title>Action Logs - {selectedActionLog?.name}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <>
            <div className="row">
              <div className="table-responsive">
                {loading ? (
                  <NoDataTable columns={columns} type="loading" />
                ) : logList?.length > 0 ? (
                  <EsfTable
                    columns={columns?.map((d) => ({
                      ...d,
                    }))}
                    sticky={{
                      offsetHeader: "10px",
                    }}
                    scroll={{
                      x: "max-content",
                      y: "calc(100vh - 270px)",
                    }}
                    fixed={true}
                    dataSource={logList}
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
            </div>
            {/* <Pagination
              loading={loading || logList?.length === 0}
              pageSize={pageSize}
              page={page}
              totalPage={totalPage}
              onPerPage={onPerPage}
              onPageNo={onPageNo}
            /> */}
          </>
        </Modal.Body>
        <Modal.Footer>
          <div>
            <button
              className="btn btn-light-danger me-2"
              onClick={() => {
                onHide();
              }}
            >
              Cancel
            </button>
          </div>
        </Modal.Footer>
      </Modal>
    </>
  );
}
