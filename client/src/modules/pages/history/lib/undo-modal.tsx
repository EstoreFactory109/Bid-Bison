import { Button, InputNumber, Modal, Radio, Skeleton } from "antd";
import { UndoOutlined } from "@ant-design/icons";
import { useEffect, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";
import { describe, undoQuestion, type HistoryItem } from "./describe";

/**
 * The Undo dialog.
 *
 * For a bid or a budget it offers three ways back, as three big cards:
 *   - Last value   — what it was just before this change (picked by default);
 *   - First value  — what it was at the very start, before any change;
 *   - My own       — type a number.
 * Everything else (on/off, added, blocked) has only one way back, so it just asks one
 * question with Yes / No.
 */

type Mode = "last" | "first" | "custom";

interface UndoOptions {
  choosable: boolean;
  current: string | null;
  last: string | null;
  first: string | null;
  first_at: number | null;
  min: number | null;
  decimals: number;
  currency: string;
}

const fmt = (v: string | number | null | undefined, currency: string): string => {
  const n = Number(v);
  return v == null || v === "" || !Number.isFinite(n) ? "?" : `${currency}${n.toFixed(2)}`;
};

export default function UndoModal({
  item, marketplaceId, currency, onClose, onDone,
}: {
  item: HistoryItem | null;
  marketplaceId: string | null;
  currency: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [options, setOptions] = useState<UndoOptions | null>(null);
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<Mode>("last");
  const [custom, setCustom] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  const isValue = !!item && (item.field === "bid" || item.field === "budget");

  useEffect(() => {
    setMode("last");
    setCustom(null);
    setOptions(null);
    if (!item || !marketplaceId || !isValue) return;
    setLoading(true);
    (async () => {
      const res = await httpClient.get<any>(`history/${item.id}/undo-options`, { marketplace_id: marketplaceId }, true);
      setOptions(res.status ? ((res.data as any)?.data ?? null) : null);
      setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id, marketplaceId]);

  if (!item) return null;

  const word = item.field === "bid" ? "bid" : "daily budget";
  const cur = options?.currency || currency;
  const choosing = isValue && !!options?.choosable;
  const sameFirst = options?.first != null && Number(options.first) === Number(options.last);
  const target =
    mode === "first" ? options?.first : mode === "custom" ? (custom != null ? String(custom) : null) : item.old_value;
  const canSubmit = !choosing || (target != null && Number(target) > 0);

  const submit = async () => {
    if (!marketplaceId) return;
    setSaving(true);
    const res = await httpClient.post<any>(
      `history/${item.id}/undo`,
      { marketplace_id: marketplaceId, ...(choosing ? { mode, ...(mode === "custom" ? { value: custom } : {}) } : {}) },
      true,
    );
    setSaving(false);
    if (res.status) {
      DisplayNotification("success", "Done!", (res.data as any)?.message || "It has been put back.");
      onDone();
    } else {
      DisplayNotification("error", "Could not undo", (res as any)?.message || "Please try again.");
    }
  };

  const simple = undoQuestion(item, currency);

  return (
    <Modal open onCancel={() => !saving && onClose()} footer={null} centered width={460} title={null}>
      <div className="pt-4">
        <div className="text-center">
          <div className="fs-1 text-primary mb-2"><UndoOutlined /></div>
          <div className="fs-3 fw-bold text-gray-900 mb-1">
            {choosing ? `What should the ${word} be?` : simple.question}
          </div>
          <div className="text-muted fs-6 mb-4">
            {describe(item, currency).title}
            {isValue && <> · now <b>{fmt(item.new_value, cur)}</b></>}
          </div>
          {!choosing && simple.warning && <div className="text-warning fs-7 mb-2">{simple.warning}</div>}
        </div>

        {isValue && loading && <Skeleton active paragraph={{ rows: 3 }} title={false} />}

        {choosing && !loading && (
          <Radio.Group value={mode} onChange={(e) => setMode(e.target.value)} className="w-100">
            <div className="d-flex flex-column gap-3">
              <Choice
                value="last" active={mode === "last"}
                title={<>Last value: <b>{fmt(options!.last, cur)}</b></>}
                hint="What it was just before this change."
              />
              <Choice
                value="first" active={mode === "first"} disabled={options!.first == null}
                title={<>First value: <b>{fmt(options!.first, cur)}</b></>}
                hint={
                  options!.first == null
                    ? "We don't know what it was at the start."
                    : sameFirst
                      ? "What it was at the very start — the same as the last value."
                      : "What it was at the very start, before any change."
                }
              />
              <Choice
                value="custom" active={mode === "custom"}
                title="My own number"
                hint="Type the amount you want."
              >
                {mode === "custom" && (
                  <InputNumber
                    autoFocus
                    size="large"
                    className="mt-2"
                    style={{ width: 180 }}
                    prefix={cur}
                    min={options!.min ?? 0.01}
                    step={item.field === "bid" ? 0.05 : 1}
                    precision={options!.decimals}
                    value={custom}
                    onChange={(v) => setCustom(v == null ? null : Number(v))}
                    onClick={(e) => e.stopPropagation()}
                  />
                )}
              </Choice>
            </div>
          </Radio.Group>
        )}

        <div className="d-flex justify-content-center gap-3 mt-6">
          <Button size="large" onClick={onClose} disabled={saving}>No</Button>
          <Button size="large" type="primary" loading={saving} disabled={!canSubmit || (isValue && loading)} onClick={submit}>
            {choosing ? `Yes, set it to ${fmt(target, cur)}` : "Yes, put it back"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** One big clickable card holding a radio button. */
function Choice({
  value, active, disabled, title, hint, children,
}: {
  value: Mode; active: boolean; disabled?: boolean;
  title: React.ReactNode; hint: string; children?: React.ReactNode;
}) {
  return (
    <label
      className={`d-block rounded border px-4 py-3 ${active ? "border-primary bg-light-primary" : "border-gray-300"}`}
      style={{ cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.55 : 1 }}
    >
      <Radio value={value} disabled={disabled}>
        <span className="fs-6 text-gray-900">{title}</span>
      </Radio>
      <div className="text-muted fs-7 ms-6">{hint}</div>
      {children && <div className="ms-6">{children}</div>}
    </label>
  );
}
