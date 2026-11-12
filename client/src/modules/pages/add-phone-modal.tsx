import { useContext, useEffect, useMemo, useState } from "react";
import { Input, Modal, Select } from "antd";
import { GlobalContext } from "../../commonContext";
import { MakeApiCall } from "../../apis/make-api-call";
import { DisplayNotification, safeJsonParse } from "../../config";
import { isAccountManagerUserType } from "../../core/auth/userTypes";
import { isAccountManagerSession } from "../../core/auth/adminSession";

/**
 * App-wide popup that prompts any logged-in user WITHOUT a phone number on file to
 * add one. Dismissible ("Skip for now") but persistent — it reappears on every
 * reload/login until a phone is saved, because visibility is derived from the
 * user's stored contact_no. Reuses the sign-up phone UI (country-code Select +
 * number Input) and saves via PUT /user/update-profile.
 */
export default function AddPhoneModal() {
  const contextValue = useContext(GlobalContext);
  const userData = safeJsonParse(contextValue?.data?.user_data ?? "{}") ?? {};

  // Missing phone → eligible for the popup. Derived from stored user_data so the
  // popup naturally reappears next load until a phone is saved.
  // Not asked of admins or account managers (their own login, or a manager inside an
  // account: the owner's profile is not theirs to change).
  const isAdmin  = userData?.user_type === 1 || localStorage.getItem("user_type") === "1"
    || isAccountManagerUserType(localStorage.getItem("user_type")) || isAccountManagerSession();
  const hasPhone = Boolean(String(userData?.contact_no ?? "").trim());
  const [open, setOpen] = useState(!hasPhone && !isAdmin);
  const [allCountry, setAllCountry] = useState<any[]>([]);
  const [countriesLoading, setCountriesLoading] = useState(true);
  const [countryCode, setCountryCode] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (hasPhone) return;
    // Serve cached countries immediately, then refresh in the background.
    const cached = localStorage.getItem("countries_cache");
    if (cached) {
      try {
        const list = JSON.parse(cached);
        if (Array.isArray(list) && list.length > 0) {
          setAllCountry(list);
          setCountriesLoading(false);
        }
      } catch { /* ignore */ }
    }
    MakeApiCall("countries", "get", null, false).then((res: any) => {
      setCountriesLoading(false);
      if (res?.status) {
        const list = (res.data as any)?.countries;
        if (Array.isArray(list) && list.length > 0) {
          setAllCountry(list);
          localStorage.setItem("countries_cache", JSON.stringify(list));
        }
      }
    });
  }, [hasPhone]);

  const countryOptions = useMemo(
    () =>
      allCountry.map((d: any) => ({
        value: d?.code,
        phone_code: d?.phone_code,
        name: d?.name,
        label: `+${d?.phone_code} ${d?.name}`,
      })),
    [allCountry]
  );

  if (isAdmin || hasPhone || !open) return null;

  const handleSave = async () => {
    const trimmed = phone.trim();
    if (!trimmed) {
      DisplayNotification("error", "Error", "Please enter your phone number");
      return;
    }
    const selected = allCountry.find((c: any) => c?.code === countryCode);
    const merged =
      selected?.phone_code
        ? trimmed.startsWith(`+${selected.phone_code}`)
          ? trimmed
          : `+${selected.phone_code} ${trimmed}`
        : trimmed;

    setSaving(true);
    const response = await MakeApiCall(
      "user/update-profile",
      "put",
      { contact_no: merged, country_code: countryCode },
      true
    );
    setSaving(false);

    if (response?.status) {
      DisplayNotification("success", "Success", "Phone number saved. Thank you!");
      const updated = { ...userData, contact_no: merged, country_code: countryCode };
      contextValue?.updateCommonGlobalVal({ user_data: JSON.stringify(updated) });
      localStorage.setItem("user_data", JSON.stringify(updated));
      setOpen(false);
    } else {
      DisplayNotification("error", "Error", response?.message || "Failed to save phone number");
    }
  };

  return (
    <Modal
      open={open}
      centered
      width={460}
      maskClosable={false}
      keyboard={false}
      title="Add your phone number"
      okText={saving ? "Saving…" : "Save"}
      cancelText="Skip for now"
      confirmLoading={saving}
      onOk={handleSave}
      onCancel={() => setOpen(false)}
    >
      <p style={{ marginTop: 4, marginBottom: 16, color: "var(--color-text-secondary, #64748B)", fontSize: 14 }}>
        We use your phone number to reach you about your account and campaigns.
        Please add it to continue getting the best support.
      </p>
      <label className="form-label fw-semibold mb-1">
        Phone Number <span className="text-danger">*</span>
      </label>
      <div className="d-flex gap-2">
        <Select
          showSearch
          size="large"
          loading={countriesLoading}
          placeholder="+Code"
          style={{ width: 145, flexShrink: 0 }}
          value={countryCode}
          filterOption={(input, option: any) =>
            `${option?.phone_code ?? ""} ${option?.name ?? ""} ${option?.value ?? ""}`
              .toLowerCase()
              .includes(input.toLowerCase())
          }
          options={countryOptions}
          labelRender={(props: any) => {
            const c = allCountry.find((d: any) => d?.code === props.value);
            if (!c) return props.label ?? "+Code";
            return (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, lineHeight: 1, whiteSpace: "nowrap", verticalAlign: "middle" }}>
                <img
                  src={`https://flagcdn.com/w20/${(c.code as string).toLowerCase()}.png`}
                  alt=""
                  style={{ width: 18, height: 13, objectFit: "cover", flexShrink: 0, display: "block" }}
                />
                +{c.phone_code}
              </span>
            );
          }}
          optionRender={(option: any) => (
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <img
                src={`https://flagcdn.com/w20/${(option.data?.value as string ?? "").toLowerCase()}.png`}
                style={{ width: 18, height: 13, objectFit: "cover" }}
              />
              <span>+{option.data?.phone_code}</span>
              <span style={{ color: "#888", fontSize: 12 }}>{option.data?.name}</span>
            </span>
          )}
          onChange={(val) => setCountryCode(val)}
        />
        <Input
          size="large"
          placeholder="Phone number"
          style={{ flex: 1 }}
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          onPressEnter={handleSave}
        />
      </div>
    </Modal>
  );
}
