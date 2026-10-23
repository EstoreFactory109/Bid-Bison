import { Button, Modal } from "antd";
import { UndoOutlined } from "@ant-design/icons";
import { useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";
import { describe, undoQuestion, type HistoryItem } from "./describe";

/**
 * The Undo dialog: one step back, nothing else.
 *
 * It asks one question ("Put the bid back to $0.50?") with Yes / No. Undo always returns the
 * value from just before this change; going further back means undoing again.
 */
export default function UndoModal({
  item, marketplaceId, currency, onClose, onDone,
}: {
  item: HistoryItem | null;
  marketplaceId: string | null;
  currency: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [saving, setSaving] = useState(false);
  if (!item) return null;

  const q = undoQuestion(item, currency);

  const submit = async () => {
    if (!marketplaceId) return;
    setSaving(true);
    const res = await httpClient.post<any>(`history/${item.id}/undo`, { marketplace_id: marketplaceId }, true);
    setSaving(false);
    if (res.status) {
      DisplayNotification("success", "Done!", (res.data as any)?.message || "It has been put back.");
      onDone();
    } else {
      DisplayNotification("error", "Could not undo", (res as any)?.message || "Please try again.");
    }
  };

  return (
    <Modal open onCancel={() => !saving && onClose()} footer={null} centered width={440} title={null}>
      <div className="text-center pt-4">
        <div className="fs-1 text-primary mb-2"><UndoOutlined /></div>
        <div className="fs-3 fw-bold text-gray-900 mb-1">{q.question}</div>
        <div className="text-muted fs-6 mb-2">{describe(item, currency).title}</div>
        {q.warning && <div className="text-warning fs-7 mb-2">{q.warning}</div>}
        <div className="d-flex justify-content-center gap-3 mt-6">
          <Button size="large" onClick={onClose} disabled={saving}>No</Button>
          <Button size="large" type="primary" loading={saving} onClick={submit}>Yes, put it back</Button>
        </div>
      </div>
    </Modal>
  );
}
