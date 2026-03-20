import { Dropdown, Input, Popconfirm, Switch, Tag, message } from "antd";
import dayjs from "dayjs";
import React, { useEffect, useState } from "react";
import { MakeApiCall } from "../../../apis/make-api-call";
import EsfTable from "../../../component/esf-table";
import NoDataTable from "../../../component/no-data-table";
import {
  ConvertParams,
  DefaultPerPage,
  DisplayNotification,
} from "../../../config";
import ActionLogModal from "./lib/action-log-modal";
import BudgetManagementModal from "./lib/budget-management-modal";
import CampaignModal from "./lib/campaign-modal";
import CreateRuleManagementModal from "./lib/create-rule-modal";
import Pagination from "../../../component/esf-table/lib/pagination";
const RuleManagement = () => {
  const [allCampaignList, setAllCampaignList] = useState([]);
  const [allCampaignListLoading, setAllCampaignListLoading] = useState(true);
  const [isCloneStatus, setIsCloneStatus] = useState(false);
  const [dropdownList, setDropdownList] = useState({});
  const [dropdownLoading, setDropdownLoading] = useState(true);
  const [selectedRow, setSelectedRow] = useState({});
  const [isUpdateStatus, setIsUpdateStatus] = useState(false);
  const [selectedSalesChannelId, setSelectedSalesChannelId] = useState();
  const [selectedCurrencySign, setSelectedCurrencySign] = useState("$");
  const [selectedCamp, setSelectedCamp] = useState([]);
  const [campaignView, setCampaignView] = useState(false);
  const [budgetManagementView, setBudgetManagementView] = useState(false);
  const [bidManagementView, setBidManagementView] = useState(false);
  const [onlyDisplayBidView, setOnlyDisplayBidView] = useState(false);
  const [onlyDisplayBudgetView, setOnlyDisplayBudgetView] = useState(false);
  const [selectedActionLog, setSelectedActionLog] = useState({});
  const [actionLogView, setActionLogView] = useState(false);
  const [loading, setLoading] = useState(true);
  const [totalPage, setTotalPage] = useState(1);
  const [ruleList, setRuleList] = useState([]);
  const [updatingRuleStatus, setUpdatingRuleStatus] = useState(false);
  const [searchTermManagementView, setSearchTermManagementView] =
    useState(false);
  const [all_filters, set_all_filters] = useState({
    page: 1,
    "per-page": DefaultPerPage,
    name: "",
    marketplace_id: "ATVPDKIKX0DER",
  });

  useEffect(() => {
    GetAllDropdownValue();
    GetCampaignList();
    GetRuleManagementList(all_filters);
  }, []);

  const items = [
    {
      label: (
        <span
          onClick={() => {
            setBidManagementView(true);
          }}
        >
          Bid Management
        </span>
      ),
      key: "0",
    },
    {
      label: (
        <span onClick={() => setBudgetManagementView(true)}>
          Budget Management
        </span>
      ),
      key: "1",
    },
  ];

  const GetRuleManagementList = async (filters) => {
    const response = await MakeApiCall(
      `rule-management/get-rules${ConvertParams(filters)}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      setLoading(false);
      setRuleList(response?.data?.records);
      setTotalPage(response?.data?.pagination?.totalCount);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const GetAllDropdownValue = async () => {
    setLoading(true);
    const response = await MakeApiCall(
      `rule-management/get-create-rule-dd-values`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      setDropdownList(response?.data);
      setDropdownLoading(false);
    } else {
      // setDropdownList({});
      setDropdownList({});
      setDropdownLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const GetCampaignList = async () => {
    setLoading(true);
    const response = await MakeApiCall(
      `campaigns-analytics/all-campaigns-table-data?marketplace_id=ATVPDKIKX0DER`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      setAllCampaignList(response?.data?.data?.table_data || []);
      setAllCampaignListLoading(false);
    } else {
      setAllCampaignList([]);
      setAllCampaignListLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const DeleteRuleAction = async (ruleId) => {
    const response = await MakeApiCall(
      `rule-management/master-rule/${ruleId}`,
      `DELETE`,
      null,
      true
    );
    if (response?.status) {
      setLoading(true);
      message.destroy();
      GetRuleManagementList(all_filters);
      DisplayNotification("success", "Success", response?.message);
    } else {
      setLoading(true);
      message.destroy();
      GetRuleManagementList(all_filters);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const UpdateRuleStatusAction = async (ruleId, data) => {
    const response = await MakeApiCall(
      `rule-management/update-status-rule/${ruleId}`,
      `put`,
      data,
      true
    );
    if (response?.status) {
      setLoading(true);
      setUpdatingRuleStatus(false);
      message.destroy();
      GetRuleManagementList(all_filters);
      DisplayNotification("success", "Success", response?.message);
    } else {
      setLoading(true);
      setUpdatingRuleStatus(false);
      message.destroy();
      GetRuleManagementList(all_filters);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const columns = [
    {
      title: "#",
      width: 80,
      fixed: "left",
      render: (_, __, i) => {
        return (
          <span>
            {(all_filters?.page - 1) * all_filters?.["per-page"] + 1 + i}
          </span>
        );
      },
    },

    {
      title: "Rule Name",
      width: 200,
      render: (text) => {
        return (
          <span className=" fw-bolder text-dark">{text?.name || "-"}</span>
        );
      },
    },

    {
      title: "Rule Type",
      width: 100,
      render: (text) => (
        <div className="d-flex align-items-center">
          <Tag
            color={`${
              text?.rule_type === "bid"
                ? "blue"
                : text?.rule_type === "budget"
                ? "magenta"
                : "cyan"
            }`}
            style={{ textTransform: "capitalize" }}
          >
            {text?.rule_type?.split("_")?.join(" ") || "-"}
          </Tag>
        </div>
      ),
    },

    {
      title: "Campaigns",
      width: 300,
      render: (text) => {
        // if (text?.rule_type === "budget") {
        //   return (
        //     <div style={{ display: "flex", alignItems: "center" }}>
        //       <div className="two-line">
        //         {Object.values(text?.campaign_list?.[0]) || "-"}
        //       </div>

        //       <span
        //         className="ms-2 "
        //         onClick={() => {
        //           setSelectedCamp(text?.campaign_list || []);
        //           setCampaignView(true);
        //         }}
        //       >
        //         <i className="ki-outline ki-eye fs-3 text-dark" />
        //       </span>
        //     </div>
        //   );
        // }

        return (
          <div style={{ display: "flex", alignItems: "center" }}>
            <div className="two-line">
              {Object.values(JSON.parse(text?.campaign_list || [])?.[0]) || "-"}
            </div>

            <span
              className="ms-2 cursor-pointer"
              onClick={() => {
                setSelectedCamp(JSON.parse(text?.campaign_list || []));
                setCampaignView(true);
              }}
            >
              <i className="ki-outline ki-eye fs-3 text-dark" />
            </span>
          </div>
        );
      },
    },

    {
      title: "Rule Status",
      width: 120,
      render: (text) => {
        return (
          <Switch
            disabled={updatingRuleStatus}
            checked={text?.rule_status === "ACTIVE" ? true : false}
            onChange={(e) => {
              console.log(e);
              setUpdatingRuleStatus(true);
              UpdateRuleStatusAction(text?.id, {
                rule_status:
                  text?.rule_status === "ACTIVE" ? "INACTIVE" : "ACTIVE",
              });
              setRuleList((prev) => {
                return prev.map((item) => {
                  if (item?.id === text?.id) {
                    return {
                      ...item,
                      rule_status:
                        text?.rule_status === "ACTIVE" ? "INACTIVE" : "ACTIVE",
                    };
                  }
                  return item;
                });
              });
            }}
          />
        );
      },
    },
    // {
    //   title: "Status",

    //   render: (text) => {
    //     if (
    //       text?.rule_type === "Search Term Management" ||
    //       text?.rule_type === "Bid Management" ||
    //       text?.rule_type === "bid" ||
    //       text?.rule_type === "search_term"
    //     ) {
    //       return;
    //     }

    //     return (
    //       <>
    //         <label
    //           onChange={() => {
    //             message.destroy();

    //             message.loading("Updating...", 0);

    //             UpdateRuleStatusAction(text?.id, {
    //               rule_status:
    //                 text?.rule_status === "ACTIVE" ? "INACTIVE" : "ACTIVE",
    //             });

    //             setRuleList((prev) => {
    //               return prev.map((item) => {
    //                 if (item.id === text?.id) {
    //                   return {
    //                     ...item,

    //                     rule_status:
    //                       text?.rule_status === "ACTIVE"
    //                         ? "INACTIVE"
    //                         : "ACTIVE",
    //                   };
    //                 }

    //                 return item;
    //               });
    //             });
    //           }}
    //         >
    //           <input
    //             defaultValue="on"
    //             name="dummy"
    //             type="checkbox"
    //             className="bubble"
    //             checked={text?.rule_status === "ACTIVE"}
    //           />
    //         </label>
    //       </>
    //     );
    //   },
    // },

    {
      title: "Scheduled",
      width: 150,
      render: (text) => {
        if (!text?.next_execution_time) {
          return "-";
        }

        return (
          <span>
            {dayjs(parseInt(text?.next_execution_time) * 1000).format(
              "MMM DD, YYYY"
            )}
          </span>
        );
      },
    },

    {
      title: "Clone",
      width: 100,
      render: (text) => (
        <span
          style={{ cursor: "pointer" }}
          onClick={() => {
            setSelectedRow(text);
            setIsCloneStatus(true);
            switch (text?.rule_type) {
              case "Budget Management":
                setSelectedRow({
                  ...text?.sub_rule_list?.[0],

                  budget_date_range: JSON.parse(
                    text?.sub_rule_list?.[0]?.budget_date_range
                  ),

                  campaign_list: JSON.parse(
                    text?.sub_rule_list?.[0]?.campaign_list
                  ),

                  criteria: JSON.parse(text?.sub_rule_list?.[0]?.criteria),

                  recurrence: JSON.parse(text?.sub_rule_list?.[0]?.recurrence),
                });

                setBudgetManagementView(true);

                break;

              case "Search Term Management":
                setSearchTermManagementView(true);

                break;

              case "Bid Management":
                setBidManagementView(true);

                break;

              case "bid":
                setBidManagementView(true);

                break;

              case "budget":
                setSelectedRow({
                  ...text?.sub_rule_list?.[0],

                  budget_date_range: JSON.parse(
                    text?.sub_rule_list?.[0]?.budget_date_range
                  ),

                  campaign_list: JSON.parse(
                    text?.sub_rule_list?.[0]?.campaign_list
                  ),

                  criteria: JSON.parse(text?.sub_rule_list?.[0]?.criteria),

                  recurrence: JSON.parse(text?.sub_rule_list?.[0]?.recurrence),
                });

                setBudgetManagementView(true);

                break;

              case "search_term":
                setSearchTermManagementView(true);

                break;

              default:
                break;
            }
          }}
        >
          <i className="fas fa-copy text-dark fs-3" />
        </span>
      ),
    },

    {
      title: "Action Log",
      width: 150,
      render: (text) => (
        <span
          style={{ cursor: "pointer" }}
          onClick={() => {
            setSelectedActionLog({
              ...text,
              type_action: "master",
            });
            setActionLogView(true);
          }}
        >
          <i className="fas fa-history text-dark fs-3" />
        </span>
      ),
    },

    {
      title: "Action",
      width: 150,
      fixed: "right",
      render: (text) => (
        <div className="d-flex justify-content-between">
          <button
            onClick={() => {
              setSelectedRow(text);
              switch (text?.rule_type) {
                case "Budget Management":
                  setSelectedRow({
                    ...text?.sub_rule_list?.[0],
                    budget_date_range: JSON.parse(
                      text?.sub_rule_list?.[0]?.budget_date_range
                    ),
                    campaign_list: JSON.parse(
                      text?.sub_rule_list?.[0]?.campaign_list
                    ),
                    criteria: JSON.parse(text?.sub_rule_list?.[0]?.criteria),
                    recurrence: JSON.parse(
                      text?.sub_rule_list?.[0]?.recurrence
                    ),
                  });
                  setOnlyDisplayBudgetView(true);
                  setBudgetManagementView(true);
                  break;
                case "Search Term Management":
                  setSearchTermManagementView(true);
                  break;
                case "Bid Management":
                  setOnlyDisplayBidView(true);
                  setBidManagementView(true);
                  break;
                case "bid":
                  setOnlyDisplayBidView(true);
                  setBidManagementView(true);
                  break;
                case "budget":
                  setOnlyDisplayBudgetView(true);
                  setSelectedRow({
                    ...text?.sub_rule_list?.[0],
                    budget_date_range: JSON.parse(
                      text?.sub_rule_list?.[0]?.budget_date_range
                    ),
                    campaign_list: JSON.parse(
                      text?.sub_rule_list?.[0]?.campaign_list
                    ),
                    criteria: JSON.parse(text?.sub_rule_list?.[0]?.criteria),
                    recurrence: JSON.parse(
                      text?.sub_rule_list?.[0]?.recurrence
                    ),
                  });
                  setBudgetManagementView(true);
                  break;
                case "search_term":
                  setSearchTermManagementView(true);
                  break;
                default:
                  break;
              }
            }}
            className="btn btn-icon btn-bg-light btn-active-color-info btn-sm me-3"
          >
            <i className="ki-outline ki-eye fs-2 text-info" />
          </button>
          <a
            style={{ cursor: "pointer" }}
            onClick={() => {
              setSelectedRow(text);
              setIsUpdateStatus(true);
              switch (text?.rule_type) {
                case "Budget Management":
                  setSelectedRow({
                    ...text?.sub_rule_list?.[0],
                    budget_date_range: JSON.parse(
                      text?.sub_rule_list?.[0]?.budget_date_range
                    ),
                    campaign_list: JSON.parse(
                      text?.sub_rule_list?.[0]?.campaign_list
                    ),
                    criteria: JSON.parse(text?.sub_rule_list?.[0]?.criteria),
                    recurrence: JSON.parse(
                      text?.sub_rule_list?.[0]?.recurrence
                    ),
                  });
                  setBudgetManagementView(true);
                  break;
                case "Search Term Management":
                  setSearchTermManagementView(true);
                  break;
                case "Bid Management":
                  setBidManagementView(true);
                  break;
                case "bid":
                  setBidManagementView(true);
                  break;
                case "budget":
                  setSelectedRow({
                    ...text?.sub_rule_list?.[0],
                    budget_date_range: JSON.parse(
                      text?.sub_rule_list?.[0]?.budget_date_range
                    ),
                    campaign_list: JSON.parse(
                      text?.sub_rule_list?.[0]?.campaign_list
                    ),
                    criteria: JSON.parse(text?.sub_rule_list?.[0]?.criteria),
                    recurrence: JSON.parse(
                      text?.sub_rule_list?.[0]?.recurrence
                    ),
                  });
                  setBudgetManagementView(true);
                  break;
                case "search_term":
                  setSearchTermManagementView(true);
                  break;
                default:
                  break;
              }
            }}
            className="btn btn-icon btn-bg-light btn-active-color-success btn-sm me-3"
          >
            <i className="ki-outline ki-pencil fs-2 text-success" />
          </a>
          <Popconfirm
            title="Delete the Rule"
            description="Are you sure to delete this rule?"
            onConfirm={() => {
              message.destroy();
              message.loading("Loading...", 0);
              if (text?.rule_type === "budget") {
                DeleteRuleAction(text?.id);
              } else {
                DeleteRuleAction(text?.id);
              }
              // setRuleList((prev) =>
              //   prev?.filter((d) => parseInt(d?.id) !== parseInt(text?.id))
              // );
            }}
            okText="Yes"
            cancelText="No"
            placement="left"
          >
            <span className="btn btn-icon btn-bg-light btn-active-color-primary btn-sm">
              <i className="ki-outline ki-trash fs-2 text-danger" />
            </span>
          </Popconfirm>
        </div>
      ),
    },
  ];

  const onPageNo = (e) => {
    set_all_filters({ ...all_filters, page: e });
    setLoading(true);
    const apiObj = {
      ...all_filters,
      page: e,
      "per-page": all_filters?.["per-page"],
    };
    GetRuleManagementList(apiObj);
  };

  const onPerPage = (e) => {
    set_all_filters({ ...all_filters, page: 1, "per-page": e });
    setLoading(true);
    const apiObj = {
      ...all_filters,
      page: 1,
      "per-page": e,
    };
    GetRuleManagementList(apiObj);
  };
  return (
    <>
      <div className="container-fluid" id="kt_content_container">
        <div className="row gy-5 g-xl-5">
          <div className="col-xxl-12">
            <div className="card card-xxl-stretch mb-5 mb-xl-8">
              <div className="card-header border-0">
                <div className="d-flex flex-stack flex-wrap gap-4">
                  <div className="position-relative mr-4">
                    <Input
                      style={{ width: "250px" }}
                      prefix={
                        <i class="ki-outline ki-magnifier text-gray-800 fs-1"></i>
                      }
                      placeholder="Search by Rule name"
                      size="large"
                      value={all_filters?.name}
                      onChange={(e) => {
                        set_all_filters({
                          ...all_filters,
                          name: e.target.value,
                        });
                      }}
                      onPressEnter={(e) => {
                        const apiObj = {
                          ...all_filters,
                          name: e.target.value,
                        };
                        setLoading(true);
                        GetRuleManagementList(apiObj);
                      }}
                    />
                  </div>
                  {/* <div className="position-relative">
                    <select
                      className="form-select fs-7 min-w-150px"
                      data-control="select2"
                      data-placeholder="Select Status"
                      data-allow-clear="true"
                    >
                      <option value />
                      <option value={1}>Active </option>
                      <option value={2}>Disabled</option>
                    </select>
                  </div> */}
                </div>
                <div className="card-toolbar">
                  <Dropdown
                    menu={{
                      items,
                    }}
                    trigger={["click"]}
                  >
                    <span className="btn  fs-7 btn-primary fw-bold">
                      Add New Rule
                    </span>
                  </Dropdown>
                </div>
              </div>

              <div className="card-body py-2 main-box">
                <div className="table-responsive">
                  {loading ? (
                    <NoDataTable columns={columns} type="loading" />
                  ) : ruleList?.length > 0 ? (
                    <EsfTable
                      columns={columns}
                      sticky={{
                        offsetHeader: "10px",
                      }}
                      scroll={{
                        x: "max-content",
                        y: "calc(100vh - 270px)",
                      }}
                      fixed={true}
                      dataSource={ruleList}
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
                  loading={loading || ruleList?.length === 0}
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

        {campaignView && (
          <CampaignModal
            selectedCamp={selectedCamp}
            show={campaignView}
            onHide={() => setCampaignView(false)}
          />
        )}

        {actionLogView && (
          <ActionLogModal
            show={actionLogView}
            selectedActionLog={selectedActionLog}
            onHide={() => {
              setActionLogView(false);
              setSelectedActionLog({});
            }}
          />
        )}

        {bidManagementView && (
          <CreateRuleManagementModal
            visible={bidManagementView}
            dropdownList={dropdownList}
            dropdownLoading={dropdownLoading}
            selectedRow={selectedRow}
            allCampaignList={allCampaignList}
            allCampaignListLoading={allCampaignListLoading}
            isCloneStatus={isCloneStatus}
            isUpdateStatus={isUpdateStatus}
            selectedMarketplace={selectedSalesChannelId}
            onlyDisplayBidView={onlyDisplayBidView}
            handleCancel={() => {
              setSelectedRow({});
              setBidManagementView(false);
              setIsCloneStatus(false);
              setIsUpdateStatus(false);
              setOnlyDisplayBidView(false);
            }}
            SIGN={selectedCurrencySign}
            getList={() => {
              setLoading(true);
              setRuleList([]);
              const Obj = {
                page: all_filters?.page,
                perPage: all_filters?.["per-page"],
                marketplaceId: "ATVPDKIKX0DER",
                ruleName: all_filters?.name,
              };
              GetRuleManagementList(Obj);
            }}
          />
        )}

        {budgetManagementView && (
          <BudgetManagementModal
            show={budgetManagementView}
            onHide={() => {
              setBudgetManagementView(false);
              setSelectedRow({});
              setBidManagementView(false);
              setIsCloneStatus(false);
              setIsUpdateStatus(false);
              setOnlyDisplayBudgetView(false);
            }}
            selectedRow={selectedRow}
            isCloneStatus={isCloneStatus}
            isUpdateStatus={isUpdateStatus}
            selectedMarketplace={selectedSalesChannelId}
            allCampaignList={allCampaignList}
            allCampaignListLoading={allCampaignListLoading}
            dropdownLoading={dropdownLoading}
            dropdownList={dropdownList}
            onlyDisplayBudgetView={onlyDisplayBudgetView}
            getList={() => {
              setLoading(true);
              setRuleList([]);
              const Obj = {
                page: all_filters?.page,
                perPage: all_filters?.["per-page"],
                marketplaceId: "ATVPDKIKX0DER",
                ruleName: all_filters?.name,
              };
              GetRuleManagementList(Obj);
            }}
          />
        )}
      </div>
    </>
  );
};

export default RuleManagement;
