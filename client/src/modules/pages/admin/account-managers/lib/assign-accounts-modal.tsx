import { useEffect, useRef, useState } from "react";
import { Modal, Select, Spin } from "antd";
import { MakeApiCall } from "../../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../../config";

interface Account {
  id: number;
  name: string;
  email: string;
  seller_name?: string | null;
  company_name?: string | null;
}

interface Props {
  manager: { id: number; name: string } | null;
  onClose: () => void;
  onSaved: () => void;
}

const labelOf = (a: Account): string => {
  const brand = a.seller_name || a.company_name;
  return `${brand ? `${brand} · ` : ""}${a.name} (${a.email})`;
};

/** Choose which seller accounts an account manager can open. Saves the whole set. */
const AssignAccountsModal = ({ manager, onClose, onSaved }: Props) => {
  const [selected, setSelected] = useState<number[]>([]);
  const [known, setKnown] = useState<Map<number, Account>>(new Map());
  const [options, setOptions] = useState<Account[]>([]);
  const [loading, setLoading] = useState(false);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const remember = (list: Account[]) =>
    setKnown((prev) => {
      const next = new Map(prev);
      for (const a of list) next.set(a.id, a);
      return next;
    });

  const search = (text: string) => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      setSearching(true);
      const q = text.trim() ? `?search=${encodeURIComponent(text.trim())}` : "";
      const res: any = await MakeApiCall(`admin/account-managers/assignable-accounts${q}`, "get", null, true);
      setSearching(false);
      if (res?.status) {
        const list: Account[] = res?.data?.data ?? [];
        remember(list);
        setOptions(list);
      }
    }, 300);
  };

  useEffect(() => {
    if (!manager) return;
    setLoading(true);
    (MakeApiCall(`admin/account-managers/${manager.id}/accounts`, "get", null, true) as Promise<any>).then((res) => {
      setLoading(false);
      if (res?.status) {
        const list: Account[] = res?.data?.data?.accounts ?? [];
        remember(list);
        setSelected(list.map((a) => a.id));
      } else {
        DisplayNotification("error", "Error", res?.message);
      }
    });
    search("");
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [manager?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!manager) return;
    setSaving(true);
    const res: any = await MakeApiCall(
      `admin/account-managers/${manager.id}/accounts`,
      "put",
      { seller_ids: selected },
      true
    );
    setSaving(false);
    if (res?.status) {
      DisplayNotification("success", "Saved", `${manager.name} now has ${selected.length} account${selected.length === 1 ? "" : "s"}.`);
      onSaved();
      onClose();
    } else {
      DisplayNotification("error", "Error", res?.message || "Could not save the accounts.");
    }
  };

  // Selected accounts stay in the list even when the current search does not match them.
  const shown = new Map<number, Account>();
  for (const id of selected) {
    const a = known.get(id);
    if (a) shown.set(id, a);
  }
  for (const a of options) shown.set(a.id, a);

  return (
    <Modal
      title={manager ? `Accounts for ${manager.name}` : ""}
      open={!!manager}
      onCancel={onClose}
      onOk={save}
      okText="Save"
      okButtonProps={{ loading: saving, disabled: loading }}
      width={640}
      destroyOnClose
    >
      <p className="text-muted mb-4">
        The account manager sees only these seller accounts. Removing one takes their access away within a minute.
      </p>
      {loading ? (
        <div className="text-center py-8">
          <Spin />
        </div>
      ) : (
        <Select
          mode="multiple"
          size="large"
          style={{ width: "100%" }}
          placeholder="Search sellers by name, brand or email"
          value={selected}
          onChange={(ids: number[]) => setSelected(ids)}
          filterOption={false}
          onSearch={search}
          notFoundContent={searching ? <Spin size="small" /> : "No matching sellers"}
          options={[...shown.values()].map((a) => ({ value: a.id, label: labelOf(a) }))}
          maxTagCount="responsive"
          allowClear
        />
      )}
      <div className="text-muted fs-7 mt-3">{selected.length} selected</div>
    </Modal>
  );
};

export default AssignAccountsModal;
