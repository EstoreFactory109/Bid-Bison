import {
    Button,
    Col,
    Divider,
    Flex,
    Input,
    Modal,
    Row,
    Segmented,
    TimePicker,
    Typography,
} from "antd";
import React, { useEffect, useState } from "react";
import {
    ConvertParams,
    DefaultPerPage,
    DisplayNotification,
} from "../../../../config";
//   import Table2 from "../../../../../../components/tables/table2";
import { ActionLogWrapper } from "../style";
import dayjs from "dayjs";
import { MakeApiCall } from "../../../../apis/make-api-call";
import EsfTable from "../../../../component/esf-table";
import Pagination from "../../../../component/esf-table/lib/pagination";
const { Text, Title } = Typography;

// GET /day-parting/action-logs response body. The controller wraps its payload under `data`,
// and MakeApiCall hands back the body verbatim — so records sit at response.data.data.records.
type ActionLogRow = {
    id: number;
    date: string;
    time: string;
    campaign_name: string | null;
    ad_group_name: string | null;
    keyword_text: string | null;
    target_text: string | null;
    match_type: string | null;
    old_bid: number | null;
    new_bid: number | null;
    remark: string | null;
};

type ActionLogPayload = {
    records?: ActionLogRow[];
    pagination?: { totalCount?: number; page?: number; page_size?: number; page_count?: number };
};

type ActionLogResponse = ActionLogPayload & { data?: ActionLogPayload };



export default function (props) {
    const { show, onHide, selectedDaypartingId, currency_sign } = props;
    const [loading, setLoading] = useState(false);
    const [actionLogList, setActionLogList] = useState<ActionLogRow[]>([]);
    const [totalPage, setTotalPage] = useState(1);
    const [all_filters, set_all_filters] = useState({
        page: 1,
        "per-page": DefaultPerPage,
        date: dayjs()?.format("YYYY-MM-DD"),
        search: null,
        day_parting_id: selectedDaypartingId?.id,
    });

    const [datesList, setDatesList] = useState([]);

    useEffect(() => {
        const getLast7Days = () => {
            return Array.from({ length: 7 }, (_, i) => {
                const date = new Date();
                date.setDate(date.getDate() - i);
                return date.toISOString().split("T")[0]; // Format: YYYY-MM-DD
            }).reverse();
        };
        setDatesList(getLast7Days());
          GetActionLogList(all_filters);
    }, []);

    const GetActionLogList = async (filters) => {
        const response = await MakeApiCall<ActionLogResponse>(
            `day-parting/action-logs${ConvertParams(filters)}`,
            `GET`,
            null,
            true
        );

        if (response?.status) {
            setLoading(false);
            // MakeApiCall puts the whole response body in `.data`, and the controller wraps its
            // payload as { success, message, data: { records, pagination } } — so the records
            // live one level deeper than `response.data`. Reading `response.data.records` gave
            // undefined and rendered an empty table even on a successful response.
            const payload = response?.data?.data ?? response?.data;
            setActionLogList(payload?.records ?? []);
            setTotalPage(payload?.pagination?.totalCount ?? 0);
        } else {
            setLoading(false);
            // DisplayNotification("error", "Error", response?.message);
        }
    };

    const columns = [
        {
            title: "ID",
            dataIndex: "id",
            key: "id",
            width: 80,
        },
        {
            title: "Date",
            dataIndex: "date",
            key: "date",
            width: 80,
        },
        {
            title: "Time",
            dataIndex: "time",
            key: "time",
            width: 80,
        },
        {
            title: "Campaign Name",
            dataIndex: "campaign_name",
            key: "campaign_name",
            width: 180,
        },
        {
            title: "AdGroup",
            dataIndex: "ad_group_name",
            key: "ad_group_name",
            width: 180,
        },
        {
            title: "Match Type",
            dataIndex: "match_type",
            key: "match_type",
            width: 180,
        },
        {
            title: "Keyword Text",
            dataIndex: "keyword_text",
            key: "keyword_text",
            width: 150,
        },
        {
          title: "Target Text",
          dataIndex: "target_text",
          key: "target_text",
          width: 150,
        },
        {
            title: "Old Bid",
            dataIndex: "old_bid",
            key: "old_bid",
            width: 120,
            render: (text) => {
                return (
                    <span>
                        {currency_sign}
                        {text}
                    </span>
                );
            },
        },
        {
            title: "New Bid",
            dataIndex: "new_bid",
            key: "new_bid",
            width: 120,
            render: (text) => {
                return (
                    <span>
                        {currency_sign}
                        {text}
                    </span>
                );
            },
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
        GetActionLogList(apiObj);
      };
    
      const onPerPage = (e) => {
        set_all_filters({ ...all_filters, page: 1, "per-page": e });
        setLoading(true);
        const apiObj = {
          ...all_filters,
          page: 1,
          "per-page": e,
        };
        GetActionLogList(apiObj);
      };

    return (
        <>
            <Modal
                open={show}
                title={"Action Logs"}
                onCancel={onHide}
                width={1000}
                footer={[
                    <Button key="back" onClick={onHide}>
                        Cancel
                    </Button>,
                ]}
                maskClosable={false}
            >
                <ActionLogWrapper>
                    <Row gutter={[0, 10]} className="mt-4">
                        <Col span={24}>
                            <Text strong>{selectedDaypartingId?.name}</Text>
                        </Col>
                        <Divider className="my-0" />

                        <Col span={24}>
                            {" "}
                            <Segmented
                                className="custom-segmented"
                                options={datesList?.map((d) => {
                                    return {
                                        label: (
                                            <Flex vertical={true} gap={6} align="center">
                                                {dayjs(d)?.format("MMM DD, YYYY")}
                                            </Flex>
                                        ),
                                        value: d,
                                    };
                                })}
                                onChange={(e) => {
                                    set_all_filters({
                                        ...all_filters,
                                        page: 1,
                                        "per-page": DefaultPerPage,
                                        date: dayjs(e)?.format("YYYY-MM-DD"),
                                    });
                                    GetActionLogList({
                                        ...all_filters,
                                        page: 1,
                                        "per-page": DefaultPerPage,
                                        date: dayjs(e)?.format("YYYY-MM-DD"),
                                    });
                                }}
                                value={all_filters?.date}
                            />
                        </Col>
                        <Col span={24}>
                            <Flex gap={6}>
                                <Input
                                    placeholder="Search by Campaign"
                                    className="w-300px"
                                    value={all_filters?.search}
                                    onPressEnter={(e) => {
                                        const data = {
                                            ...all_filters,
                                            search: e.target.value,
                                        };
                                        set_all_filters(data);
                                        setLoading(true);
                                        GetActionLogList(data);
                                    }}
                                    onChange={(e) => {
                                        const data = {
                                            ...all_filters,
                                            search: e.target.value,
                                        };
                                        set_all_filters(data);
                                    }}
                                />
                                <TimePicker
                                    style={{
                                        width: "85px",
                                    }}
                                    placeholder="HH"
                                    onChange={(e) => {
                                        const data = {
                                            ...all_filters,
                                            timing: e ? dayjs(e)?.format("HH:mm") : null,
                                        };
                                        set_all_filters(data);
                                        setLoading(true);
                                        GetActionLogList(data);
                                    }}
                                    format={"HH"}
                                    showNow={false}
                                />
                            </Flex>
                        </Col>
                        <Col span={24} className="mt-4">
                            <EsfTable
                                columns={columns}
                                sticky={{
                                    offsetHeader: "10px",
                                }}
                                scroll={{
                                    x: "max-content",
                                    y: "calc(100vh - 500px)",
                                }}
                                fixed={true}
                                dataSource={actionLogList}
                                rowKey="key"
                                loading={loading}
                                pagination={false}
                            //   pagination={PaginationConfig({
                            //     pageSize: all_filters?.["per-page"],
                            //     page: all_filters?.page,
                            //     totalPage,
                            //     onChange: (e, f) => {
                            //       set_all_filters({
                            //         ...all_filters,
                            //         page: e,
                            //         "per-page": f,
                            //       });
                            //       setLoading(true);
                            //       const apiObj = {
                            //         ...all_filters,
                            //         page: e,
                            //         "per-page": f,
                            //       };
                            //       GetActionLogList(apiObj);
                            //     },
                            //   })}
                            />
                            <Pagination
                                loading={loading || actionLogList?.length === 0}
                                pageSize={all_filters?.["per-page"]}
                                page={all_filters?.page}
                                totalPage={totalPage}
                                onPerPage={onPerPage}
                                onPageNo={onPageNo}
                            />
                        </Col>
                    </Row>
                </ActionLogWrapper>
            </Modal>
        </>
    );
}
