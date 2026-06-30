import {
  Checkbox,
  DatePicker,
  Input,
  Radio,
  Select,
  TimePicker,
  message,
} from "antd";
import dayjs from "dayjs";
import moment from "moment";
import React, { useEffect, useState } from "react";
import { Modal } from "react-bootstrap";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../config";

const budget_date_range = {
  recommended_events: {
    date_range_type: "recommended_events",
    event_id: null,
    event_name: null,
    start_date: null,
    end_date: null,
  },
  custom_date_range: {
    date_range_type: "custom_date_range",
    start_date: dayjs().format("YYYY-MM-DD"),
    end_date: null,
  },
};
const recurrenceType = {
  day_type: {
    every_days_count: 1,
    time: ["12:00"],
  },
  week_type: [
    {
      day_name: "monday",
      time: ["12:00"],
    },
  ],
  // month_type: [
  //   {
  //     date_number: 1,
  //     time: [dayjs("10:25", "HH:mm").format("HH:mm")],
  //   },
  // ],
};
export default function (props) {
  const {
    show,
    onHide,
    selectedMarketplace,
    allCampaignListLoading,
    allCampaignList,
    dropdownLoading,
    dropdownList,
    selectedRow,
    isCloneStatus,
    isUpdateStatus,
    getList,
    onlyDisplayBudgetView,
  } = props;

  const [eventLoading, setEventLoading] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [eventList, setEventList] = useState([]);
  // const [increaseByType, setIncreaseByType] = useState("amount");

  const [data, setData] = useState({
    marketplace_id: selectedMarketplace || "ATVPDKIKX0DER",
    rule_type: "budget",
    rule_status: "ACTIVE",
    campaign_list: [],
    rule_name: null,

    // type: 1,
    budget_rule_type: "SCHEDULE",
    budget_date_range: budget_date_range?.custom_date_range,
    increase_by_percentage: null,
    recurrence: {
      type: "day",
      day_type: {
        every_days_count: 1,
        time: ["12:00"],
      },
    },
  });

  useEffect(() => {
    if (Object?.keys(selectedRow)?.length !== 0) {
      console.log(selectedRow, "-selectedRow Budget");
      const { updated_at, created_at, ...rest } = selectedRow;

      setData({
        ...rest,
        marketplace_id: rest?.marketplace_id,
        rule_name: rest?.rule_name + (isCloneStatus ? " - clone" : ""),
        rule_type: rest?.rule_type,
        rule_status: rest?.rule_status,
        campaign_list: rest?.campaign_list,
      });

      message.destroy();
      message.loading("Loading...", 0);
      setEventLoading(true);
      getRecommendedEventsAction({
        marketplace_id: selectedMarketplace || "ATVPDKIKX0DER",
        campaign_id: Object?.keys(selectedRow?.campaign_list?.[0])?.[0],
      });
    }
  }, [selectedRow, isCloneStatus, isUpdateStatus]);

  const getRecommendedEventsAction = async (data) => {
    const response = await MakeApiCall(
      `rule-management/budget/get-recommended-events`,
      `POST`,
      data,
      true
    );
    if (response?.status) {
      message.destroy();
      setEventList(
        Array.isArray(response?.data)
          ? response.data
          : ((response?.data as any)?.data ?? (response?.data as any)?.records ?? []),
      );
      DisplayNotification("success", "Success", response?.message);
      setEventLoading(false);
    } else {
      setEventLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const CreateRuleAction = async (data, id) => {
    setIsLoading(true);

    const method = id ? "put" : "post";
    const path = id
      ? `rule-management/update-rule/${id}`
      : `rule-management/create-rule`;
    const response = await MakeApiCall(path, method, data, true);

    if (response?.status) {
      setIsLoading(false);
      message.destroy();
      DisplayNotification("success", "Success", response?.message);
      getList();
      onHide();
    } else {
      message.destroy();
      setIsLoading(false);
      if (Object.keys(response?.error || {})?.length > 0) {
        if (typeof Object.values(response?.error)?.[0]?.[0] === "string") {
          message.error(`${Object.values(response?.error)?.[0] || ""}`);
        } else {
          message.error(
            `Sub rule - ${
              Object?.values(Object.values(response?.error)?.[0])?.[0]?.[0] ||
              ""
            }`
          );
        }
      } else {
        DisplayNotification("error", "Error", response?.message);
      }
    }
  };

  return (
    <>
      <Modal
        show={show}
        onHide={() => {
          onHide();
        }}
        size="lg"
        centered
        backdrop="static"
      >
        <Modal.Header closeButton>
          <Modal.Title>Budget Management</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <>
            <div style={{ height: "745px", overflowY: "scroll" }}>
              <div className="row mb-4 mb-5 px-0 mx-0">
                <div className="col-md-6">
                  <div className="position-relative mr-4">
                    <label className="fw-bolder mb-1 text-primary">
                      Rule Name
                    </label>
                    <Input
                      placeholder="Enter Rule Name"
                      onChange={(e) =>
                        setData({
                          ...data,
                          rule_name: e.target.value,
                        })
                      }
                      value={data?.rule_name}
                      className="fs-7"
                      size="large"
                    />
                  </div>
                </div>
                <div className="col-md-6">
                  <div className="position-relative mr-4">
                    <label className="fw-bolder mb-1  text-primary">
                      Campaigns
                    </label>
                    <Select
                      getPopupContainer={(triggerNode) =>
                        triggerNode.parentNode
                      }
                      loading={allCampaignListLoading}
                      filterOption={(input, option) =>
                        (option?.label ?? "")
                          .toLowerCase()
                          .includes(input.toLowerCase())
                      }
                      value={
                        data?.campaign_list &&
                        data?.campaign_list?.map((d) => Object.keys(d)?.[0])
                      }
                      onChange={(e, _) => {
                        const newArray = [];

                        _.forEach((item) => {
                          newArray.push({
                            [item.value]: item.label,
                          });
                        });
                        const selectedList = newArray;

                        if (_?.length > 0) {
                          message.destroy();
                          message.loading("Loading...", 0);
                          setEventLoading(true);
                          setEventList([]);
                          console.log(
                            Object.keys(
                              selectedList?.[selectedList?.length - 1] || {}
                            )?.[0],
                            "Campaign Search"
                          );
                          getRecommendedEventsAction({
                            marketplace_id:
                              selectedMarketplace || "ATVPDKIKX0DER",
                            campaign_id: Object.keys(
                              selectedList?.[selectedList?.length - 1] || {}
                            )?.[0],
                          });
                        } else {
                          setEventList([]);
                        }
                        setData({
                          ...data,
                          campaign_list: newArray,
                          budget_date_range: {
                            ...data?.budget_date_range,
                            date_range_type: "recommended_events",
                            event_id: null,
                            event_name: null,
                          },
                        });
                      }}
                      mode="multiple"
                      maxTagCount="responsive"
                      options={allCampaignList?.map((d) => {
                        return {
                          label: d?.campaign_name?.replace("Vendo |", ""),
                          value: d?.campaign_id,
                        };
                      })}
                      placeholder="Select CampaignList"
                      style={{ width: "100%" }}
                      size="large"
                    />
                  </div>
                </div>
              </div>
              <div className="separator separator-dashed my-4" />
              <div className="row mb-4 mb-5 px-0 mx-0">
                <div className="col-12">
                  <div className="position-relative mr-4">
                    <label className="fw-bolder mb-1 text-primary">Type</label>
                    <Radio.Group
                      onChange={(e) => {
                        if (e.target.value === "PERFORMANCE") {
                          return setData({
                            ...data,
                            budget_rule_type: e.target.value,
                            criteria: [
                              {
                                attribute: null,
                                operator: null,
                                value: null,
                              },
                            ],
                          });
                        }
                        const data_ = { ...data };
                        delete data_?.criteria;
                        setData({
                          ...data_,
                          budget_rule_type: e.target.value,
                        });
                      }}
                      value={data?.budget_rule_type}
                    >
                      <Radio value="SCHEDULE">
                        <div className="form-check-label ms-4">
                          <div className="fw-bolder fs-6 text-dark">
                            Schedule
                          </div>
                          <div className="text-muted">
                            Increases your budget during high-traffic times or
                            specific date ranges
                          </div>
                        </div>
                      </Radio>
                      <Radio value="PERFORMANCE">
                        <div className="form-check-label ms-4">
                          <div className="fw-bolder fs-6 text-dark">
                            Performance
                          </div>
                          <div className="text-muted">
                            Increases your budget for return on ad spend (ROAS),
                            advertising cost of sale(ACOS), click-through
                            rate(CTR), or conversion rate(CVR)
                          </div>
                        </div>
                      </Radio>
                    </Radio.Group>
                  </div>
                </div>
              </div>
              <div className="separator separator-dashed my-4" />
              <div className="row mb-4 mb-5 px-0 mx-0">
                <div className="col-12">
                  <div className="position-relative mr-4">
                    <label className="fw-bolder text-primary mb-2">
                      Date Range
                    </label>
                    <div className="fw-bolder fs-6 text-dark ">
                      Recommended events
                    </div>
                    <div className="text-muted mb-1">
                      Similar campaigns increase their budget for these events.
                    </div>
                    <Select
                      getPopupContainer={(triggerNode) =>
                        triggerNode.parentNode
                      }
                      size="large"
                      onClick={(e) => e.preventDefault()}
                      options={eventList?.map((d) => {
                        return {
                          label: d?.event_label,
                          value: d?.event_id,
                          ...d,
                        };
                      })}
                      style={{ width: "100%" }}
                      value={data?.budget_date_range?.event_id}
                      onChange={(e, d) => {
                        setData({
                          ...data,
                          budget_date_range: {
                            date_range_type: "recommended_events",
                            end_date: d?.end_date,
                            event_id: d?.event_id,
                            event_name: d?.event_name,
                            start_date: d?.start_date,
                          },
                        });
                      }}
                      placeholder="Select Event"
                      disabled={eventLoading}
                      loading={eventLoading}
                    />
                  </div>
                </div>
              </div>
              <div className="row mt-5 px-0 mx-0">
                <div className="col-6 d-grid">
                  <label className="fw-bolder mb-1">Start Date</label>

                  <DatePicker
                    allowClear={false}
                    disabledDate={(current) => {
                      return current && current < moment().startOf("day");
                    }}
                    getPopupContainer={(triggerNode) => triggerNode.parentNode}
                    onChange={(e) => {
                      setData({
                        ...data,
                        budget_date_range: {
                          ...data?.budget_date_range,
                          date_range_type: "custom_date_range",
                          start_date: e ? dayjs(e).format("YYYY-MM-DD") : null,
                        },
                      });
                    }}
                    value={
                      data?.budget_date_range?.start_date
                        ? dayjs(
                            data?.budget_date_range?.start_date,
                            "YYYY-MM-DD"
                          )
                        : null
                    }
                    size="large"
                  />
                </div>
                <div className="col-6 d-grid">
                  <label className="fw-bolder mb-1">End Date</label>
                  <DatePicker
                    allowClear
                    disabledDate={(current) => {
                      return current && current < moment().startOf("day");
                    }}
                    getPopupContainer={(triggerNode) => triggerNode.parentNode}
                    onChange={(e) => {
                      setData({
                        ...data,
                        budget_date_range: {
                          ...data?.budget_date_range,
                          date_range_type: "custom_date_range",
                          end_date: e ? dayjs(e).format("YYYY-MM-DD") : null,
                        },
                      });
                    }}
                    value={
                      data?.budget_date_range?.end_date
                        ? dayjs(data?.budget_date_range?.end_date, "YYYY-MM-DD")
                        : null
                    }
                    size="large"
                  />
                </div>
              </div>
              <div className="separator separator-dashed my-4" />
              <div className="row  px-0 mx-0 align-items-left ">
                <div className="col-12 mb-5">
                  <div className="position-relative mr-4 mb-3">
                    <label className="fw-bolder  text-primary">
                      Recurrence
                    </label>
                  </div>

                  <Radio.Group
                    onChange={(e) => {
                      setData((prevData) => ({
                        ...prevData,
                        recurrence: {
                          type: e.target.value,
                          [`${e.target.value}_type`]:
                            recurrenceType[`${e.target.value}_type`],
                        },
                      }));
                    }}
                    className="mb-1"
                    value={data?.recurrence?.type || null}
                  >
                    <Radio value={"day"}>
                      <span className="fw-bolder">Daily</span>
                    </Radio>
                    <Radio value={"week"}>
                      <span className="fw-bolder">Weekly</span>
                    </Radio>
                  </Radio.Group>
                </div>{" "}
              </div>
              <div className="row px-0 mx-0 mb-5 align-items-center">
                <div className="col-2">
                  {data?.recurrence?.type === "week" ? (
                    <TimePicker
                      style={{
                        width: "100%",
                      }}
                      size="large"
                      className="me-4"
                      allowClear={false}
                      value={dayjs(
                        data?.recurrence?.week_type?.[0]?.time?.[0],
                        "HH:mm"
                      )}
                      on
                      getPopupContainer={(triggerNode) =>
                        triggerNode.parentNode
                      }
                      format={"HH:mm"}
                      onChange={(e) => {
                        setData({
                          ...data,
                          recurrence: {
                            ...data?.recurrence,
                            week_type: data?.recurrence?.week_type?.map(
                              (d) => ({
                                ...d,
                                time: [dayjs(e).format("HH:mm")],
                              })
                            ),
                          },
                        });
                      }}
                    />
                  ) : (
                    <TimePicker
                      style={{
                        width: "100%",
                      }}
                      className="me-4"
                      size="large"
                      allowClear={false}
                      value={dayjs(
                        data?.recurrence?.day_type?.time?.[0],
                        "HH:mm"
                      )}
                      on
                      getPopupContainer={(triggerNode) =>
                        triggerNode.parentNode
                      }
                      format={"HH:mm"}
                      onChange={(e) => {
                        setData({
                          ...data,
                          recurrence: {
                            ...data?.recurrence,
                            day_type: {
                              ...data?.recurrence?.day_type,
                              time: [dayjs(e).format("HH:mm")],
                            },
                          },
                        });
                      }}
                    />
                  )}
                </div>
                <div className="col-10">
                  {data?.recurrence?.type === "week" && (
                    <div className="row px-0 mx-0">
                      <Checkbox.Group
                        onChange={(e) => {
                          console.log(e, "-e");
                          setData({
                            ...data,
                            recurrence: {
                              ...data?.recurrence,
                              type: "week",
                              week_type: e?.map((r) => ({
                                day_name: r,
                                time: ["12:00"],
                              })),
                            },
                          });
                        }}
                        value={data?.recurrence?.week_type?.map(
                          (d) => d?.day_name
                        )}
                      >
                        {[
                          { label: "SUN", value: "sunday" },
                          { label: "MON", value: "monday" },
                          { label: "TUE", value: "tuesday" },
                          {
                            label: "WED",
                            value: "wednesday",
                          },
                          {
                            label: "THU",
                            value: "thursday",
                          },
                          { label: "FRI", value: "friday" },
                          {
                            label: "SAT",
                            value: "saturday",
                          },
                        ]?.map((d, i) => (
                          <Checkbox key={i} value={d?.value}>
                            <label>{d?.label}</label>
                          </Checkbox>
                        ))}
                      </Checkbox.Group>
                    </div>
                  )}
                </div>
              </div>
              <div className="separator separator-dashed my-4" />
              {data?.budget_rule_type === "PERFORMANCE" && (
                <>
                  <div className="row mb-5  px-0 mx-0 align-items-center">
                    <div className="col-12 ">
                      <label className="fw-bolder mb-3 text-primary">
                        Performance Metric
                      </label>
                    </div>
                    {data?.criteria?.map((d, i) => {
                      return (
                        <div className="col-12 mb-2">
                          <div className="d-flex flex-wrap gap-3">
                            <Select
                              style={{ width: "150px" }}
                              allowClear
                              placeholder="Select Attributes"
                              value={d?.attribute}
                              getPopupContainer={(triggerNode) =>
                                triggerNode.parentNode
                              }
                              loading={dropdownLoading}
                              onChange={(e) => {
                                setData((prevData) => ({
                                  ...prevData,
                                  criteria: prevData?.criteria?.map((c, ci) =>
                                    i === ci
                                      ? {
                                          ...c,
                                          attribute: e,
                                        }
                                      : { ...c }
                                  ),
                                }));
                                // const updatedCriteria = [...data.criteria]; // Create a copy of the criteria array
                                // updatedCriteria[0].attribute = e; // Update the attribute
                                // setData((prevData) => ({
                                //   ...prevData,
                                //   criteria: updatedCriteria, // Update the criteria array in the copied data
                                // }));
                              }}
                              options={Object.entries(
                                dropdownList?.budget_rule_attributes_dd_data ||
                                  {}
                              )?.map((d) => {
                                return { label: d?.[1], value: d?.[0] };
                              })}
                              size="large"
                            />
                            <Select
                              style={{ width: "150px" }}
                              allowClear
                              getPopupContainer={(triggerNode) =>
                                triggerNode.parentNode
                              }
                              placeholder="Select Operators"
                              value={d?.operator}
                              onChange={(e) => {
                                setData((prevData) => ({
                                  ...prevData,
                                  criteria: prevData?.criteria?.map((c, ci) =>
                                    i === ci
                                      ? {
                                          ...c,
                                          operator: e,
                                        }
                                      : { ...c }
                                  ),
                                }));

                                // const updatedCriteria = [...data.criteria]; // Create a copy of the criteria array
                                // updatedCriteria[0].operator = e; // Update the attribute

                                // setData((prevData) => ({
                                //   ...prevData,
                                //   criteria: updatedCriteria, // Update the criteria array in the copied data
                                // }));
                              }}
                              options={Object.entries(
                                dropdownList?.budget_rule_operators_dd_data ||
                                  {}
                              )?.map((d) => {
                                return { label: d?.[1], value: d?.[0] };
                              })}
                              size="large"
                            />
                            <div className="w-150px">
                              <Input
                                placeholder="Daily Budget"
                                value={d?.value}
                                onChange={(e) => {
                                  setData((prevData) => ({
                                    ...prevData,
                                    criteria: prevData?.criteria?.map((c, ci) =>
                                      i === ci
                                        ? {
                                            ...c,
                                            value: e.target.value,
                                          }
                                        : { ...c }
                                    ),
                                  }));
                                  //   const updatedCriteria = [...data.criteria]; // Create a copy of the criteria array
                                  //   updatedCriteria[0].value = e.target.value; // Update the attribute

                                  //   setData((prevData) => ({
                                  //     ...prevData,
                                  //     criteria: updatedCriteria, // Update the criteria array in the copied data
                                  //   }));
                                }}
                                suffix="%"
                                size="large"
                              />
                            </div>
                            {data?.criteria?.length < 10 && (
                              <span
                                onClick={() => {
                                  setData({
                                    ...data,
                                    criteria: [
                                      ...data?.criteria,
                                      {
                                        attribute: null,
                                        operator: null,
                                        value: null,
                                      },
                                    ],
                                  });
                                }}
                                className="btn btn-light-primary btn-sm btn-icon me-3"
                              >
                                <i className="fa fa-plus" />
                              </span>
                            )}
                            {data?.criteria?.length > 1 && (
                              <span
                                href
                                className="btn btn-light-info btn-sm btn-icon"
                                onClick={() => {
                                  if (
                                    Object?.keys(selectedRow)?.length !== 0 &&
                                    isUpdateStatus
                                  ) {
                                    message.destroy();
                                    return message.warning("Not allow");
                                  }
                                  setData({
                                    ...data,
                                    criteria: data?.criteria?.filter(
                                      (d, o) => o !== i
                                    ),
                                  });
                                }}
                              >
                                <i className="fa fa-minus" />
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="separator separator-dashed my-4" />
                </>
              )}
              <div className="row mb-1 px-0 mx-0 align-items-center">
                {" "}
                <div className="col-md-3 ">
                  <label className="fw-bolder text-primary mb-1">
                    Increase{" "}
                    {/* <small style={{ color: "red", marginLeft: 2 }}>*</small> */}
                  </label>
                </div>
                <div className="col-md-9 ">
                  <div className="row px-0 mx-0 align-items-center">
                    <div className="col-md-5 ">
                      <Input
                        value={data?.increase_by_percentage || ""}
                        style={{ minWidth: "100px" }}
                        onChange={(e) => {
                          const inputValue = e.target.value;
                          const numbersOnly = inputValue.replace(/[^0-9]/g, ""); // Extracts only numeric values

                          // Handle negative values: If the input is a negative number, set the state to an empty string
                          const positiveNumbersOnly = numbersOnly.startsWith(
                            "-"
                          )
                            ? ""
                            : numbersOnly;

                          setData({
                            ...data,
                            increase_by_percentage: positiveNumbersOnly,
                          });
                        }}
                        size="large"
                        onKeyPress={(e) => {
                          const charCode = e.which ? e.which : e.keyCode;
                          if (
                            charCode !== 8 &&
                            charCode !== 0 &&
                            (charCode < 48 || charCode > 57)
                          ) {
                            e.preventDefault();
                          }
                        }}
                        addonAfter={
                          <>
                            %
                            {/* <Select
                              getPopupContainer={(triggerNode) =>
                                triggerNode.parentNode
                              }
                              className="w-100px"
                              defaultValue="%"
                              onChange={(e) => {
                                setIncreaseByType(e);
                              }}
                              value={increaseByType}
                            >
                              <Select.Option value="percent">%</Select.Option>
                              <Select.Option value="amount">
                                Amount
                              </Select.Option>
                            </Select> */}
                          </>
                        }
                        placeholder="Daily Budget"
                      />
                    </div>
                    {/* <div className="col-md-6 ">
                  A {SIGN}250.00 daily budget will be {SIGN}395.00 for this rule
                </div> */}
                  </div>
                </div>
              </div>
              {data?.budget_date_range?.date_range_type !==
                "custom_date_range" && (
                <div className="row px-0 mx-0">
                  <div className="col-md-5 offset-md-3">
                    Recommended:{" "}
                    <span className="text-primary">
                      +
                      {eventList?.filter(
                        (d) => d?.event_id === data?.budget_date_range?.event_id
                      )?.[0]?.suggested_budget_increase_percent || 0}
                      %
                    </span>
                  </div>
                </div>
              )}
            </div>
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
            {!onlyDisplayBudgetView && (
              <button
                disabled={isLoading}
                className="btn btn-primary"
                onClick={() => {
                  if (
                    isCloneStatus ||
                    Object?.keys(selectedRow)?.length === 0
                  ) {
                    CreateRuleAction(data);
                  } else {
                    CreateRuleAction(data, selectedRow?.id);
                  }
                }}
              >
                Save
              </button>
            )}
          </div>
        </Modal.Footer>
      </Modal>
    </>
  );
}
