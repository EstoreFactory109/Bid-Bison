import { Modal, Table, Tag } from "antd";
import React, { useEffect, useRef, useState } from "react";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../config";
import { formatMoneyCents } from "../../../../utils/format";

/**
 * Preview (dry-run) modal.
 * On open it asks the backend to run a one-off dry-run of the strategy, then polls the
 * existing applied-rule-logs endpoint (status='dry_run') for the predicted changes and
 * shows them. Nothing is pushed to Amazon — this only previews what the strategy WOULD do.
 */
const PreviewModal = (props) => {
  const { show, onHide, masterRuleId, marketplaceId, currencySign = "$" } = props;

  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState([]);
  const [attemptsDone, setAttemptsDone] = useState(0);
  const activeRef = useRef(false);

  useEffect(() => {
    if (show && masterRuleId && marketplaceId) {
      activeRef.current = true;
      runPreview();
    }
    return () => {
      activeRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show, masterRuleId, marketplaceId]);

  const fetchLogs = async () => {
    const response = await MakeApiCall(
      `rule-management/get-applied-rule-logs?marketplace_id=${marketplaceId}&master_rule_id=${masterRuleId}&page=1&pageSize=100`,
      "get",
      null,
      true
    );
    if (response?.status) {
      return response?.data?.records || [];
    }
    return [];
  };

  const runPreview = async () => {
    setLoading(true);
    setRows([]);
    setAttemptsDone(0);

    const trigger = await MakeApiCall(
      `rule-presets/${masterRuleId}/preview`,
      "post",
      { marketplace_id: marketplaceId },
      true
    );

    if (!trigger?.status) {
      setLoading(false);
      DisplayNotification("error", "Error", trigger?.message);
      return;
    }

    // The dry-run runs asynchronously on a worker — poll a few times for results.
    const maxAttempts = 6;
    let attempt = 0;
    const poll = async () => {
      if (!activeRef.current) return;
      attempt += 1;
      setAttemptsDone(attempt);
      const logs = await fetchLogs();
      if (logs.length > 0 || attempt >= maxAttempts) {
        if (!activeRef.current) return;
        setRows(logs);
        setLoading(false);
        return;
      }
      setTimeout(poll, 2500);
    };
    setTimeout(poll, 2000);
  };

  const num = (v) => (v === null || v === undefined ? null : Number(v));
  const raised = rows.filter((r) => num(r?.new_bid) > num(r?.old_bid)).length;
  const lowered = rows.filter(
    (r) => num(r?.new_bid) < num(r?.old_bid) && num(r?.new_bid) !== null
  ).length;

  const columns = [
    {
      title: "Keyword / Target",
      dataIndex: "keyword_text",
      render: (t, r) => t || r?.target_text || "-",
    },
    {
      title: "Campaign",
      dataIndex: "campaign_name",
      render: (t) => t || "-",
    },
    {
      title: "Match",
      dataIndex: "match_type",
      render: (t) => t || "-",
    },
    {
      title: "Old bid",
      dataIndex: "old_bid",
      render: (t) => (t === null || t === undefined ? "-" : formatMoneyCents(Number(t), currencySign)),
    },
    {
      title: "New bid",
      dataIndex: "new_bid",
      render: (t, r) => {
        if (t === null || t === undefined) return "-";
        const up = num(t) > num(r?.old_bid);
        return (
          <span className={up ? "text-success fw-bold" : "text-danger fw-bold"}>
            {formatMoneyCents(Number(t), currencySign)}
          </span>
        );
      },
    },
    {
      title: "Change",
      dataIndex: "display_change_text",
      render: (t) => t || "-",
    },
  ];

  return (
    <Modal
      title="Preview, what this strategy would change"
      open={show}
      onCancel={onHide}
      footer={null}
      width={900}
      destroyOnClose
    >
      <div className="mb-3 d-flex gap-3 align-items-center flex-wrap">
        <Tag color="blue">Dry-run only, nothing is sent to Amazon</Tag>
        {!loading && (
          <>
            <Tag color="green">{raised} bids raised</Tag>
            <Tag color="red">{lowered} bids lowered</Tag>
            <Tag>{rows.length} total changes</Tag>
          </>
        )}
      </div>

      {loading ? (
        <div className="text-center py-10">
          <div className="spinner-border text-primary" role="status" />
          <div className="text-muted mt-3">
            Running the preview on your last 30 days of data… (attempt {attemptsDone})
          </div>
        </div>
      ) : rows.length === 0 ? (
        <div className="text-center text-muted py-10">
          No changes predicted yet. The preview may still be processing, close and reopen
          in a few seconds, or your current data may not match any of this strategy's rules.
        </div>
      ) : (
        <Table
          rowKey={(r) => r?.id}
          size="small"
          columns={columns}
          dataSource={rows}
          pagination={{ pageSize: 10 }}
          scroll={{ y: 380 }}
        />
      )}
    </Modal>
  );
};

export default PreviewModal;
