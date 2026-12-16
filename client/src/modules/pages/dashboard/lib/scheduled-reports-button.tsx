import { ScheduleOutlined } from "@ant-design/icons";
import { Alert, Button, Form, Input, InputNumber, Modal, Popconfirm, Select, Switch, Tag, Tooltip, message } from "antd";
import { useCallback, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";

interface Props {
  marketplaceId?: string | null;
}

interface Scheduled {
  id: number;
  name: string;
  marketplace_id: string;
  kind: "pdf" | "deck";
  description: string;
  period_days: number;
  recipients: string[];
  enabled: boolean;
  last_sent_at: number | null;
  last_status: string | null;
  last_error: string | null;
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map((label, i) => ({ value: i + 1, label }));
const HOURS = Array.from({ length: 24 }, (_, h) => ({ value: h, label: `${String(h).padStart(2, "0")}:00` }));
const ZONES = ["UTC", "America/Los_Angeles", "America/New_York", "Europe/London", "Europe/Berlin", "Asia/Kolkata", "Asia/Tokyo", "Australia/Sydney"];
const browserZone = (): string => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } };

const failure = (res: unknown, fallback: string): string => {
  const r = res as { status?: boolean; message?: string };
  return (r && r.status === false && r.message) || fallback;
};

/**
 * Saved PPC audit reports mailed on a schedule (Aakaar list #93): every Monday at 08:00, or the 1st of
 * the month, as a PDF or a slide deck, to the addresses typed here. Staff only while it is tested.
 * Edit = switch it off or delete it and add it again.
 */
const ScheduledReportsButton = ({ marketplaceId }: Props) => {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Scheduled[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form] = Form.useForm();
  const cadence = Form.useWatch("cadence", form);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await httpClient.get<{ data: Scheduled[] }>("scheduled-reports");
    if (res.status) { setRows(res.data?.data ?? []); setError(null); }
    else setError(failure(res, "The scheduled reports could not be loaded."));
    setLoading(false);
  }, []);

  const show = () => {
    setOpen(true);
    form.setFieldsValue({ cadence: "weekly", weekday: 1, day_of_month: 1, send_hour: 8, timezone: browserZone(), period_days: 7, kind: "pdf", name: "Weekly PPC audit" });
    void load();
  };

  const add = async () => {
    if (!marketplaceId) return;
    const v = await form.validateFields();
    setSaving(true);
    const res = await httpClient.post("scheduled-reports", { ...v, marketplace_id: marketplaceId, recipients: String(v.recipients ?? "") });
    setSaving(false);
    if (!res.status) { message.error(failure(res, "The report could not be saved.")); return; }
    message.success("Saved. The first one goes out at the next scheduled time.");
    form.setFieldValue("recipients", "");
    void load();
  };

  const toggle = async (r: Scheduled, enabled: boolean) => {
    const res = await httpClient.put(`scheduled-reports/${r.id}`, { enabled });
    if (!res.status) message.error(failure(res, "The report could not be changed."));
    void load();
  };

  const remove = async (r: Scheduled) => {
    const res = await httpClient.delete(`scheduled-reports/${r.id}`);
    if (!res.status) message.error(failure(res, "The report could not be removed."));
    void load();
  };

  const sendNow = async (r: Scheduled) => {
    setSending(r.id);
    const hide = message.loading("Building the report. On a large account this takes about a minute.", 0);
    const res = await httpClient.post(`scheduled-reports/${r.id}/send-now`);
    hide();
    setSending(null);
    if (res.status) message.success(`Sent to ${r.recipients.join(", ")}.`);
    else message.error(failure(res, "The report could not be sent."));
    void load();
  };

  const statusOf = (r: Scheduled) => {
    if (!r.last_status) return <Tag>Not sent yet</Tag>;
    const when = r.last_sent_at ? ` ${new Date(r.last_sent_at * 1000).toLocaleDateString()}` : "";
    if (r.last_status === "failed") return <Tooltip title={r.last_error ?? ""}><Tag color="red">Last try failed</Tag></Tooltip>;
    return <Tag color="green">Sent{r.last_status === "sent_now" ? " (test)" : when}</Tag>;
  };

  return (
    <>
      <Tooltip title="Email this account's PPC audit on a schedule, for example every Monday morning, as a PDF or a slide deck.">
        <Button icon={<ScheduleOutlined />} disabled={!marketplaceId} onClick={show}>Schedule reports</Button>
      </Tooltip>
      <Modal title="Scheduled PPC audit reports" open={open} onCancel={() => setOpen(false)} footer={null} width={760} destroyOnClose={false}>
        {error && <Alert type="error" showIcon className="mb-3" message={error} />}
        <div className="fw-bold mb-2">This account's schedules</div>
        {!rows.length && !loading && <div className="text-muted mb-3">None yet. Add one below.</div>}
        {rows.map((r) => (
          <div key={r.id} className="border rounded p-2 mb-2">
            <div className="d-flex justify-content-between align-items-start gap-2">
              <div>
                <div className="fw-bold">{r.name || "PPC audit"} <Tag>{r.kind === "deck" ? "Slides" : "PDF"}</Tag>{statusOf(r)}</div>
                <div className="text-muted" style={{ fontSize: 13 }}>
                  Last {r.period_days} days, sent {r.description}.<br />To {r.recipients.join(", ")}
                </div>
              </div>
              <div className="d-flex align-items-center gap-2">
                <Switch size="small" checked={r.enabled} onChange={(on) => void toggle(r, on)} />
                <Button size="small" loading={sending === r.id} onClick={() => void sendNow(r)}>Send now</Button>
                <Popconfirm title="Remove this schedule?" okText="Remove" onConfirm={() => void remove(r)}>
                  <Button size="small" danger>Remove</Button>
                </Popconfirm>
              </div>
            </div>
          </div>
        ))}

        <div className="fw-bold mt-4 mb-2">Add a schedule for the marketplace selected on the dashboard</div>
        <Form form={form} layout="vertical" requiredMark={false}>
          <div className="d-flex gap-3">
            <Form.Item name="name" label="Name" className="flex-grow-1"><Input maxLength={80} /></Form.Item>
            <Form.Item name="kind" label="Format" style={{ width: 150 }}>
              <Select options={[{ value: "pdf", label: "PDF" }, { value: "deck", label: "Slide deck" }]} />
            </Form.Item>
          </div>
          <div className="d-flex gap-3 flex-wrap">
            <Form.Item name="cadence" label="Repeat" style={{ width: 130 }}>
              <Select options={[{ value: "weekly", label: "Weekly" }, { value: "monthly", label: "Monthly" }]} />
            </Form.Item>
            {cadence === "monthly"
              ? <Form.Item name="day_of_month" label="Day of month" style={{ width: 130 }}><InputNumber min={1} max={28} style={{ width: "100%" }} /></Form.Item>
              : <Form.Item name="weekday" label="Day" style={{ width: 150 }}><Select options={WEEKDAYS} /></Form.Item>}
            <Form.Item name="send_hour" label="Time" style={{ width: 110 }}><Select options={HOURS} /></Form.Item>
            <Form.Item name="timezone" label="Time zone" style={{ width: 210 }}>
              <Select showSearch options={[...new Set([browserZone(), ...ZONES])].map((z) => ({ value: z, label: z }))} />
            </Form.Item>
            <Form.Item name="period_days" label="Covers last (days)" style={{ width: 150 }}><InputNumber min={1} max={90} style={{ width: "100%" }} /></Form.Item>
          </div>
          <Form.Item name="recipients" label="Send to (up to 10 email addresses, separated by commas)" rules={[{ required: true, message: "Add at least one email address." }]}>
            <Input.TextArea rows={2} placeholder="jane@brand.com, ops@agency.com" />
          </Form.Item>
          <Button type="primary" loading={saving} onClick={() => void add()}>Add schedule</Button>
        </Form>
      </Modal>
    </>
  );
};

export default ScheduledReportsButton;
