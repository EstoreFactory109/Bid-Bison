import {
  Badge,
  Button,
  Col,
  Divider,
  Flex,
  Modal,
  Popover,
  Row,
  Table,
  Tag,
  Typography,
} from "antd";
import React, { useEffect } from "react";
import { Icon } from "@iconify/react/dist/iconify.js";
import EsfTable from "../../../../component/esf-table";
import { ViewRuleWrapper } from "../style";
import dayjs from "dayjs";
const { Title, Text } = Typography;

export default function (props) {
  const { show, onHide, data } = props;
  let primaryColor = "#E5484D";

  const columns = [
    {
      title: "",
      dataIndex: "conditionType",
      key: "conditionType",
      width: 80,
      render: (text, record, index) => (
        <Text strong>{index === 0 ? "If" : "And If"}</Text>
      ),
    },
    {
      title: "Attribute",
      dataIndex: "attribute",
      key: "attribute",
    },
    {
      title: "Measurement Type",
      dataIndex: "measurement_type",
      key: "measurement_type",
      render: (text) => {
        return (
          <Text style={{ textTransform: "capitalize" }}>
            {text?.replaceAll("_", " ")?.toLowerCase()}
          </Text>
        );
      },
    },
    {
      title: "Operator",
      dataIndex: "operator",
      key: "operator",
      width: 100,
    },
    {
      title: "Value",
      dataIndex: "value",
      key: "value",
    },
  ];

  const actionColumns = [
    {
      title: "ACTION NAME",
      dataIndex: "actionName",
      key: "actionName",
      render: (text) => (
        <Text style={{ textTransform: "capitalize" }}>
          {text?.replaceAll("_", " ")?.toLowerCase()}
        </Text>
      ),
    },
    {
      title: "VALUE",
      dataIndex: "value",
      key: "value",
      render: (text) => <Text>{text}</Text>,
    },
    {
      title: "MIN",
      dataIndex: "min",
      key: "min",
      render: (text) => <Text>{text}</Text>,
    },
    {
      title: "MAX",
      dataIndex: "max",
      key: "max",
      render: (text) => <Text>{text}</Text>,
    },
  ];

  const criteriaColumns = [
    {
      title: "",
      dataIndex: "condition_name",
      key: "condition_name",
      render: (text) => <Text>{text}</Text>,
    },
    {
      title: "ATTRIBUTE",
      dataIndex: "attribute",
      key: "attribute",
      render: (text) => <Text>{text}</Text>,
    },
    {
      title: "MEASUREMENT TYPE",
      dataIndex: "measurement_type",
      key: "measurement_type",
      render: (text) => (
        <Text style={{ textTransform: "capitalize" }}>
          {text?.replaceAll("_", " ")?.toLowerCase()}
        </Text>
      ),
    },
    {
      title: "OPERATOR",
      dataIndex: "operator",
      key: "operator",
      render: (text) => <Text>{text}</Text>,
    },
    {
      title: "VALUE",
      dataIndex: "value",
      key: "value",
      render: (text) => <Text>{text}</Text>,
    },
  ];

  return (
    <>
      <Modal
        title={<Title level={4}>View Rule</Title>}
        open={show}
        onCancel={onHide}
        width={900}
        footer={
          <Button onClick={onHide} type="primary" danger>
            Cancel
          </Button>
        }
        centered
        maskClosable={false}
      >
        <ViewRuleWrapper
          style={{ height: "700px", overflow: "auto" }}
          className="px-3"
        >
          <Row
            style={{
              backgroundColor: "#161616",
              borderRadius: "8px",
              border: "1px solid #121212",
            }}
            className="p-4"
          >
            <Col span={24}>
              <Flex align="center" justify="start">
                <Title className="my-0" style={{ fontSize: "18px" }}>
                  {data?.name}
                </Title>

                <Tag
                  className="ms-2 py-2"
                  color={data?.rule_status === "ACTIVE" ? "success" : "error"}
                  style={{ textTransform: "capitalize", fontSize: "15px" }}
                  bordered={false}
                >
                  {data?.rule_status?.toLowerCase()}
                </Tag>
              </Flex>
            </Col>

            <Col span={24} className="mt-3">
              <Flex className="">
                <Flex style={{ width: "250px" }}>
                  <Text style={{ fontSize: "15px", color: "#797979" }}>
                    Rule Type
                  </Text>
                </Flex>
                <Text
                  strong
                  style={{
                    fontSize: "15px",
                    textTransform: "capitalize",
                    color: "#a1a1a1",
                  }}
                >
                  {data?.rule_type?.replaceAll("_", " ") || "-"}
                </Text>
              </Flex>

              <Divider className="my-2" />
              <Flex className="" align="center">
                <Flex style={{ width: "250px" }}>
                  <Text style={{ fontSize: "15px", color: "#797979" }}>
                    Campaign Type{Array.isArray(data?.ad_type_variants) && data.ad_type_variants.length > 1 ? "s" : ""}
                  </Text>
                </Flex>
                <Flex wrap="wrap" gap={6}>
                  {Array.isArray(data?.ad_type_variants) && data.ad_type_variants.length > 0 ? (
                    data.ad_type_variants.map((v) => (
                      <Tag
                        key={v?.advertising_type}
                        color={
                          v?.advertising_type === "SPONSORED_PRODUCTS"
                            ? "gold"
                            : v?.advertising_type === "SPONSORED_DISPLAY"
                            ? "green"
                            : v?.advertising_type === "SPONSORED_BRANDS"
                            ? "geekblue"
                            : "purple"
                        }
                        bordered={false}
                      >
                        {v?.advertising_type?.replaceAll("_", " ")} ({v?.campaign_count ?? 0} campaign
                        {v?.campaign_count === 1 ? "" : "s"})
                      </Tag>
                    ))
                  ) : (
                    <Text strong style={{ fontSize: "15px", color: "#a1a1a1" }}>
                      {(() => {
                        // A stock rule stores Sponsored Products but acts on both SP
                        // and SD ads for the product, so saying only "Sponsored
                        // Products" here would understate what it does.
                        const isStockRule = (data?.sub_rule_list || []).some(
                          (d) => d?.rule_type === "products"
                        );
                        if (isStockRule) {
                          return "Sponsored Products + Sponsored Display";
                        }
                        try {
                          return (
                            JSON.parse(data?.description || "{}")?.ad_type?.replaceAll("_", " ") ||
                            "Sponsored Products"
                          );
                        } catch {
                          return "Sponsored Products";
                        }
                      })()}
                    </Text>
                  )}
                </Flex>
              </Flex>

              <Divider className="my-2" />
              <Flex className="">
                <Flex style={{ width: "250px" }}>
                  <Text style={{ fontSize: "15px", color: "#797979" }}>
                    Rule Mode
                  </Text>
                </Flex>
                <Text
                  strong
                  style={{
                    fontSize: "15px",
                    textTransform: "capitalize",
                    color: "#a1a1a1",
                  }}
                >
                  {data?.rule_mode === "auto-run" ? "Auto Run" : data?.rule_mode || "-"}
                </Text>
              </Flex>

              <Divider className="my-2" />
              <Flex className="">
                <Flex style={{ width: "250px" }}>
                  <Text style={{ fontSize: "15px", color: "#797979" }}>
                    Marketplace
                  </Text>
                </Flex>
                <Text
                  strong
                  style={{
                    fontSize: "15px",
                    color: "#a1a1a1",
                  }}
                >
                  {Array.isArray(data?.ad_type_variants)
                    ? "All marketplaces (agency broadcast rule)"
                    : data?.marketplace_name || "-"}
                </Text>
              </Flex>

              <Divider className="my-2" />
              <Flex className="">
                <Flex style={{ width: "250px" }}>
                  <Text style={{ fontSize: "15px", color: "#797979" }}>
                    Schedule Type
                  </Text>
                </Flex>
                <Text
                  strong
                  style={{
                    fontSize: "15px",
                    textTransform: "capitalize",
                    color: "#a1a1a1",
                  }}
                >
                  {data?.schedule_type === "custom_schedule"
                    ? "On a Custom Schedule"
                    : data?.schedule_type}
                </Text>
              </Flex>

              {/* Last / next run, straight from the columns the workers now stamp.
                  The schedule above used to be a stored preference that nothing
                  acted on; these two dates are what let a seller confirm it is
                  really being followed. */}
              <Divider className="my-2" />
              <Flex className="">
                <Flex style={{ width: "250px" }}>
                  <Text style={{ fontSize: "15px", color: "#797979" }}>
                    Last Run
                  </Text>
                </Flex>
                <Text strong style={{ fontSize: "15px", color: "#a1a1a1" }}>
                  {/* last_run_at is stamped by every run; previous_execution_time only
                      by the scheduled sweep, so a manual-mode rule showed "Not run yet"
                      however often it had been run. Falling back to the old field keeps
                      rules that ran before this column existed from losing their date. */}
                  {data?.last_run_at || data?.previous_execution_time
                    ? dayjs(
                        Number(data.last_run_at || data.previous_execution_time) * 1000
                      ).format("MMM DD, YYYY")
                    : "Not run yet"}
                </Text>
              </Flex>

              <Divider className="my-2" />
              <Flex className="">
                <Flex style={{ width: "250px" }}>
                  <Text style={{ fontSize: "15px", color: "#797979" }}>
                    Next Run
                  </Text>
                </Flex>
                <Text strong style={{ fontSize: "15px", color: "#a1a1a1" }}>
                  {data?.rule_mode === "manual"
                    ? "On demand only"
                    : data?.next_execution_time
                    ? dayjs(Number(data.next_execution_time) * 1000).format(
                        "MMM DD, YYYY"
                      )
                    : "Next daily check"}
                </Text>
              </Flex>

              {data?.schedule_type !== "daily" && (
                <>
                  <Divider className="my-2" />
                  <Flex className="">
                    <Flex style={{ width: "250px" }}>
                      <Text style={{ fontSize: "15px", color: "#797979" }}>
                        Schedule Day
                      </Text>
                    </Flex>
                    <Text strong style={{ fontSize: "15px", color: "#a1a1a1" }}>
                      {data?.schedule_day}
                    </Text>
                  </Flex>
                </>
              )}

              {data?.schedule_type !== "daily" && (
                <>
                  <Divider className="my-2" />
                  <Flex className="">
                    <Flex style={{ width: "250px" }}>
                      <Text style={{ fontSize: "15px", color: "#797979" }}>
                        Schedule Week Days
                      </Text>
                    </Flex>

                    <Text
                      strong
                      style={{
                        textTransform: "capitalize",
                        fontSize: "15px",
                        color: "#a1a1a1",
                      }}
                    >
                      {data?.schedule_week_days?.map((d) => {
                        return d + ", ";
                      })}
                    </Text>
                  </Flex>
                </>
              )}

              {data?.schedule_time && (
                <>
                  <Divider className="my-2" />
                  <Flex className="">
                    <Text
                      style={{
                        fontSize: "15px",
                        color: "#797979",
                      }}
                    >
                      Schedule Time
                    </Text>
                    <Text
                      strong
                      style={{
                        fontSize: "15px",
                        color: "#a1a1a1",
                      }}
                    >
                      {data?.schedule_time}
                    </Text>
                  </Flex>
                </>
              )}
            </Col>
          </Row>
          <Divider className="mt-5 mb-3" />
          <Row className="mb-3">
            <Col span={24}>
              <Text style={{ fontSize: "20px", fontWeight: "600" }}>
                Sub Rule
              </Text>
            </Col>
          </Row>
          {data?.sub_rule_list?.map((d, i) => {
            // Backend already parses JSON fields via parseSubRule — don't double-parse
            const timePeriods = typeof d?.time_periods === 'string'
              ? (() => { try { return JSON.parse(d.time_periods); } catch { return {}; } })()
              : (d?.time_periods ?? {});
            const timePeriodType = timePeriods?.type;
            return (
              <Row
                style={{
                  backgroundColor: "var(--color-surface)",
                  borderRadius: "8px",
                  border: "1px solid var(--color-border)",
                }}
                className="p-4 my-4"
              >
                <Col span={24}>
                  <Flex align="center" justify="space-between">
                    <Flex align="center">
                      <Text style={{ fontSize: "16px" }}> {d?.rule_name}</Text>
                      <Tag
                        color="blue"
                        bordered={false}
                        className="ms-2 py-1"
                        style={{ fontSize: "14px" }}
                      >
                        {d?.rule_type}
                      </Tag>
                      <Text
                        style={{
                          color: "#838383",
                          textTransform: "capitalize",
                        }}
                        className="ms-2"
                      >
                        Time Period:
                        {/* A stock rule has no period picker — its window is the
                            fixed 14 days the sales average is taken over. Without
                            this it rendered an empty label. */}
                        {d?.rule_type === "products"
                          ? " last 14 days (stock cover)"
                          : timePeriodType === "date_range"
                          ? dayjs(timePeriods?.start_date)?.format(
                              "MMM DD, YYYY"
                            ) +
                            " To " +
                            dayjs(timePeriods?.end_date)?.format("MMM DD, YYYY")
                          : timePeriodType === "lookback_period"
                          ? `Days - ${timePeriods?.days} & Delay Days - ${timePeriods?.delay_days}`
                          : timePeriodType?.replaceAll("_", " ")?.toLowerCase()}
                      </Text>
                    </Flex>
                    <Flex>
                      <Tag
                        color={primaryColor}
                        className="py-1"
                        style={{ fontSize: "14px" }}
                      >
                        Sub Rule {i + 1}
                      </Tag>
                    </Flex>
                  </Flex>
                </Col>
                <Col
                  span={24}
                  className="px-5"
                  style={{
                    marginTop: "10px",
                    // background: "#fff",
                    borderRadius: "8px",
                  }}
                >
                  <Row>
                    <Col span={24} className="mt-3">
                      <Text
                        style={{
                          fontSize: "16px",
                          color: primaryColor,
                          fontWeight: 600,
                        }}
                      >
                        CRITERIA
                      </Text>
                    </Col>
                    <Col span={24} className="mb-2 mt-2">
                      <Table
                        columns={criteriaColumns}
                        dataSource={(Array.isArray(d?.criteria)
                          ? d.criteria
                          : (() => { try { return JSON.parse(d?.criteria); } catch { return []; } })()
                        )?.map((c, i) => ({
                          ...c,
                          condition_name: i === 0 ? "If" : "And If",
                        }))}
                        pagination={false}
                      />
                    </Col>
                  </Row>
                  {d?.rule_type === "products" && (
                    <Row>
                      <Col span={24} className="mt-3">
                        <Text
                          style={{
                            fontSize: "16px",
                            color: primaryColor,
                            fontWeight: 600,
                          }}
                        >
                          PRODUCTS
                        </Text>
                      </Col>
                      <Col span={24} className="mb-2 mt-2">
                        {(() => {
                          // The resume level lives in negative_criteria — the
                          // condition that reverses the rule's action.
                          const resume = (Array.isArray(d?.negative_criteria)
                            ? d.negative_criteria
                            : (() => {
                                try { return JSON.parse(d?.negative_criteria) || []; }
                                catch { return []; }
                              })()
                          ).find((c) => c?.attribute === "days_of_stock");
                          return (
                            <Text style={{ color: "#838383" }}>
                              {resume?.value
                                ? `Re-enable at ${resume.value} days of stock or more`
                                : "Re-enable as soon as stock clears the pause level"}
                            </Text>
                          );
                        })()}
                      </Col>
                      <Col span={24} className="mb-2 mt-2">
                        {(() => {
                          const asins = Array.isArray(d?.asin_included)
                            ? d.asin_included
                            : (() => {
                                try { return JSON.parse(d?.asin_included) || []; }
                                catch { return []; }
                              })();
                          return asins.length ? (
                            <Flex wrap="wrap" gap="4px 4px">
                              {asins.map((a) => (
                                <Tag key={a} bordered={false} className="py-1">
                                  {a}
                                </Tag>
                              ))}
                            </Flex>
                          ) : (
                            <Text style={{ color: "#838383" }}>
                              Every advertised product in the campaigns below
                            </Text>
                          );
                        })()}
                      </Col>
                    </Row>
                  )}
                  <Row>
                    <Col span={24} className="mt-3">
                      <Flex align="center">
                        <Text
                          style={{
                            fontSize: "16px",
                            color: primaryColor,
                            fontWeight: 600,
                          }}
                        >
                          CAMPAIGN LIST
                        </Text>
                        <Flex align="center" className="ms-4">
                          {Array.isArray(d?.exclude_campaigns) &&
                          d?.exclude_campaigns.length > 0 ? (
                            <>
                              <Text
                                style={{
                                  fontWeight: 400,
                                  fontSize: "14px",
                                }}
                              >
                                See What Excluded
                              </Text>
                              <Popover
                                content={
                                  <div
                                    style={{
                                      height: "max-content",
                                      minWidth: "500px",
                                      maxWidth: "550px",
                                    }}
                                  >
                                    {d?.exclude_campaigns?.map((ec) => {
                                      return (
                                        <>
                                          <Flex
                                            align="center"
                                            justify="space-between"
                                          >
                                            <Text
                                              strong
                                              style={{ color: "#666666" }}
                                            >
                                              {ec?.campaign_name}
                                            </Text>
                                            <Tag
                                              color={
                                                ec?.campaign_type ===
                                                "SPONSORED_PRODUCTS"
                                                  ? "gold"
                                                  : ec?.campaign_type ===
                                                    "SPONSORED_DISPLAY"
                                                  ? "green"
                                                  : ec?.campaign_type ===
                                                    "SPONSORED_BRANDS"
                                                  ? "geekblue"
                                                  : "purple"
                                              }
                                              className="ms-2"
                                            >
                                              {ec?.campaign_type}
                                            </Tag>
                                          </Flex>
                                          <Divider className="my-4" />
                                        </>
                                      );
                                    })}
                                  </div>
                                }
                                placement="bottom"
                                trigger={"click"}
                              >
                                <Icon
                                  className="ms-1"
                                  icon="si:warning-fill"
                                  style={{ fontSize: "20px", color: "#b4b4b4" }}
                                />
                              </Popover>
                            </>
                          ) : (
                            <Text
                              style={{
                                fontWeight: 400,
                                fontSize: "14px",
                                color: "#b4b4b4",
                              }}
                            >
                              No campaigns excluded
                            </Text>
                          )}
                        </Flex>
                      </Flex>
                    </Col>
                    <Col span={24} className="mt-4">
                      {(typeof d?.filtered_by === 'string'
                          ? (() => { try { return JSON.parse(d.filtered_by); } catch { return {}; } })()
                          : (d?.filtered_by ?? {})
                        )?.campaign_list?.map((cl) => {
                        return (
                          <>
                            <Flex align="center" justify="space-between">
                              <Text strong style={{ color: "#a1a1a1" }}>
                                {cl?.campaign_name}
                              </Text>
                              <Tag
                                color={
                                  cl?.campaign_type === "SPONSORED_PRODUCTS"
                                    ? "gold"
                                    : cl?.campaign_type === "SPONSORED_DISPLAY"
                                    ? "green"
                                    : cl?.campaign_type === "SPONSORED_BRANDS"
                                    ? "geekblue"
                                    : "purple"
                                }
                              >
                                {cl?.campaign_type}
                              </Tag>
                            </Flex>
                            <Divider className="my-4" />
                          </>
                        );
                      })}
                      <Flex></Flex>
                    </Col>
                  </Row>
                  <Row>
                    <Col span={24} className="mt-3">
                      <Text
                        style={{
                          fontSize: "16px",
                          color: primaryColor,
                          fontWeight: 600,
                        }}
                      >
                        ACTION
                      </Text>
                    </Col>
                    <Col span={24} className="mb-2 mt-2">
                      <Table
                        columns={actionColumns}
                        dataSource={[
                          {
                            actionName: d?.bid_change_type,
                            value: d?.bid_value,
                            min: d?.min_bid,
                            max: d?.max_bid,
                          },
                        ]}
                        pagination={false}
                      />
                    </Col>
                  </Row>
                </Col>
              </Row>
            );
          })}
        </ViewRuleWrapper>
      </Modal>
    </>
  );
}
